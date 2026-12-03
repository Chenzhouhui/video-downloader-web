'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { detectPlatform } = require('./src/parsers/detect');
const { resolveDouyin } = require('./src/parsers/douyin');
const {
  resolveBilibili,
  getAuthStatus,
  generateLoginQr,
  pollLoginQr,
  saveManualCookie,
  clearCookie,
  performCookieRefresh,
  maybeAutoRefreshCookie
} = require('./src/parsers/bilibili');
const { createMediaStore } = require('./src/mediaStore');
const { createJobManager } = require('./src/jobManager');

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const mediaStore = createMediaStore();
const jobManager = createJobManager(mediaStore);

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch (_) {
    sendJson(res, 400, { ok: false, error: '无效路径' });
    return;
  }
  const safePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { ok: false, error: '禁止访问' });
    return;
  }
  if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
    sendJson(res, 404, { ok: false, error: '页面不存在' });
    return;
  }
  const ext = path.extname(safePath).toLowerCase();
  const isAppAsset = ext === '.html' || ext === '.css' || ext === '.js';
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': isAppAsset ? 'no-cache' : 'public, max-age=300'
  });
  fs.createReadStream(safePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const method = (req.method || 'GET').toUpperCase();
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    // 1. 健康检查
    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, time: Date.now() });
      return;
    }

    // 2. 链接解析主接口
    if (method === 'POST' && pathname === '/api/parse') {
      const body = await readJsonBody(req);
      const rawText = String(body.text || body.url || '').trim();
      const page = body.page ? Number(body.page) : undefined;
      if (!rawText) {
        sendJson(res, 400, { ok: false, error: '请先输入抖音或 B 站视频链接 / 分享口令' });
        return;
      }

      const detected = detectPlatform(rawText, page);
      if (detected.kind === 'douyin' || detected.kind === 'douyin-short') {
        const result = await resolveDouyin(detected, mediaStore);
        sendJson(res, 200, { ok: true, result });
        return;
      }
      if (detected.kind === 'bilibili' || detected.kind === 'bilibili-short') {
        const result = await resolveBilibili(detected, mediaStore);
        sendJson(res, 200, { ok: true, result });
        return;
      }

      sendJson(res, 400, {
        ok: false,
        error: '暂未识别该链接：请粘贴抖音分享链接/口令（v.douyin.com、douyin.com）或 B 站视频链接/BV号（b23.tv、bilibili.com、BV...）'
      });
      return;
    }

    // 3. 安全流媒体代理（封面 / 预览 / 无水印或直链下载）
    if (method === 'GET' && pathname.startsWith('/api/stream/')) {
      const token = pathname.slice('/api/stream/'.length);
      if (!/^[a-f0-9]{16,64}$/i.test(token)) {
        sendJson(res, 400, { ok: false, error: '无效的媒体令牌' });
        return;
      }
      const query = {
        download: urlObj.searchParams.get('download') || '',
        filename: urlObj.searchParams.get('filename') || ''
      };
      await mediaStore.proxyStream(req, res, token, query);
      return;
    }

    // 4. FFmpeg 合并任务接口
    if (method === 'POST' && pathname === '/api/jobs') {
      const body = await readJsonBody(req);
      const job = jobManager.createJob({
        videoToken: body.videoToken,
        audioToken: body.audioToken,
        title: body.title,
        quality: body.quality
      });
      sendJson(res, 201, { ok: true, job });
      return;
    }

    if (method === 'GET' && pathname === '/api/jobs') {
      sendJson(res, 200, { ok: true, jobs: jobManager.listJobs() });
      return;
    }

    if (pathname.startsWith('/api/jobs/')) {
      const rest = pathname.slice('/api/jobs/'.length);
      if (method === 'GET' && rest.endsWith('/file')) {
        const jobId = rest.slice(0, -'/file'.length);
        jobManager.streamJobFile(req, res, jobId);
        return;
      }
      const jobId = rest;
      if (method === 'GET') {
        const job = jobManager.getJob(jobId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '任务不存在' });
          return;
        }
        sendJson(res, 200, { ok: true, job });
        return;
      }
      if (method === 'DELETE') {
        const ok = jobManager.cancelJob(jobId);
        sendJson(res, ok ? 200 : 404, { ok });
        return;
      }
    }

    // 5. B 站登录与高画质 Cookie 管理
    if (method === 'GET' && pathname === '/api/bili/auth/status') {
      const status = await getAuthStatus();
      sendJson(res, 200, Object.assign({ ok: true }, status));
      return;
    }

    if (method === 'GET' && pathname === '/api/bili/auth/qrcode') {
      const qr = await generateLoginQr();
      sendJson(res, 200, Object.assign({ ok: true }, qr));
      return;
    }

    if (method === 'GET' && pathname === '/api/bili/auth/poll') {
      const qrcodeKey = urlObj.searchParams.get('qrcode_key') || '';
      const pollRes = await pollLoginQr(qrcodeKey);
      sendJson(res, 200, Object.assign({ ok: true }, pollRes));
      return;
    }

    if (method === 'POST' && pathname === '/api/bili/auth/cookie') {
      const body = await readJsonBody(req);
      const authRes = await saveManualCookie(body.cookie || '', body.refreshToken || '');
      sendJson(res, 200, Object.assign({ ok: true }, authRes));
      return;
    }

    if (method === 'POST' && pathname === '/api/bili/auth/refresh') {
      const body = await readJsonBody(req);
      const refreshRes = await performCookieRefresh(Boolean(body.force));
      sendJson(res, 200, Object.assign({ ok: true }, refreshRes));
      return;
    }

    if (method === 'DELETE' && pathname === '/api/bili/auth') {
      const cleared = await clearCookie();
      sendJson(res, 200, Object.assign({ ok: true }, cleared));
      return;
    }

    // 6. 静态页面资源
    if (method === 'GET' && !pathname.startsWith('/api/')) {
      serveStatic(req, res, pathname);
      return;
    }

    sendJson(res, 404, { ok: false, error: '接口不存在' });
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: err.message || '服务器内部错误' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Video Downloader Web server running at http://${HOST}:${PORT}`);
  maybeAutoRefreshCookie({ onStartup: true }).catch(() => {});
  const timer = setInterval(() => {
    maybeAutoRefreshCookie().catch(() => {});
  }, 6 * 60 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
});
