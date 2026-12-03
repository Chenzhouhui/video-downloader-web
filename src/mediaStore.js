'use strict';

const crypto = require('crypto');
const { Readable } = require('stream');
const { sanitizeFilename } = require('./parsers/detect');

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000; // 2 小时

function createMediaStore(ttlMs = DEFAULT_TTL_MS) {
  /** @type {Map<string, { url: string, backupUrls: string[], referer: string, ua: string, contentTypeHint: string, expiresAt: number }>} */
  const store = new Map();

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [token, entry] of store.entries()) {
      if (entry.expiresAt <= now) {
        store.delete(token);
      }
    }
  }, 5 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();

  function registerMedia({ url, backupUrls = [], referer = '', ua = '', contentTypeHint = '' }) {
    if (!url || !/^https?:\/\//i.test(url)) return '';
    const token = crypto.randomBytes(16).toString('hex');
    const cleanBackups = Array.isArray(backupUrls)
      ? backupUrls.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u) && u !== url)
      : [];
    store.set(token, {
      url,
      backupUrls: cleanBackups,
      referer: referer || '',
      ua: ua || '',
      contentTypeHint: contentTypeHint || '',
      expiresAt: Date.now() + ttlMs
    });
    return token;
  }

  function getMedia(token) {
    if (!token) return null;
    const entry = store.get(token);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      store.delete(token);
      return null;
    }
    return entry;
  }

  function buildUpstreamHeaders(entry, extra = {}) {
    const headers = {};
    if (entry.ua) headers['User-Agent'] = entry.ua;
    if (entry.referer) headers['Referer'] = entry.referer;
    return Object.assign(headers, extra);
  }

  /**
   * 尝试请求主源或备用源，自动处理防盗链头和 Range 透传
   */
  async function fetchWithBackups(entry, extraHeaders = {}, externalSignal = null, timeoutMs = 20000) {
    const candidates = [entry.url, ...entry.backupUrls];
    let lastError = null;

    for (const targetUrl of candidates) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(new Error('Upstream request timeout')), timeoutMs);
      const onExternalAbort = () => controller.abort(new Error('Client aborted'));
      if (externalSignal) {
        if (externalSignal.aborted) {
          clearTimeout(timeoutId);
          throw new Error('Client aborted');
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      try {
        const res = await fetch(targetUrl, {
          method: 'GET',
          headers: buildUpstreamHeaders(entry, extraHeaders),
          redirect: 'follow',
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

        if (res.ok || res.status === 206) {
          return res;
        }
        lastError = new Error(`Upstream HTTP ${res.status}`);
        try {
          if (res.body) await res.body.cancel();
        } catch (_) {}
      } catch (err) {
        clearTimeout(timeoutId);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
        lastError = err;
        if (externalSignal && externalSignal.aborted) throw err;
      }
    }

    throw lastError || new Error('All media sources failed');
  }

  async function proxyStream(req, res, token, query = {}) {
    const entry = getMedia(token);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: '媒体链接已过期或不存在，请重新解析' }));
      return;
    }

    const reqAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) reqAbort.abort();
    });

    const extraHeaders = {};
    if (req.headers.range) {
      extraHeaders.Range = req.headers.range;
    }

    let upstream;
    try {
      upstream = await fetchWithBackups(entry, extraHeaders, reqAbort.signal);
    } catch (err) {
      if (reqAbort.signal.aborted) return;
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '拉取媒体流失败：' + (err.message || String(err)) }));
      }
      return;
    }

    const outHeaders = {};
    const ct = upstream.headers.get('content-type') || entry.contentTypeHint || 'application/octet-stream';
    outHeaders['Content-Type'] = ct;

    const cl = upstream.headers.get('content-length');
    if (cl) outHeaders['Content-Length'] = cl;

    const cr = upstream.headers.get('content-range');
    if (cr) outHeaders['Content-Range'] = cr;

    const ar = upstream.headers.get('accept-ranges');
    outHeaders['Accept-Ranges'] = ar || 'bytes';
    outHeaders['Cache-Control'] = 'private, max-age=300';

    if (query.download === '1') {
      const rawName = sanitizeFilename(query.filename || 'video', 'video');
      const extMatch = rawName.match(/\.[a-z0-9]{2,5}$/i);
      let finalName = rawName;
      if (!extMatch) {
        if (/audio/i.test(ct)) finalName += '.m4a';
        else if (/image\/jpeg/i.test(ct)) finalName += '.jpg';
        else if (/image\/png/i.test(ct)) finalName += '.png';
        else if (/image\/webp/i.test(ct)) finalName += '.webp';
        else finalName += '.mp4';
      }
      const asciiFallback = finalName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      const encoded = encodeURIComponent(finalName);
      outHeaders['Content-Disposition'] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
    }

    res.writeHead(upstream.status, outHeaders);

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.pipe(res);
  }

  return {
    registerMedia,
    getMedia,
    fetchWithBackups,
    proxyStream
  };
}

module.exports = {
  createMediaStore
};
