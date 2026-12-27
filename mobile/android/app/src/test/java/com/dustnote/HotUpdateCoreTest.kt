package com.dustnote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/**
 * HotUpdateCore 的 JVM 单测：验签（含与 Node 签名端的互操作）、安装、启动选择、
 * 启动失败自动回滚。不起模拟器就能把状态机与安全校验测完。
 *
 * 约定：每个 `core(...)` 调用 = 一次新的进程启动（共享同一个状态存储与包目录）。
 */
class HotUpdateCoreTest {
  @get:Rule
  val tmp = TemporaryFolder()

  /** 内存版状态存储（生产环境是 SharedPreferences） */
  class MemoryStore : HotUpdateStore {
    val map = LinkedHashMap<String, String>()
    var commits = 0

    override fun getString(key: String): String? = map[key]

    override fun putString(key: String, value: String) {
      map[key] = value
    }

    override fun remove(key: String) {
      map.remove(key)
    }

    override fun commit() {
      commits++
    }
  }

  companion object {
    const val RUNTIME = "aaaa1111aaaa1111"

    /**
     * Node 侧 crypto.sign('sha256', msg, { key, dsaEncoding: 'der' }) 的产物（一次性密钥）。
     * 生产环境的包就是 Node 签的，Kotlin 必须验得过——这条用例锁的是两端算法/编码一致。
     */
    const val NODE_PUBLIC_KEY_HEX =
      "3059301306072a8648ce3d020106082a8648ce3d0301070342000422fbf60bbaa7d6e35685c4fb319b2ce65ae25e567" +
        "ed53536fbe7ab7f871ccd842cf02db7a7e6c23662b057a0720f627f469e55f137bc5a1a8718d9f295ce6651"
    const val NODE_MSG_HEX =
      "647573746e6f746520686f742075706461746520696e7465726f7020766563746f720a"
    const val NODE_SIG_B64 =
      "MEQCIFZxHQ2DBwoavFTYQYGgEWkbl+KPaXC+BOFoObWFZQyrAiABU2Q4R4/zM26o6RRbsfhVkXS312lVzun9LPwSNX5ACQ=="
  }

  /** 一组测试装置：包目录、下载目录、状态存储、签名密钥；彼此隔离 */
  private inner class Fixture {
    /** 包目录（files/hot-update） */
    val dir: File = tmp.newFolder()
    /** 「下载目录」：与包目录分开——核心初始化时会清掉包目录里的残留临时文件 */
    val downloads: File = tmp.newFolder()
    val store = MemoryStore()
    val keyPair: KeyPair = newKeyPair()
    val pubHex: String = keyPair.public.encoded.joinToString("") { "%02x".format(it) }
    val bundleFile: File get() = File(dir, HotUpdateCore.BUNDLE_FILE_NAME)

    fun newProcess(
      runtime: String = RUNTIME,
      requireHermes: Boolean = false,
      hermesVersion: Int? = null,
    ): HotUpdateCore = HotUpdateCore(dir, store, runtime, pubHex, requireHermes, hermesVersion)

    /** 造一个已下载好的包文件（用 fixture 的密钥签名） */
    fun stage(data: ByteArray): Pair<File, ByteArray> {
      val file = File(downloads, "download-${System.nanoTime()}.tmp").apply { writeBytes(data) }
      return file to sign(data, keyPair)
    }

    /** 安装一个合法的包并返回其 hash */
    fun installGood(data: ByteArray = bytes(2048)): String {
      val (file, sig) = stage(data)
      val hash = HotUpdateCore.sha256Hex(file)
      newProcess().install(file, hash, sig, "2.5.55")
      return hash
    }
  }

  private fun fixture(): Fixture = Fixture()

  private fun hex(s: String): ByteArray =
    ByteArray(s.length / 2) { i ->
      ((Character.digit(s[i * 2], 16) shl 4) or Character.digit(s[i * 2 + 1], 16)).toByte()
    }

  private fun b64(s: String): ByteArray = Base64.getDecoder().decode(s)

  private fun bytes(n: Int, seed: Int = 1): ByteArray = ByteArray(n) { ((it * 31 + seed) and 0xff).toByte() }

  private fun newKeyPair(): KeyPair =
    KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

