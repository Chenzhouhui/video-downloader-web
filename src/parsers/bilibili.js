'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { detectPlatform } = require('./detect');

const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const BILI_REFERER = 'https://www.bilibili.com/';

let cookieFilePath = path.join(__dirname, '..', '..', 'data', 'bili-cookie.json');

const BILI_REFRESH_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----`;

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
];

const BILI_QN = {
  6: '240P',
  16: '360P',
  32: '480P',
  64: '720P',
  74: '720P60',
  80: '1080P',
  112: '1080P+',
  116: '1080P60',
  120: '4K',
  125: 'HDR',
  126: '杜比视界',
  127: '8K'
};

function biliQualityName(qn) {
  return BILI_QN[Number(qn)] || (qn ? String(qn) + 'P' : '');
}

function getMixinKey(orig) {
  return MIXIN_KEY_ENC_TAB.map((i) => orig[i] || '').join('').slice(0, 32);
}

/**
 * 计算 B 站 WBI 签名，返回完整 query string（含 wts 与 w_rid）
 */
function encWbi(params, imgKey, subKey, fixedTs = null) {
  const mixinKey = getMixinKey(imgKey + subKey);
  const wts = fixedTs != null ? Number(fixedTs) : Math.round(Date.now() / 1000);
  const all = Object.assign({}, params, { wts });
  const chrFilter = /[!'()*]/g;
  const query = Object.keys(all)
    .sort()
    .map((key) => {
      const value = String(all[key]).replace(chrFilter, '');
      return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
    })
    .join('&');
  const wRid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

let cachedAuth = null;
let cachedNav = null; // { imgKey, subKey, isLogin, uname, vipType, mid, expiresAt }
let refreshInFlight = null;

function _setCookieFileForTest(customPath) {
  cookieFilePath = customPath || path.join(__dirname, '..', '..', 'data', 'bili-cookie.json');
  cachedAuth = null;
  cachedNav = null;
  refreshInFlight = null;
}

function loadAuthStore() {
  if (cachedAuth) return cachedAuth;
  try {
    if (fs.existsSync(cookieFilePath)) {
      const raw = JSON.parse(fs.readFileSync(cookieFilePath, 'utf8'));
      if (raw && typeof raw === 'object') {
        cachedAuth = Object.assign(
          { cookies: {}, user: null, refreshToken: '', lastCheckedAt: 0, lastRefreshedAt: 0 },
          raw
        );
        return cachedAuth;
      }
    }
  } catch (_) {}
  cachedAuth = { cookies: {}, user: null, refreshToken: '', lastCheckedAt: 0, lastRefreshedAt: 0 };
  return cachedAuth;
}

function saveAuthStore(data) {
  const normalized = Object.assign(
    { cookies: {}, user: null, refreshToken: '', lastCheckedAt: 0, lastRefreshedAt: 0 },
    data
  );
  cachedAuth = normalized;
  const dir = path.dirname(cookieFilePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(cookieFilePath, JSON.stringify(normalized, null, 2), 'utf8');
}

function invalidateNavCache() {
  cachedNav = null;
}

function buildCookieHeader(auth = loadAuthStore()) {
  const cookies = (auth && auth.cookies) || {};
  return Object.entries(cookies)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function buildBiliHeaders(extra = {}) {
  const cookie = buildCookieHeader();
  const headers = {
    'User-Agent': BILI_UA,
    Referer: BILI_REFERER
  };
  if (cookie) headers.Cookie = cookie;
  return Object.assign(headers, extra);
}

async function ensureFingerprint() {
  const auth = loadAuthStore();
  if (auth.cookies && auth.cookies.buvid3 && auth.cookies.buvid4) {
    return auth;
  }
  try {
    const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'User-Agent': BILI_UA, Referer: BILI_REFERER }
    });
    const json = await res.json();
    if (json && json.code === 0 && json.data) {
      auth.cookies = Object.assign({}, auth.cookies, {
        buvid3: json.data.b_3 || '',
        buvid4: json.data.b_4 || ''
      });
      saveAuthStore(auth);
    }
  } catch (_) {}
  return auth;
}

async function fetchNavInfo(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedNav && cachedNav.expiresAt > now) {
    return cachedNav;
  }

  await ensureFingerprint();
  const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: buildBiliHeaders()
  });
  if (!res.ok) {
    throw new Error(`B站 nav 接口请求失败：HTTP ${res.status}`);
  }
  const json = await res.json();
  const d = (json && json.data) || {};
  const wbiImg = d.wbi_img || {};
  const extractKey = (u) => (u ? String(u).split('/').pop().split('.')[0] : '');

  const info = {
    imgKey: extractKey(wbiImg.img_url),
    subKey: extractKey(wbiImg.sub_url),
    isLogin: !!d.isLogin,
    uname: d.uname || '',
    mid: d.mid || 0,
    vipType: d.vipType || 0,
    vipStatus: d.vipStatus || 0,
    expiresAt: now + 30 * 60 * 1000
  };

  if (info.isLogin) {
    const auth = loadAuthStore();
    auth.user = {
      uname: info.uname,
      mid: info.mid,
      vipType: info.vipType,
      vipStatus: info.vipStatus
    };
    saveAuthStore(auth);
  }

  cachedNav = info;
  return info;
}

async function getAuthStatus() {
  const auth = loadAuthStore();
  const hasSession = !!(auth.cookies && auth.cookies.SESSDATA);
  const autoRefresh = Boolean(auth.cookies && auth.cookies.SESSDATA && auth.cookies.bili_jct && auth.refreshToken);
  const lastCheckedAt = auth.lastCheckedAt || 0;
  const lastRefreshedAt = auth.lastRefreshedAt || 0;

  if (!hasSession) {
    return { loggedIn: false, user: null, autoRefresh: false, lastCheckedAt, lastRefreshedAt };
  }
  try {
    const nav = await fetchNavInfo(false);
    if (!nav.isLogin) {
      return { loggedIn: false, user: null, expired: true, autoRefresh, lastCheckedAt, lastRefreshedAt };
    }
    return {
      loggedIn: true,
      autoRefresh,
      lastCheckedAt,
      lastRefreshedAt,
      user: {
        uname: nav.uname,
        mid: nav.mid,
        vipType: nav.vipType,
        vipStatus: nav.vipStatus
      }
    };
  } catch (_) {
    return {
      loggedIn: hasSession,
      autoRefresh,
      lastCheckedAt,
      lastRefreshedAt,
      user: auth.user || null
    };
  }
}

async function generateLoginQr() {
  const res = await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
    headers: { 'User-Agent': BILI_UA, Referer: BILI_REFERER }
  });
  const json = await res.json();
  if (!json || json.code !== 0 || !json.data || !json.data.url) {
    throw new Error('获取 B 站登录二维码失败：' + ((json && json.message) || '未知错误'));
  }
  const svg = await QRCode.toString(json.data.url, {
    type: 'svg',
    margin: 1,
    width: 220,
    color: { dark: '#0f172a', light: '#ffffff' }
  });
  return {
    qrcodeKey: json.data.qrcode_key,
    url: json.data.url,
    svg
  };
}

function parseSetCookieHeaders(setCookies) {
  const out = {};
  for (const line of Array.isArray(setCookies) ? setCookies : []) {
    const first = String(line).split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) {
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}

async function pollLoginQr(qrcodeKey) {
  if (!qrcodeKey) throw new Error('缺少 qrcode_key 参数');
  const url = `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': BILI_UA, Referer: BILI_REFERER }
  });
  const json = await res.json();
  if (!json || json.code !== 0 || !json.data) {
    throw new Error('轮询登录状态失败');
  }
  const code = json.data.code;
  // 0: 登录成功, 86038: 二维码已失效, 86090: 已扫码未确认, 86101: 未扫码
  if (code !== 0) {
    return {
      statusCode: code,
      status: code === 86090 ? 'scanned' : code === 86038 ? 'expired' : 'waiting',
      message: json.data.message || ''
    };
  }

  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  let parsed = parseSetCookieHeaders(setCookies);

  // 有些环境 Set-Cookie 不全时，尝试从 json.data.url 参数或 crossDomain 跳转响应头兜底提取
  if (!parsed.SESSDATA && json.data.url) {
    try {
      const u = new URL(json.data.url);
      for (const k of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']) {
        const val = u.searchParams.get(k);
        if (val) parsed[k] = val;
      }
      if (!parsed.SESSDATA) {
        const crossRes = await fetch(json.data.url, {
          headers: { 'User-Agent': BILI_UA, Referer: BILI_REFERER },
          redirect: 'manual'
        });
        const crossCookies = typeof crossRes.headers.getSetCookie === 'function' ? crossRes.headers.getSetCookie() : [];
        parsed = Object.assign(parsed, parseSetCookieHeaders(crossCookies));
      }
    } catch (_) {}
  }

  const now = Date.now();
  const auth = loadAuthStore();
  auth.cookies = Object.assign({}, auth.cookies, parsed);
  auth.refreshToken = String(json.data.refresh_token || '').trim();
  auth.lastCheckedAt = now;
  auth.lastRefreshedAt = now;
  saveAuthStore(auth);
  invalidateNavCache();
  await ensureFingerprint();
  const nav = await fetchNavInfo(true);

  return {
    statusCode: 0,
    status: 'confirmed',
    message: '登录成功',
    autoRefresh: Boolean(auth.cookies.SESSDATA && auth.cookies.bili_jct && auth.refreshToken),
    user: {
      uname: nav.uname,
      mid: nav.mid,
      vipType: nav.vipType,
      vipStatus: nav.vipStatus
    }
  };
}

