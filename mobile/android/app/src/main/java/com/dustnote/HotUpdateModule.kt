package com.dustnote

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.system.exitProcess

/** 热更新状态落在 SharedPreferences；commit 是同步的，见 HotUpdateStore.commit */
class PrefsStore(private val prefs: SharedPreferences) : HotUpdateStore {
  private val editor = prefs.edit()

  override fun getString(key: String): String? = prefs.getString(key, null)

  override fun putString(key: String, value: String) {
    editor.putString(key, value)
  }

  override fun remove(key: String) {
    editor.remove(key)
  }

  override fun commit() {
    if (!editor.commit()) Log.w(HotUpdateLauncher.TAG, "prefs commit failed")
  }
}

/**
 * 热更新的 Android 落点：装配 [HotUpdateCore]、下载、重启。
 * JS 侧只做编排（查清单 → 调 applyUpdate → 提示重启），下载与校验全在这里——
 * 包字节不过 JS 桥。
 */
object HotUpdateLauncher {
  const val TAG = "DustNoteHotUpdate"
  private const val PREFS_NAME = "dustnote_hot_update"

  /** 包体积上限：JS 包只有几 MB，这里防的是恶意大文件写满磁盘 */
  const val MAX_BUNDLE_BYTES = 64L * 1024 * 1024
  private const val CONNECT_TIMEOUT_MS = 15_000
  private const val READ_TIMEOUT_MS = 30_000

  @Volatile
  private var cached: HotUpdateCore? = null

  /** 所有磁盘/网络操作串行化；daemon 线程，不拖住进程退出 */
  internal val executor =
    Executors.newSingleThreadExecutor { r ->
      Thread(r, "dustnote-hot-update").apply { isDaemon = true }
    }
  private val mainHandler = Handler(Looper.getMainLooper())

  fun core(context: Context): HotUpdateCore =
    cached
      ?: synchronized(this) {
        cached
          ?: create(context.applicationContext).also { cached = it }
      }

