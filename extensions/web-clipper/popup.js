/* global chrome */
/**
 * DustNote Web Clipper - Popup Script
 *
 * 从当前页面提取内容，用主密码派生的密钥做端到端加密，再 POST 到 DustNote。
 * 加密实现见 crypto.js（与 @dustnote/shared 逐字节等价，契约测试在
 * client-core/src/clipper-parity.test.ts）。
 *
 * 密钥链路：主密码 → PBKDF2(salt) → HKDF 分叉出 KEK / authKey
 *   → authKey 换 access token + wrappedMasterKey → KEK 解封出 masterKey
 *   → masterKey + noteId||userId 作 AAD 的 AES-GCM 加密正文 → 服务端只存密文。
 *
 * 主密码与 masterKey 只在内存里存活：不写 chrome.storage，弹窗关闭即消失。
 */

import {
  deriveSecrets,
  encryptNote,
  fromBase64,
  noteAad,
  randomUuid,
  toBase64,
  unwrapKey,
  zeroize,
} from './crypto.js';

/** 客户端版本：服务端 version-check 会拿它比 minClientVersion，随发版 bump */
const CLIENT_VERSION = '2.5.56';
const CLIENT_PLATFORM = 'web';
const CLIENT_CHANNEL = 'stable';
const DEVICE_NAME = 'DustNote Web Clipper';

const $ = (id) => document.getElementById(id);

/** 持久化配置：只有服务器地址与设备 ID，绝不落主密码 / masterKey */
const config = { serverUrl: '', deviceId: '' };
/** 内存态会话：masterKey / accessToken / refreshToken 随弹窗关闭消失 */
let session = null;

function showStatus(msg, type) {
  const el = $('status');
  el.textContent = msg;
  el.className = `status ${type}`;
}

function setUnlockBusy(busy) {
  const btn = $('unlock-btn');
  btn.disabled = busy;
  btn.textContent = busy ? 'Unlocking...' : 'Unlock';
}

function setClipBusy(busy) {
  const btn = $('clip-btn');
  if (!session) {
    btn.disabled = true;
    btn.textContent = 'Save to DustNote';
    return;
  }
  btn.disabled = busy;
  btn.textContent = busy ? 'Saving...' : 'Save to DustNote';
}

function reflectUnlockState() {
  $('lock-btn').hidden = !session;
  $('master-password').value = '';
  $('master-password').disabled = !!session;
  $('server-url').disabled = !!session;
  setClipBusy(false);
  $('clip-note').textContent = session
    ? '已解锁：保存会把正文用 masterKey 加密（AAD 绑定 noteId||userId）后上传。'
    : '未解锁：保存按钮不可用，也不会发送任何请求。';
}

function clientHeaders() {
  return {
    'X-Client-Version': CLIENT_VERSION,
    'X-Client-Platform': CLIENT_PLATFORM,
    'X-Client-Channel': CLIENT_CHANNEL,
    'X-Client-Device-Id': config.deviceId,
  };
}

