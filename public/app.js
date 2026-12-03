'use strict';

(function () {
  const HISTORY_KEY = 'vdw_history_v1';

  const els = {
    linkInput: document.getElementById('linkInput'),
    detectedBadge: document.getElementById('detectedBadge'),
    pasteBtn: document.getElementById('pasteBtn'),
    clearBtn: document.getElementById('clearBtn'),
    parseBtn: document.getElementById('parseBtn'),
    parseSpinner: document.getElementById('parseSpinner'),
    parseBtnText: document.getElementById('parseBtnText'),
    errorBanner: document.getElementById('errorBanner'),
    errorText: document.getElementById('errorText'),
    errorCloseBtn: document.getElementById('errorCloseBtn'),
    resultSection: document.getElementById('resultSection'),
    resCover: document.getElementById('resCover'),
    resDuration: document.getElementById('resDuration'),
    resSourceBadge: document.getElementById('resSourceBadge'),
    resFeatureBadge: document.getElementById('resFeatureBadge'),
    resTitle: document.getElementById('resTitle'),
    resAvatar: document.getElementById('resAvatar'),
    resAuthor: document.getElementById('resAuthor'),
    resPageLink: document.getElementById('resPageLink'),
    resNote: document.getElementById('resNote'),
    quickActions: document.getElementById('quickActions'),
    pagesSection: document.getElementById('pagesSection'),
    pagesList: document.getElementById('pagesList'),
    previewSection: document.getElementById('previewSection'),
    previewQualityHint: document.getElementById('previewQualityHint'),
    videoPlayer: document.getElementById('videoPlayer'),
    gallerySection: document.getElementById('gallerySection'),
    galleryGrid: document.getElementById('galleryGrid'),
    downloadAllImagesBtn: document.getElementById('downloadAllImagesBtn'),
    variantsSection: document.getElementById('variantsSection'),
    variantsList: document.getElementById('variantsList'),
    audioSection: document.getElementById('audioSection'),
    audioRow: document.getElementById('audioRow'),
    jobsSection: document.getElementById('jobsSection'),
    jobsList: document.getElementById('jobsList'),
    historySection: document.getElementById('historySection'),
    historyList: document.getElementById('historyList'),
    clearHistoryBtn: document.getElementById('clearHistoryBtn'),
    biliAuthBtn: document.getElementById('biliAuthBtn'),
    biliAuthDot: document.getElementById('biliAuthDot'),
    biliAuthLabel: document.getElementById('biliAuthLabel'),
    authModal: document.getElementById('authModal'),
    authModalClose: document.getElementById('authModalClose'),
    authLoggedInBox: document.getElementById('authLoggedInBox'),
    modalUserName: document.getElementById('modalUserName'),
    modalUserMeta: document.getElementById('modalUserMeta'),
    modalRefreshStatus: document.getElementById('modalRefreshStatus'),
    checkRefreshBtn: document.getElementById('checkRefreshBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    authLoginTabs: document.getElementById('authLoginTabs'),
    qrBox: document.getElementById('qrBox'),
    qrStatusText: document.getElementById('qrStatusText'),
    refreshQrBtn: document.getElementById('refreshQrBtn'),
    cookieInput: document.getElementById('cookieInput'),
    refreshTokenInput: document.getElementById('refreshTokenInput'),
    saveCookieBtn: document.getElementById('saveCookieBtn'),
    toast: document.getElementById('toast')
  };

  let currentResult = null;
  let currentRawInput = '';
  let toastTimer = null;
  let jobPollTimer = null;
  let qrPollTimer = null;
  let currentQrKey = '';
  const autoDownloadedJobs = new Set();

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2400);
  }

  function showError(msg) {
    els.errorText.textContent = msg;
    els.errorBanner.hidden = false;
  }

  function hideError() {
    els.errorBanner.hidden = true;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function formatBytes(bytes) {
    const b = Number(bytes) || 0;
    if (!b) return '';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
    return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function formatBitrate(bps) {
    const n = Number(bps) || 0;
    if (!n) return '';
    return Math.round(n / 1000) + ' kbps';
  }

  function updateDetectedBadge(text) {
    const s = String(text || '');
    if (/douyin\.com|iesdouyin\.com/i.test(s)) {
      els.detectedBadge.className = 'platform-badge douyin';
      els.detectedBadge.textContent = '已识别：抖音链接';
    } else if (/bilibili\.com|b23\.tv|\bBV[0-9A-Za-z]{10}\b|\bav\d+\b/i.test(s)) {
      els.detectedBadge.className = 'platform-badge bilibili';
      els.detectedBadge.textContent = '已识别：B 站链接';
    } else {
      els.detectedBadge.className = 'platform-badge neutral';
      els.detectedBadge.textContent = '自动识别抖音 / B站';
    }
  }

  function triggerFileDownload(url, filename) {
    const sep = url.includes('?') ? '&' : '?';
    const fullUrl = filename ? `${url}${sep}download=1&filename=${encodeURIComponent(filename)}` : url;
    const a = document.createElement('a');
    a.href = fullUrl;
    a.download = filename || '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function setParsingState(loading) {
    els.parseBtn.disabled = loading;
    els.parseSpinner.hidden = !loading;
    els.parseBtnText.textContent = loading ? '正在解析...' : '立即解析';
  }

  async function parseLink(rawText, page) {
    const text = String(rawText || '').trim();
    if (!text) {
      showError('请先输入抖音或 B 站链接 / 分享口令');
      return;
    }
    hideError();
    setParsingState(true);
    try {
      const res = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, page })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error((json && json.error) || '解析失败');
      }
      currentRawInput = text;
      currentResult = json.result;
      renderResult(json.result);
      saveHistory({
        title: json.result.title,
        source: json.result.source,
        rawText: text,
        time: Date.now()
      });
    } catch (err) {
      showError(err.message || '解析请求失败');
    } finally {
      setParsingState(false);
    }
  }

  function renderResult(r) {
    els.resultSection.hidden = false;
    els.resCover.removeAttribute('src');
    if (r.cover) {
      els.resCover.src = r.cover;
    }
    const dur = formatDuration(r.duration);
    if (dur) {
      els.resDuration.textContent = dur;
      els.resDuration.hidden = false;
    } else {
      els.resDuration.hidden = true;
    }

    if (r.source === 'douyin') {
      els.resSourceBadge.className = 'platform-badge douyin';
      els.resSourceBadge.textContent = '抖音';
      els.resFeatureBadge.textContent = r.isImagePost ? '无水印图集' : '无水印解析';
    } else {
      els.resSourceBadge.className = 'platform-badge bilibili';
      els.resSourceBadge.textContent = '哔哩哔哩';
      els.resFeatureBadge.textContent = '高清解析';
    }

    els.resTitle.textContent = r.title || '未命名视频';
    if (r.avatar) {
      els.resAvatar.src = r.avatar;
      els.resAvatar.hidden = false;
    } else {
      els.resAvatar.hidden = true;
    }
    els.resAuthor.textContent = r.author ? `@${r.author}` : '';
    els.resPageLink.href = r.pageUrl || '#';

    if (r.note) {
      els.resNote.textContent = r.note;
      els.resNote.hidden = false;
    } else {
      els.resNote.hidden = true;
    }

    // 快捷按钮
    els.quickActions.innerHTML = '';
    if (!r.isImagePost && Array.isArray(r.variants) && r.variants.length) {
      const top = r.variants[0];
      const quickBtn = document.createElement('button');
      quickBtn.type = 'button';
      quickBtn.className = 'btn btn-primary btn-sm';
      quickBtn.textContent = `一键下载最高画质 (${top.quality}${top.merge ? ' · 自动合并' : ''})`;
      quickBtn.addEventListener('click', () => startVariantDownload(r, top));
      els.quickActions.appendChild(quickBtn);
    }
    if (r.cover) {
      const coverBtn = document.createElement('button');
      coverBtn.type = 'button';
      coverBtn.className = 'btn btn-secondary btn-sm';
      coverBtn.textContent = '保存封面图';
      coverBtn.addEventListener('click', () => triggerFileDownload(r.cover, `${r.title || 'cover'}_cover.jpg`));
      els.quickActions.appendChild(coverBtn);
    }

    // 多P选集
    if (Array.isArray(r.pages) && r.pages.length > 1) {
      els.pagesSection.hidden = false;
      els.pagesList.innerHTML = '';
      for (const p of r.pages) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'page-chip' + (p.page === r.activePage ? ' active' : '');
        chip.textContent = `P${p.page} ${p.part}`;
        chip.title = `P${p.page} ${p.part}`;
        chip.addEventListener('click', () => {
          if (p.page !== r.activePage) {
            parseLink(currentRawInput || r.pageUrl, p.page);
          }
        });
        els.pagesList.appendChild(chip);
      }
    } else {
      els.pagesSection.hidden = true;
    }

    // 在线预览区
    if (!r.isImagePost && Array.isArray(r.variants) && r.variants.length) {
      const isH264 = (v) => !/HEVC|AV1/i.test(v.codec || '');
      const previewCand =
        r.variants.find((v) => !v.merge && isH264(v)) ||
        r.variants.find((v) => !v.merge) ||
        r.variants.find(isH264) ||
        r.variants[0];
      els.previewSection.hidden = false;
      els.videoPlayer.src = previewCand.url;
      els.previewQualityHint.textContent = previewCand.merge
        ? `当前预览：${previewCand.quality} 画面轨（下载时会自动合并声音）`
        : `当前预览：${previewCand.quality} 有声直链`;
    } else {
      els.previewSection.hidden = true;
      els.videoPlayer.removeAttribute('src');
      els.videoPlayer.load();
    }

    // 图集画廊
    if (r.isImagePost && Array.isArray(r.images) && r.images.length) {
      els.gallerySection.hidden = false;
      els.galleryGrid.innerHTML = '';
      r.images.forEach((img, idx) => {
        const card = document.createElement('div');
        card.className = 'gallery-card';

        const imageEl = document.createElement('img');
        imageEl.src = img.url;
        imageEl.alt = `图片 ${idx + 1}`;
        imageEl.loading = 'lazy';
        card.appendChild(imageEl);

        const actions = document.createElement('div');
        actions.className = 'gallery-card-actions';

        const dlImgBtn = document.createElement('button');
        dlImgBtn.type = 'button';
        dlImgBtn.className = 'btn btn-primary btn-sm';
        dlImgBtn.textContent = `下载图 ${idx + 1}`;
        dlImgBtn.addEventListener('click', () => {
          triggerFileDownload(img.url, `${r.title || 'douyin'}_${idx + 1}.jpg`);
        });
        actions.appendChild(dlImgBtn);

        if (img.liveVideoUrl) {
          const dlLiveBtn = document.createElement('button');
          dlLiveBtn.type = 'button';
          dlLiveBtn.className = 'btn btn-secondary btn-sm';
          dlLiveBtn.textContent = '实况视频';
          dlLiveBtn.addEventListener('click', () => {
            triggerFileDownload(img.liveVideoUrl, `${r.title || 'douyin'}_live_${idx + 1}.mp4`);
          });
          actions.appendChild(dlLiveBtn);
        }

        card.appendChild(actions);
        els.galleryGrid.appendChild(card);
      });
    } else {
      els.gallerySection.hidden = true;
      els.galleryGrid.innerHTML = '';
    }

    // 清晰度列表
    if (Array.isArray(r.variants) && r.variants.length) {
      els.variantsSection.hidden = false;
      els.variantsList.innerHTML = '';
      for (const v of r.variants) {
        const row = document.createElement('div');
        row.className = 'variant-item';

        const left = document.createElement('div');
        left.className = 'variant-left';

        const qTag = document.createElement('span');
        qTag.className = 'quality-tag';
        qTag.textContent = v.quality || '高清';
        left.appendChild(qTag);

        const meta = document.createElement('div');
        meta.className = 'variant-meta';
        const parts = [];
        if (v.codec) parts.push(v.codec);
        if (v.bandwidth) parts.push(formatBitrate(v.bandwidth));
        if (v.size) parts.push(formatBytes(v.size));
        meta.textContent = parts.join(' · ') || 'MP4 视频流';

        const typePill = document.createElement('span');
        typePill.className = 'type-pill ' + (v.merge ? 'merge' : 'direct');
        typePill.textContent = v.merge ? '音画合并' : '直链含声音';
        left.appendChild(typePill);
        left.appendChild(meta);

        const actions = document.createElement('div');
        actions.className = 'variant-actions';

        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'btn btn-ghost btn-sm';
        previewBtn.textContent = '预览';
        previewBtn.addEventListener('click', () => {
          els.videoPlayer.src = v.url;
          els.videoPlayer.play().catch(() => {});
          els.previewQualityHint.textContent = v.merge
            ? `当前预览：${v.quality} 画面轨（下载时会自动合并声音）`
            : `当前预览：${v.quality} 有声直链`;
          els.previewSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        actions.appendChild(previewBtn);

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-secondary btn-sm';
        copyBtn.textContent = '复制链接';
        copyBtn.addEventListener('click', async () => {
          const full = location.origin + v.url;
          try {
            await navigator.clipboard.writeText(full);
            showToast('已复制代理直链');
          } catch (_) {
            showToast('复制失败，请手动复制');
          }
        });
        actions.appendChild(copyBtn);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-primary btn-sm';
        dlBtn.textContent = v.merge ? '合并并下载' : '下载 MP4';
        dlBtn.addEventListener('click', () => startVariantDownload(r, v));
        actions.appendChild(dlBtn);

        row.appendChild(left);
        row.appendChild(actions);
        els.variantsList.appendChild(row);
      }
    } else {
      els.variantsSection.hidden = true;
      els.variantsList.innerHTML = '';
    }

    // 独立音频
    if (r.audio && r.audio.url) {
      els.audioSection.hidden = false;
      els.audioRow.innerHTML = '';

      const left = document.createElement('div');
      left.className = 'variant-left';
      const tag = document.createElement('span');
      tag.className = 'quality-tag';
      tag.textContent = '音频';
      const info = document.createElement('div');
      info.className = 'variant-meta';
      info.textContent = [r.audio.label || r.audio.title || '独立音轨', formatBitrate(r.audio.bitrate), formatBytes(r.audio.size)]
        .filter(Boolean)
        .join(' · ');
      left.appendChild(tag);
      left.appendChild(info);

      const dlAudioBtn = document.createElement('button');
      dlAudioBtn.type = 'button';
      dlAudioBtn.className = 'btn btn-secondary btn-sm';
      dlAudioBtn.textContent = '下载音频';
      const ext = r.audio.codecs === 'mp3' ? '.mp3' : '.m4a';
      dlAudioBtn.addEventListener('click', () => {
        triggerFileDownload(r.audio.url, `${r.title || 'audio'}${ext}`);
      });

      els.audioRow.appendChild(left);
      els.audioRow.appendChild(dlAudioBtn);
    } else {
      els.audioSection.hidden = true;
    }

    els.resultSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function startVariantDownload(result, variant) {
    if (!variant.merge || !variant.audioToken) {
      const filename = `${result.title || 'video'}_${variant.quality || 'hd'}.mp4`;
      triggerFileDownload(variant.url, filename);
      showToast('已开始下载视频');
      return;
    }

    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoToken: variant.token,
          audioToken: variant.audioToken,
          title: result.title || 'video',
          quality: variant.quality || ''
        })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error((json && json.error) || '创建合并任务失败');
      }
      showToast('已加入音画合并队列，完成后将自动下载');
      refreshJobs();
    } catch (err) {
      showError(err.message || '创建合并任务失败');
    }
  }

  async function refreshJobs() {
    try {
      const res = await fetch('/api/jobs');
      const json = await res.json();
      if (!json || !json.ok) return;
      renderJobs(json.jobs || []);
    } catch (_) {}
  }

  function renderJobs(jobs) {
    if (!jobs.length) {
      els.jobsSection.hidden = true;
      clearInterval(jobPollTimer);
      jobPollTimer = null;
      return;
    }

    els.jobsSection.hidden = false;
    els.jobsList.innerHTML = '';

    let hasActive = false;
    for (const job of jobs) {
      if (job.status === 'downloading' || job.status === 'merging') {
        hasActive = true;
      }
      if (job.status === 'completed' && job.downloadUrl && !autoDownloadedJobs.has(job.id)) {
        autoDownloadedJobs.add(job.id);
        triggerFileDownload(job.downloadUrl, job.filename);
      }

      const item = document.createElement('div');
      item.className = 'job-item';

      const top = document.createElement('div');
      top.className = 'job-top';
      const title = document.createElement('div');
      title.className = 'job-title';
      title.textContent = `${job.title}${job.quality ? ' [' + job.quality + ']' : ''}`;
      top.appendChild(title);

      const actions = document.createElement('div');
      actions.className = 'job-actions';
      if (job.status === 'completed' && job.downloadUrl) {
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn btn-primary btn-sm';
        saveBtn.textContent = '保存 MP4';
        saveBtn.addEventListener('click', () => triggerFileDownload(job.downloadUrl, job.filename));
        actions.appendChild(saveBtn);
      }
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-ghost btn-sm';
      cancelBtn.textContent = job.status === 'downloading' || job.status === 'merging' ? '取消' : '清除';
      cancelBtn.addEventListener('click', async () => {
        await fetch(`/api/jobs/${job.id}`, { method: 'DELETE' });
        refreshJobs();
      });
      actions.appendChild(cancelBtn);
      top.appendChild(actions);

      const track = document.createElement('div');
      track.className = 'progress-track';
      const fill = document.createElement('div');
      fill.className = 'progress-fill' + (job.status === 'completed' ? ' done' : job.status === 'failed' || job.status === 'cancelled' ? ' err' : '');
      fill.style.width = `${job.progress || 0}%`;
      track.appendChild(fill);

      const sub = document.createElement('div');
      sub.className = 'job-sub';
      const leftSub = document.createElement('span');
      leftSub.textContent = job.error ? `失败：${job.error}` : job.phaseText;
      const rightSub = document.createElement('span');
      if (job.status === 'completed' && job.outputSize) {
        rightSub.textContent = `100% · ${formatBytes(job.outputSize)}`;
      } else if (job.status === 'downloading') {
        const sizeText = job.totalBytes
          ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
          : formatBytes(job.downloadedBytes);
        const speedText = job.speedBytesPerSec ? ` · ${formatBytes(job.speedBytesPerSec)}/s` : '';
        rightSub.textContent = `${job.progress}% · ${sizeText}${speedText}`;
      } else {
        rightSub.textContent = `${job.progress || 0}%`;
      }
      sub.appendChild(leftSub);
      sub.appendChild(rightSub);

      item.appendChild(top);
      item.appendChild(track);
      item.appendChild(sub);
      els.jobsList.appendChild(item);
    }

    if (hasActive && !jobPollTimer) {
      jobPollTimer = setInterval(refreshJobs, 700);
    } else if (!hasActive && jobPollTimer) {
      clearInterval(jobPollTimer);
      jobPollTimer = null;
    }
  }

  // 历史记录
  function loadHistory() {
    try {
      const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory(item) {
    const list = loadHistory().filter((x) => x.rawText !== item.rawText);
    list.unshift(item);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 10)));
    renderHistory();
  }

  function renderHistory() {
    const list = loadHistory();
    if (!list.length) {
      els.historySection.hidden = true;
      return;
    }
    els.historySection.hidden = false;
    els.historyList.innerHTML = '';
    for (const item of list) {
      const row = document.createElement('div');
      row.className = 'history-item';

      const left = document.createElement('div');
      left.className = 'history-left';
      const badge = document.createElement('span');
      badge.className = 'platform-badge ' + (item.source === 'douyin' ? 'douyin' : 'bilibili');
      badge.textContent = item.source === 'douyin' ? '抖音' : 'B站';
      const title = document.createElement('span');
      title.className = 'history-title';
      title.textContent = item.title || item.rawText;
      left.appendChild(badge);
      left.appendChild(title);

      const action = document.createElement('span');
      action.className = 'hint-text';
      action.textContent = '重新解析';

      row.appendChild(left);
      row.appendChild(action);
      row.addEventListener('click', () => {
        els.linkInput.value = item.rawText;
        updateDetectedBadge(item.rawText);
        parseLink(item.rawText);
      });
      els.historyList.appendChild(row);
    }
  }

  function formatRelativeTime(ts) {
    const t = Number(ts) || 0;
    if (!t) return '尚未检测';
    const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
  }

  // B 站账号登录弹窗
  async function refreshBiliAuthStatus() {
    try {
      const res = await fetch('/api/bili/auth/status');
      const json = await res.json();
      if (!json || !json.ok) return;
      if (json.loggedIn && json.user) {
        const vip = json.user.vipStatus === 1 ? ' · 大会员' : '';
        const refreshTag = json.autoRefresh ? ' · 自动续期中' : '';
        els.biliAuthDot.className = 'auth-dot online';
        els.biliAuthLabel.textContent = `B站已登录：${json.user.uname}${vip}${refreshTag}`;
        els.authLoggedInBox.hidden = false;
        els.modalUserName.textContent = json.user.uname || 'B站用户';
        els.modalUserMeta.textContent = json.user.vipStatus === 1
          ? '大会员账号 · 已解锁 1080P+ / 4K / 杜比等最高画质'
          : '普通登录账号 · 已解锁 1080P / 1080P60 等高清画质';
        els.modalRefreshStatus.textContent = json.autoRefresh
          ? `已开启自动续期守护 · 上次检测：${formatRelativeTime(json.lastCheckedAt)}`
          : '未含 refresh_token（重新扫码可开启自动续期）';
        els.checkRefreshBtn.disabled = !json.autoRefresh;
      } else {
        els.biliAuthDot.className = 'auth-dot';
        els.biliAuthLabel.textContent = 'B站未登录 · 最高720P';
        els.authLoggedInBox.hidden = true;
      }
    } catch (_) {}
  }

  async function loadQrCode() {
    stopQrPoll();
    els.qrBox.innerHTML = '正在生成二维码...';
    els.qrStatusText.textContent = '请打开哔哩哔哩手机端扫一扫';
    try {
      const res = await fetch('/api/bili/auth/qrcode');
      const json = await res.json();
      if (!json || !json.ok) throw new Error((json && json.error) || '生成失败');
      els.qrBox.innerHTML = json.svg;
      currentQrKey = json.qrcodeKey;
      qrPollTimer = setInterval(pollQrStatus, 2000);
    } catch (err) {
      els.qrBox.textContent = '二维码加载失败';
      els.qrStatusText.textContent = err.message || '请点击刷新重试';
    }
  }

  async function pollQrStatus() {
    if (!currentQrKey) return;
    try {
      const res = await fetch(`/api/bili/auth/poll?qrcode_key=${encodeURIComponent(currentQrKey)}`);
      const json = await res.json();
      if (!json || !json.ok) return;
      if (json.status === 'scanned') {
        els.qrStatusText.textContent = '已扫码，请在手机上点击确认登录...';
      } else if (json.status === 'expired') {
        els.qrStatusText.textContent = '二维码已失效，请点击刷新二维码';
        stopQrPoll();
      } else if (json.status === 'confirmed') {
        stopQrPoll();
        await refreshBiliAuthStatus();
        closeAuthModal();
        showToast('B 站登录成功！重新解析即可获取超清画质');
      }
    } catch (_) {}
  }

  function stopQrPoll() {
    clearInterval(qrPollTimer);
    qrPollTimer = null;
  }

  function openAuthModal() {
    els.authModal.hidden = false;
    refreshBiliAuthStatus();
    const activeTab = document.querySelector('.tab-btn.active');
    if (activeTab && activeTab.dataset.tab === 'qr') {
      loadQrCode();
    }
  }

  function closeAuthModal() {
    stopQrPoll();
    els.authModal.hidden = true;
  }

  // 事件绑定
  els.linkInput.addEventListener('input', () => {
    updateDetectedBadge(els.linkInput.value);
  });

  els.linkInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      parseLink(els.linkInput.value);
    }
  });

  els.parseBtn.addEventListener('click', () => parseLink(els.linkInput.value));

  els.clearBtn.addEventListener('click', () => {
    els.linkInput.value = '';
    updateDetectedBadge('');
    hideError();
    els.linkInput.focus();
  });

  els.pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        showToast('剪贴板为空');
        return;
      }
      els.linkInput.value = text;
      updateDetectedBadge(text);
      parseLink(text);
    } catch (_) {
      showError('浏览器未授予读取剪贴板权限，请直接在输入框中 Ctrl+V 粘贴');
    }
  });

  document.querySelectorAll('.example-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sample = btn.dataset.sample || '';
      els.linkInput.value = sample;
      updateDetectedBadge(sample);
      parseLink(sample);
    });
  });

  els.errorCloseBtn.addEventListener('click', hideError);

  els.downloadAllImagesBtn.addEventListener('click', async () => {
    if (!currentResult || !Array.isArray(currentResult.images)) return;
    for (let i = 0; i < currentResult.images.length; i++) {
      triggerFileDownload(currentResult.images[i].url, `${currentResult.title || 'douyin'}_${i + 1}.jpg`);
      await new Promise((r) => setTimeout(r, 320));
    }
    showToast(`已触发下载全部 ${currentResult.images.length} 张图片`);
  });

  els.clearHistoryBtn.addEventListener('click', () => {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
  });

  els.biliAuthBtn.addEventListener('click', openAuthModal);
  els.authModalClose.addEventListener('click', closeAuthModal);
  els.authModal.addEventListener('click', (e) => {
    if (e.target === els.authModal) closeAuthModal();
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      document.getElementById('tabQr').hidden = tab !== 'qr';
      document.getElementById('tabCookie').hidden = tab !== 'cookie';
      if (tab === 'qr') loadQrCode();
      else stopQrPoll();
    });
  });

  els.refreshQrBtn.addEventListener('click', loadQrCode);

  els.saveCookieBtn.addEventListener('click', async () => {
    const cookie = els.cookieInput.value.trim();
    const refreshToken = els.refreshTokenInput ? els.refreshTokenInput.value.trim() : '';
    if (!cookie) {
      showToast('请先粘贴 Cookie 字符串');
      return;
    }
    els.saveCookieBtn.disabled = true;
    try {
      const res = await fetch('/api/bili/auth/cookie', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookie, refreshToken })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error((json && json.error) || 'Cookie 验证失败');
      }
      await refreshBiliAuthStatus();
      closeAuthModal();
      showToast(json.autoRefresh ? 'Cookie 验证成功，已开启自动续期！' : 'Cookie 验证并保存成功！');
    } catch (err) {
      showToast(err.message || 'Cookie 无效');
    } finally {
      els.saveCookieBtn.disabled = false;
    }
  });

  els.checkRefreshBtn.addEventListener('click', async () => {
    els.checkRefreshBtn.disabled = true;
    try {
      const res = await fetch('/api/bili/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: false })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error((json && json.error) || '检测失败');
      }
      await refreshBiliAuthStatus();
      showToast(json.message || '检测完成');
    } catch (err) {
      showToast(err.message || '检测续期状态失败');
    } finally {
      els.checkRefreshBtn.disabled = false;
    }
  });

  els.logoutBtn.addEventListener('click', async () => {
    await fetch('/api/bili/auth', { method: 'DELETE' });
    await refreshBiliAuthStatus();
    loadQrCode();
    showToast('已退出 B 站账号');
  });

  // 初始化
  refreshBiliAuthStatus();
  refreshJobs();
  renderHistory();
})();