  private fun create(app: Context): HotUpdateCore =
    HotUpdateCore(
      dir = File(app.filesDir, "hot-update"),
      store = PrefsStore(app.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)),
      runtimeVersion = BuildConfig.OTA_RUNTIME_VERSION,
      publicKeyHex = BuildConfig.OTA_PUBLIC_KEY_HEX,
      requireHermes = BuildConfig.IS_HERMES_ENABLED,
      hermesVersion = if (BuildConfig.IS_HERMES_ENABLED) builtinBytecodeVersion(app) else null,
      log = { level, msg -> Log.println(priorityOf(level), TAG, msg) },
    )

  /**
   * APK 内置包（assets/index.android.bundle）的 Hermes 字节码版本，用来比对下载来的包。
   * 读不到或不是字节码时返回 null——只跳过版本比对，magic 校验照做。
   */
  private fun builtinBytecodeVersion(app: Context): Int? =
    try {
      app.assets.open(HotUpdateCore.BUNDLE_FILE_NAME).use { HotUpdateCore.hermesBytecodeVersion(it) }
    } catch (e: Exception) {
      Log.w(TAG, "builtin bundle header unreadable: ${e.message}")
      null
    }

  private fun priorityOf(level: String): Int =
    when (level) {
      "INFO" -> Log.INFO
      "WARN" -> Log.WARN
      "ERROR" -> Log.ERROR
      else -> Log.DEBUG
    }

  /** 由 MainApplication.getJSBundleFile() 调用：null = 用 APK 内置包 */
  fun selectBundle(context: Context): String? =
    core(context).selectBundleForLaunch()?.absolutePath

  /**
   * 只接受 http/https。自托管服务器不少是局域网裸 HTTP，不放行等于对它们关闭热更新；
   * 明文传输的风险由签名兜住——中间人改一个字节，签名就对不上。
   */
  internal fun parseUrl(raw: String): URL {
    val url =
      try {
        URL(raw.trim())
      } catch (e: Exception) {
        throw HotUpdateException(HotUpdateException.CODE_INVALID_URL, "URL 无法解析")
      }
    if (url.protocol != "https" && url.protocol != "http") {
      throw HotUpdateException(HotUpdateException.CODE_INVALID_URL, "只允许 http/https")
    }
    return url
  }

  private fun open(url: URL, accept: String): HttpURLConnection {
    val conn =
      (url.openConnection() as HttpURLConnection).apply {
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = READ_TIMEOUT_MS
        instanceFollowRedirects = true
        setRequestProperty("Accept", accept)
      }
    try {
      val code = conn.responseCode
      if (code !in 200..299) {
        throw HotUpdateException(HotUpdateException.CODE_DOWNLOAD_FAILED, "HTTP $code")
      }
      // contentLengthLong 要 API 24（minSdk 23），改读 header
      val declared = conn.getHeaderFieldInt("Content-Length", -1)
      if (declared > MAX_BUNDLE_BYTES) {
        throw HotUpdateException(HotUpdateException.CODE_SIZE_EXCEEDED, "包体积 $declared 超过上限")
      }
      return conn
    } catch (e: HotUpdateException) {
      conn.disconnect()
      throw e
    } catch (e: Exception) {
      conn.disconnect()
      throw HotUpdateException(HotUpdateException.CODE_DOWNLOAD_FAILED, e.message ?: "网络错误")
    }
  }

  /** 把响应体推给 sink，边推边计体积；超过 maxBytes 立即中断 */
  private fun pump(url: URL, accept: String, maxBytes: Long, sink: (ByteArray, Int) -> Unit) {
    val conn = open(url, accept)
    try {
      conn.inputStream.use { input: InputStream ->
        val buf = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
          val n = input.read(buf)
          if (n < 0) break
          total += n
          if (total > maxBytes) {
            throw HotUpdateException(HotUpdateException.CODE_SIZE_EXCEEDED, "响应体超过 ${maxBytes} 字节")
          }
          sink(buf, n)
        }
      }
    } finally {
      conn.disconnect()
    }
  }

  /** 下载 → 校验 → 安装。文件只落在 app 私有目录，调用方（executor）保证串行 */
  internal fun fetchAndInstall(
    core: HotUpdateCore,
    url: URL,
    hashHex: String,
    signatureBase64: String,
    version: String,
  ): HotUpdateState {
    if (!core.dir.isDirectory && !core.dir.mkdirs()) {
      throw HotUpdateException(HotUpdateException.CODE_IO_ERROR, "无法创建目录 ${core.dir.absolutePath}")
    }
    val tmp = File(core.dir, "download-${System.nanoTime()}.tmp")
    try {
      FileOutputStream(tmp).use { output ->
        pump(url, "application/octet-stream", MAX_BUNDLE_BYTES) { buf, n ->
          output.write(buf, 0, n)
        }
      }
      val signature =
        try {
          Base64.decode(signatureBase64, Base64.DEFAULT)
        } catch (e: Exception) {
          throw HotUpdateException(HotUpdateException.CODE_SIGNATURE_INVALID, "签名不是合法 base64")
        }
      return core.install(tmp, hashHex, signature, version)
    } finally {
      tmp.delete()
    }
  }

  /**
   * 重启进程让新包生效（新包只在启动时加载）。整进程重启比重建 ReactContext 干净：
   * 不给原生单例留半拆状态的机会。
   */
  fun restartApp(context: Context, activity: Activity?) {
    val app = context.applicationContext
    val component =
      activity?.intent?.component
        ?: app.packageManager.getLaunchIntentForPackage(app.packageName)?.component
    if (component == null) {
      Log.w(TAG, "restart skipped: launch component unavailable")
      return
    }
    app.startActivity(Intent.makeRestartActivityTask(component))
    Log.i(TAG, "restarting app (ota state changed)")
    exitProcess(0)
  }

  fun postToMain(task: () -> Unit) {
    mainHandler.post(task)
  }

  /**
   * 仅 debug 包的端到端验证入口：MainActivity 在 onCreate 里把启动参数
   *   adb shell am start -n com.dustnote/.MainActivity --es ota_debug_manifest <update-manifest.json 的 URL>
   * 写到这里，再由 [HotUpdateModule.getConstants] 暴露给 JS。JS 侧走与正式路径
   * 完全相同的「解析清单 → 决策 → 原生下载/验签/安装 → 提示」，只为省掉联机模式的真实账号。
   * release 包里 MainActivity 不会赋值，这里恒为 null。
   */
  @Volatile
  var debugOtaManifestUrl: String? = null
}