/** 底层请求：只做 fetch + JSON 解析，不处理 401/410 语义 */
async function rawRequest(method, path, body, extraHeaders) {
  const headers = { ...clientHeaders(), ...(extraHeaders ?? {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session?.accessToken) headers['Authorization'] = `Bearer ${session.accessToken}`;
  let res;
  try {
    res = await fetch(`${config.serverUrl}/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const err = new Error('网络连接失败，请检查服务器地址与网络');
    err.status = 0;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

/** 410 时拉取 update-manifest，补充服务端政策信息（失败不影响主错误） */
async function fetchUpdateManifest() {
  try {
    const r = await fetch(`${config.serverUrl}/api/v1/update-manifest`, {
      headers: clientHeaders(),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/** 用 refresh token 静默续签（单飞由弹窗单页天然串行） */
async function refreshSession() {
  if (!session?.refreshToken) return false;
  try {
    const r = await fetch(`${config.serverUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        ...clientHeaders(),
        'Content-Type': 'application/json',
        'X-Refresh-Token': session.refreshToken,
      },
      body: '{}',
    });
    if (!r.ok) return false;
    const data = await r.json();
    if (!data.accessToken) return false;
    session.accessToken = data.accessToken;
    if (data.refreshToken) session.refreshToken = data.refreshToken;
    return true;
  } catch {
    return false;
  }
}

/** 统一 API 调用：注入 X-Client-* 与 Bearer，401 静默续签重放一次，410 解析升级政策 */
async function api(method, path, body) {
  let { res, data } = await rawRequest(method, path, body);
  if (res.status === 401 && !path.startsWith('/auth/') && session?.refreshToken) {
    if (await refreshSession()) {
      ({ res, data } = await rawRequest(method, path, body));
    }
  }
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.error;
    if (res.status === 410) {
      // 解析 410 body（forceUpdateVersion / updateUrl），并调用 update-manifest 补齐政策
      err.forceUpdateVersion = data.forceUpdateVersion;
      err.updateUrl = data.updateUrl;
      const manifest = await fetchUpdateManifest();
      if (manifest) {
        const required = manifest.forceUpdateVersion || manifest.minClientVersion;
        if (required) err.forceUpdateVersion = err.forceUpdateVersion || required;
        if (!err.updateUrl) {
          const latest = manifest.latest?.version;
          if (latest && !err.forceUpdateVersion) err.forceUpdateVersion = latest;
        }
        if (manifest.latest?.changelogUrl && !err.updateUrl) {
          err.updateUrl = manifest.latest.changelogUrl;
        }
      }
    }
    throw err;
  }
  return data;
}

/** 把服务端/网络错误翻译成用户能看懂的中文，不裸抛 e.message */
function describeError(e) {
  if (e.status === 401) {
    if (e.code === 'invalid_credentials') return '主密码错误（服务端已记录失败次数）';
    if (e.code === 'totp_required') return '账号需要两步验证码，本扩展暂不支持';
    return '登录状态已失效，请重新解锁';
  }
  if (e.status === 423) return '账号已锁定，请稍后再试';
  if (e.status === 404) return '服务器尚未初始化，请先在客户端完成设置';
  if (e.status === 410) {
    const ver = e.forceUpdateVersion ? `（需 v${e.forceUpdateVersion} 或更高）` : '';
    const url = e.updateUrl ? `，请前往 ${e.updateUrl} 下载新版扩展/客户端` : '';
    return `服务器要求升级客户端版本${ver}${url}`;
  }
  if (e.status === 400) return '请求被服务器拒绝';
  if (e.status === 409) return '笔记 ID 冲突，请重试';
  return e.message || '未知错误';
}

