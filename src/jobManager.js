'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Readable } = require('stream');
const { sanitizeFilename } = require('./parsers/detect');

const TMP_ROOT = path.join(__dirname, '..', 'data', 'tmp');
const JOB_TTL_MS = 2 * 60 * 60 * 1000;

function createJobManager(mediaStore) {
  /** @type {Map<string, any>} */
  const jobs = new Map();

  // 启动时清理遗留临时目录
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    fs.mkdirSync(TMP_ROOT, { recursive: true });
  } catch (_) {}

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, job] of jobs.entries()) {
      if (job.status !== 'downloading' && job.status !== 'merging' && now - job.updatedAt > JOB_TTL_MS) {
        try {
          fs.rmSync(job.dir, { recursive: true, force: true });
        } catch (_) {}
        jobs.delete(id);
      }
    }
  }, 5 * 60 * 1000);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  function publicJobView(job) {
    return {
      id: job.id,
      title: job.title,
      quality: job.quality,
      filename: job.filename,
      status: job.status, // downloading | merging | completed | failed | cancelled
      phaseText: job.phaseText,
      progress: job.progress,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      speedBytesPerSec: job.speedBytesPerSec,
      outputSize: job.outputSize,
      error: job.error,
      downloadUrl: job.status === 'completed' ? `/api/jobs/${job.id}/file` : '',
      createdAt: job.createdAt,
      updatedAt: job.updatedAt
    };
  }

  async function downloadStreamToFile(entry, destPath, signal, onProgress) {
    const res = await mediaStore.fetchWithBackups(entry, {}, signal, 30000);
    const total = Number(res.headers.get('content-length')) || 0;
    let received = 0;

    if (!res.body) {
      throw new Error('上游返回空响应体');
    }

    await new Promise((resolve, reject) => {
      const fileStream = fs.createWriteStream(destPath);
      const nodeStream = Readable.fromWeb(res.body);

      const onAbort = () => {
        nodeStream.destroy(new Error('任务已取消'));
        fileStream.destroy();
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });

      nodeStream.on('data', (chunk) => {
        received += chunk.length;
        onProgress(received, total);
      });

      nodeStream.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        fileStream.destroy();
        reject(err);
      });

      fileStream.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        nodeStream.destroy();
        reject(err);
      });

      fileStream.on('finish', () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });

      nodeStream.pipe(fileStream);
    });

    return { received, total: total || received };
  }

  function runFfmpegMux(videoPath, audioPath, outputPath, signal) {
    return new Promise((resolve, reject) => {
      const args = [
        '-y',
        '-i', videoPath,
        '-i', audioPath,
        '-c', 'copy',
        '-movflags', '+faststart',
        outputPath
      ];
      const proc = spawn('ffmpeg', args, { windowsHide: true });
      let stderr = '';
      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
        if (stderr.length > 4000) stderr = stderr.slice(-4000);
      });

      const onAbort = () => {
        try {
          proc.kill('SIGKILL');
        } catch (_) {}
      };
      signal.addEventListener('abort', onAbort, { once: true });

      proc.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(new Error('调用 ffmpeg 失败：' + err.message));
      });

      proc.on('close', (code) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(new Error('任务已取消'));
          return;
        }
        if (code === 0 && fs.existsSync(outputPath)) {
          resolve();
        } else {
          reject(new Error(`FFmpeg 合并失败 (code=${code}): ${stderr.split('\n').slice(-4).join(' ').trim()}`));
        }
      });
    });
  }

  async function processJob(job, videoEntry, audioEntry) {
    const videoFile = path.join(job.dir, 'video.m4s');
    const audioFile = path.join(job.dir, 'audio.m4s');
    const outputFile = path.join(job.dir, 'output.mp4');

    let videoLoaded = 0;
    let videoTotal = 0;
    let audioLoaded = 0;
    let audioTotal = 0;
    let lastTickTime = Date.now();
    let lastTickBytes = 0;

    const updateDownloadProgress = () => {
      const now = Date.now();
      const loaded = videoLoaded + audioLoaded;
      const total = (videoTotal || 0) + (audioTotal || 0);
      job.downloadedBytes = loaded;
      job.totalBytes = total;
      if (total > 0) {
        job.progress = Math.min(92, Math.round((loaded / total) * 92));
      }
      const dt = (now - lastTickTime) / 1000;
      if (dt >= 0.4) {
        job.speedBytesPerSec = Math.max(0, Math.round((loaded - lastTickBytes) / dt));
        lastTickTime = now;
        lastTickBytes = loaded;
      }
      job.updatedAt = now;
    };

    try {
      await Promise.all([
        downloadStreamToFile(videoEntry, videoFile, job.abort.signal, (loaded, total) => {
          videoLoaded = loaded;
          videoTotal = total;
          updateDownloadProgress();
        }),
        downloadStreamToFile(audioEntry, audioFile, job.abort.signal, (loaded, total) => {
          audioLoaded = loaded;
          audioTotal = total;
          updateDownloadProgress();
        })
      ]);

      if (job.abort.signal.aborted) throw new Error('任务已取消');

      job.status = 'merging';
      job.phaseText = 'FFmpeg 正在无损合并音画...';
      job.progress = 95;
      job.speedBytesPerSec = 0;
      job.updatedAt = Date.now();

      await runFfmpegMux(videoFile, audioFile, outputFile, job.abort.signal);

      // 删除中间分片文件释放空间
      try { fs.unlinkSync(videoFile); } catch (_) {}
      try { fs.unlinkSync(audioFile); } catch (_) {}

      const stat = fs.statSync(outputFile);
      job.outputPath = outputFile;
      job.outputSize = stat.size;
      job.status = 'completed';
      job.phaseText = '合并完成，可以保存';
      job.progress = 100;
      job.updatedAt = Date.now();
    } catch (err) {
      if (job.status !== 'cancelled') {
        job.status = job.abort.signal.aborted ? 'cancelled' : 'failed';
        job.phaseText = job.status === 'cancelled' ? '已取消' : '处理失败';
        job.error = err.message || String(err);
      }
      job.speedBytesPerSec = 0;
      job.updatedAt = Date.now();
      try {
        fs.rmSync(job.dir, { recursive: true, force: true });
      } catch (_) {}
    }
  }

  function createJob({ videoToken, audioToken, title, quality }) {
    const videoEntry = mediaStore.getMedia(videoToken);
    const audioEntry = mediaStore.getMedia(audioToken);
    if (!videoEntry || !audioEntry) {
      throw new Error('视频或音频流令牌已过期，请重新解析链接后再试');
    }

    const id = 'job_' + crypto.randomBytes(8).toString('hex');
    const dir = path.join(TMP_ROOT, id);
    fs.mkdirSync(dir, { recursive: true });

    const baseName = sanitizeFilename(title, 'video');
    const qSuffix = quality ? '_' + sanitizeFilename(quality, '') : '';
    const filename = `${baseName}${qSuffix}.mp4`;

    const job = {
      id,
      dir,
      title: title || '视频合并任务',
      quality: quality || '',
      filename,
      status: 'downloading',
      phaseText: '正在下载视频与音频流...',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBytesPerSec: 0,
      outputPath: '',
      outputSize: 0,
      error: '',
      abort: new AbortController(),
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    jobs.set(id, job);
    // 异步启动后台下载合并
    processJob(job, videoEntry, audioEntry);

    return publicJobView(job);
  }

  function getJob(id) {
    const job = jobs.get(id);
    return job ? publicJobView(job) : null;
  }

  function listJobs() {
    return [...jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20)
      .map(publicJobView);
  }

  function cancelJob(id) {
    const job = jobs.get(id);
    if (!job) return false;
    if (job.status === 'downloading' || job.status === 'merging') {
      job.status = 'cancelled';
      job.phaseText = '已取消';
      job.abort.abort();
    } else {
      try {
        fs.rmSync(job.dir, { recursive: true, force: true });
      } catch (_) {}
      jobs.delete(id);
    }
    return true;
  }

  function streamJobFile(req, res, id) {
    const job = jobs.get(id);
    if (!job || job.status !== 'completed' || !job.outputPath || !fs.existsSync(job.outputPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: '合并文件不存在或已过期' }));
      return;
    }

    const stat = fs.statSync(job.outputPath);
    const total = stat.size;
    const asciiFallback = job.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const encoded = encodeURIComponent(job.filename);
    const commonHeaders = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
    };

    const range = req.headers.range;
    if (range) {
      const m = range.match(/bytes=(\d*)-(\d*)/);
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        res.writeHead(206, Object.assign(commonHeaders, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(end - start + 1)
        }));
        fs.createReadStream(job.outputPath, { start, end }).pipe(res);
        return;
      }
    }

    res.writeHead(200, Object.assign(commonHeaders, {
      'Content-Length': String(total)
    }));
    fs.createReadStream(job.outputPath).pipe(res);
  }

  return {
    createJob,
    getJob,
    listJobs,
    cancelJob,
    streamJobFile
  };
}

module.exports = {
  createJobManager
};
