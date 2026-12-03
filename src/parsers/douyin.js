'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { detectPlatform, qualityHeight } = require('./detect');

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

function dedupeHttpUrls(raw, excludeMp3 = false) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    let u = typeof item === 'string' ? item.trim() : item && typeof item === 'object' ? String(item.src || item.url || '').trim() : '';
    if (u.startsWith('//')) u = 'https:' + u;
    if (!/^https?:\/\//i.test(u)) continue;
    if (excludeMp3 && /\.mp3(\?|#|$)/i.test(u)) continue;
    if (seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

function cleanNoWatermark(urls) {
  return urls.map((u) => u.replace('/playwm/', '/play/'));
}

function pickNonWebpUrl(urlList) {
  const urls = dedupeHttpUrls(urlList, false);
  if (!urls.length) return '';
  const nonWebp = urls.find((u) => !/\.webp(\?|#|$)/i.test(u));
  return nonWebp || urls[0];
}

function pickAudioUrls(meta) {
  const list = (meta && (meta.url_list || meta.urlList || meta.playAddr)) || null;
  let raw = [];
  if (Array.isArray(list)) {
    raw = list;
  } else if (list && typeof list === 'object') {
    if (list.main_url) raw.push(list.main_url);
    if (list.backup_url) raw.push(list.backup_url);
    if (Array.isArray(list.url_list)) raw = raw.concat(list.url_list);
  }
  if (!raw.length && meta && meta.playApi) raw.push(meta.playApi);
  const urls = dedupeHttpUrls(raw, false);
  return { url: urls[0] || '', backupUrls: urls.slice(1) };
}

/**
 * 展开 v.douyin.com 短链（手动跟踪 302 以快速拿到视频 ID）
 */
async function expandDouyinShortUrl(shortUrl) {
  let current = shortUrl;
  for (let i = 0; i < 6; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(current, {
        method: 'GET',
        headers: { 'User-Agent': MOBILE_UA },
        redirect: 'manual',
        signal: controller.signal
      });
      clearTimeout(timer);
      const loc = res.headers.get('location');
      try {
        if (res.body) await res.body.cancel();
      } catch (_) {}
      if (!loc) return current;
      const nextUrl = new URL(loc, current).href;
      if (/ixigua\.com/i.test(nextUrl)) {
        throw new Error('该短链指向西瓜视频，暂不支持解析西瓜视频链接');
      }
      current = nextUrl;
      const detected = detectPlatform(current);
      if (detected.kind === 'douyin') return current;
    } catch (err) {
      clearTimeout(timer);
      if (err.message && err.message.includes('西瓜视频')) throw err;
      break;
    }
  }
  return current;
}

/**
 * 策略 1：iesdouyin slidesinfo 专用接口（普通视频不带 request_source=200，图文笔记需要带）
 */
async function fetchViaSlidesInfo(awemeId, subKind) {
  const base = `https://www.iesdouyin.com/web/api/v2/aweme/slidesinfo/?aweme_ids=%5B${encodeURIComponent(awemeId)}%5D`;
  const urls = subKind === 'note' ? [base + '&request_source=200', base] : [base, base + '&request_source=200'];

  for (const apiUrl of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(apiUrl, {
        headers: {
          'User-Agent': MOBILE_UA,
          Referer: 'https://www.iesdouyin.com/'
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      if (json && Array.isArray(json.aweme_details) && json.aweme_details.length > 0 && json.aweme_details[0]) {
        return json.aweme_details[0];
      }
    } catch (_) {
      clearTimeout(timer);
    }
  }
  return null;
}

function findAwemeDetailInObject(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 7) return null;
  if (
    (typeof node.aweme_id === 'string' || typeof node.aweme_id === 'number') &&
    String(node.aweme_id) &&
    (node.video || (Array.isArray(node.images) && node.images.length))
  ) {
    return node;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const hit = findAwemeDetailInObject(node[i], depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.keys(node)) {
    const hit = findAwemeDetailInObject(node[key], depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * 策略 2：回退解析 iesdouyin SSR HTML 中的 window._ROUTER_DATA
 */
async function fetchViaRouterData(awemeId, subKind) {
  const seg = subKind === 'note' ? 'note' : 'video';
  const shareUrl = `https://www.iesdouyin.com/share/${seg}/${encodeURIComponent(awemeId)}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(shareUrl, {
      headers: { 'User-Agent': MOBILE_UA },
      redirect: 'follow',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    const match = html.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
    if (!match) return null;
    const data = JSON.parse(match[1]);
    return findAwemeDetailInObject(data);
  } catch (_) {
    clearTimeout(timer);
    return null;
  }
}

function findLocalChromium() {
  const custom = process.env.CHROME_PATH && String(process.env.CHROME_PATH).trim();
  if (custom && fs.existsSync(custom)) {
    return custom;
  }

  let candidates = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ];
    if (localAppData) {
      candidates.push(
        path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
      );
    }
  } else if (process.platform === 'darwin') {
    candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ];
  } else {
    candidates = [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge'
    ];
  }

  return candidates.find((p) => fs.existsSync(p)) || null;
}

/**
 * 策略 3：使用本机无头 Edge/Chrome CDP 拦截页面自带签名的 /aweme/v1|v2/web/aweme/detail/ 响应
 */
async function fetchViaHeadlessCdp(awemeId, subKind) {
  const exePath = findLocalChromium();
  if (!exePath || typeof WebSocket !== 'function') return null;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdw-cdp-'));
  const seg = subKind === 'note' ? 'note' : 'video';
  const targetUrl = `https://www.douyin.com/${seg}/${encodeURIComponent(awemeId)}`;

  const launchArgs = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--mute-audio',
    '--window-size=1280,800',
    `--user-agent=${DESKTOP_UA}`,
    'about:blank'
  ];
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    launchArgs.unshift('--no-sandbox');
  }

  const proc = spawn(
    exePath,
    launchArgs,
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const cleanup = () => {
    try {
      proc.kill('SIGKILL');
    } catch (_) {}
    setTimeout(() => {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch (_) {}
    }, 500);
  };

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP startup timeout')), 12000);
      let buf = '';
      proc.stderr.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (${code})`));
      });
    });

    const parsedWs = new URL(wsUrl);
    const httpBase = `http://${parsedWs.hostname}:${parsedWs.port}`;
    const pages = await fetch(`${httpBase}/json/list`).then((r) => r.json());
    const pageTarget = Array.isArray(pages) ? pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl) : null;
    if (!pageTarget) return null;

    const awemeDetail = await new Promise((resolve) => {
      const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
      let reqId = 1;
      const pending = new Map();
      const matchedRequests = new Set();
      let settled = false;

      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        try {
          ws.close();
        } catch (_) {}
        resolve(val);
      };

      const overallTimer = setTimeout(() => finish(null), 22000);

      const send = (method, params = {}) => {
        const id = reqId++;
        return new Promise((res, rej) => {
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      };

      ws.addEventListener('open', async () => {
        try {
          await send('Network.enable');
          await send('Page.enable');
          await send('Page.navigate', { url: targetUrl });
        } catch (_) {
          finish(null);
        }
      });

      ws.addEventListener('message', async (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch (_) {
          return;
        }
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.rej(new Error(msg.error.message));
          else p.res(msg.result);
          return;
        }
        if (msg.method === 'Network.responseReceived') {
          const url = msg.params?.response?.url || '';
          if (/\/aweme\/v[12]\/web\/aweme\/detail\//.test(url)) {
            matchedRequests.add(msg.params.requestId);
          }
        } else if (msg.method === 'Network.loadingFinished') {
          const rId = msg.params?.requestId;
          if (rId && matchedRequests.has(rId)) {
            matchedRequests.delete(rId);
            try {
              const bodyRes = await send('Network.getResponseBody', { requestId: rId });
              const rawText = bodyRes.base64Encoded
                ? Buffer.from(bodyRes.body, 'base64').toString('utf8')
                : bodyRes.body;
              const json = JSON.parse(rawText);
              if (json && json.aweme_detail) {
                finish(json.aweme_detail);
              }
            } catch (_) {}
          }
        }
      });

      ws.addEventListener('error', () => finish(null));
    });

    return awemeDetail;
  } catch (_) {
    return null;
  } finally {
    cleanup();
  }
}

/**
 * 将抖音 aweme_detail 标准化为前端通用数据结构，并注册流代理 token
 */
function normalizeDouyinDetail(item, subKind, awemeId, mediaStore) {
  const title = String(item.desc || '').trim() || '抖音视频';
  const authorName = (item.author && item.author.nickname) || '';
  const avatarRaw =
    (item.author && item.author.avatar_thumb && Array.isArray(item.author.avatar_thumb.url_list) && item.author.avatar_thumb.url_list[0]) ||
    '';
  const avatarToken = avatarRaw
    ? mediaStore.registerMedia({ url: avatarRaw, referer: 'https://www.douyin.com/', ua: MOBILE_UA })
    : '';

  const video = item.video || {};
  const coverCandidates =
    (video.cover && video.cover.url_list) ||
    (video.origin_cover && video.origin_cover.url_list) ||
    [];
  const coverRaw = pickNonWebpUrl(coverCandidates);
  const coverToken = coverRaw
    ? mediaStore.registerMedia({ url: coverRaw, backupUrls: coverCandidates.slice(1), referer: 'https://www.douyin.com/', ua: MOBILE_UA })
    : '';

  const durationMs = Number(item.duration) || Number(video.duration) || 0;
  const duration = Math.round(durationMs / 1000);

  const musicCandidates = dedupeHttpUrls((item.music && item.music.play_url && item.music.play_url.url_list) || [], false);
  const musicAudio = musicCandidates.length
    ? {
        url: '/api/stream/' + mediaStore.registerMedia({
          url: musicCandidates[0],
          backupUrls: musicCandidates.slice(1),
          referer: 'https://www.douyin.com/',
          ua: MOBILE_UA,
          contentTypeHint: 'audio/mpeg'
        }),
        title: (item.music && item.music.title) || '背景音乐',
        codecs: 'mp3',
        bitrate: 0,
        size: 0
      }
    : null;

  // 1) 图文 / Live Photo 笔记
  if (Array.isArray(item.images) && item.images.length > 0) {
    const images = [];
    for (const img of item.images) {
      const imgUrl = pickNonWebpUrl(img.url_list || []);
      if (!imgUrl) continue;
      const imgToken = mediaStore.registerMedia({
        url: imgUrl,
        backupUrls: dedupeHttpUrls(img.url_list || [], false),
        referer: 'https://www.douyin.com/',
        ua: MOBILE_UA
      });

      let liveVideoUrl = '';
      if (img.video && img.video.play_addr && Array.isArray(img.video.play_addr.url_list)) {
        const liveUrls = cleanNoWatermark(dedupeHttpUrls(img.video.play_addr.url_list, true));
        if (liveUrls.length) {
          const liveToken = mediaStore.registerMedia({
            url: liveUrls[0],
            backupUrls: liveUrls.slice(1),
            referer: 'https://www.douyin.com/',
            ua: MOBILE_UA,
            contentTypeHint: 'video/mp4'
          });
          liveVideoUrl = '/api/stream/' + liveToken;
        }
      }

      images.push({
        url: '/api/stream/' + imgToken,
        width: Number(img.width) || 0,
        height: Number(img.height) || 0,
        liveVideoUrl
      });
    }

    if (!images.length) {
      throw new Error('抖音图文笔记未包含可提取的图片');
    }

    let noteCoverUrl = coverToken ? '/api/stream/' + coverToken : images[0].url;
    return {
      kind: 'douyin',
      source: 'douyin',
      subKind: 'note',
      isImagePost: true,
      id: awemeId,
      title,
      author: authorName,
      avatar: avatarToken ? '/api/stream/' + avatarToken : '',
      cover: noteCoverUrl,
      duration,
      pageUrl: `https://www.douyin.com/note/${awemeId}`,
      images,
      variants: [],
      audio: musicAudio,
      note: `共解析到 ${images.length} 张无水印原图${images.some((i) => i.liveVideoUrl) ? '（含 Live Photo 实况视频）' : ''}`
    };
  }

  // 2) 普通视频 / 长视频
  const audioList = video.bit_rate_audio || video.bitRateAudio || [];
  const firstAudio = audioList[0] || {};
  const audioMeta = firstAudio.audio_meta || firstAudio.audioMeta || firstAudio;
  const dashAudio = pickAudioUrls(audioMeta);
  let audioToken = '';
  let audioObj = null;
  if (dashAudio.url) {
    audioToken = mediaStore.registerMedia({
      url: dashAudio.url,
      backupUrls: dashAudio.backupUrls,
      referer: 'https://www.douyin.com/',
      ua: MOBILE_UA,
      contentTypeHint: 'audio/mp4'
    });
    audioObj = {
      token: audioToken,
      url: '/api/stream/' + audioToken,
      codecs: 'aac',
      bitrate: Number(audioMeta.bitrate) || 0,
      size: Number(audioMeta.size) || 0,
      label: '独立音轨'
    };
  }

  const byHeight = new Map();
  function isBetter(cand, cur) {
    if (!cur) return true;
    if (audioObj) {
      if (cand.fragmented !== cur.fragmented) return cand.fragmented;
    } else if (cand.fragmented !== cur.fragmented) {
      return !cand.fragmented;
    }
    return cand.bandwidth > cur.bandwidth;
  }

  const rawRates = Array.isArray(video.bit_rate)
    ? video.bit_rate
    : Array.isArray(video.bitRateList)
      ? video.bitRateList
      : [];

  for (const br of rawRates) {
    const pa = br.play_addr || br.playAddr || {};
    const rawUrlList = Array.isArray(pa) ? pa : Array.isArray(pa.url_list) ? pa.url_list : [];
    const urls = cleanNoWatermark(dedupeHttpUrls(br.playApi ? [...rawUrlList, br.playApi] : rawUrlList, true));
    if (!urls.length) continue;
    const w = Number(pa.width) || Number(br.width) || Number(video.width) || 0;
    const h = Number(pa.height) || Number(br.height) || Number(video.height) || 0;
    const fileCs = br.file_cs || br.fileCs || pa.file_cs || pa.fileCs || '';
    // 与 FatFishDownload 一致：format=dash 或 media-video- 路径为 DASH 分片（无声音），mp4 为整段有声文件
    const fmt = String(br.format || '').toLowerCase();
    const fragmented = fmt === 'dash' || /\/media-video-/i.test(urls[0])
      ? true
      : fmt === 'mp4'
        ? false
        : !fileCs;
    const cand = {
      height: qualityHeight(w, h),
      width: w,
      rawHeight: h,
      size: Number(pa.data_size || pa.dataSize || br.data_size || br.dataSize) || 0,
      bandwidth: Number(br.bit_rate || br.bitRate) || 0,
      codec: Number(br.is_bytevc1 || br.isBytevc1 || br.is_h265 || br.isH265) ? 'HEVC' : 'H.264',
      gear: br.gear_name || br.gearName || '',
      fragmented,
      rawUrl: urls[0],
      backupUrls: urls.slice(1)
    };
    // 分片流没有独立音轨可合并时不可用（会是无声视频），跳过
    if (cand.fragmented && !audioObj) continue;
    const cur = byHeight.get(cand.height);
    if (isBetter(cand, cur)) byHeight.set(cand.height, cand);
  }

  if (!byHeight.size && video.play_addr) {
    const pa = video.play_addr;
    const urls = cleanNoWatermark(dedupeHttpUrls(pa.url_list, true));
    if (urls.length) {
      const w = Number(pa.width) || Number(video.width) || 0;
      const h = Number(pa.height) || Number(video.height) || 0;
      const qh = qualityHeight(w, h);
      byHeight.set(qh, {
        height: qh,
        width: w,
        rawHeight: h,
        size: Number(pa.data_size) || 0,
        bandwidth: 0,
        codec: 'H.264',
        gear: 'default',
        fragmented: false,
        rawUrl: urls[0],
        backupUrls: urls.slice(1)
      });
    }
  }

  const variants = [...byHeight.values()]
    .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)
    .map((v) => {
      const token = mediaStore.registerMedia({
        url: v.rawUrl,
        backupUrls: v.backupUrls,
        referer: 'https://www.douyin.com/',
        ua: MOBILE_UA,
        contentTypeHint: 'video/mp4'
      });
      const needMerge = !!(v.fragmented && audioToken);
      return {
        token,
        url: '/api/stream/' + token,
        audioToken: needMerge ? audioToken : '',
        quality: v.height ? `${v.height}P` : '高清',
        height: v.height,
        width: v.width,
        rawHeight: v.rawHeight,
        codec: v.codec,
        bandwidth: v.bandwidth,
        size: v.size,
        merge: needMerge
      };
    });

  if (!variants.length) {
    throw new Error('未能从抖音作品中提取到可下载的视频地址（可能视频已被删除或设为私密）');
  }

  const anyMerge = variants.some((v) => v.merge);
  return {
    kind: 'douyin',
    source: 'douyin',
    subKind: 'video',
    isImagePost: false,
    id: awemeId,
    title,
    author: authorName,
    avatar: avatarToken ? '/api/stream/' + avatarToken : '',
    cover: coverToken ? '/api/stream/' + coverToken : '',
    duration,
    pageUrl: `https://www.douyin.com/${subKind === 'note' ? 'note' : 'video'}/${awemeId}`,
    images: [],
    variants,
    audio: audioObj || musicAudio,
    note: anyMerge
      ? '部分高清档位为音画分离流，点击下载将自动通过 FFmpeg 合并为有声 MP4。'
      : '已去除抖音水印，MP4 直链自带声音，可直接在线预览或下载。'
  };
}

async function resolveDouyin(detectedInput, mediaStore) {
  let detected = detectedInput;
  if (detected.kind === 'douyin-short') {
    const expandedUrl = await expandDouyinShortUrl(detected.url);
    detected = detectPlatform(expandedUrl);
    if (detected.kind !== 'douyin') {
      throw new Error('抖音短链接展开后未识别到有效视频 ID：' + expandedUrl);
    }
  }

  const awemeId = detected.id;
  const subKind = detected.subKind || 'video';

  // 参考 FatFishDownload：抖音完整的清晰度阶梯（1080P / 2K / 4K、H.264 / H.265、DASH 独立音轨）
  // 只出现在网页自己发出的带签名 /aweme/v1/web/aweme/detail/ 响应里；
  // slidesinfo / 分享页接口只返回一档低码率的 adapt 流，所以浏览器捕获作为首选，HTTP 接口作为兜底。
  let item = null;
  if (subKind === 'note') {
    item = await fetchViaSlidesInfo(awemeId, subKind);
    if (!item) item = await fetchViaHeadlessCdp(awemeId, subKind);
  } else {
    item = await fetchViaHeadlessCdp(awemeId, subKind);
    if (!item) item = await fetchViaSlidesInfo(awemeId, subKind);
  }
  if (!item) {
    item = await fetchViaRouterData(awemeId, subKind);
  }
  if (!item) {
    throw new Error('抖音解析失败：未能获取到作品数据（可能该视频已下架、设为私密或触发了风控）');
  }

  return normalizeDouyinDetail(item, subKind, awemeId, mediaStore);
}

module.exports = {
  resolveDouyin,
  normalizeDouyinDetail
};
