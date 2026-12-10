/* 音视频通话：私聊双人语音 / 视频 + 群会议模式（WebRTC mesh）
 * 局域网 P2P，无需 STUN/TURN；信令经 Socket.IO 转发 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const S = {
    socket: null, me: null, toast: () => {}, getCallConv: () => null, getMeeting: () => null,
    call: null,     // { convId, kind, role, peerUid, pc, local, state, muted, camOn }
    meet: null,     // { groupId, kind, peers: Map, local, joined, host, roster }
  };

  function mediaSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }
  function blockIfInsecure() {
    if (mediaSupported()) return false;
    S.toast('当前为 http:// 局域网访问，浏览器不允许使用摄像头 / 麦克风。请用 localhost 打开本机页面，或在浏览器地址栏输入 chrome://flags/#unsafely-treat-insecure-origin-as-secure 把本机 IP 加入白名单后重启浏览器。');
    return true;
  }
  function friendlyErr(e) {
    const m = (e && e.name) || '';
    if (m === 'NotAllowedError') return '你拒绝了摄像头 / 麦克风权限，请在浏览器地址栏左侧允许后重试';
    if (m === 'NotFoundError') return '没有检测到摄像头或麦克风设备';
    if (m === 'NotReadableError') return '摄像头 / 麦克风被其他程序占用';
    return (e && e.message) || '未知错误';
  }
  async function getStream(kind) {
    const c = kind === 'video'
      ? { audio: true, video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' } }
      : { audio: true, video: false };
    return navigator.mediaDevices.getUserMedia(c);
  }
  function newPC() {
    let pc;
    try { pc = new RTCPeerConnection({ iceServers: [] }); }
    catch (e) { pc = new RTCPeerConnection({ iceServers: [], sdpSemantics: 'unified-plan' }); }
    return pc;
  }
  function stopStream(st) {
    if (!st) return;
    try { st.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
  }

  /* ============================ 私聊通话 ============================ */
  function openCallModal() { const m = $('modal-call'); if (m) m.classList.remove('hidden'); }
  function closeCallModal() { const m = $('modal-call'); if (m) m.classList.add('hidden'); }
  function setCallTip(t) { const e = $('call-tip'); if (e) e.textContent = t; }
  function setCallTitle(t) { const e = $('call-title'); if (e) e.textContent = t; }

  function showLocal(stream, kind) {
    const v = $('call-local');
    if (v) { v.srcObject = stream; v.classList.toggle('hidden', kind !== 'video'); v.play().catch(() => {}); }
  }
  function showRemote(stream) {
    const v = $('call-remote');
    if (v) { v.srcObject = stream; v.play().catch(() => {}); }
  }

  async function startCall(kind) {
    if (S.call) { S.toast('已有通话进行中'); return; }
    const conv = S.getCallConv();
    if (!conv || conv.type !== 'dm') { S.toast('请在私聊会话中发起通话'); return; }
    if (blockIfInsecure()) return;
    let stream;
    try { stream = await getStream(kind); }
    catch (e) { S.toast('无法获取设备：' + friendlyErr(e)); return; }
    const peer = conv.peerId;
    S.call = { convId: conv.convId, kind, role: 'caller', peerUid: peer, pc: null, local: stream, state: 'calling', muted: false, camOn: kind === 'video' };
    setCallTitle(kind === 'video' ? '🎥 视频通话' : '📞 语音通话');
    showLocal(stream, kind);
    $('btn-call-accept').classList.add('hidden');
    $('btn-call-mic').classList.remove('hidden');
    $('btn-call-cam').classList.toggle('hidden', kind !== 'video');
    openCallModal();
    setCallTip('正在呼叫对方…');
    S.socket.emit('call:invite', { convId: conv.convId, kind }, (res) => {
      if (res && res.error) { S.toast(res.error); endCall(true); }
    });
  }

  function onIncoming(p) {
    if (S.call) { S.socket.emit('call:reject', { convId: p.convId }); return; }
    const parts = String(p.convId).split(':');
    const peer = parts[1] === S.me.id ? parts[2] : parts[1];
    S.call = { convId: p.convId, kind: p.kind, role: 'callee', peerUid: peer, pc: null, local: null, state: 'incoming', muted: false, camOn: p.kind === 'video' };
    setCallTitle(p.kind === 'video' ? '🎥 视频通话邀请' : '📞 语音通话邀请');
    $('call-remote').srcObject = null;
    $('btn-call-accept').classList.remove('hidden');
    $('btn-call-mic').classList.add('hidden');
    $('btn-call-cam').classList.add('hidden');
    openCallModal();
    setCallTip(((p.from && p.from.nick) || '对方') + ' 来电…');
  }

  async function acceptCall() {
    const c = S.call;
    if (!c || c.state !== 'incoming') return;
    if (blockIfInsecure()) return;
    let stream;
    try { stream = await getStream(c.kind); }
    catch (e) { S.toast('无法获取设备：' + friendlyErr(e)); rejectCall(); return; }
    c.local = stream;
    showLocal(stream, c.kind);
    c.state = 'accepting';
    $('btn-call-accept').classList.add('hidden');
    $('btn-call-mic').classList.remove('hidden');
    $('btn-call-cam').classList.toggle('hidden', c.kind !== 'video');
    setCallTip('已接听，正在连接…');
    S.socket.emit('call:accept', { convId: c.convId });
  }

  function rejectCall() {
    const c = S.call;
    if (!c) return;
    S.socket.emit('call:reject', { convId: c.convId });
    endCall(true);
  }

  async function onAccepted() {
    const c = S.call;
    if (!c || c.role !== 'caller') return;
    c.state = 'active';
    setCallTip('通话中');
    const pc = newPC();
    c.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate) sig({ candidate: e.candidate }); };
    pc.ontrack = (e) => { if (e.streams && e.streams[0]) showRemote(e.streams[0]); };
    c.local.getTracks().forEach((t) => pc.addTrack(t, c.local));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sig({ offer });
  }

  function sig(data) {
    const c = S.call;
    if (!c) return;
    S.socket.emit('call:signal', { convId: c.convId, toUid: c.peerUid, data });
  }

  async function onCallSignal(p) {
    const c = S.call;
    if (!c || !p || !p.data) return;
    const d = p.data;
    if (d.offer) {
      if (!c.pc) {
        const pc = newPC();
        c.pc = pc;
        pc.onicecandidate = (e) => { if (e.candidate) sig({ candidate: e.candidate }); };
        pc.ontrack = (e) => { if (e.streams && e.streams[0]) showRemote(e.streams[0]); };
        if (c.local) c.local.getTracks().forEach((t) => pc.addTrack(t, c.local));
      }
      await c.pc.setRemoteDescription(d.offer);
      const ans = await c.pc.createAnswer();
      await c.pc.setLocalDescription(ans);
      sig({ answer: ans });
      c.state = 'active';
      setCallTip('通话中');
    } else if (d.answer) {
      if (c.pc) await c.pc.setRemoteDescription(d.answer);
    } else if (d.candidate) {
      try { await c.pc.addIceCandidate(d.candidate); } catch (e) { /* ignore */ }
    }
  }

  function onRejected() { S.toast('对方已拒绝'); endCall(true); }
  function onEndedRemote() { S.toast('对方已挂断'); endCall(true); }

  function toggleMic() {
    const c = S.call;
    if (!c || !c.local) return;
    c.muted = !c.muted;
    c.local.getAudioTracks().forEach((t) => { t.enabled = !c.muted; });
    const b = $('btn-call-mic');
    if (b) b.textContent = c.muted ? '🔇 麦克风关' : '🎤 麦克风开';
  }
  function toggleCam() {
    const c = S.call;
    if (!c || !c.local) return;
    c.camOn = !c.camOn;
    c.local.getVideoTracks().forEach((t) => { t.enabled = c.camOn; });
    const b = $('btn-call-cam');
    if (b) b.textContent = c.camOn ? '📷 摄像头开' : '🚫 摄像头关';
  }

  function endCall(silent) {
    const c = S.call;
    if (!c) { closeCallModal(); return; }
    try { if (c.role === 'caller' || c.state === 'active' || c.state === 'accepting') S.socket.emit('call:end', { convId: c.convId }); } catch (e) { /* ignore */ }
    if (c.pc) { try { c.pc.close(); } catch (e) { /* ignore */ } }
    stopStream(c.local);
    S.call = null;
    const r = $('call-remote'); if (r) r.srcObject = null;
    const l = $('call-local'); if (l) { l.srcObject = null; }
    closeCallModal();
    void silent;
  }

  /* ============================ 群会议 ============================ */
  function openMeetingModal() { const m = $('modal-meeting'); if (m) m.classList.remove('hidden'); }
  function closeMeetingModal() { const m = $('modal-meeting'); if (m) m.classList.add('hidden'); }
  function setMeetingTip(t) { const e = $('meeting-tip'); if (e) e.textContent = t; }

  function makeTile(uid, nick, self) {
    const box = $('meeting-videos');
    if (!box) return null;
    const old = $('tile-' + uid);
    if (old) old.remove();
    const div = document.createElement('div');
    div.className = 'meet-tile' + (self ? ' self' : '');
    div.id = 'tile-' + uid;
    div.innerHTML = '<video autoplay playsinline' + (self ? ' muted' : '') + '></video><span class="tile-name">' + esc((nick || uid) + (self ? '（我）' : '')) + '</span>';
    box.appendChild(div);
    return div;
  }
  function attachTile(uid, stream) {
    const t = $('tile-' + uid);
    if (t) { const v = t.querySelector('video'); if (v) { v.srcObject = stream; v.play().catch(() => {}); } }
  }

  /** 展示会议面板：根据是否已有会议决定按钮文案 */
  function openMeetingPanel() {
    const m = S.getMeeting();
    const btn = $('btn-meeting-join');
    const info = $('meeting-title');
    if (info) info.textContent = '👥 群会议' + (m && m.kind === 'audio' ? '（语音）' : '');
    if (m) {
      if (S.meet && S.meet.joined) {
        if (btn) btn.classList.add('hidden');
        setMeetingTip('你已加入会议（' + (m.participants ? m.participants.length : 0) + ' 人）');
      } else {
        if (btn) { btn.classList.remove('hidden'); btn.textContent = '加入会议'; }
        setMeetingTip('会议进行中，点击加入');
      }
    } else {
      if (btn) { btn.classList.remove('hidden'); btn.textContent = '发起会议'; }
      setMeetingTip('尚未开始会议（仅群主可发起）');
    }
    openMeetingModal();
  }

  function setMeetingActiveUI(on) {
    $('btn-meeting-join').classList.toggle('hidden', on);
    $('btn-meeting-mic').classList.toggle('hidden', !on);
    $('btn-meeting-cam').classList.toggle('hidden', !on || (S.meet && S.meet.kind !== 'video'));
    $('btn-meeting-leave').classList.toggle('hidden', !on);
  }

  async function startOrJoinMeeting() {
    const info = S.getMeeting();
    if (info && S.meet && S.meet.joined) return;
    if (!info) {
      // 发起：仅群主（服务端校验）
      const conv = S.getCallConv();
      const gid = conv && conv.type === 'group' ? conv.id : null;
      if (!gid) { S.toast('请先打开要开会的群'); return; }
      S.socket.emit('meeting:start', { groupId: gid, kind: S.pendingKind || 'video' }, (res) => {
        if (res && res.error) { S.toast(res.error); return; }
        S.socket.emit('meeting:join', { groupId: gid }, () => {});
      });
      return;
    }
    await doJoin(info.groupId, info.kind);
  }

  async function doJoin(groupId, kind) {
    if (blockIfInsecure()) return;
    let stream;
    try { stream = await getStream(kind); }
    catch (e) { S.toast('无法获取设备：' + friendlyErr(e)); return; }
    S.meet = { groupId, kind, peers: new Map(), local: stream, joined: true, host: null, roster: [] };
    setMeetingActiveUI(true);
    $('btn-meeting-mic').textContent = '🎤 麦克风开';
    $('btn-meeting-cam').textContent = '📷 摄像头开';
    makeTile(S.me.id, (S.me.nick || '我'), true);
    attachTile(S.me.id, stream);
    setMeetingTip('正在连接…');
    S.socket.emit('meeting:join', { groupId }, async (res) => {
      if (res && res.error) { S.toast(res.error); leaveMeeting(); return; }
      S.meet.host = res.host;
      S.meet.kind = res.kind;
      if (res.kind !== 'video') $('btn-meeting-cam').classList.add('hidden');
      const others = res.others || [];
      setMeetingTip('会议中（' + (others.length + 1) + ' 人）');
      for (const o of others) {
        if (o && o.id) await connectPeer(o.id, o.nick, true);
      }
    });
  }

  async function connectPeer(uid, nick, initiator) {
    const m = S.meet;
    if (!m) return null;
    if (m.peers.has(uid)) return m.peers.get(uid);
    const entry = { pc: null, stream: null, nick };
    const pc = newPC();
    entry.pc = pc;
    m.peers.set(uid, entry);
    makeTile(uid, nick, false);
    pc.onicecandidate = (e) => {
      if (e.candidate) S.socket.emit('meeting:signal', { groupId: m.groupId, toUid: uid, data: { candidate: e.candidate } });
    };
    pc.ontrack = (e) => { if (e.streams && e.streams[0]) { entry.stream = e.streams[0]; attachTile(uid, e.streams[0]); } };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) removePeer(uid);
    };
    if (m.local) m.local.getTracks().forEach((t) => pc.addTrack(t, m.local));
    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      S.socket.emit('meeting:signal', { groupId: m.groupId, toUid: uid, data: { offer } });
    }
    return entry;
  }

  function removePeer(uid) {
    const m = S.meet;
    if (!m) return;
    const e = m.peers.get(uid);
    if (e) { try { e.pc.close(); } catch (err) { /* ignore */ } m.peers.delete(uid); }
    const t = $('tile-' + uid);
    if (t) t.remove();
  }

  async function onMeetingSignal(p) {
    const m = S.meet;
    if (!m || !m.joined || !p || !p.data) return;
    const uid = p.from;
    let entry = m.peers.get(uid);
    if (!entry) entry = await connectPeer(uid, p.nick || uid, false);
    if (!entry || !entry.pc) return;
    const pc = entry.pc;
    const d = p.data;
    if (d.offer) {
      await pc.setRemoteDescription(d.offer);
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      S.socket.emit('meeting:signal', { groupId: m.groupId, toUid: uid, data: { answer: ans } });
    } else if (d.answer) {
      await pc.setRemoteDescription(d.answer);
    } else if (d.candidate) {
      try { await pc.addIceCandidate(d.candidate); } catch (e) { /* ignore */ }
    }
  }

  function onMeetingJoined(p) {
    const m = S.meet;
    if (!m || !m.joined || !p) return;
    makeTile(p.user.id, p.user.nick, false);
    setMeetingTip('会议中（' + ((p.participants || []).length) + ' 人）');
  }
  function onMeetingLeft(p) {
    if (p && p.user) removePeer(p.user.id);
    const m = S.meet;
    if (m) setMeetingTip('会议中（' + ((p && p.participants ? p.participants.length : 1)) + ' 人）');
  }

  function toggleMeetingMic() {
    const m = S.meet;
    if (!m || !m.local) return;
    m.muted = !m.muted;
    m.local.getAudioTracks().forEach((t) => { t.enabled = !m.muted; });
    $('btn-meeting-mic').textContent = m.muted ? '🔇 麦克风关' : '🎤 麦克风开';
  }
  function toggleMeetingCam() {
    const m = S.meet;
    if (!m || !m.local) return;
    m.camOn = !m.camOn;
    m.local.getVideoTracks().forEach((t) => { t.enabled = m.camOn; });
    $('btn-meeting-cam').textContent = m.camOn ? '📷 摄像头开' : '🚫 摄像头关';
  }

  function leaveMeeting(silent) {
    const m = S.meet;
    if (!m) { closeMeetingModal(); return; }
    try { S.socket.emit('meeting:leave', { groupId: m.groupId }); } catch (e) { /* ignore */ }
    m.peers.forEach((e) => { try { e.pc.close(); } catch (err) { /* ignore */ } });
    m.peers.clear();
    stopStream(m.local);
    S.meet = null;
    const box = $('meeting-videos'); if (box) box.innerHTML = '';
    setMeetingActiveUI(false);
    closeMeetingModal();
    void silent;
  }

  function onMeetingEnded() {
    if (S.meet) { S.toast('会议已被群主结束'); leaveMeeting(true); }
  }

  /* ============================ 对外接口 ============================ */
  window.RTC = {
    init(ctx) {
      S.socket = ctx.socket; S.me = ctx.me; S.toast = ctx.toast || (() => {});
      S.getCallConv = ctx.getCallConv || (() => null);
      S.getMeeting = ctx.getMeeting || (() => null);
      // 按钮绑定
      const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
      on('btn-call-voice', () => startCall('audio'));
      on('btn-call-video', () => startCall('video'));
      on('btn-call-accept', acceptCall);
      on('btn-call-hangup', () => { if (S.call && S.call.role === 'callee' && S.call.state === 'incoming') rejectCall(); else endCall(); });
      on('btn-call-mic', toggleMic);
      on('btn-call-cam', toggleCam);
      on('btn-meeting', openMeetingPanel);
      on('btn-meeting-close', () => { if (!S.meet) closeMeetingModal(); });
      on('btn-meeting-join', startOrJoinMeeting);
      on('btn-meeting-leave', () => leaveMeeting());
      on('btn-meeting-mic', toggleMeetingMic);
      on('btn-meeting-cam', toggleMeetingCam);
      // 信令监听
      S.socket.on('call:incoming', onIncoming);
      S.socket.on('call:accepted', onAccepted);
      S.socket.on('call:rejected', onRejected);
      S.socket.on('call:ended', onEndedRemote);
      S.socket.on('call:signal', onCallSignal);
      S.socket.on('meeting:joined', onMeetingJoined);
      S.socket.on('meeting:left', onMeetingLeft);
      S.socket.on('meeting:ended', onMeetingEnded);
      S.socket.on('meeting:signal', onMeetingSignal);
    },
    setPendingKind(k) { S.pendingKind = k; },
    isInCall() { return !!S.call; },
    isInMeeting() { return !!(S.meet && S.meet.joined); },
    closeMeetingPanel() { if (!S.meet) closeMeetingModal(); },
  };
})();