/**
 * 生成 B 站 Cookie 续期所需的 CorrespondPath（RSA-OAEP SHA-256 加密 refresh_{timestamp}）
 */
function getCorrespondPath(timestampMs = Date.now()) {
  const encrypted = crypto.publicEncrypt(
    {
      key: BILI_REFRESH_PUBLIC_KEY,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256'
    },
    Buffer.from(`refresh_${timestampMs}`, 'utf8')
  );
  return encrypted.toString('hex');
}

async function checkCookieNeedRefresh() {
  const auth = loadAuthStore();
  const csrf = (auth.cookies && auth.cookies.bili_jct) || '';
  if (!auth.cookies || !auth.cookies.SESSDATA || !csrf) {
    return { needRefresh: false, missingSession: true };
  }
  const url = `https://passport.bilibili.com/x/passport-login/web/cookie/info?csrf=${encodeURIComponent(csrf)}`;
  const res = await fetch(url, {
    headers: buildBiliHeaders()
  });
  if (!res.ok) {
    throw new Error(`检查 Cookie 状态失败：HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json && json.code === -101) {
    return { needRefresh: false, expired: true };
  }
  if (!json || json.code !== 0 || !json.data) {
    throw new Error('检查 Cookie 状态异常：' + ((json && json.message) || '未知错误'));
  }
  return {
    needRefresh: Boolean(json.data.refresh),
    timestamp: Number(json.data.timestamp) || Date.now()
  };
}

async function fetchRefreshCsrf(timestampMs) {
  const correspondPath = getCorrespondPath(timestampMs);
  const url = `https://www.bilibili.com/correspond/1/${correspondPath}`;
  const res = await fetch(url, {
    headers: buildBiliHeaders()
  });
  if (!res.ok) {
    throw new Error(`获取 refresh_csrf 失败：HTTP ${res.status}`);
  }
  const html = await res.text();
  const m = html.match(/<div[^>]*\bid=["']1-name["'][^>]*>([^<]+)<\/div>/i);
  if (!m || !m[1]) {
    throw new Error('未能从 correspond 页面提取 refresh_csrf');
  }
  return m[1].trim();
}

async function executeCookieRefresh(force = false) {
  const auth = loadAuthStore();
  if (!auth.cookies || !auth.cookies.SESSDATA || !auth.cookies.bili_jct) {
    return { refreshed: false, needRefresh: false, status: 'unauthenticated', message: '尚未登录 B 站账号' };
  }
  if (!auth.refreshToken) {
    return {
      refreshed: false,
      needRefresh: false,
      status: 'no_refresh_token',
      message: '当前登录未保存 refresh_token（请使用扫码登录或补充 ac_time_value 以开启自动续期）'
    };
  }

  const info = await checkCookieNeedRefresh();
  if (info.expired) {
    return { refreshed: false, needRefresh: false, status: 'expired', message: '登录凭证已失效，请重新扫码登录' };
  }

  const now = Date.now();
  if (!info.needRefresh && !force) {
    auth.lastCheckedAt = now;
    saveAuthStore(auth);
    return {
      refreshed: false,
      needRefresh: false,
      status: 'fresh',
      message: '当前 Cookie 状态良好，无需续期',
      lastCheckedAt: auth.lastCheckedAt,
      lastRefreshedAt: auth.lastRefreshedAt || 0
    };
  }

  const oldRefreshToken = auth.refreshToken;
  const oldCsrf = auth.cookies.bili_jct;
  const refreshCsrf = await fetchRefreshCsrf(info.timestamp || now);

  // Step 3: 提交旧 refresh_token 换取新 Cookie 和新 refresh_token
  const refreshBody = new URLSearchParams({
    csrf: oldCsrf,
    refresh_csrf: refreshCsrf,
    source: 'main_web',
    refresh_token: oldRefreshToken
  });
  const refreshRes = await fetch('https://passport.bilibili.com/x/passport-login/web/cookie/refresh', {
    method: 'POST',
    headers: buildBiliHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: refreshBody.toString()
  });
  if (!refreshRes.ok) {
    throw new Error(`提交 Cookie 续期失败：HTTP ${refreshRes.status}`);
  }
  const refreshJson = await refreshRes.json();
  if (!refreshJson || refreshJson.code !== 0 || !refreshJson.data || !refreshJson.data.refresh_token) {
    throw new Error('B 站 Cookie 续期接口返回异常：' + ((refreshJson && refreshJson.message) || '未知错误'));
  }

  const setCookies = typeof refreshRes.headers.getSetCookie === 'function' ? refreshRes.headers.getSetCookie() : [];
  const newCookies = parseSetCookieHeaders(setCookies);
  if (!newCookies.SESSDATA || !newCookies.bili_jct) {
    throw new Error('续期响应未包含新的 SESSDATA 或 bili_jct');
  }

  // 立即保存新 Cookie 和新 refresh_token，避免确认步骤网络异常导致丢票
  const refreshTime = Date.now();
  auth.cookies = Object.assign({}, auth.cookies, newCookies);
  auth.refreshToken = String(refreshJson.data.refresh_token).trim();
  auth.lastCheckedAt = refreshTime;
  auth.lastRefreshedAt = refreshTime;
  saveAuthStore(auth);
  invalidateNavCache();

  // Step 4: 用新 Cookie + 新 csrf + 旧 refresh_token 确认更新，作废旧会话
  const confirmBody = new URLSearchParams({
    csrf: auth.cookies.bili_jct,
    refresh_token: oldRefreshToken
  });
  const confirmRes = await fetch('https://passport.bilibili.com/x/passport-login/web/confirm/refresh', {
    method: 'POST',
    headers: buildBiliHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: confirmBody.toString()
  });
  if (!confirmRes.ok) {
    throw new Error(`确认 Cookie 续期失败：HTTP ${confirmRes.status}`);
  }
  const confirmJson = await confirmRes.json();
  if (!confirmJson || confirmJson.code !== 0) {
    throw new Error('确认 Cookie 续期返回异常：' + ((confirmJson && confirmJson.message) || '未知错误'));
  }

  await ensureFingerprint();
  const nav = await fetchNavInfo(true).catch(() => null);

  return {
    refreshed: true,
    needRefresh: true,
    status: 'refreshed',
    message: 'Cookie 自动续期成功',
    lastCheckedAt: auth.lastCheckedAt,
    lastRefreshedAt: auth.lastRefreshedAt,
    user: nav && nav.isLogin
      ? { uname: nav.uname, mid: nav.mid, vipType: nav.vipType, vipStatus: nav.vipStatus }
      : auth.user
  };
}

async function performCookieRefresh(force = false) {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = executeCookieRefresh(force).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

const STARTUP_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const PERIODIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

async function maybeAutoRefreshCookie({ onStartup = false } = {}) {
  try {
    const auth = loadAuthStore();
    if (!auth.cookies || !auth.cookies.SESSDATA || !auth.cookies.bili_jct || !auth.refreshToken) {
      return null;
    }
    const elapsed = Date.now() - (auth.lastCheckedAt || 0);
    const threshold = onStartup ? STARTUP_CHECK_INTERVAL_MS : PERIODIC_CHECK_INTERVAL_MS;
    if (elapsed < threshold) {
      return null;
    }
    return await performCookieRefresh(false);
  } catch (err) {
    console.warn('[bili auto-refresh]', err && err.message ? err.message : err);
    return null;
  }
}

async function saveManualCookie(rawCookie, refreshToken = '') {
  const text = String(rawCookie || '').trim();
  if (!text) throw new Error('Cookie 不能为空');
  const parsed = {};
  for (const part of text.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k && v) parsed[k] = v;
    }
  }
  if (!parsed.SESSDATA) {
    throw new Error('Cookie 中必须包含 SESSDATA 字段');
  }

  const prev = loadAuthStore();
  const cleanRefreshToken = String(refreshToken || '').trim();
  const now = Date.now();
  const next = {
    cookies: Object.assign({}, prev.cookies, parsed),
    user: null,
    refreshToken: cleanRefreshToken,
    lastCheckedAt: cleanRefreshToken ? now : 0,
    lastRefreshedAt: cleanRefreshToken ? now : 0
  };
  saveAuthStore(next);
  invalidateNavCache();

  try {
    const nav = await fetchNavInfo(true);
    if (!nav.isLogin) {
      saveAuthStore(prev);
      invalidateNavCache();
      throw new Error('Cookie 无效或已过期，未能通过 B 站登录验证');
    }
    return {
      loggedIn: true,
      autoRefresh: Boolean(next.cookies.SESSDATA && next.cookies.bili_jct && next.refreshToken),
      user: {
        uname: nav.uname,
        mid: nav.mid,
        vipType: nav.vipType,
        vipStatus: nav.vipStatus
      }
    };
  } catch (err) {
    saveAuthStore(prev);
    invalidateNavCache();
    throw err;
  }
}

async function clearCookie() {
  const prev = loadAuthStore();
  const kept = {};
  if (prev.cookies && prev.cookies.buvid3) kept.buvid3 = prev.cookies.buvid3;
  if (prev.cookies && prev.cookies.buvid4) kept.buvid4 = prev.cookies.buvid4;
  saveAuthStore({ cookies: kept, user: null, refreshToken: '', lastCheckedAt: 0, lastRefreshedAt: 0 });
  invalidateNavCache();
  return { loggedIn: false, user: null, autoRefresh: false };
}

async function expandBiliShortUrl(shortUrl) {
  try {
    const res = await fetch(shortUrl, {
      headers: { 'User-Agent': BILI_UA },
      redirect: 'follow'
    });
    return res.url || shortUrl;
  } catch (_) {
    return shortUrl;
  }
}

function isPcdnUrl(u) {
  return /mcdn\.bilivideo|szbdyd\.com/i.test(String(u || ''));
}

function sortStreamUrls(rep) {
  if (!rep) return { url: '', backupUrls: [] };
  const raw = [];
  const primary = rep.baseUrl || rep.base_url || rep.baseURL;
  if (primary) raw.push(primary);
  const backups = rep.backupUrl || rep.backup_url;
  if (Array.isArray(backups)) {
    for (const b of backups) if (b) raw.push(b);
  }
  const seen = new Set();
  const normal = [];
  const pcdn = [];
  for (const u of raw) {
    if (typeof u !== 'string' || !/^https?:\/\//i.test(u) || seen.has(u)) continue;
    seen.add(u);
    if (isPcdnUrl(u)) pcdn.push(u);
    else normal.push(u);
  }
  const ordered = normal.concat(pcdn);
  return { url: ordered[0] || '', backupUrls: ordered.slice(1) };
}

function codecRank(codecs) {
  const c = String(codecs || '').toLowerCase();
  if (c.startsWith('avc')) return 0;
  if (c.startsWith('hev') || c.startsWith('hvc')) return 1;
  if (c.startsWith('av01')) return 2;
  return 3;
}

function codecDisplayName(codecs) {
  const c = String(codecs || '').toLowerCase();
  if (c.startsWith('avc')) return 'H.264';
  if (c.startsWith('hev') || c.startsWith('hvc')) return 'HEVC';
  if (c.startsWith('av01')) return 'AV1';
  return codecs || 'MP4';
}

function audioCodecRank(a) {
  const c = String((a && a.codecs) || '').toLowerCase();
  const id = Number((a && a.id) || 0);
  if (c.includes('mp4a') || id === 30280 || id === 30232 || id === 30216) return 0;
  if (c.includes('ec-3') || c.includes('ac-3') || c.includes('flac') || id === 30250 || id === 30251) return 2;
  return 1;
}

async function fetchPlayurlWbi(params, nav) {
  const qs = encWbi(params, nav.imgKey, nav.subKey);
  const res = await fetch(`https://api.bilibili.com/x/player/wbi/playurl?${qs}`, {
    headers: buildBiliHeaders()
  });
  if (!res.ok) {
    throw new Error(`B站播放地址接口请求失败：HTTP ${res.status}`);
  }
  return await res.json();
}

async function resolveBilibili(detectedInput, mediaStore) {
  let detected = detectedInput;
  if (detected.kind === 'bilibili-short') {
    const expanded = await expandBiliShortUrl(detected.url);
    detected = detectPlatform(expanded, detected.page);
    if (detected.kind !== 'bilibili') {
      throw new Error('b23.tv 短链展开后未识别到有效 B 站视频：' + expanded);
    }
  }

  await maybeAutoRefreshCookie();
  const nav = await fetchNavInfo(false);

  const viewUrl = detected.bvid
    ? `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(detected.bvid)}`
    : `https://api.bilibili.com/x/web-interface/view?aid=${Number(detected.aid)}`;
  const viewRes = await fetch(viewUrl, { headers: buildBiliHeaders() });
  if (!viewRes.ok) {
    throw new Error(`B站视频信息接口请求失败：HTTP ${viewRes.status}`);
  }
  const viewJson = await viewRes.json();
  if (!viewJson || viewJson.code !== 0 || !viewJson.data) {
    const msg = (viewJson && (viewJson.message || viewJson.msg)) || '视频不存在或无法访问';
    throw new Error('B站：' + msg);
  }

  const d = viewJson.data;
  const rawPages = Array.isArray(d.pages) && d.pages.length ? d.pages : [{ page: 1, cid: d.cid, part: d.title, duration: d.duration }];
  const requestedPage = Math.min(Math.max(Number(detected.page) || 1, 1), rawPages.length);
  const activePage = rawPages[requestedPage - 1];
  const cid = activePage.cid || d.cid;

  const pages = rawPages.map((p, idx) => ({
    page: p.page || idx + 1,
    cid: p.cid,
    part: p.part || `P${idx + 1}`,
    duration: Math.round(Number(p.duration) || 0)
  }));

  const fullTitle = rawPages.length > 1
    ? `${d.title || 'B站视频'} - P${requestedPage} ${activePage.part || ''}`.trim()
    : d.title || 'B站视频';

  const basePlayParams = {
    bvid: d.bvid,
    cid,
    fourk: 1,
    try_look: 1
  };

  // 并发拉取 DASH 流，未登录时同时拉取 HTML5 渐进式流（可免登录直出 720P 有声 MP4）
  const dashPromise = fetchPlayurlWbi(
    Object.assign({}, basePlayParams, { qn: 120, fnval: 4048 }),
    nav
  );
  const html5Promise = !nav.isLogin
    ? fetchPlayurlWbi(
        Object.assign({}, basePlayParams, { qn: 80, fnval: 1, platform: 'html5', high_quality: 1 }),
        nav
      ).catch(() => null)
    : Promise.resolve(null);

  const [dashJson, html5Json] = await Promise.all([dashPromise, html5Promise]);

  if ((!dashJson || dashJson.code !== 0 || !dashJson.data) && (!html5Json || html5Json.code !== 0 || !html5Json.data)) {
    const msg = (dashJson && (dashJson.message || dashJson.msg)) || 'B站播放地址接口返回异常';
    throw new Error('B站：' + msg);
  }

  const dashData = (dashJson && dashJson.code === 0 && dashJson.data) || {};
  const durationSec = Math.round(Number(activePage.duration) || Number(d.duration) || 0);

  // 提取最佳音频轨
  const audioList = ((dashData.dash && dashData.dash.audio) || [])
    .filter((a) => !!sortStreamUrls(a).url)
    .slice()
    .sort((a, b) => audioCodecRank(a) - audioCodecRank(b) || (b.bandwidth || 0) - (a.bandwidth || 0));

  let bestAudio = null;
  let audioToken = '';
  if (audioList.length) {
    const first = audioList[0];
    const u = sortStreamUrls(first);
    audioToken = mediaStore.registerMedia({
      url: u.url,
      backupUrls: u.backupUrls,
      referer: BILI_REFERER,
      ua: BILI_UA,
      contentTypeHint: 'audio/mp4'
    });
    const audioBw = Number(first.bandwidth) || 0;
    bestAudio = {
      token: audioToken,
      url: '/api/stream/' + audioToken,
      codecs: String(first.codecs || '').includes('ec-3') ? '杜比全景声' : 'AAC',
      bitrate: audioBw,
      size: durationSec && audioBw ? Math.round((audioBw * durationSec) / 8) : 0,
      label: String(first.codecs || '').includes('ec-3') ? '杜比全景声' : 'AAC (M4A)'
    };
  }

  const variants = [];

  // 处理 HTML5 渐进式单文件 MP4（通常含 720P 有声直链）
  if (html5Json && html5Json.code === 0 && html5Json.data && Array.isArray(html5Json.data.durl) && html5Json.data.durl.length) {
    const h5 = html5Json.data;
    const part = h5.durl[0];
    if (part && part.url) {
      const backups = Array.isArray(part.backup_url) ? part.backup_url.filter((u) => /^https?:\/\//i.test(u)) : [];
      const h5Height = h5.quality === 80 ? 1080 : h5.quality === 64 ? 720 : h5.quality === 32 ? 480 : 360;
      const token = mediaStore.registerMedia({
        url: part.url,
        backupUrls: backups,
        referer: BILI_REFERER,
        ua: BILI_UA,
        contentTypeHint: 'video/mp4'
      });
      variants.push({
        token,
        url: '/api/stream/' + token,
        audioToken: '',
        quality: biliQualityName(h5.quality),
        height: h5Height,
        width: 0,
        codec: 'H.264 (MP4直链)',
        bandwidth: durationSec && part.size ? Math.round((Number(part.size) * 8) / durationSec) : 0,
        size: Number(part.size) || 0,
        merge: false
      });
    }
  }

  // 处理 DASH 视频流（按清晰度分组选最优编码，H.264 优先）
  const dashVideos = (dashData.dash && dashData.dash.video) || [];
  if (dashVideos.length) {
    const groups = new Map();
    for (const v of dashVideos) {
      const uInfo = sortStreamUrls(v);
      if (!uInfo.url) continue;
      const key = Number(v.id) || Number(v.height) || 0;
      const rank = codecRank(v.codecs);
      const cur = groups.get(key);
      if (!cur || rank < cur.rank || (rank === cur.rank && (v.bandwidth || 0) > cur.bandwidth)) {
        groups.set(key, {
          id: v.id || 0,
          height: v.height || 0,
          width: v.width || 0,
          codecs: v.codecs || '',
          bandwidth: Number(v.bandwidth) || 0,
          url: uInfo.url,
          backupUrls: uInfo.backupUrls,
          rank
        });
      }
    }

    for (const v of groups.values()) {
      // 如果已有同分辨率或更高编码的无需合并直链（例如 HTML5 720P），保留更高码率或直链选项
      const token = mediaStore.registerMedia({
        url: v.url,
        backupUrls: v.backupUrls,
        referer: BILI_REFERER,
        ua: BILI_UA,
        contentTypeHint: 'video/mp4'
      });
      const estVideoSize = durationSec && v.bandwidth ? Math.round((v.bandwidth * durationSec) / 8) : 0;
      const estTotalSize = estVideoSize + (bestAudio ? bestAudio.size : 0);
      variants.push({
        token,
        url: '/api/stream/' + token,
        audioToken: audioToken || '',
        quality: biliQualityName(v.id || dashData.quality),
        height: v.height,
        width: v.width,
        codec: codecDisplayName(v.codecs),
        bandwidth: v.bandwidth,
        size: estTotalSize,
        merge: !!audioToken
      });
    }
  } else if (Array.isArray(dashData.durl) && dashData.durl.length && !variants.length) {
    const part = dashData.durl[0];
    if (part && part.url) {
      const backups = Array.isArray(part.backup_url) ? part.backup_url.filter((u) => /^https?:\/\//i.test(u)) : [];
      const token = mediaStore.registerMedia({
        url: part.url,
        backupUrls: backups,
        referer: BILI_REFERER,
        ua: BILI_UA,
        contentTypeHint: 'video/mp4'
      });
      variants.push({
        token,
        url: '/api/stream/' + token,
        audioToken: '',
        quality: biliQualityName(dashData.quality),
        height: dashData.quality === 64 ? 720 : dashData.quality === 32 ? 480 : 360,
        width: 0,
        codec: 'MP4/FLV',
        bandwidth: 0,
        size: Number(part.size) || 0,
        merge: false
      });
    }
  }

  variants.sort((a, b) => b.height - a.height || (a.merge === b.merge ? b.bandwidth - a.bandwidth : a.merge ? 1 : -1));

  if (!variants.length) {
    throw new Error('B站未返回可用的视频流，可能需要登录账号或该视频受地区/版权限制');
  }

  const coverToken = d.pic
    ? mediaStore.registerMedia({ url: d.pic, referer: BILI_REFERER, ua: BILI_UA })
    : '';
  const avatarToken = d.owner && d.owner.face
    ? mediaStore.registerMedia({ url: d.owner.face, referer: BILI_REFERER, ua: BILI_UA })
    : '';

  const maxH = Math.max(...variants.map((v) => v.height || 0));
  let note = '';
  if (!nav.isLogin && maxH <= 720) {
    note = '当前为未登录状态，已为您开启免登录 720P 直链；点击右上角扫码登录 B 站账号可解锁 1080P / 1080P60 / 4K 超清画质。';
  } else if (variants.some((v) => v.merge)) {
    note = 'B 站高清档位采用音画分离（DASH），点击下载将由本地 FFmpeg 自动无损合并为有声 MP4。';
  }

  return {
    kind: 'bilibili',
    source: 'bilibili',
    subKind: 'video',
    isImagePost: false,
    id: d.bvid,
    bvid: d.bvid,
    aid: d.aid,
    cid,
    activePage: requestedPage,
    pages,
    title: fullTitle,
    author: (d.owner && d.owner.name) || '',
    avatar: avatarToken ? '/api/stream/' + avatarToken : '',
    cover: coverToken ? '/api/stream/' + coverToken : '',
    duration: durationSec,
    pageUrl: `https://www.bilibili.com/video/${d.bvid}${requestedPage > 1 ? `?p=${requestedPage}` : ''}`,
    images: [],
    variants,
    audio: bestAudio,
    note
  };
}

module.exports = {
  encWbi,
  biliQualityName,
  getCorrespondPath,
  checkCookieNeedRefresh,
  performCookieRefresh,
  maybeAutoRefreshCookie,
  getAuthStatus,
  generateLoginQr,
  pollLoginQr,
  saveManualCookie,
  clearCookie,
  resolveBilibili,
  _setCookieFileForTest
};