  private fun sign(data: ByteArray, keyPair: KeyPair): ByteArray {
    val sig = Signature.getInstance("SHA256withECDSA")
    sig.initSign(keyPair.private)
    sig.update(data)
    return sig.sign()
  }

  @Test
  fun `Node 签的包能被 Kotlin 验过，改一个字节就验不过`() {
    val dir = tmp.newFolder()
    val f = File(dir, "msg.bin").apply { writeBytes(hex(NODE_MSG_HEX)) }
    val pub = HotUpdateCore.decodePublicKey(NODE_PUBLIC_KEY_HEX)
    assertTrue(HotUpdateCore.verifySignature(f, b64(NODE_SIG_B64), pub))
    f.writeBytes(hex(NODE_MSG_HEX).copyOf().also { it[3] = (it[3] + 1).toByte() })
    assertFalse(HotUpdateCore.verifySignature(f, b64(NODE_SIG_B64), pub))
  }

  @Test
  fun `公钥十六进制畸形时明确报错`() {
    assertThrows(IllegalArgumentException::class.java) { HotUpdateCore.decodePublicKey("abc") }
    assertThrows(IllegalArgumentException::class.java) { HotUpdateCore.decodePublicKey("zz".repeat(64)) }
    assertThrows(IllegalArgumentException::class.java) { HotUpdateCore.decodePublicKey("") }
  }

  @Test
  fun `sha256Hex 与已知向量一致`() {
    val dir = tmp.newFolder()
    val f = File(dir, "abc.bin").apply { writeBytes("abc".toByteArray()) }
    assertEquals(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      HotUpdateCore.sha256Hex(f)
    )
  }

  @Test
  fun `首次运行没有任何状态 → 内置包，只记下本 APK 的指纹`() {
    val fx = fixture()
    assertNull(fx.newProcess().selectBundleForLaunch())
    assertEquals(mapOf("runtime_version" to RUNTIME), fx.store.map)
    assertEquals(HotUpdateState.SOURCE_BUILTIN, fx.newProcess().state().source)
    // 下一次启动不再走初始化分支，也不再有写入
    val commits = fx.store.commits
    assertNull(fx.newProcess().selectBundleForLaunch())
    assertEquals(commits, fx.store.commits)
  }

  @Test
  fun `安装后处于 pending，首次启动加载它，markReady 后转正`() {
    val fx = fixture()
    val hash = fx.installGood()

    // 安装后的状态：pending、未转正
    val afterInstall = fx.newProcess().state()
    assertEquals(hash, afterInstall.pendingHash)
    assertEquals("2.5.55", afterInstall.pendingVersion)
    assertNull(afterInstall.activeHash)
    assertTrue(fx.bundleFile.isFile)
    assertTrue(fx.store.commits >= 1)

    // 进程 1：首次启动加载 pending 包，尝试次数 1
    val p1 = fx.newProcess()
    assertEquals(fx.bundleFile.absolutePath, p1.selectBundleForLaunch()?.absolutePath)
    assertEquals("1", fx.store.map["launch_attempts"])
    // 加载的是「待转正」包：source 必须是 ota（JS 的回退判断靠它），不能只看 activeHash
    assertEquals(HotUpdateState.SOURCE_OTA, p1.state().source)
    assertEquals(hash, p1.state().loadedHash)
    // 同一进程里再问一次：不重复计数
    p1.selectBundleForLaunch()
    assertEquals("1", fx.store.map["launch_attempts"])

    // 进程 2（上一次没来得及 markReady 就被杀）：仍然加载 pending 包，尝试次数 2
    val p2 = fx.newProcess()
    assertNotNull(p2.selectBundleForLaunch())
    assertEquals("2", fx.store.map["launch_attempts"])

    // JS 挂载后 markReady：转正
    val committed = p2.markReady()
    assertEquals(hash, committed.activeHash)
    assertNull(committed.pendingHash)
    assertNull(fx.store.map["launch_attempts"])
    assertEquals(HotUpdateState.SOURCE_OTA, committed.source)

    // 之后每次启动直接加载 active，不再计尝试次数
    val p3 = fx.newProcess()
    assertNotNull(p3.selectBundleForLaunch())
    assertNull(fx.store.map["launch_attempts"])
    assertEquals(hash, p3.state().loadedHash)
  }