async function unlock() {
  const serverUrl = $('server-url').value.trim().replace(/\/+$/, '');
  const password = $('master-password').value;
  if (!serverUrl) return showStatus('请填写服务器地址', 'err');
  if (!password) return showStatus('请填写主密码', 'err');

  // 审计 PLAT-005：强制 https，避免密钥材料走明文通道被局域网窃取。
  // localhost/127.0.0.1 例外（本地自托管开发场景）。
  let origin;
  try {
    const parsed = new URL(serverUrl);
    origin = parsed.origin;
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !isLoopback) {
      return showStatus('仅支持 https 服务器地址（本地 localhost 除外）', 'err');
    }
  } catch {
    return showStatus('服务器地址格式无效', 'err');
  }

  setUnlockBusy(true);
  try {
    // 审计 PLAT-006：不常驻 <all_urls>，按需申请用户服务器 origin 的主机权限
    const granted = await chrome.permissions
      .request({ origins: [origin + '/*'] })
      .catch(() => false);
    if (!granted) return showStatus('未获授权访问该服务器地址，无法连接', 'err');

    config.serverUrl = serverUrl;
    if (!config.deviceId) config.deviceId = randomUuid();
    await chrome.storage.local.set({ serverUrl, deviceId: config.deviceId });

    const status = await api('GET', '/auth/status');
    if (!status.initialized) throw new Error('服务器尚未初始化，请先在客户端完成设置');
    const kdf = status.kdfParams;
    if (!kdf || (kdf.algorithm ?? 'pbkdf2') !== 'pbkdf2') {
      throw new Error('账号使用 Argon2id 派生，本扩展暂不支持（请在客户端解锁）');
    }
    if (status.totpEnabled) throw new Error('账号已开启两步验证，本扩展暂不支持');

    const { kek, authKey } = await deriveSecrets(password, fromBase64(status.pwSalt), kdf);
    try {
      const res = await api('POST', '/auth/unlock', {
        authKey: toBase64(authKey),
        deviceName: DEVICE_NAME,
      });
      let masterKey;
      try {
        masterKey = await unwrapKey(kek, res.wrappedMasterKey);
      } catch {
        throw new Error('无法解封主密钥：主密码不正确，或账号密钥包装已在别处变更');
      }
      session = {
        masterKey,
        accessToken: res.accessToken,
        refreshToken: res.refreshToken ?? null,
        userId: res.userId,
      };
    } finally {
      zeroize(kek);
      zeroize(authKey);
    }

    reflectUnlockState();
    showStatus('已解锁，可以保存剪藏', 'ok');
  } catch (e) {
    showStatus(describeError(e), 'err');
  } finally {
    setUnlockBusy(false);
  }
}

function lock() {
  if (session) {
    zeroize(session.masterKey);
    session = null;
  }
  reflectUnlockState();
  showStatus('已锁定，masterKey 已从内存清除', 'ok');
}

async function saveClip() {
  if (!session) {
    showStatus('请先解锁', 'err');
    return;
  }
  const title = $('title').value.trim();
  const content = $('content').value;
  const url = $('url').value;
  if (!title && !content.trim()) {
    showStatus('没有可保存的内容', 'err');
    return;
  }

  setClipBusy(true);
  try {
    const noteId = randomUuid();
    const noteContent = `# ${title}\n\n${content}\n\n---\n*Clipped from: ${url}*`;
    const { json } = await encryptNote(
      session.masterKey,
      { title, content: noteContent, tags: [] },
      noteAad(noteId, session.userId)
    );
    await api('POST', '/notes', {
      id: noteId,
      ciphertext: json,
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      clientUpdatedAt: new Date().toISOString(),
      folderId: null,
    });
    $('content').value = '';
    showStatus('已保存到 DustNote', 'ok');
  } catch (e) {
    if (e.status === 401) {
      lock();
      showStatus('登录已过期，请重新解锁', 'err');
    } else {
      showStatus(describeError(e), 'err');
    }
  } finally {
    setClipBusy(false);
  }
}

async function loadActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    if (tab.title) $('title').value = tab.title;
    if (tab.url) $('url').value = tab.url;
    if (tab.id == null) return;
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        // 提取正文文本（简单实现：取最大的文本块）
        const article = document.querySelector('article, main, .content, .post, .entry');
        const el = article || document.body;
        return el.innerText.trim().slice(0, 50000); // 限制 50KB
      },
    });
    $('content').value = result || '';
  } catch {
    $('content').value = '(Could not extract page content)';
  }
}

async function init() {
  const { serverUrl, deviceId } = await chrome.storage.local.get(['serverUrl', 'deviceId']);
  config.serverUrl = serverUrl || '';
  config.deviceId = deviceId || randomUuid();
  if (!deviceId) await chrome.storage.local.set({ deviceId: config.deviceId });
  $('server-url').value = config.serverUrl;
  reflectUnlockState();
  await loadActiveTab();
}

$('unlock-btn').addEventListener('click', unlock);
$('lock-btn').addEventListener('click', lock);
$('clip-btn').addEventListener('click', saveClip);
$('master-password').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') unlock();
});

init().catch((e) => showStatus(`初始化失败：${e.message || e}`, 'err'));
