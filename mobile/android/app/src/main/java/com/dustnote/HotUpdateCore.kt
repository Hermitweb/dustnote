package com.dustnote

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * Android 热更新（OTA）核心逻辑：与 Android API 零依赖，JVM 单测直接覆盖
 * （src/test/java/com/dustnote/HotUpdateCoreTest.kt）。Android 侧的
 * SharedPreferences / Base64 / Log 由 HotUpdateModule 适配后注入。
 *
 * 模型：磁盘上只有一个包文件 [bundleFile]，外加几条状态记录：
 *   - pending_*：刚安装、还没被证实能启动的包。每次冷启动尝试计数 +1，
 *     JS 根组件挂载后调用 [markReady] 转正；连续 [MAX_LAUNCH_ATTEMPTS] 次
 *     没能转正（启动即崩）→ [reset] 回退到 APK 内置包。
 *   - active_*：已转正的包，下次启动直接加载。
 *   - runtime_version：安装时的原生指纹。APK 升级后原生变了 → 旧包全部作废。
 *
 * 安全：安装前先验 sha256，再用 APK 内置公钥验 ECDSA P-256 签名——服务器
 * 被攻破也签不出可加载的包。启动时再对文件做一次 hash 校验，磁盘上的包被
 * 改坏/写坏时回退到内置包，而不是把坏字节喂给 Hermes。
 */
interface HotUpdateStore {
  fun getString(key: String): String?
  fun putString(key: String, value: String)
  fun remove(key: String)
  /** 同步落盘。状态记录与磁盘上的包文件必须一致，异步 apply 在这里等于埋雷 */
  fun commit()
}

/** 带错误码的异常：code 原样透传给 JS（promise.reject），便于分支处理 */
class HotUpdateException(val code: String, message: String) : Exception(message) {
  companion object {
    const val CODE_INVALID_URL = "invalid_url"
    const val CODE_DOWNLOAD_FAILED = "download_failed"
    const val CODE_SIZE_EXCEEDED = "size_exceeded"
    const val CODE_HASH_MISMATCH = "hash_mismatch"
    const val CODE_SIGNATURE_INVALID = "signature_invalid"
    const val CODE_INVALID_BUNDLE = "invalid_bundle"
    const val CODE_IO_ERROR = "io_error"
  }
}

data class HotUpdateState(
  val runtimeVersion: String,
  val activeHash: String?,
  val activeVersion: String?,
  val pendingHash: String?,
  val pendingVersion: String?,
  /**
   * 本进程实际加载的包（pending 或 active 的 hash）；null = 内置包。
   * 只在本进程做过启动选择之后才有意义。JS 的回退判断依赖它而不是 activeHash：
   * 加载的是「待转正」包时 activeHash 还是空的，只看它会把这个进程误判成内置包。
   */
  val loadedHash: String? = null,
) {
  /** 当前进程加载的是哪个包：ota = 热更新包，builtin = APK 内置 */
  val source: String
    get() = if (loadedHash != null || activeHash != null) SOURCE_OTA else SOURCE_BUILTIN

  companion object {
    const val SOURCE_OTA = "ota"
    const val SOURCE_BUILTIN = "builtin"
  }
}

