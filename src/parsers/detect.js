'use strict';

/**
 * 清理并截取合法的文件名（兼容 Windows / macOS / Linux）
 */
function sanitizeFilename(name, fallback = 'video') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned) return fallback;
  return cleaned.slice(0, 80);
}

/**
 * 竖屏视频按短边计算清晰度档位（例如 720x1280 记为 720p）
 */
function qualityHeight(w, h) {
  const W = Number(w) || 0;
  const H = Number(h) || 0;
  if (W > 0 && H > 0) return Math.min(W, H);
  return Math.max(W, H);
}

function normalizeBv(s) {
  const v = String(s || '');
  return /^bv/i.test(v) ? 'BV' + v.slice(2) : v;
}

function trimSlashes(s) {
  return String(s || '').replace(/^\/+|\/+$/g, '');
}

function pageOfUrl(u) {
  const p = Number(u.searchParams.get('p'));
  return Number.isFinite(p) && p > 0 ? Math.floor(p) : 1;
}

/**
 * 从混杂分享文案（口令）中提取目标链接或 B 站裸 ID
 */
function extractUrlOrId(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';

  const urlMatch = text.match(/https?:\/\/[^\s"'<>【】《》，。；：！？、“”‘’（）]+/i);
  if (urlMatch) {
    return urlMatch[0].replace(/[,.;:!?]+$/, '');
  }

  const bvMatch = text.match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?=$|[^0-9A-Za-z])/i);
  if (bvMatch) {
    return 'https://www.bilibili.com/video/' + normalizeBv(bvMatch[1]);
  }

  const avMatch = text.match(/(?:^|[^0-9A-Za-z])(av\d+)(?=$|[^0-9A-Za-z])/i);
  if (avMatch) {
    return 'https://www.bilibili.com/video/' + avMatch[1].toLowerCase();
  }

  // 处理未带协议头的短链或域名
  const bareMatch = text.match(/(?:^|\s)((?:v\.douyin\.com|b23\.tv|(?:www\.|m\.)?(?:douyin|iesdouyin|bilibili)\.com)\/[^\s"'<>【】《》，。；：！？]+)/i);
  if (bareMatch) {
    return 'https://' + bareMatch[1].replace(/[,.;:!?]+$/, '');
  }

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(text)) {
    return 'https://' + text;
  }

  return text;
}

/**
 * 识别链接所属平台及关键 ID
 */
function detectPlatform(rawText, overridePage) {
  const input = extractUrlOrId(rawText);
  if (!input) return { kind: 'unknown', raw: String(rawText || '') };

  let u;
  try {
    u = new URL(input);
  } catch (_) {
    return { kind: 'unknown', raw: String(rawText || ''), input };
  }

  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  if (host === 'v.douyin.com') {
    const code = trimSlashes(path);
    if (!code) return { kind: 'unknown', url: u.href };
    return { kind: 'douyin-short', code, url: u.href };
  }

  if (/(^|\.)douyin\.com$/.test(host) || /(^|\.)iesdouyin\.com$/.test(host)) {
    const m = path.match(/\/(?:share\/)?(video|note|slides)\/(\d{6,})/);
    if (m) {
      return {
        kind: 'douyin',
        id: m[2],
        subKind: m[1] === 'video' ? 'video' : 'note',
        url: u.href
      };
    }
    const modalId = u.searchParams.get('modal_id') || u.searchParams.get('vid') || '';
    if (/^\d{6,}$/.test(modalId)) {
      return { kind: 'douyin', id: modalId, subKind: 'video', url: u.href };
    }
    return { kind: 'unknown', url: u.href };
  }

  if (host === 'b23.tv') {
    const code = trimSlashes(path);
    if (!code) return { kind: 'unknown', url: u.href };
    // b23.tv 也有可能直接带 /BVxxx
    const bvDirect = code.match(/^(BV[0-9A-Za-z]{10})$/i);
    if (bvDirect) {
      return {
        kind: 'bilibili',
        bvid: normalizeBv(bvDirect[1]),
        page: overridePage ? Number(overridePage) || 1 : pageOfUrl(u),
        url: 'https://www.bilibili.com/video/' + normalizeBv(bvDirect[1])
      };
    }
    return { kind: 'bilibili-short', code, url: u.href, page: overridePage ? Number(overridePage) || 1 : pageOfUrl(u) };
  }

  if (/(^|\.)bilibili\.com$/.test(host)) {
    const page = overridePage ? Number(overridePage) || 1 : pageOfUrl(u);
    const bv = path.match(/\/(?:s\/)?video\/(BV[0-9A-Za-z]{10})/i);
    if (bv) {
      return { kind: 'bilibili', bvid: normalizeBv(bv[1]), page, url: u.href };
    }
    const av = path.match(/\/(?:s\/)?video\/av(\d+)/i);
    if (av) {
      return { kind: 'bilibili', aid: Number(av[1]), page, url: u.href };
    }
    return { kind: 'unknown', url: u.href };
  }

  return { kind: 'unknown', url: u.href };
}

module.exports = {
  sanitizeFilename,
  qualityHeight,
  normalizeBv,
  extractUrlOrId,
  detectPlatform
};