  @Test
  fun `安装后连续启动都没让 JS 跑起来，达到上限就回退到内置包`() {
    val fx = fixture()
    fx.installGood()

    repeat(HotUpdateCore.MAX_LAUNCH_ATTEMPTS) { attempt ->
      val picked = fx.newProcess().selectBundleForLaunch()
      assertNotNull("第 ${attempt + 1} 次启动应仍尝试 pending 包", picked)
    }
    // 超过上限的那一次：判定坏包，回到内置包并清空一切（只留本 APK 的指纹记录）
    assertNull(fx.newProcess().selectBundleForLaunch())
    assertEquals(mapOf("runtime_version" to RUNTIME), fx.store.map)
    assertFalse("包文件应被删除", fx.bundleFile.exists())
    // 内置包启动后 markReady 是 no-op
    assertEquals(HotUpdateState.SOURCE_BUILTIN, fx.newProcess().markReady().source)
  }

  @Test
  fun `hash 不匹配的包被拒绝安装，不留下任何状态`() {
    val fx = fixture()
    val (file, sig) = fx.stage(bytes(1024))
    val e = assertThrows(HotUpdateException::class.java) {
      fx.newProcess().install(file, "0".repeat(64), sig, "2.5.55")
    }
    assertEquals(HotUpdateException.CODE_HASH_MISMATCH, e.code)
    assertTrue(fx.store.map.isEmpty())
    assertFalse(fx.bundleFile.exists())
  }

  @Test
  fun `签名不是内置公钥对应的私钥签的，包被拒绝`() {
    val fx = fixture()
    val data = bytes(1024)
    val (file, _) = fx.stage(data)
    val forged = sign(data, newKeyPair())
    val e = assertThrows(HotUpdateException::class.java) {
      fx.newProcess().install(file, HotUpdateCore.sha256Hex(file), forged, "2.5.55")
    }
    assertEquals(HotUpdateException.CODE_SIGNATURE_INVALID, e.code)
    assertTrue(fx.store.map.isEmpty())
    assertFalse(fx.bundleFile.exists())
  }

  @Test
  fun `APK 升级后原生指纹变化，旧包全部作废`() {
    val fx = fixture()
    fx.installGood()
    fx.newProcess().markReady()
    assertTrue(fx.bundleFile.exists())

    assertNull(fx.newProcess(runtime = "bbbb2222bbbb2222").selectBundleForLaunch())
    assertEquals(mapOf("runtime_version" to "bbbb2222bbbb2222"), fx.store.map)
    assertFalse(fx.bundleFile.exists())
  }

  @Test
  fun `磁盘上的包被改坏，启动时回退到内置包`() {
    val fx = fixture()
    fx.installGood()
    fx.newProcess().markReady()

    fx.bundleFile.appendBytes(byteArrayOf(1, 2, 3))
    assertNull(fx.newProcess().selectBundleForLaunch())
    assertEquals(mapOf("runtime_version" to RUNTIME), fx.store.map)
    assertFalse(fx.bundleFile.exists())
  }

  @Test
  fun `安装中途被杀（状态还是旧 hash、文件已是新内容）→ 下次启动识别并回退`() {
    val fx = fixture()
    fx.installGood()
    fx.newProcess().markReady()

    // 模拟：文件被换成别的内容，但状态里的 active_hash 仍是旧的
    fx.bundleFile.writeBytes(bytes(2048, seed = 9))
    assertNull(fx.newProcess().selectBundleForLaunch())
    assertEquals(mapOf("runtime_version" to RUNTIME), fx.store.map)
  }

  @Test
  fun `接受带 sha256 前缀与大写的 hash`() {
    val fx = fixture()
    val (file, sig) = fx.stage(bytes(256))
    val hash = HotUpdateCore.sha256Hex(file)
    val state = fx.newProcess().install(file, "SHA256:${hash.uppercase()}", sig, "2.5.55")
    assertEquals(hash, state.pendingHash)
  }