class HotUpdateCore(
  /** 包文件所在目录（app 私有目录 files/hot-update） */
  val dir: File,
  private val store: HotUpdateStore,
  /** 本 APK 的原生指纹（BuildConfig.OTA_RUNTIME_VERSION） */
  val runtimeVersion: String,
  publicKeyHex: String,
  /**
   * 本 APK 用 Hermes：安装前校验字节码头。把不是字节码的文件喂给 Hermes 是原生崩溃
   * （SIGSEGV），Kotlin 接不住，只能靠连续启动失败回滚——那意味着用户要先崩几次。
   */
  private val requireHermes: Boolean = false,
  /** 内置包的 Hermes 字节码版本；非 null 时下载来的包必须与它一致 */
  private val hermesVersion: Int? = null,
  private val log: (level: String, message: String) -> Unit = { _, _ -> },
) {
  companion object {
    /** pending 包连续这么多次启动都没能让 JS 跑起来 → 判定坏包，回退 */
    const val MAX_LAUNCH_ATTEMPTS = 3
    const val BUNDLE_FILE_NAME = "index.android.bundle"
    /** Hermes 字节码文件头：8 字节 magic + 4 字节小端版本号 */
    const val HERMES_HEADER_BYTES = 12
    private val HERMES_MAGIC =
      byteArrayOf(0xc6.toByte(), 0x1f, 0xbc.toByte(), 0x03, 0xc1.toByte(), 0x03, 0x19, 0x1f)
    private const val STAGING_SUFFIX = ".staging"
    private const val KEY_RUNTIME = "runtime_version"
    private const val KEY_ACTIVE_HASH = "active_hash"
    private const val KEY_ACTIVE_VERSION = "active_version"
    private const val KEY_PENDING_HASH = "pending_hash"
    private const val KEY_PENDING_VERSION = "pending_version"
    private const val KEY_ATTEMPTS = "launch_attempts"
    private val ALL_KEYS =
      listOf(
        KEY_RUNTIME,
        KEY_ACTIVE_HASH,
        KEY_ACTIVE_VERSION,
        KEY_PENDING_HASH,
        KEY_PENDING_VERSION,
        KEY_ATTEMPTS,
      )

    /** X.509 SubjectPublicKeyInfo DER（十六进制）→ PublicKey。Node 侧由
     *  createPublicKey({ key, format: 'der', type: 'spki' }).export(...) 产出 */
    fun decodePublicKey(hex: String): PublicKey {
      val clean = hex.trim()
      require(clean.length % 2 == 0 && clean.isNotEmpty()) { "public key hex 长度非法" }
      val bytes = ByteArray(clean.length / 2) { i ->
        val hi = Character.digit(clean[i * 2], 16)
        val lo = Character.digit(clean[i * 2 + 1], 16)
        require(hi >= 0 && lo >= 0) { "public key 含非十六进制字符" }
        ((hi shl 4) or lo).toByte()
      }
      return KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(bytes))
    }

    private val HEX64 = Regex("^[a-fA-F0-9]{64}$")

    /**
     * 清单里的 hash 形如 sha256:<64 位十六进制>：前缀与十六进制都不区分大小写
     * （与 JS 侧 normalizeBundleHash 一致）。格式不对返回 null。
     */
    fun normalizeHashHex(raw: String): String? {
      val cleaned =
        raw.trim().let {
          if (it.startsWith("sha256:", ignoreCase = true)) it.substring("sha256:".length).trim() else it
        }
      return if (HEX64.matches(cleaned)) cleaned.lowercase() else null
    }

    /** 读流的前 12 字节判断是不是 Hermes 字节码，是则返回版本号 */
    fun hermesBytecodeVersion(input: InputStream): Int? {
      val header = ByteArray(HERMES_HEADER_BYTES)
      var off = 0
      while (off < header.size) {
        val n = input.read(header, off, header.size - off)
        if (n <= 0) break
        off += n
      }
      return hermesBytecodeVersion(header.copyOfRange(0, off))
    }

    /** 文件头 → Hermes 字节码版本号；magic 不对或长度不足返回 null */
    fun hermesBytecodeVersion(header: ByteArray): Int? {
      if (header.size < HERMES_HEADER_BYTES || !header.copyOfRange(0, 8).contentEquals(HERMES_MAGIC)) {
        return null
      }
      val version = ByteBuffer.wrap(header, 8, 4).order(ByteOrder.LITTLE_ENDIAN).int
      return if (version > 0) version else null
    }

    fun sha256Hex(file: File): String {
      val md = MessageDigest.getInstance("SHA-256")
      FileInputStream(file).use { input ->
        val buf = ByteArray(64 * 1024)
        while (true) {
          val n = input.read(buf)
          if (n < 0) break
          md.update(buf, 0, n)
        }
      }
      return md.digest().joinToString("") { "%02x".format(it) }
    }

    /** SHA256withECDSA（DER 编码签名）。Node 侧：crypto.sign('sha256', data, { key, dsaEncoding: 'der' }) */
    fun verifySignature(file: File, signatureDer: ByteArray, publicKey: PublicKey): Boolean {
      return try {
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initVerify(publicKey)
        FileInputStream(file).use { input ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            sig.update(buf, 0, n)
          }
        }
        sig.verify(signatureDer)
      } catch (e: Exception) {
        false
      }
    }
  }

  val bundleFile: File = File(dir, BUNDLE_FILE_NAME)
  private val publicKey: PublicKey = decodePublicKey(publicKeyHex)

  // getJSBundleFile() 理论上每进程只调一次；万一宿主重建 ReactInstanceManager
  // 再调一次，不能把尝试次数多记一遍
  private var launchSelected: File? = null
  private var launchSelectedAlready = false
  private var loadedHash: String? = null

  init {
    // 上次安装中途被杀留下的半成品
    dir.listFiles()
      ?.filter { it.name.endsWith(STAGING_SUFFIX) || it.name.startsWith("download-") }
      ?.forEach { it.delete() }
  }

  @Synchronized
  fun state(): HotUpdateState =
    HotUpdateState(
      runtimeVersion = runtimeVersion,
      activeHash = store.getString(KEY_ACTIVE_HASH),
      activeVersion = store.getString(KEY_ACTIVE_VERSION),
      pendingHash = store.getString(KEY_PENDING_HASH),
      pendingVersion = store.getString(KEY_PENDING_VERSION),
      loadedHash = loadedHash,
    )

  /**
   * 由 MainApplication.getJSBundleFile() 调用。返回要加载的包文件；null = 用 APK 内置包。
   */
  @Synchronized
  fun selectBundleForLaunch(): File? {
    if (launchSelectedAlready) return launchSelected
    launchSelectedAlready = true

    val storedRuntime = store.getString(KEY_RUNTIME)
    if (storedRuntime != runtimeVersion) {
      if (storedRuntime == null && !bundleFile.isFile) {
        // 首次运行：没有任何热更新状态，只是把本 APK 的指纹记下来
        reset("first run", "DEBUG")
      } else {
        // APK 升级后原生变了：旧包一律作废
        reset("native runtime changed (stored=$storedRuntime, now=$runtimeVersion)", "WARN")
      }
      return null
    }

    val pendingHash = store.getString(KEY_PENDING_HASH)
    if (pendingHash != null) {
      val attempts = store.getString(KEY_ATTEMPTS)?.toIntOrNull() ?: 0
      if (attempts >= MAX_LAUNCH_ATTEMPTS) {
        reset("pending bundle never reached markReady after $attempts launches", "WARN")
        return null
      }
      store.putString(KEY_ATTEMPTS, (attempts + 1).toString())
      store.commit()
      if (!bundleFile.isFile || sha256Hex(bundleFile) != pendingHash) {
        reset("pending bundle missing or corrupted on disk", "WARN")
        return null
      }
      log(
        "INFO",
        "launching with PENDING ota bundle ${pendingHash.take(12)} " +
          "(attempt ${attempts + 1}/$MAX_LAUNCH_ATTEMPTS)"
      )
      launchSelected = bundleFile
      loadedHash = pendingHash
      return bundleFile
    }

    val activeHash = store.getString(KEY_ACTIVE_HASH)
    if (activeHash != null) {
      if (!bundleFile.isFile || sha256Hex(bundleFile) != activeHash) {
        reset("active bundle missing or corrupted on disk", "WARN")
        return null
      }
      log("INFO", "launching with ota bundle ${activeHash.take(12)}")
      launchSelected = bundleFile
      loadedHash = activeHash
      return bundleFile
    }

    log("INFO", "launching with builtin bundle")
    launchSelected = null
    return null
  }

  /**
   * 校验并安装下载好的包。调用方负责清理 tmp。
   * 顺序是先换文件再记状态：若在两者之间被杀，状态里还是旧 hash 而文件已是新内容，
   * 下次启动的 hash 校验会识别出来并回退到内置包——不会加载到半个包。
   */
  @Synchronized
  fun install(
    tmp: File,
    expectedHashHex: String,
    signatureDer: ByteArray,
    version: String,
  ): HotUpdateState {
    val expected =
      normalizeHashHex(expectedHashHex)
        ?: throw HotUpdateException(HotUpdateException.CODE_HASH_MISMATCH, "sha256 格式非法")
    val actual = sha256Hex(tmp)
    if (actual != expected) {
      throw HotUpdateException(HotUpdateException.CODE_HASH_MISMATCH, "sha256 不匹配")
    }
    if (requireHermes) {
      // 顺序在验签之前：签名再合法，不是本版本运行时能加载的字节码也不能装
      val bytecodeVersion =
        FileInputStream(tmp).use { hermesBytecodeVersion(it) }
          ?: throw HotUpdateException(HotUpdateException.CODE_INVALID_BUNDLE, "不是 Hermes 字节码")
      if (hermesVersion != null && bytecodeVersion != hermesVersion) {
        throw HotUpdateException(
          HotUpdateException.CODE_INVALID_BUNDLE,
          "Hermes 字节码版本 $bytecodeVersion 与本 APK 内置包（$hermesVersion）不一致",
        )
      }
    }
    if (!verifySignature(tmp, signatureDer, publicKey)) {
      throw HotUpdateException(HotUpdateException.CODE_SIGNATURE_INVALID, "签名校验失败")
    }
    if (!dir.isDirectory && !dir.mkdirs()) {
      throw HotUpdateException(HotUpdateException.CODE_IO_ERROR, "无法创建目录 ${dir.absolutePath}")
    }

    // tmp 可能落在别的挂载点（rename 跨设备会失败），先在同目录落一份再原子替换
    val staging = File(dir, "$BUNDLE_FILE_NAME$STAGING_SUFFIX")
    FileInputStream(tmp).use { input ->
      FileOutputStream(staging).use { output -> input.copyTo(output) }
    }
    if (!staging.renameTo(bundleFile)) {
      staging.delete()
      throw HotUpdateException(HotUpdateException.CODE_IO_ERROR, "替换包文件失败")
    }

    store.putString(KEY_RUNTIME, runtimeVersion)
    store.putString(KEY_PENDING_HASH, actual.lowercase())
    store.putString(KEY_PENDING_VERSION, version)
    store.remove(KEY_ATTEMPTS)
    store.commit()
    log("INFO", "installed ota bundle ${actual.take(12)} v$version (pending first launch)")
    return state()
  }

  /** JS 根组件挂载后调用：新包能跑起来了，把 pending 转正 */
  @Synchronized
  fun markReady(): HotUpdateState {
    val pendingHash = store.getString(KEY_PENDING_HASH)
    if (pendingHash != null) {
      store.putString(KEY_ACTIVE_HASH, pendingHash)
      store.putString(KEY_ACTIVE_VERSION, store.getString(KEY_PENDING_VERSION) ?: "")
      store.remove(KEY_PENDING_HASH)
      store.remove(KEY_PENDING_VERSION)
      store.remove(KEY_ATTEMPTS)
      store.commit()
      log("INFO", "ota bundle ${pendingHash.take(12)} committed (JS booted)")
    }
    return state()
  }

  /**
   * 回到内置包：清空状态并删掉热更新目录下的所有文件。
   * 仍记下本 APK 的原生指纹——不变量是「启动选择做完后，存储里的指纹就是当前 APK 的」，
   * 这样首次运行 / 升级 / 回滚之后的每一次冷启动都不必再走一遍这里的分支。
   */
  @Synchronized
  fun reset(reason: String, level: String = "WARN"): HotUpdateState {
    log(level, "hot update reset: $reason")
    ALL_KEYS.forEach { store.remove(it) }
    store.putString(KEY_RUNTIME, runtimeVersion)
    store.commit()
    dir.listFiles()?.forEach { it.delete() }
    return state()
  }
}