/** 暴露给 JS 的原生模块（NativeModules.DustNoteHotUpdate） */
class HotUpdateModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "DustNoteHotUpdate"

  override fun getConstants(): MutableMap<String, Any>? =
    mutableMapOf<String, Any>(
      "runtimeVersion" to BuildConfig.OTA_RUNTIME_VERSION,
      "maxBundleBytes" to HotUpdateLauncher.MAX_BUNDLE_BYTES,
    ).apply {
      // 仅 debug 包（见 HotUpdateLauncher.debugOtaManifestUrl）；release 恒不暴露
      if (BuildConfig.DEBUG) {
        HotUpdateLauncher.debugOtaManifestUrl?.let { put("debugOtaManifestUrl", it) }
      }
    }

  private fun stateMap(state: HotUpdateState): WritableMap =
    Arguments.createMap().apply {
      putString("runtimeVersion", state.runtimeVersion)
      putString("source", state.source)
      putString("activeHash", state.activeHash)
      putString("activeVersion", state.activeVersion)
      putString("pendingHash", state.pendingHash)
      putString("pendingVersion", state.pendingVersion)
      putString("loadedHash", state.loadedHash)
    }

  private fun core(): HotUpdateCore = HotUpdateLauncher.core(ctx.applicationContext)

  @ReactMethod
  fun getStatus(promise: Promise) {
    HotUpdateLauncher.executor.execute { promise.resolve(stateMap(core().state())) }
  }

  /**
   * 下载并安装清单里的 bundle。成功后包处于 pending，需要重启进程才会加载。
   * 失败以固定错误码 reject：invalid_input / invalid_url / download_failed /
   * size_exceeded / hash_mismatch / invalid_bundle（不是本版本运行时能加载的 Hermes
   * 字节码）/ signature_invalid / io_error。
   */
  @ReactMethod
  fun applyUpdate(
    url: String,
    hash: String,
    signature: String,
    version: String,
    promise: Promise,
  ) {
    HotUpdateLauncher.executor.execute {
      try {
        val hashHex =
          HotUpdateCore.normalizeHashHex(hash)
            ?: throw HotUpdateException("invalid_input", "hash 必须是 sha256:<64 位十六进制>")
        val cleanVersion = version.trim()
        if (cleanVersion.isEmpty() || cleanVersion.length > 64) {
          throw HotUpdateException("invalid_input", "version 非法")
        }
        val parsed = HotUpdateLauncher.parseUrl(url)
        val state =
          HotUpdateLauncher.fetchAndInstall(core(), parsed, hashHex, signature, cleanVersion)
        promise.resolve(stateMap(state))
      } catch (e: HotUpdateException) {
        // 正式路径里 JS 只把失败记进诊断队列，排障靠的是这行日志
        Log.w(HotUpdateLauncher.TAG, "ota install failed: ${e.code}: ${e.message}")
        promise.reject(e.code, e.message)
      } catch (e: Exception) {
        Log.e(HotUpdateLauncher.TAG, "ota install failed", e)
        promise.reject(HotUpdateException.CODE_IO_ERROR, e.message)
      }
    }
  }

  /** JS 根组件挂载后调用一次：证明当前加载的包能跑起来，pending 转正 */
  @ReactMethod
  fun markReady() {
    HotUpdateLauncher.executor.execute { core().markReady() }
  }

  /** 回退到 APK 内置包（删除热更新包与状态）；随后需 restart() */
  @ReactMethod
  fun revertToBuiltin(promise: Promise) {
    HotUpdateLauncher.executor.execute {
      promise.resolve(stateMap(core().reset("revert requested by app", "INFO")))
    }
  }

  @ReactMethod
  fun restart() {
    HotUpdateLauncher.postToMain { HotUpdateLauncher.restartApp(ctx, currentActivity) }
  }
}