  @Test
  fun `hash 格式非法直接拒绝`() {
    val hex = "ab".repeat(32)
    assertEquals(hex, HotUpdateCore.normalizeHashHex("sha256:${hex.uppercase()}"))
    assertEquals(hex, HotUpdateCore.normalizeHashHex(" $hex "))
    assertNull(HotUpdateCore.normalizeHashHex("sha256:1234"))
    assertNull(HotUpdateCore.normalizeHashHex("md5:$hex"))
    assertNull(HotUpdateCore.normalizeHashHex(""))

    val fx = fixture()
    val (file, sig) = fx.stage(bytes(256))
    val e = assertThrows(HotUpdateException::class.java) {
      fx.newProcess().install(file, "abc", sig, "2.5.55")
    }
    assertEquals(HotUpdateException.CODE_HASH_MISMATCH, e.code)
    assertTrue(fx.store.map.isEmpty())
    assertFalse(fx.bundleFile.exists())
  }

  @Test
  fun `Hermes 字节码头校验：不是字节码、或版本与内置包不一致 → 安装时拒绝`() {
    assertEquals(96, HotUpdateCore.hermesBytecodeVersion(hermesHeader(96)))
    assertEquals(84, HotUpdateCore.hermesBytecodeVersion(hermesHeader(84)))
    assertNull(HotUpdateCore.hermesBytecodeVersion(hermesHeader(96).copyOf(11)))
    assertNull(HotUpdateCore.hermesBytecodeVersion(ByteArray(4096) { 0x41 }))
    assertNull(HotUpdateCore.hermesBytecodeVersion(hermesHeader(96).also { it[0] = 0 }))

    // 每个子场景各用一个装置：同一目录里装第二次要覆盖旧包文件，Windows 上 renameTo 不覆盖已存在的目标
    fun stageHermes(fx: Fixture, version: Int, size: Int = 2048): Triple<File, String, ByteArray> {
      val data = bytes(size).also { hermesHeader(version).copyInto(it) }
      val (file, sig) = fx.stage(data)
      return Triple(file, HotUpdateCore.sha256Hex(file), sig)
    }

    // APK 不用 Hermes → 完全不检查
    run {
      val fx = fixture()
      val (plain, plainSig) = fx.stage(bytes(2048))
      assertEquals(
        "2.5.55",
        fx.newProcess().install(plain, HotUpdateCore.sha256Hex(plain), plainSig, "2.5.55").pendingVersion
      )
    }

    // 用 Hermes、读不到内置包版本：只要求是字节码
    run {
      val fx = fixture()
      val strict = fx.newProcess(requireHermes = true, hermesVersion = null)
      val (good, goodHash, goodSig) = stageHermes(fx, 96)
      assertEquals(goodHash, strict.install(good, goodHash, goodSig, "2.5.55").pendingHash)
    }
    run {
      val fx = fixture()
      val strict = fx.newProcess(requireHermes = true, hermesVersion = null)
      val (junk, junkSig) = fx.stage(ByteArray(4096) { 0x41 })
      val e =
        assertThrows(HotUpdateException::class.java) {
          strict.install(junk, HotUpdateCore.sha256Hex(junk), junkSig, "2.5.55")
        }
      assertEquals(HotUpdateException.CODE_INVALID_BUNDLE, e.code)
      assertTrue("被拒绝的包不能留下任何状态", fx.store.map.isEmpty())
      assertFalse(fx.bundleFile.exists())
    }

    // 内置包是版本 96：别的版本编译出来的包不装，同版本的正常装
    run {
      val fx = fixture()
      val pinned = fx.newProcess(requireHermes = true, hermesVersion = 96)
      val (old, oldHash, oldSig) = stageHermes(fx, 84)
      assertEquals(
        HotUpdateException.CODE_INVALID_BUNDLE,
        assertThrows(HotUpdateException::class.java) { pinned.install(old, oldHash, oldSig, "2.5.55") }.code
      )
      val (ok, okHash, okSig) = stageHermes(fx, 96)
      assertEquals(okHash, pinned.install(ok, okHash, okSig, "2.5.56").pendingHash)
    }
  }

  private fun hermesMagic(): ByteArray =
    byteArrayOf(0xc6.toByte(), 0x1f, 0xbc.toByte(), 0x03, 0xc1.toByte(), 0x03, 0x19, 0x1f)

  /** 8 字节 magic + 4 字节小端版本号 */
  private fun hermesHeader(version: Int): ByteArray =
    hermesMagic() +
      byteArrayOf(version.toByte(), (version shr 8).toByte(), (version shr 16).toByte(), (version shr 24).toByte())
}
