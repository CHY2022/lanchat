/* 共享屏幕：把自己的屏幕共享给私聊对象、自己所在的群（群主）或公共大厅（管理员）
 * 通过 Socket.IO 以连续截图（JPEG）方式推送给观看方，局域网内低延迟 */
(function () {
  'use strict';

  const S = {
    socket: null,
    toast: null,
    me: null,
    conv: null,          // 当前会话 { convId, type, name, canShare }
    sharing: false,      // 本机是否正在共享
    stream: null,
    videoEl: null,
    timer: null,
    watching: null,      // 正在观看的 convId
    active: new Map(),   // convId -> { from }
    panelOpen: false,
  };

  function $(id) { return document.getElementById(id); }

  function canShareTo(conv, me, isAdmin) {
    if (!conv) return false;
    if (conv.type === 'dm') return true;
    if (conv.id === 'hall') return !!isAdmin;
    return !!(conv.isOwner || isAdmin);
  }

  function updatePermissionUI() {
    const conv = S.conv;
    const can = !!(conv && conv.canShare);
    const btn = $('btn-share-start');
    if (btn) btn.classList.toggle('hidden', !can || S.sharing);
    const stop = $('btn-share-stop');
    if (stop) stop.classList.toggle('hidden', !S.sharing);
    const perm = $('share-perm');
    if (perm) {
      if (!conv) { perm.textContent = '请先选择一个会话'; }
      else if (can) {
        perm.textContent = conv.type === 'dm'
          ? '你可以把自己屏幕共享给该好友（对方同意观看后即可看到）。'
          : (conv.id === 'hall' ? '你是管理员，可以向公共大厅共享屏幕。' : '你是本群群主，可以向本群共享屏幕。');
      } else if (conv.id === 'hall') {
        perm.textContent = '仅管理员可以向公共大厅共享屏幕。';
      } else if (conv.type === 'group') {
        perm.textContent = '仅群主可以向本群共享屏幕。';
      } else {
        perm.textContent = '该会话暂不支持共享屏幕。';
      }
    }
    const title = $('share-conv-name');
    if (title) title.textContent = conv ? conv.name : '—';
  }

  function setViewerVisible(on) {
    if ($('share-view')) $('share-view').classList.toggle('hidden', !on);
    if ($('share-idle')) $('share-idle').classList.toggle('hidden', on);
  }

  function fillFrame(dataUrl) {
    const img = $('share-img');
    if (!img) return;
    img.src = dataUrl;
    const stage = $('share-stage-img');
    if (stage) stage.src = dataUrl;
  }

  /* ---------------- 推流（共享方） ---------------- */
  function pickFrame() {
    const canvas = S.canvas;
    const v = S.videoEl;
    if (!canvas || !v || !v.videoWidth) return;
    const maxW = 1280;
    const scale = Math.min(1, maxW / v.videoWidth);
    const w = Math.round(v.videoWidth * scale);
    const h = Math.round(v.videoHeight * scale);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext('2d');
    g.drawImage(v, 0, 0, w, h);
    let data;
    try { data = canvas.toDataURL('image/jpeg', 0.55); } catch (e) { return; }
    fillFrame(data);                       // 本机预览
    S.socket.emit('share:frame', { convId: S.conv.convId, data, w, h });
  }

  async function startShare() {
    if (!S.conv || !S.conv.canShare) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      S.toast('当前浏览器 / 访问方式无法采集屏幕（局域网 http 访问请改用 https 或 localhost）');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 10 }, audio: false });
    } catch (e) {
      if (e && e.name !== 'NotAllowedError') S.toast('无法开始共享屏幕：' + (e.message || e.name));
      return;
    }
    S.socket.emit('share:start', { convId: S.conv.convId }, (res) => {
      if (res && res.error) {
        stream.getTracks().forEach((t) => t.stop());
        S.toast(res.error);
        return;
      }
      S.stream = stream;
      S.sharing = true;
      S.videoEl = document.createElement('video');
      S.videoEl.muted = true;
      S.videoEl.playsInline = true;
      S.videoEl.srcObject = stream;
      S.videoEl.play().catch(() => {});
      S.canvas = document.createElement('canvas');
      S.timer = setInterval(pickFrame, 200);
      stream.getVideoTracks()[0].addEventListener('ended', stopShare);
      updatePermissionUI();
      S.toast('已开始共享屏幕');
    });
  }

  function stopShare() {
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
    if (S.stream) { S.stream.getTracks().forEach((t) => t.stop()); S.stream = null; }
    if (S.videoEl) { S.videoEl.srcObject = null; S.videoEl = null; }
    if (S.sharing && S.conv) S.socket.emit('share:stop', { convId: S.conv.convId });
    S.sharing = false;
    updatePermissionUI();
    if (S.conv && !S.active.has(S.conv.convId)) { fillFrame(''); setViewerVisible(false); }
  }

  /* ---------------- 观看（接收方） ---------------- */
  function watch(convId, on) {
    if (on) {
      S.watching = convId;
      S.socket.emit('share:watch', { convId, on: true }, (res) => {
        if (res && res.active) { setViewerVisible(true); refreshStatus('正在观看共享画面…'); }
        else {
          S.watching = null;
          setViewerVisible(false);
          refreshStatus('当前会话没有进行中的屏幕共享。');
        }
      });
    } else if (S.watching === convId || on === false) {
      S.socket.emit('share:watch', { convId, on: false }, () => {});
      if (S.watching === convId) S.watching = null;
    }
  }

  function refreshStatus(text) {
    if ($('share-status')) $('share-status').textContent = text;
  }

  function updateBadge() {
    const b = $('share-badge');
    if (!b) return;
    const on = S.conv && S.active.has(S.conv.convId);
    b.classList.toggle('hidden', !on);
    if (on) {
      const info = S.active.get(S.conv.convId);
      b.textContent = '📺 ' + ((info && info.from && info.from.nick) || '对方') + ' 正在共享';
    }
  }

  window.Share = {
    init(ctx) {
      S.socket = ctx.socket;
      S.toast = ctx.toast;
      S.me = ctx.me;
      const s = S.socket;

      s.on('share:start', (p) => {
        S.active.set(p.convId, { from: p.from });
        if (S.conv && S.conv.convId === p.convId) {
          updateBadge();
          refreshStatus('“' + ((p.from && p.from.nick) || '对方') + '” 正在共享屏幕');
          if (S.panelOpen) watch(p.convId, true);
        }
        if (!S.me || !p.from || p.from.id !== S.me.id) {
          S.toast('📺 ' + ((p.from && p.from.nick) || '对方') + ' 开始共享屏幕');
        }
      });

      s.on('share:frame', (p) => {
        if (S.watching && p.convId === S.watching) fillFrame(p.data);
      });

      s.on('share:stop', (p) => {
        S.active.delete(p.convId);
        if (S.conv && S.conv.convId === p.convId) {
          updateBadge();
          setViewerVisible(false);
          fillFrame('');
          refreshStatus('屏幕共享已结束');
        }
        if (S.watching === p.convId) S.watching = null;
      });

      const btnStart = $('btn-share-start');
      if (btnStart) btnStart.onclick = startShare;
      const btnStop = $('btn-share-stop');
      if (btnStop) btnStop.onclick = () => { stopShare(); S.toast('已停止共享'); };
      const badge = $('share-badge');
      if (badge) badge.onclick = () => { if (ctx.openSharePanel) ctx.openSharePanel(); };
      const btnOpen = $('btn-share-open');
      if (btnOpen) btnOpen.onclick = () => { if ($('modal-share')) $('modal-share').classList.remove('hidden'); };
      const btnClose = $('btn-share-close');
      if (btnClose) btnClose.onclick = () => { if ($('modal-share')) $('modal-share').classList.add('hidden'); };
    },
    setConv(conv, isAdmin, canShare) {
      if (S.conv && S.conv.convId && (!conv || S.conv.convId !== conv.convId)) {
        watch(S.conv.convId, false);
        setViewerVisible(false);
        fillFrame('');
      }
      const allowed = (canShare === undefined) ? canShareTo(conv, S.me, isAdmin) : !!canShare;
      S.conv = conv ? Object.assign({}, conv, { canShare: allowed }) : null;
      updatePermissionUI();
      updateBadge();
      if (conv && S.active.has(conv.convId)) {
        refreshStatus('“' + (((S.active.get(conv.convId) || {}).from || {}).nick || '对方') + '” 正在共享屏幕');
      } else {
        refreshStatus('当前会话没有进行中的屏幕共享。');
      }
    },
    setPanelOpen(on) {
      S.panelOpen = on;
      if (!on) { if (S.conv) watch(S.conv.convId, false); setViewerVisible(false); return; }
      if (S.conv) watch(S.conv.convId, true);
    },
    isSharing() { return S.sharing; },
  };
})();
