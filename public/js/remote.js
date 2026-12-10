/* 授权式远程协助
 * 规则：必须由被协助方点击“同意”后才会建立会话；只有被协助方勾选“允许控制”，
 *       控制端的鼠标键盘指令才会下发。浏览器版屏幕共享需 https 或本机 localhost 环境，
 *       局域网 http 访问时请在被协助电脑上运行“远程助手”。
 */
(function () {
  'use strict';

  let ctx = null;
  let pending = null;          // 待处理的协助请求
  let session = null;          // 进行中的会话
  let screenStream = null;     // 被协助端的屏幕流
  let pushTimer = null;
  let pushVideo = null;
  const $ = (id) => document.getElementById(id);

  function secureOK() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  }

  /* ---------------- 被请求方：弹窗 ---------------- */
  function showRequest(p) {
    pending = p;
    $('remote-request-text').innerHTML = '<b>' + esc(p.from.nick) + '</b>（账号：' + esc(p.from.account) +
      '）请求查看你的屏幕。' + (p.targetHasAgent ? '检测到你已运行远程助手。' : '');
    $('remote-allow-control').checked = false;
    $('modal-remote-request').classList.remove('hidden');
  }
  function hideRequest() {
    pending = null;
    $('modal-remote-request').classList.add('hidden');
  }

  async function accept() {
    const p = pending;
    if (!p) return;
    const allowControl = $('remote-allow-control').checked;
    hideRequest();
    if (!p.targetHasAgent && secureOK()) {
      try {
        screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 6 }, audio: false,
        });
      } catch (e) {
        ctx.toast('未获得屏幕共享授权，本次仅记录会话；如需完整画面请运行“远程助手”');
      }
    } else if (!p.targetHasAgent) {
      ctx.toast('当前环境不支持网页屏幕共享（需 https 或 localhost），建议运行“远程助手”');
    }
    ctx.socket.emit('remote:respond', { sessionId: p.sessionId, accept: true, allowControl });
  }

  function reject() {
    const p = pending;
    if (!p) return;
    hideRequest();
    ctx.socket.emit('remote:respond', { sessionId: p.sessionId, accept: false });
  }

  /* ---------------- 会话开始 ---------------- */
  function onStart(p) {
    session = {
      id: p.sessionId, role: p.role, peer: p.peer,
      allowControl: !!p.allowControl, transport: p.transport,
    };
    $('modal-remote-view').classList.remove('hidden');
    $('remote-view-title').textContent = '远程协助 · ' + (p.peer ? p.peer.nick : '');
    $('remote-view-mode').textContent = p.allowControl ? (p.role === 'target' ? '对方可控制我' : '我可控制对方') : '仅查看';
    $('remote-view-mode').className = 'badge' + (p.allowControl ? ' danger-badge' : '');
    $('remote-screen').removeAttribute('src');
    $('remote-placeholder').classList.remove('hidden');
    $('remote-placeholder').textContent = '等待画面…';

    if (p.role === 'controller') {
      $('remote-view-tip').textContent = p.transport === 'agent'
        ? '已通过远程助手连接' : '已通过浏览器屏幕共享连接';
      $('btn-remote-share').classList.add('hidden');
      if (p.allowControl) bindControllerInput();
    } else {
      $('remote-view-tip').textContent = p.allowControl
        ? '对方正在查看并可以控制你的电脑，可随时点击“结束协助”'
        : '对方正在查看你的屏幕，可随时点击“结束协助”';
      $('btn-remote-share').classList.toggle('hidden', !!screenStream || p.transport === 'agent');
      if (screenStream) startPushing();
    }
  }

  /* ---------------- 被协助端：推屏幕画面 ---------------- */
  async function startPushing() {
    if (!screenStream || !session) return;
    try {
      pushVideo = document.createElement('video');
      pushVideo.srcObject = screenStream;
      pushVideo.muted = true;
      await pushVideo.play();
    } catch (e) {
      ctx.toast('屏幕预览启动失败：' + e.message);
      return;
    }
    const track = screenStream.getVideoTracks()[0];
    const st = (track && track.getSettings) ? track.getSettings() : {};
    const scale = Math.min(1, 1280 / (st.width || 1280));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((st.width || 1280) * scale) || 1280;
    canvas.height = Math.round((st.height || 720) * scale) || 720;
    const g = canvas.getContext('2d');

    clearInterval(pushTimer);
    pushTimer = setInterval(() => {
      if (!session || !screenStream) return;
      try {
        g.drawImage(pushVideo, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.55);
        ctx.socket.emit('remote:frame', {
          sessionId: session.id, data, w: canvas.width, h: canvas.height,
        });
      } catch (e) { /* ignore */ }
    }, 200);

    if (track && track.addEventListener) {
      track.addEventListener('ended', () => stopAll('你已停止共享屏幕'));
    }
  }

  async function manualShare() {
    if (!secureOK()) return ctx.toast('当前浏览器/环境不支持屏幕共享（需 https 或 localhost）');
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 6 }, audio: false });
      $('btn-remote-share').classList.add('hidden');
      startPushing();
    } catch (e) {
      ctx.toast('取消或未能获得屏幕共享权限');
    }
  }

  /* ---------------- 控制端：画面与输入 ---------------- */
  function onFrame(p) {
    if (!session || session.role !== 'controller') return;
    const img = $('remote-screen');
    img.src = p.data;
    $('remote-placeholder').classList.add('hidden');
  }

  let lastMove = 0;
  function norm(ev) {
    const img = $('remote-screen');
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const x = (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    return [Number(x.toFixed(4)), Number(y.toFixed(4))];
  }
  function send(events) {
    if (!session || !session.allowControl || !events.length) return;
    ctx.socket.emit('remote:input', { sessionId: session.id, events });
  }

  const handlers = {};
  function bindControllerInput() {
    const stage = $('remote-stage');
    stage.classList.add('controlling');
    handlers.mousemove = (ev) => {
      const now = Date.now();
      if (now - lastMove < 60) return;
      lastMove = now;
      const xy = norm(ev);
      if (xy) send([{ t: 'move', x: xy[0], y: xy[1] }]);
    };
    handlers.mousedown = (ev) => {
      const xy = norm(ev);
      if (xy) send([{ t: 'down', x: xy[0], y: xy[1], b: ev.button }]);
    };
    handlers.mouseup = (ev) => {
      const xy = norm(ev);
      if (xy) send([{ t: 'up', x: xy[0], y: xy[1], b: ev.button }]);
    };
    handlers.wheel = (ev) => {
      ev.preventDefault();
      send([{ t: 'wheel', dy: ev.deltaY > 0 ? -1 : 1 }]);
    };
    handlers.contextmenu = (ev) => ev.preventDefault();
    handlers.keydown = (ev) => {
      const tag = (ev.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      ev.preventDefault();
      send([{ t: 'key', k: ev.key, d: 'down' }]);
    };
    handlers.keyup = (ev) => {
      const tag = (ev.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      send([{ t: 'key', k: ev.key, d: 'up' }]);
    };
    stage.addEventListener('mousemove', handlers.mousemove);
    stage.addEventListener('mousedown', handlers.mousedown);
    stage.addEventListener('mouseup', handlers.mouseup);
    stage.addEventListener('wheel', handlers.wheel, { passive: false });
    stage.addEventListener('contextmenu', handlers.contextmenu);
    document.addEventListener('keydown', handlers.keydown);
    document.addEventListener('keyup', handlers.keyup);
  }
  function unbindControllerInput() {
    const stage = $('remote-stage');
    if (!stage) return;
    stage.classList.remove('controlling');
    if (handlers.mousemove) stage.removeEventListener('mousemove', handlers.mousemove);
    if (handlers.mousedown) stage.removeEventListener('mousedown', handlers.mousedown);
    if (handlers.mouseup) stage.removeEventListener('mouseup', handlers.mouseup);
    if (handlers.wheel) stage.removeEventListener('wheel', handlers.wheel);
    if (handlers.contextmenu) stage.removeEventListener('contextmenu', handlers.contextmenu);
    if (handlers.keydown) document.removeEventListener('keydown', handlers.keydown);
    if (handlers.keyup) document.removeEventListener('keyup', handlers.keyup);
  }

  /* ---------------- 被协助端：收到对方操作提示 ---------------- */
  function onInput() {
    if (!session || session.role !== 'target') return;
    $('remote-view-tip').textContent = '对方正在操作你的电脑…（可随时结束协助）';
    clearTimeout(onInput._t);
    onInput._t = setTimeout(() => {
      if (!session) return;
      $('remote-view-tip').textContent = session.allowControl
        ? '对方正在查看并可以控制你的电脑，可随时点击“结束协助”'
        : '对方正在查看你的屏幕，可随时点击“结束协助”';
    }, 4000);
  }

  /* ---------------- 结束 ---------------- */
  function stopAll(reason) {
    if (session) ctx.socket.emit('remote:end', { sessionId: session.id });
    cleanup();
    if (reason) ctx.toast(reason);
  }
  function cleanup() {
    clearInterval(pushTimer);
    pushTimer = null;
    if (screenStream) {
      try { screenStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
      screenStream = null;
    }
    if (pushVideo) { try { pushVideo.srcObject = null; } catch (e) { /* ignore */ } pushVideo = null; }
    unbindControllerInput();
    session = null;
    $('modal-remote-view').classList.add('hidden');
    $('remote-status').textContent = '当前没有进行中的协助会话。';
  }

  function onEnd(p) {
    if (session && p && p.sessionId && p.sessionId !== session.id) return;
    cleanup();
    ctx.toast(p && p.reason ? p.reason : '协助会话已结束');
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  window.Remote = {
    init(context) {
      ctx = context;
      const s = ctx.socket;
      s.on('remote:request', showRequest);
      s.on('remote:start', onStart);
      s.on('remote:frame', onFrame);
      s.on('remote:input', onInput);
      s.on('remote:end', onEnd);

      $('btn-remote-accept').addEventListener('click', accept);
      $('btn-remote-reject').addEventListener('click', reject);
      $('btn-remote-stop').addEventListener('click', () => stopAll('已结束协助'));
      $('btn-remote-close').addEventListener('click', () => stopAll('已结束协助'));
      $('btn-remote-share').addEventListener('click', manualShare);
    },
    /** 发起协助请求 */
    request(targetUid, allowControl) {
      if (!targetUid) return ctx.toast('请选择协助对象');
      if (!secureOK()) {
        ctx.toast('提示：本机浏览器环境无法共享屏幕时，请让对方运行“远程助手”');
      }
      ctx.socket.emit('remote:request', { targetUid, allowControl }, (res) => {
        if (res && res.error) return ctx.toast(res.error);
        $('remote-status').textContent = '已发送协助请求，等待对方同意…';
      });
    },
    active() { return !!session; },
  };
})();
