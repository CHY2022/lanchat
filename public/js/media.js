/* 一起听 / 一起看 播放器：支持 m3u8（HLS）、MP4、MP3 等直链
 * 按会话（私聊 / 群组 / 公共大厅）同步；群主、管理员或私聊双方可控制播放
 * 自动容错：一个播放源不可用时，按「原始直链 → 服务器中转 → 解析接口 1、2…」顺序自动切换 */
(function () {
  'use strict';

  const S = {
    video: null,
    hls: null,
    itemId: null,
    url: '',
    canControl: false,
    applying: false,
    loaded: false,
    retried: false,
    onControl: null,
    onEnded: null,
    onVideoEnd: null,
    getToken: null,
    emptyEl: null,
    followEl: null,
    wmEl: null,
    lastTarget: null,
    playback: null,
    attempts: [],
    attemptIdx: 0,
    candCache: {},
    failUrl: '',
    failAt: 0,
    wm: { enabled: false, text: '', image: '' },
  };

  function $(id) { return document.getElementById(id); }

  function destroyHls() {
    if (S.hls) { try { S.hls.destroy(); } catch (e) { /* ignore */ } S.hls = null; }
  }

  function isHls(item) {
    return item && (item.kind === 'hls' || /\.m3u8(\?|#|$)/i.test(item.url || ''));
  }

  function setTip(text) {
    if (!S.emptyEl) return;
    if (text) { S.emptyEl.textContent = text; S.emptyEl.classList.remove('hidden'); }
    else S.emptyEl.classList.add('hidden');
  }

  function applyWatermark() {
    if (!S.wmEl) return;
    const wm = S.wm || {};
    const hasImg = !!wm.image;
    const on = wm.enabled && (hasImg || wm.text);
    S.wmEl.classList.toggle('hidden', !on);
    S.wmEl.innerHTML = '';
    if (!on) return;
    if (hasImg) {
      const img = document.createElement('img');
      img.className = 'wm-img';
      img.src = wm.image;
      img.alt = '';
      S.wmEl.appendChild(img);
      if (wm.text) {
        const sp = document.createElement('span');
        sp.className = 'wm-cap';
        sp.textContent = wm.text;
        S.wmEl.appendChild(sp);
      }
    } else {
      S.wmEl.textContent = wm.text;
    }
  }

  function afterLoaded(playback) {
    if (!playback) { S.applying = false; return; }
    S.applying = true;
    const target = playback.state === 'playing'
      ? playback.time + Math.max(0, (Date.now() - playback.updatedAt) / 1000)
      : playback.time;
    try { S.video.currentTime = Math.max(0, target); } catch (e) { /* ignore */ }
    if (playback.state === 'playing') {
      S.video.play().catch(() => {}).finally(() => setTimeout(() => { S.applying = false; }, 400));
    } else {
      S.video.pause();
      setTimeout(() => { S.applying = false; }, 400);
    }
  }

  /* 向服务端取播放候选清单（直链 / 中转 / 各解析接口） */
  async function buildCandidates(item) {
    if (S.candCache[item.url]) return S.candCache[item.url];
    let list = null;
    try {
      const headers = {};
      const tk = S.getToken ? S.getToken() : '';
      if (tk) headers.Authorization = 'Bearer ' + tk;
      const r = await fetch('/api/media/candidates?u=' + encodeURIComponent(item.url), { headers });
      if (r && r.ok) {
        const j = await r.json();
        if (j && Array.isArray(j.candidates) && j.candidates.length) list = j.candidates;
      }
    } catch (e) { /* ignore */ }
    if (!list) list = [{ label: '原始直链', url: item.url, hls: !!isHls(item) }];
    S.candCache[item.url] = list;
    return list;
  }

  function tryAttempt() {
    const c = S.attempts[S.attemptIdx];
    if (!c || !S.video) return failAll();
    destroyHls();
    S.loaded = false;
    S.applying = true;
    const video = S.video;
    try { video.pause(); } catch (e) { /* ignore */ }
    video.removeAttribute('src');
    try { video.load(); } catch (e) { /* ignore */ }
    if (S.attemptIdx > 0) setTip('当前播放源不可用，正在自动切换：' + (c.label || '备用源') + ' …');

    if (c.hls && window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({ lowLatencyMode: true, manifestLoadingTimeOut: 20000, manifestLoadingMaxRetry: 2 });
      S.hls = hls;
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (S.hls !== hls) return;
        S.loaded = true;
        setTip('');
        afterLoaded(S.playback);
      });
      hls.on(window.Hls.Events.ERROR, (evt, data) => {
        if (!data || !data.fatal) return;
        if (S.hls !== hls) return;
        if (S.loaded) {
          // 播放中偶发致命错误：轻量重载一次，避免整场中断；再次失败才切换
          if (!S.retried) { S.retried = true; try { hls.startLoad(); } catch (e) { /* ignore */ } return; }
        }
        destroyHls();
        nextAttempt();
      });
      hls.loadSource(c.url);
      hls.attachMedia(video);
    } else {
      const onMeta = () => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('error', onErr);
        S.loaded = true;
        setTip('');
        afterLoaded(S.playback);
      };
      const onErr = () => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('error', onErr);
        if (!S.loaded) nextAttempt();
      };
      video.addEventListener('loadedmetadata', onMeta);
      video.addEventListener('error', onErr);
      video.src = c.url;
    }
    if (S.followEl) S.followEl.classList.toggle('hidden', S.canControl);
  }

  function nextAttempt() {
    S.retried = false;
    S.attemptIdx += 1;
    if (S.attempts[S.attemptIdx]) tryAttempt();
    else failAll();
  }

  function failAll() {
    destroyHls();
    S.applying = false;
    S.loaded = false;
    if (S.video) { try { S.video.pause(); } catch (e) { /* ignore */ } S.video.removeAttribute('src'); }
    S.failUrl = S.url;
    S.failAt = Date.now();
    S.itemId = null;
    const n = S.attempts.length || 1;
    setTip('该视频暂时无法播放（已自动尝试 ' + n + ' 个播放源）。可在后台「影视采集 / 解析接口」添加 m3u8 解析接口后重试。');
    if (S.followEl) S.followEl.classList.add('hidden');
  }

  function load(item, playback) {
    if (!item || !item.url || !S.video) return;
    S.itemId = item.id;
    S.url = item.url;
    S.playback = playback;
    S.attempts = [];
    S.attemptIdx = 0;
    S.retried = false;
    S.failUrl = '';
    setTip('');
    const wanted = item.id;
    buildCandidates(item).then((list) => {
      if (S.itemId !== wanted) return;   // 期间已切换会话 / 换片，放弃本次
      S.attempts = list;
      S.attemptIdx = 0;
      tryAttempt();
    });
  }

  function sync(playback) {
    if (!S.video || !S.itemId || !playback) return;
    const target = playback.state === 'playing'
      ? playback.time + Math.max(0, (Date.now() - playback.updatedAt) / 1000)
      : playback.time;
    const drift = Math.abs((S.video.currentTime || 0) - target);
    if (playback.state === 'playing') {
      if (drift > 1.2) { S.applying = true; try { S.video.currentTime = Math.max(0, target); } catch (e) { /* ignore */ } setTimeout(() => { S.applying = false; }, 400); }
      if (S.video.paused) { S.applying = true; S.video.play().catch(() => {}).finally(() => setTimeout(() => { S.applying = false; }, 400)); }
    } else if (!S.video.paused) {
      S.applying = true;
      S.video.pause();
      setTimeout(() => { S.applying = false; }, 400);
    }
  }

  function report(action) {
    if (!S.canControl || S.applying || !S.onControl || !S.itemId) return;
    S.onControl(action, S.video.currentTime || 0);
  }

  function bindPlayer() {
    const v = S.video;
    v.addEventListener('play', () => report('play'));
    v.addEventListener('pause', () => {
      if (S.ended) return;
      // 观看者（非控制者）无法人为暂停：立即恢复播放，服务端另有定时纠偏兜底
      if (!S.canControl && S.itemId && !S.applying) {
        S.applying = true;
        v.play().catch(() => {}).finally(() => setTimeout(() => { S.applying = false; }, 400));
        return;
      }
      report('pause');
    });
    v.addEventListener('seeked', () => {
      // 观看者拖动进度条：立即拉回服务端同步位置
      if (!S.canControl && S.itemId && S.lastTarget != null && !S.applying) {
        S.applying = true;
        try { v.currentTime = S.lastTarget; } catch (e) { /* ignore */ }
        setTimeout(() => { S.applying = false; }, 400);
        return;
      }
      report('seek');
    });
    v.addEventListener('ended', () => {
      // 本地播放到结尾：通知页面统计活跃天数；共享播放的推进仍由控制者上报
      if (S.itemId && S.onVideoEnd) S.onVideoEnd(S.itemId);
      if (S.canControl && S.onEnded && S.itemId) S.onEnded(S.itemId);
    });
  }

  window.MediaRoom = {
    init(ctx) {
      S.video = $('player');
      S.emptyEl = $('player-empty');
      S.followEl = $('player-follow');
      S.wmEl = $('player-watermark');
      S.onControl = ctx.onControl;
      S.onEnded = ctx.onEnded;
      S.onVideoEnd = ctx.onVideoEnd;
      S.getToken = ctx.getToken;
      if (S.video) bindPlayer();
    },
    /** 设置当前会话的播放状态 */
    setState(p) {
      if (!S.video) return;
      S.canControl = !!p.canControl;
      S.lastTarget = p.playback ? p.playback.time : null;
      S.wm = p.watermark || { enabled: false, text: '', image: '' };
      applyWatermark();
      if (S.followEl) S.followEl.classList.toggle('hidden', S.canControl || !p.current);
      S.video.controls = true;
      const item = (p.playlist || []).find((i) => i.id === p.current);
      if (!item) {
        S.itemId = null;
        destroyHls();
        try { S.video.pause(); } catch (e) { /* ignore */ }
        S.video.removeAttribute('src');
        setTip('');
        return;
      }
      // 同一片源刚失败过：60 秒冷却期内不反复重试，避免刷满日志与带宽
      if (S.failUrl === item.url && S.itemId !== item.id && Date.now() - S.failAt < 60000) return;
      if (S.itemId !== item.id) load(item, p.playback);
      else sync(p.playback);
    },
    /** 切换会话时清理 */
    clear(msg) {
      S.itemId = null;
      S.failUrl = '';
      destroyHls();
      if (S.video) { try { S.video.pause(); } catch (e) { /* ignore */ } S.video.removeAttribute('src'); }
      if (S.emptyEl) {
        S.emptyEl.textContent = msg || '添加 m3u8 / MP4 / MP3 直链后，可与对方一起观看';
        S.emptyEl.classList.remove('hidden');
      }
      if (S.followEl) S.followEl.classList.add('hidden');
      S.wm = { enabled: false, text: '', image: '' };
      applyWatermark();
    },
    playing() { return !!S.itemId; },
  };
})();
