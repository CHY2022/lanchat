/* 局域网聊天室 · 主程序 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const token = localStorage.getItem('lanchat_token');
  if (!token) { location.href = '/index.html'; return; }

  let me = JSON.parse(localStorage.getItem('lanchat_user') || 'null') || { id: '', account: '', nick: '' };

  const state = {
    me,
    ip: '-',
    device: null,
    deviceId: '',
    groups: [],
    users: [],
    online: new Set(),
    dmList: JSON.parse(localStorage.getItem('lanchat_dms') || '[]'),
    conv: null,
    msgs: {},
    media: {},
    playerConvId: null,
    unread: {},
    filter: '',
    isAdmin: false,
    banned: false,
    admin: null,
    settings: {},
    site: {},
    vodSources: [],
    vodSourcesAt: 0,
    locked: false,
    theme: localStorage.getItem('lanchat_theme') || 'auto',
    burnNext: false,
    soundOn: localStorage.getItem('lanchat_sound') !== 'off',
    bot: null,
    meeting: null,
    msSel: [],
    msResults: [],
    msMode: 'music',
    quoteMsg: null,
    interactKind: 'collection',
    formData: null,
    fwdMsg: null,
    wmDirty: false,
    perms: {},
    mediaWindow: null,
    playerChatHidden: false,
    playerChatPlayConv: null,
    playerFull: false,
    reportMsg: null,
    reportType: '',
    mention: { list: [], sel: 0, at: -1 },
  };

  /* 设备唯一标识：同一台电脑 / 浏览器持久不变。
     经二级路由 / NAT 上网时，服务端只能看到路由器出口地址，多台设备会显示成同一个 IP；
     用设备标识即可在同一 IP 下区分每一台设备（水印、上线提醒、商店机号 / 房间号绑定都用它）。 */
  function ensureDeviceId() {
    let did = '';
    try { did = localStorage.getItem('lanchat_did') || ''; } catch (e) {}
    if (!did) {
      const uuid = (window.crypto && window.crypto.randomUUID)
        ? window.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
        : (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
      did = 'd' + String(uuid).replace(/[^0-9a-z]/gi, '').slice(0, 12);
      try { localStorage.setItem('lanchat_did', did); } catch (e) {}
    }
    return did;
  }
  const DEVICE_ID = ensureDeviceId();

  const socket = io({ auth: { token, deviceId: DEVICE_ID } });

  /* 探测本机真实局域网 IP（用于水印 / 上线浮窗 / 商店 IP 绑定）。
     浏览器通过本机代理或网关回环访问时，服务端看到的 TCP 地址会是
     127.0.0.1 或网关 IP；WebRTC ICE 能拿到本机网卡的真实私网地址。
     Chrome 对 mDNS 本地主机可能返回 xxx.local 混淆地址，此时放弃，由服务端兜底。 */
  const PRIVATE_IP_RE = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})$/;
  let lanIpReported = false;
  function sendLanIp(ip) {
    if (lanIpReported || !ip) return;
    lanIpReported = true;
    socket.emit('client:lanIp', { ip });
  }
  function reportLanIp() {
    // 这里绝不能用 window.location.hostname 当本机 IP —— 它只是“浏览器地址栏里访问的服务器地址”，
    // 换成用别的网址访问就会跟着变，跨路由器 / NAT 时更是会把所有设备显示成同一个（或错误的）地址。
    // 只做“尽力而为”的真实网卡探测（WebRTC ICE）；探测不到就留空，一律以“设备标识”区分每台设备。
    try {
      const RTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
      if (!RTC) return;
      const pc = new RTC({ iceServers: [] });
      pc.createDataChannel('ip');
      const seen = new Set();
      const handle = (cand) => {
        if (!cand || !cand.candidate) return;
        const parts = String(cand.candidate).split(' ');
        const ip = parts[4];
        if (!ip || seen.has(ip)) return;
        seen.add(ip);
        // 仅上报 10/8、172.16/12、192.168/16 私网 IPv4（Chrome 默认返回 xxx.local 混淆地址，会被过滤）
        if (PRIVATE_IP_RE.test(ip) && /\.local$/.test(ip) === false) sendLanIp(ip);
      };
      pc.onicecandidate = (e) => handle(e.candidate);
      pc.createOffer().then((d) => pc.setLocalDescription(d)).catch(() => {});
      // 3 秒后释放资源
      setTimeout(() => { try { pc.close(); } catch (e) {} }, 3000);
    } catch (e) { /* 浏览器不支持时由服务端 TCP 地址兜底 */ }
  }

  /* ============================ 工具 ============================ */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtBadge = (n) => (n > 99 ? '99+' : String(n));
  function fmtTime(ts) {
    const d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtFull(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + fmtTime(ts);
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  const dmIdOf = (a, b) => 'p:' + [a, b].sort().join(':');
  const userById = (id) => state.users.find((u) => u.id === id) || (state.me.id === id ? state.me : null);
  const groupOf = (conv) => (conv && conv.type === 'group' ? state.groups.find((g) => g.id === conv.id) : null);
  const convIsHall = (conv) => !!(conv && conv.type === 'group' && conv.id === 'hall');
  function avatarText(name) { return (String(name || '?').trim().slice(0, 1) || '?').toUpperCase(); }
  function hueOf(id) {
    let h = 0;
    for (let i = 0; i < String(id).length; i++) h = (h * 31 + String(id).charCodeAt(i)) % 360;
    return h;
  }
  function avatarInner(u) {
    if (u && u.avatar) return '<img src="' + esc(u.avatar) + '" alt="">';
    return esc(avatarText(u ? u.nick : '?'));
  }

  /* 等级图标：4 星星 ⭐ = 1 月亮 🌙，4 月亮 = 1 地球 🌏，4 地球 = 1 太阳 ☀️，4 太阳 = 1 皇冠 👑 */
  function levelIcons(level) {
    let n = Math.max(0, Math.floor(Number(level) || 0));
    const crown = Math.floor(n / 256); n %= 256;
    const sun = Math.floor(n / 64); n %= 64;
    const earth = Math.floor(n / 16); n %= 16;
    const moon = Math.floor(n / 4); n %= 4;
    return '👑'.repeat(crown) + '☀️'.repeat(sun) + '🌏'.repeat(earth) + '🌙'.repeat(moon) + '⭐'.repeat(n);
  }
  const levelOfUser = (u) => Math.max(0, Number(u && u.level) || 0);
  /* 头像悬浮说明：用户名、账号、等级 */
  function userTitle(u) {
    if (!u) return '';
    return u.nick + '（@' + u.account + '）· 等级 Lv' + levelOfUser(u) + '（活跃 ' + (Number(u.days) || 0) + ' 天）';
  }
  /* 群组权限：群主 / 管理员不受限 */
  function groupPerm(conv, key) {
    const g = groupOf(conv);
    if (!g) return true;
    if (g.ownerId === state.me.id || state.isAdmin) return true;
    return !(g.perms && g.perms[key] === false);
  }
  function applyAdminUI() {
    document.querySelectorAll('.admin-only').forEach((el) => el.classList.toggle('hidden', !state.isAdmin));
  }

  function canControlMedia(conv) {
    if (!conv) return false;
    if (convIsHall(conv)) return state.isAdmin;
    if (conv.type === 'group') {
      const g = groupOf(conv);
      return !!g && (g.ownerId === state.me.id || state.isAdmin);
    }
    return true;   // 私聊：双方均可
  }
  function canShareTo(conv) {
    if (!conv) return false;
    if (conv.type === 'dm') return true;
    if (convIsHall(conv)) return state.isAdmin;
    const g = groupOf(conv);
    return !!g && (g.ownerId === state.me.id || state.isAdmin);
  }

  /* ============================ 侧栏渲染 ============================ */
  function renderSidebar() {
    const kw = state.filter.toLowerCase();
    const hit = (t) => !kw || String(t).toLowerCase().includes(kw);

    const gl = $('group-list');
    gl.innerHTML = '';
    state.groups.filter((g) => hit(g.name)).forEach((g) => {
      const li = document.createElement('li');
      li.className = state.conv && state.conv.convId === 'g:' + g.id ? 'active' : '';
      const unread = state.unread['g:' + g.id] || 0;
      li.innerHTML =
        '<div class="li-avatar">' + (g.hall ? '🏠' : '👥') + '</div>' +
        '<div class="li-body"><div class="li-name">' + esc(g.name) +
        (g.ownerId === state.me.id ? ' <span class="tag-owner">群主</span>' : '') +
        '</div><div class="li-sub">' + g.members.length + ' 人</div></div>' +
        (unread ? '<span class="badge">' + fmtBadge(unread) + '</span>' : '');
      li.onclick = () => openGroup(g.id);
      gl.appendChild(li);
    });

    const dl = $('dm-list');
    dl.innerHTML = '';
    if (state.bot && state.bot.enabled && state.bot.botId) {
      const b = userById(state.bot.botId) || { id: state.bot.botId, nick: state.bot.botNick || 'AI 小助手', account: state.bot.botAccount || 'assistant' };
      const bconv = dmIdOf(state.me.id, state.bot.botId);
      const bli = document.createElement('li');
      bli.className = 'dm-bot' + (state.conv && state.conv.convId === bconv ? ' active' : '');
      const bun = state.unread[bconv] || 0;
      bli.innerHTML = '<div class="li-avatar bot-avatar">🤖</div>' +
        '<div class="li-body"><div class="li-name">' + esc(b.nick) + ' <span class="tag-bot">AI</span></div>' +
        '<div class="li-sub">@' + esc(b.account) + '</div></div>' +
        (bun ? '<span class="badge">' + fmtBadge(bun) + '</span>' : '');
      bli.onclick = () => openDm(b.id);
      dl.appendChild(bli);
    }
    state.dmList.forEach((uid) => {
      if (state.bot && uid === state.bot.botId) return;
      const u = userById(uid);
      if (!u || u.id === state.me.id) return;
      if (!hit(u.nick) && !hit(u.account)) return;
      const convId = dmIdOf(state.me.id, u.id);
      const li = document.createElement('li');
      li.className = state.conv && state.conv.convId === convId ? 'active' : '';
      li.title = userTitle(u);
      const unread = state.unread[convId] || 0;
      li.innerHTML =
        '<div class="li-avatar" style="background:hsl(' + hueOf(u.id) + ',60%,45%)">' + avatarInner(u) + '</div>' +
        '<div class="li-body"><div class="li-name">' + esc(u.nick) + '</div>' +
        '<div class="li-sub">@' + esc(u.account) + ' · <span class="msg-level">' + levelIcons(levelOfUser(u)) + '</span></div></div>' +
        (unread ? '<span class="badge">' + fmtBadge(unread) + '</span>' : '');
      li.onclick = () => openDm(u.id);
      dl.appendChild(li);
    });

    const ol = $('online-list');
    ol.innerHTML = '';
    const sorted = state.users.slice().sort((a, b) => {
      const oa = state.online.has(a.id) ? 0 : 1;
      const ob = state.online.has(b.id) ? 0 : 1;
      if (oa !== ob) return oa - ob;
      return String(a.nick).localeCompare(String(b.nick), 'zh');
    });
    let onlineCount = 0;
    sorted.forEach((u) => {
      if (!hit(u.nick) && !hit(u.account)) return;
      const isOn = state.online.has(u.id);
      if (isOn) onlineCount++;
      const li = document.createElement('li');
      li.title = userTitle(u);
      li.innerHTML =
        '<span class="dot ' + (isOn ? '' : 'off') + '"></span>' +
        '<div class="li-body"><div class="li-name">' + esc(u.nick) + (u.id === state.me.id ? '（我）' : '') + '</div>' +
        '<div class="li-sub">@' + esc(u.account) + (u.banned ? ' · 已禁言' : '') + ' · <span class="msg-level">' + levelIcons(levelOfUser(u)) + '</span></div></div>';
      li.onclick = () => { if (u.id !== state.me.id) openUserCard(u.id); };
      ol.appendChild(li);
    });
    $('online-count').textContent = onlineCount;
  }

  /* ============================ 会话切换 ============================ */
  function openGroup(gid) {
    const g = state.groups.find((x) => x.id === gid);
    if (!g) return;
    openConv({
      type: 'group', id: g.id, convId: 'g:' + g.id, name: g.name,
      sub: g.members.length + ' 人' + (g.ownerId === state.me.id ? ' · 你是群主' : (state.isAdmin ? ' · 管理员' : '')),
    });
  }

  function openDm(uid) {
    const u = userById(uid);
    if (!u) return;
    if (!state.dmList.includes(uid)) {
      state.dmList.push(uid);
      localStorage.setItem('lanchat_dms', JSON.stringify(state.dmList));
    }
    openConv({
      type: 'dm', id: uid, convId: dmIdOf(state.me.id, uid), name: u.nick,
      sub: '@' + u.account + (state.online.has(uid) ? ' · 在线' : ' · 离线'),
    });
  }

  function openConv(conv) {
    state.conv = conv;
    delete state.unread[conv.convId];
    updateFaviconBadge();
    stopTitleFlash();
    $('conv-name').textContent = conv.name;
    $('conv-sub').textContent = conv.sub || '';
    renderSidebar();
    renderMsgs();
    renderMembers();
    renderMediaPanel();
    if (window.Share) Share.setConv(conv, state.isAdmin, canShareTo(conv));
    socket.emit('chat:history', { convId: conv.convId, limit: 200 }, (res) => {
      if (!res || res.error) return;
      state.msgs[conv.convId] = res.msgs || [];
      if (state.conv && state.conv.convId === conv.convId) renderMsgs();
    });
    socket.emit('media:sync', { convId: conv.convId });
    if (conv.type !== 'dm') state.burnNext = false;
    applyRoomSettings();
    syncBurnBtn();
    updateConvActions(conv);
    hideMention();
    state.wmDirty = false;
    document.body.classList.remove('sidebar-open');
  }

  function isBotConv(conv) {
    return !!(conv && conv.type === 'dm' && state.bot && conv.id === state.bot.botId);
  }
  function updateConvActions(conv) {
    const isDm = !!(conv && conv.type === 'dm');
    const isBot = isBotConv(conv);
    const isGroup = !!(conv && conv.type === 'group');
    if ($('btn-call-voice')) $('btn-call-voice').classList.toggle('hidden', !(isDm && !isBot));
    if ($('btn-call-video')) $('btn-call-video').classList.toggle('hidden', !(isDm && !isBot));
    if ($('btn-meeting')) $('btn-meeting').classList.toggle('hidden', !isGroup);
    const canInteract = !!(conv && conv.type === 'group');
    if ($('btn-interact')) $('btn-interact').classList.toggle('hidden', !canInteract);
    if ($('game-wrap')) $('game-wrap').classList.toggle('hidden', !canInteract);
    if (!canInteract && $('game-pop')) $('game-pop').classList.add('hidden');
    const g = isGroup ? (state.groups.find((x) => 'g:' + x.id === conv.convId) || null) : null;
    const canRename = !!(g && g.id !== 'hall' && (g.ownerId === state.me.id || state.isAdmin));
    if ($('btn-head-rename')) $('btn-head-rename').classList.toggle('hidden', !canRename);
    if ($('bot-bar')) $('bot-bar').classList.toggle('hidden', !isBot);
    if (isBot) renderBotBar();
  }
  function renderBotBar() {
    const sel = $('bot-model');
    if (!sel || !state.bot) return;
    const models = state.bot.models || [];
    sel.innerHTML = '';
    models.forEach((m) => {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.label + '（' + (m.provider === 'agnes' ? 'Agnes' : '硅基流动') + '）';
      sel.appendChild(o);
    });
    sel.value = state.bot.activeModel || (models[0] && models[0].id) || '';
  }

  /* ============================ 消息渲染 ============================ */
  const URL_RE = /(https?:\/\/[^\s<>"'）)】]+)/gi;
  function genderOf(uid) {
    if (uid === state.me.id) return state.me.gender || '';
    const u = userById(uid);
    return (u && u.gender) || '';
  }
  function genderClass(uid) {
    const g = genderOf(uid);
    if (g === '男') return ' g-male';
    if (g === '女') return ' g-female';
    return ' g-unknown';
  }
  function linkCard(url) {
    let host = url;
    try { host = new URL(url).host; } catch (e) { /* ignore */ }
    const card = document.createElement('div');
    card.className = 'link-card';
    card.innerHTML = '<span class="lc-ico">🔗</span>' +
      '<div class="lc-body"><div class="lc-host">' + esc(host) + '</div>' +
      '<div class="lc-url">' + esc(url) + '</div></div><span class="lc-go">打开</span>';
    card.onclick = () => confirmOpenLink(url);
    return card;
  }
  /** 把正文里的 @昵称 渲染成高亮标记 */
  function mentionText(text) {
    const frag = document.createDocumentFragment();
    const re = /@[^\s@]{1,20}/g;
    let last = 0; let mt;
    while ((mt = re.exec(text))) {
      if (mt.index > last) frag.appendChild(document.createTextNode(text.slice(last, mt.index)));
      const sp = document.createElement('span');
      sp.className = 'mention';
      sp.textContent = mt[0];
      frag.appendChild(sp);
      last = mt.index + mt[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  }
  function textBubble(m, extra) {
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble' + genderClass(m.from && m.from.id) + (extra ? ' ' + extra : '');
    bubble.appendChild(mentionText(m.text || ''));
    const urls = (m.text || '').match(URL_RE);
    if (urls && urls.length) {
      const wrap = document.createElement('div');
      wrap.className = 'link-cards';
      urls.slice(0, 3).forEach((u) => wrap.appendChild(linkCard(u)));
      bubble.appendChild(wrap);
    }
    return bubble;
  }
  function missingMedia(m, f) {
    const wrap = document.createElement('div');
    wrap.className = 'msg-bubble media-bubble missing-media' + genderClass(m.from && m.from.id);
    const ico = m.type === 'image' ? '🖼️' : m.type === 'audio' ? '🎵' : m.type === 'video' ? '🎬' : '📄';
    wrap.innerHTML = '<span class="f-icon">' + ico + '</span><div><div class="f-name">' + esc(f.name || '文件') +
      '</div><div class="f-tip">仅保存在 IP ' + esc(f.host || '—') + ' 的电脑上，更换电脑后无法打开，请在接收文件 IP 的电脑打开</div></div>';
    return wrap;
  }

  /* ==================== 引用 / 转发 / 文件夹 / 在线查看 / @提醒 ==================== */
  function extOf(name) { const m = String(name || '').toLowerCase().match(/\.[a-z0-9]+$/); return m ? m[0] : ''; }
  const CODE_EXT = /\.(txt|md|markdown|json|csv|log|ini|conf|cfg|xml|yaml|yml|html|htm|css|scss|js|mjs|cjs|ts|tsx|jsx|py|java|c|cpp|cc|h|hpp|cs|go|rs|php|rb|sh|bat|ps1|sql|vue|kt|swift|r|lua|pl|toml|env)$/i;
  const IMG_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif'];
  const AUD_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'];
  const VID_EXT = ['.mp4', '.webm', '.mov', '.mkv', '.ogv'];
  function fileIcon(name) {
    const e = extOf(name);
    if (IMG_EXT.indexOf(e) >= 0) return '🖼️';
    if (AUD_EXT.indexOf(e) >= 0) return '🎵';
    if (VID_EXT.indexOf(e) >= 0) return '🎬';
    if (e === '.pdf') return '📕';
    if (['.doc', '.docx'].indexOf(e) >= 0) return '📘';
    if (['.xls', '.xlsx', '.xlsm', '.csv'].indexOf(e) >= 0) return '📗';
    if (['.ppt', '.pptx'].indexOf(e) >= 0) return '📙';
    if (['.zip', '.rar', '.7z', '.tar', '.gz'].indexOf(e) >= 0) return '🗜️';
    return '📄';
  }
  function previewKind(name) {
    const e = extOf(name);
    if (IMG_EXT.indexOf(e) >= 0) return 'image';
    if (AUD_EXT.indexOf(e) >= 0) return 'audio';
    if (VID_EXT.indexOf(e) >= 0) return 'video';
    if (e === '.pdf') return 'pdf';
    if (e === '.docx') return 'docx';
    if (['.xls', '.xlsx', '.xlsm', '.csv'].indexOf(e) >= 0) return 'xlsx';
    if (CODE_EXT.test(e)) return 'text';
    if (['.doc', '.ppt', '.pptx', '.odt', '.ods', '.odp'].indexOf(e) >= 0) return 'unsupported';
    return 'none';
  }
  function canPreview(name) { return previewKind(name) !== 'none'; }
  function downloadFile(url, name) {
    const a = document.createElement('a'); a.href = url; a.download = name || ''; a.click();
  }
  /** 文件在线查看：图片 / PDF / Word / Excel / 文本 均可直接打开，无需下载 */
  function openFile(url, name) {
    if (!url) return toast('文件不可用');
    const kind = previewKind(name);
    if (kind === 'image') return showImage(url);
    if (kind === 'none') return downloadFile(url, name);
    $('doc-title').textContent = name || '文件预览';
    const dl = $('doc-download'); if (dl) { dl.href = url; dl.setAttribute('download', name || ''); }
    const body = $('doc-body');
    body.innerHTML = '<div class="doc-loading">正在加载…</div>';
    $('modal-doc').classList.remove('hidden');
    if (kind === 'unsupported') { body.innerHTML = '<div class="doc-loading">该格式暂不支持在线预览，请点击右上角「下载」后用本地软件打开。</div>'; return; }
    if (kind === 'pdf') { body.innerHTML = '<iframe class="doc-frame" src="' + esc(url) + '"></iframe>'; return; }
    if (kind === 'audio') { body.innerHTML = '<audio class="doc-audio" controls autoplay src="' + esc(url) + '"></audio>'; return; }
    if (kind === 'video') { body.innerHTML = '<video class="doc-video" controls autoplay src="' + esc(url) + '"></video>'; return; }
    if (kind === 'text') {
      fetch(url, { headers: { Authorization: 'Bearer ' + token } }).then((r) => r.text()).then((t) => {
        body.innerHTML = '<pre class="doc-text"></pre>';
        body.querySelector('pre').textContent = t;
      }).catch(() => { body.innerHTML = '<div class="doc-loading">无法加载该文件</div>'; });
      return;
    }
    if (kind === 'docx') {
      if (!window.mammoth) { body.innerHTML = '<div class="doc-loading">缺少 Word 解析组件</div>'; return; }
      fetch(url, { headers: { Authorization: 'Bearer ' + token } }).then((r) => r.arrayBuffer())
        .then((buf) => window.mammoth.convertToHtml({ arrayBuffer: buf }))
        .then((out) => { body.innerHTML = '<div class="doc-html">' + out.value + '</div>'; })
        .catch((e) => { body.innerHTML = '<div class="doc-loading">无法解析该 Word 文档：' + esc(e.message) + '</div>'; });
      return;
    }
    if (kind === 'xlsx') {
      if (!window.XLSX) { body.innerHTML = '<div class="doc-loading">缺少表格解析组件</div>'; return; }
      fetch(url, { headers: { Authorization: 'Bearer ' + token } }).then((r) => r.arrayBuffer()).then((buf) => {
        const wb = window.XLSX.read(buf, { type: 'array' });
        let html = '';
        (wb.SheetNames || []).slice(0, 5).forEach((sn) => {
          html += '<div class="doc-sheet-name">' + esc(sn) + '</div>' + window.XLSX.utils.sheet_to_html(wb.Sheets[sn], { editable: false });
        });
        body.innerHTML = '<div class="doc-sheets">' + html + '</div>';
      }).catch((e) => { body.innerHTML = '<div class="doc-loading">无法解析该表格：' + esc(e.message) + '</div>'; });
      return;
    }
  }

  /* ---- 引用块 ---- */
  function quoteBlock(q) {
    const box = document.createElement('div');
    box.className = 'quote-block';
    let preview = (q.text || '').trim();
    if (!preview) {
      if (q.type === 'image') preview = '[图片]';
      else if (q.type === 'audio') preview = '[语音]';
      else if (q.type === 'video') preview = '[视频]';
      else if (q.type === 'folder') preview = '[文件夹]';
      else if (q.type === 'file') preview = (q.file && q.file.name) || '[文件]';
      else preview = '（无内容）';
    }
    const nick = document.createElement('span'); nick.className = 'quote-nick'; nick.textContent = q.fromNick || '未知';
    const txt = document.createElement('span'); txt.className = 'quote-text'; txt.textContent = preview.slice(0, 120);
    box.appendChild(nick); box.appendChild(txt);
    return box;
  }
  function startQuote(m) {
    state.quoteMsg = {
      id: m.id, fromId: m.from && m.from.id, fromNick: m.from && m.from.nick,
      type: m.type, text: m.text || '',
      file: m.file && m.file.url ? { url: m.file.url, name: m.file.name, size: m.file.size, mime: m.file.mime } : undefined,
    };
    const bar = $('quote-bar');
    if (bar) {
      let label = (m.text || '').trim();
      if (!label) {
        if (m.type === 'folder') label = '[文件夹]' + ((m.folder && m.folder.name) || '');
        else label = '[' + ({ image: '图片', audio: '语音', video: '视频', file: '文件' }[m.type] || m.type) + ']' + ((m.file && m.file.name) || '');
      }
      $('quote-bar-text').textContent = '引用 ' + (m.from ? m.from.nick : '') + '：' + label.slice(0, 60);
      bar.classList.remove('hidden');
    }
    $('input').focus();
  }
  function clearQuote() {
    state.quoteMsg = null;
    const bar = $('quote-bar'); if (bar) bar.classList.add('hidden');
    const t = $('quote-bar-text'); if (t) t.textContent = '';
  }

  /* ---- 群内 @提醒 ---- */
  function collectMentions(text) {
    const conv = state.conv;
    if (!conv || conv.type !== 'group') return [];
    const g = groupOf(conv);
    if (!g) return [];
    const out = [];
    (g.members || []).forEach((uid) => {
      if (uid === state.me.id) return;
      const u = userById(uid);
      if (!u || u.bot) return;
      if (text.indexOf('@' + u.nick) >= 0) out.push(uid);
    });
    return out;
  }
  function mentionCandidates(kw) {
    const conv = state.conv;
    if (!conv || conv.type !== 'group') return [];
    const g = groupOf(conv);
    if (!g) return [];
    const q = (kw || '').toLowerCase();
    return (g.members || []).map((uid) => userById(uid))
      .filter((u) => u && u.id !== state.me.id && !u.bot)
      .filter((u) => !q || (u.nick || '').toLowerCase().indexOf(q) >= 0 || (u.account || '').toLowerCase().indexOf(q) >= 0)
      .slice(0, 8);
  }
  function updateMention() {
    const box = $('input');
    if (!box) return;
    if (!state.conv || state.conv.type !== 'group') return hideMention();
    const v = box.value;
    const caret = box.selectionStart == null ? v.length : box.selectionStart;
    const left = v.slice(0, caret);
    const at = left.lastIndexOf('@');
    if (at < 0) return hideMention();
    const seg = left.slice(at + 1);
    if (/\s/.test(seg) || seg.length > 20) return hideMention();
    const cands = mentionCandidates(seg);
    if (!cands.length) return hideMention();
    state.mention.list = cands; state.mention.at = at; state.mention.sel = 0;
    renderMention();
  }
  function renderMention() {
    const pop = $('mention-pop');
    if (!pop) return;
    pop.innerHTML = '';
    state.mention.list.forEach((u, i) => {
      const item = document.createElement('div');
      item.className = 'mention-item' + (i === state.mention.sel ? ' sel' : '');
      item.innerHTML = '<span class="mention-nick">' + esc(u.nick || '') + '</span><span class="mention-acc">@' + esc(u.account || '') + '</span>';
      item.onmousedown = (e) => { e.preventDefault(); applyMention(u); };
      pop.appendChild(item);
    });
    pop.classList.remove('hidden');
  }
  function hideMention() {
    const pop = $('mention-pop');
    if (pop) { pop.classList.add('hidden'); pop.innerHTML = ''; }
    state.mention.list = []; state.mention.sel = 0; state.mention.at = -1;
  }
  function applyMention(u) {
    const box = $('input');
    const v = box.value;
    const caret = box.selectionStart == null ? v.length : box.selectionStart;
    const left = v.slice(0, state.mention.at);
    const right = v.slice(caret);
    const insert = '@' + u.nick + ' ';
    box.value = left + insert + right;
    const pos = (left + insert).length;
    box.setSelectionRange(pos, pos);
    hideMention();
    box.focus();
    autoGrow();
  }

  /* ---- 转发 ---- */
  function openForward(m) {
    state.fwdMsg = m;
    const ul = $('forward-list');
    ul.innerHTML = '';
    const mk = (label, sub, convId) => {
      const li = document.createElement('li');
      li.className = 'forward-item';
      li.innerHTML = '<span class="fw-name">' + esc(label) + '</span>' + (sub ? '<span class="fw-sub">' + esc(sub) + '</span>' : '');
      li.onclick = () => doForward(convId);
      ul.appendChild(li);
    };
    state.groups.forEach((g) => mk(g.name || '群聊', g.id === 'hall' ? '公共大厅' : '群聊', 'g:' + g.id));
    state.users.forEach((u) => {
      if (u.id === state.me.id || u.bot) return;
      mk('与 ' + u.nick + ' 的私聊', '@' + u.account, dmIdOf(state.me.id, u.id));
    });
    $('modal-forward').classList.remove('hidden');
  }
  function hideForward() { $('modal-forward').classList.add('hidden'); state.fwdMsg = null; }
  function closeForwardModal() { $('modal-forward').classList.add('hidden'); }
  function doForward(convId) {
    const m = state.fwdMsg;
    if (!m) return;
    const payload = {
      convId, type: m.type, text: m.text || '',
      fwd: {
        id: m.id, fromId: m.from && m.from.id, fromNick: m.from && m.from.nick,
        type: m.type, text: m.text || '',
        file: m.file && m.file.url ? { url: m.file.url, name: m.file.name, size: m.file.size, mime: m.file.mime } : undefined,
      },
    };
    if (m.file && m.file.url) payload.file = { url: m.file.url, name: m.file.name, size: m.file.size, mime: m.file.mime, host: m.file.host };
    if (m.folder) payload.folder = m.folder;
    socket.emit('chat:send', payload, (res) => {
      if (res && res.error) return toast(res.error);
      toast('已转发到「' + convDisplayName(convId) + '」');
    });
    state.fwdMsg = null;
    closeForwardModal();
  }

  /* ---- 共享文件夹（只读 · 树状） ---- */
  function folderBubble(m) {
    const wrap = document.createElement('div');
    wrap.className = 'msg-bubble media-bubble folder-bubble' + genderClass(m.from && m.from.id);
    const fd = m.folder || {};
    const entries = fd.entries || [];
    const head = document.createElement('div');
    head.className = 'folder-head';
    head.innerHTML = '<span class="folder-ico">📁</span><span class="folder-name">' + esc(fd.name || '共享文件夹') +
      '</span><span class="folder-meta">' + entries.length + ' 个文件' + (fd.size ? ' · ' + fmtSize(fd.size) : '') + ' · 只读</span>';
    wrap.appendChild(head);
    const tree = document.createElement('div');
    tree.className = 'folder-tree';
    buildTree(tree, entries);
    wrap.appendChild(tree);
    return wrap;
  }
  function buildTree(root, entries) {
    const rootNode = { dirs: new Map(), files: [] };
    entries.forEach((e) => {
      const parts = String(e.path || e.name || '').split('/').filter(Boolean);
      let node = rootNode;
      parts.slice(0, -1).forEach((d) => {
        if (!node.dirs.has(d)) node.dirs.set(d, { dirs: new Map(), files: [] });
        node = node.dirs.get(d);
      });
      node.files.push({ name: parts.length ? parts[parts.length - 1] : (e.name || ''), entry: e });
    });
    root.appendChild(renderTreeNodes(rootNode));
  }
  function renderTreeNodes(node) {
    const ul = document.createElement('ul');
    ul.className = 'tree-ul';
    node.dirs.forEach((child, name) => {
      const li = document.createElement('li');
      li.className = 'tree-dir open';
      const row = document.createElement('div');
      row.className = 'tree-row tree-dir-row';
      row.innerHTML = '<span class="tree-ico">📂</span><span class="tree-name">' + esc(name) + '</span>';
      row.onclick = () => li.classList.toggle('open');
      li.appendChild(row);
      li.appendChild(renderTreeNodes(child));
      ul.appendChild(li);
    });
    node.files.forEach((f) => {
      const li = document.createElement('li');
      li.className = 'tree-file';
      const row = document.createElement('div');
      row.className = 'tree-row tree-file-row';
      const e = f.entry;
      row.innerHTML = '<span class="tree-ico">' + fileIcon(f.name) + '</span><span class="tree-name">' + esc(f.name) + '</span>' +
        '<span class="tree-size">' + fmtSize(e.size) + '</span>';
      if (e.alive === false) { row.classList.add('dead'); row.title = '文件仅保存在原电脑上，请在该电脑打开'; }
      else { row.onclick = () => openFile(e.url, f.name); }
      li.appendChild(row);
      ul.appendChild(li);
    });
    return ul;
  }
  function folderRootName(list) {
    const rel = (list[0] && list[0].webkitRelativePath) || '';
    const seg = rel.split('/')[0];
    return seg || (list[0] && list[0].name) || '共享文件夹';
  }
  async function handleFolder(files) {
    const list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    if (!state.conv) return toast('请先选择一个会话');
    if (state.settings && state.settings.fileUpload === false && !state.isAdmin) return toast('管理员已关闭文件 / 图片发送');
    if (list.length > 400) return toast('单次最多共享 400 个文件，请选择更小的文件夹');
    const total = list.reduce((a, f) => a + (Number(f.size) || 0), 0);
    const root = folderRootName(list);
    if (!confirm('将共享文件夹「' + root + '」共 ' + list.length + ' 个文件（' + fmtSize(total) + '）。\n其他人只能查看与下载，不能修改。确定发送？')) return;
    const entries = [];
    let done = 0;
    for (const file of list) {
      await new Promise((resolve) => {
        uploadOne(file, (err, info) => {
          done += 1;
          if (!err && info && info.url) {
            entries.push({
              path: file.webkitRelativePath || file.name, name: file.name,
              url: info.url, size: info.size || file.size || 0, mime: info.mime || file.type || '',
            });
          }
          setProgress(done / list.length, file.name);
          resolve();
        });
      });
    }
    $('upload-bar').classList.add('hidden'); $('upload-fill').style.width = '0';
    if (!entries.length) return toast('上传失败，未能共享文件夹');
    const payload = {
      convId: state.conv.convId, type: 'folder',
      folder: { name: root, count: entries.length, size: entries.reduce((a, e) => a + (e.size || 0), 0), entries },
    };
    if (state.quoteMsg) payload.quote = state.quoteMsg;
    socket.emit('chat:send', payload, (res) => { if (res && res.error) toast(res.error); });
    clearQuote();
    toast('文件夹已共享（只读）');
  }

  function msgEl(m) {
    const row = document.createElement('div');
    if (m.type === 'system') {
      row.className = 'msg-system';
      row.textContent = m.text || '';
      return row;
    }
    const isMine = m.from && m.from.id === state.me.id;
    row.className = 'msg-row' + (isMine ? ' mine' : '') + genderClass(m.from && m.from.id);
    if (m.id) row.dataset.mid = m.id;

    const av = document.createElement('div');
    av.className = 'msg-avatar';
    if (m.from && m.from.avatar) {
      av.innerHTML = '<img src="' + esc(m.from.avatar) + '" alt="">';
    } else {
      av.style.background = 'linear-gradient(135deg, hsl(' + hueOf(m.from ? m.from.id : '') + ',65%,55%), hsl(' + ((hueOf(m.from ? m.from.id : '') + 40) % 360) + ',65%,50%))';
      av.textContent = avatarText(m.from ? m.from.nick : '?');
    }
    // 鼠标放在头像上显示用户名 / 账号 / 等级；双击查看个人资料
    if (m.from) {
      av.title = userTitle(m.from);
      if (m.from.id !== state.me.id) av.ondblclick = () => openUserCard(m.from.id);
    }
    row.appendChild(av);

    const main = document.createElement('div');
    main.className = 'msg-main';

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.innerHTML = '<span class="msg-nick-link">' + esc(m.from ? m.from.nick : '') + (m.admin ? ' 🛡️' : '') + '</span>' +
      '<span class="msg-level" title="等级 Lv' + levelOfUser(m.from) + '（活跃 ' + (Number(m.from && m.from.days) || 0) + ' 天）">' + levelIcons(levelOfUser(m.from)) + '</span>' +
      '<span>' + fmtFull(m.ts) + '</span>';
    const nickLink = meta.querySelector('.msg-nick-link');
    if (nickLink && m.from && m.from.id !== state.me.id) nickLink.onclick = () => openUserCard(m.from.id);
    if (!m.recalled) {
      const qb = document.createElement('button');
      qb.className = 'msg-act';
      qb.textContent = '💬 引用';
      qb.title = '引用这条消息';
      qb.onclick = () => startQuote(m);
      meta.appendChild(qb);
      const fb = document.createElement('button');
      fb.className = 'msg-act';
      fb.textContent = '↗ 转发';
      fb.title = '转发到其他会话';
      fb.onclick = () => openForward(m);
      meta.appendChild(fb);
      if (!isMine) {
        const rpb = document.createElement('button');
        rpb.className = 'msg-act';
        rpb.textContent = '🚩 举报';
        rpb.title = '举报该聊天内容（涉黄赌毒 / 政治 / 人身攻击 / 造谣传谣 / 国家安全）';
        rpb.onclick = () => openReport(m);
        meta.appendChild(rpb);
      }
    }
    if (isMine && !m.recalled && (Date.now() - (m.ts || 0)) < 120000) {
      const rb = document.createElement('button');
      rb.className = 'msg-recall';
      rb.textContent = '↩ 撤回';
      rb.title = '发送后 2 分钟内可撤回';
      rb.onclick = () => socket.emit('chat:recall', { convId: m.convId, msgId: m.id }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('已撤回');
      });
      meta.appendChild(rb);
    }
    main.appendChild(meta);

    if (m.recalled) {
      const b = document.createElement('div');
      b.className = 'msg-recalled';
      b.textContent = isMine ? '你撤回了一条消息' : ((m.from ? m.from.nick : '') + ' 撤回了一条消息');
      main.appendChild(b);
      row.appendChild(main);
      return row;
    }

    if (m.fwd) {
      const fh = document.createElement('div');
      fh.className = 'fwd-head';
      fh.innerHTML = '<span class="fwd-ico">↗</span>转自 ' + esc(m.fwd.fromNick || '未知');
      main.appendChild(fh);
    }
    if (m.quote) main.appendChild(quoteBlock(m.quote));

    if (m.type === 'form') { main.appendChild(formCardEl(m)); row.appendChild(main); return row; }
    if (m.type === 'game') { main.appendChild(gameCardEl(m)); row.appendChild(main); return row; }

    const f = m.file || {};
    const alive = f.alive !== false;
    if (m.burn && m.burn.enabled && !m.burned) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-bubble burn-bubble' + genderClass(m.from && m.from.id);
      if (m.burn.viewAt) {
        wrap.dataset.burnAt = String(m.burn.burnAt || (Date.now() + 5000));
        wrap.innerHTML = '<div class="burn-viewing"><div class="burn-tip">🔥 ' + (isMine ? '对方正在查看' : '图片正在销毁') + '，<b class="burn-sec">5</b> 秒后自动销毁</div></div>';
      } else if (isMine) {
        wrap.innerHTML = '<img class="msg-img" src="' + esc(f.url) + '" alt=""><div class="burn-tag">🔥 阅后即焚 · 对方查看 5 秒后销毁</div>';
        const im = wrap.querySelector('img');
        if (im) im.onclick = () => showImage(f.url);
      } else {
        wrap.innerHTML = '<div class="burn-unviewed" role="button" tabindex="0"><span class="burn-lock">🔥</span>' +
          '<div class="burn-cta">点击查看图片</div><div class="burn-tip">查看后 5 秒内自动销毁</div></div>';
        wrap.querySelector('.burn-unviewed').onclick = () => viewBurn(m);
      }
      main.appendChild(wrap);
    } else if (m.burned) {
      const b = document.createElement('div');
      b.className = 'msg-bubble burn-bubble burn-dead' + genderClass(m.from && m.from.id);
      b.textContent = '🔥 该图片已销毁';
      main.appendChild(b);
    } else if (f.url && !alive) {
      main.appendChild(missingMedia(m, f));
    } else if (m.type === 'image' && f.url) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-bubble media-bubble' + genderClass(m.from && m.from.id);
      const img = document.createElement('img');
      img.className = 'msg-img';
      img.src = f.url;
      img.alt = f.name || '图片';
      img.onclick = () => showImage(f.url);
      img.onerror = () => { wrap.replaceWith(missingMedia(m, f)); };
      wrap.appendChild(img);
      main.appendChild(wrap);
    } else if (m.type === 'audio' && f.url) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-bubble media-bubble' + genderClass(m.from && m.from.id);
      const au = document.createElement('audio');
      au.className = 'msg-audio';
      au.controls = true;
      au.src = f.url;
      wrap.appendChild(au);
      main.appendChild(wrap);
    } else if (m.type === 'video' && f.url) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-bubble media-bubble' + genderClass(m.from && m.from.id);
      const vd = document.createElement('video');
      vd.className = 'msg-img';
      vd.controls = true;
      vd.src = f.url;
      wrap.appendChild(vd);
      main.appendChild(wrap);
    } else if (m.type === 'folder' && m.folder) {
      main.appendChild(folderBubble(m));
    } else if (m.type === 'file' && f.url) {
      const wrap = document.createElement('div');
      wrap.className = 'msg-bubble media-bubble file-bubble' + genderClass(m.from && m.from.id);
      wrap.innerHTML = '<span class="f-icon">' + fileIcon(f.name) + '</span><span><span class="f-name">' + esc(f.name || '文件') +
        '</span><br><span class="f-size">' + fmtSize(f.size) + ' · ' + (canPreview(f.name) ? '点击在线查看' : '点击下载') + '</span></span>';
      wrap.onclick = () => openFile(f.url, f.name);
      main.appendChild(wrap);
    } else {
      main.appendChild(textBubble(m));
    }

    if (m.text && m.type !== 'text') {
      main.appendChild(textBubble(m, 'multiline'));
    }

    row.appendChild(main);
    return row;
  }

  /* ============================ 互动：采集统计 / 调查表 ============================ */
  function openInteract() {
    if (!state.conv || state.conv.type !== 'group') return toast('采集统计 / 调查表仅支持在大厅和群聊中发起');
    state.interactKind = 'collection';
    $('interact-title').textContent = '发起采集统计';
    $('interact-title-input').value = '';
    $('interact-desc').value = '';
    $('interact-anon').checked = false;
    $('interact-anon-row').classList.add('hidden');
    $('interact-conv').textContent = '发起到：' + (state.conv.name || '当前会话');
    document.querySelectorAll('.ik-tab').forEach((t) => t.classList.toggle('active', t.dataset.ik === 'collection'));
    $('interact-fields').innerHTML = '';
    addFieldRow('', 'text', '');
    $('modal-interact').classList.remove('hidden');
  }
  function addFieldRow(label, type, options) {
    const host = $('interact-fields');
    if (!host) return;
    const row = document.createElement('div');
    row.className = 'if-row';
    row.innerHTML =
      '<div class="if-line">' +
        '<input class="if-label" maxlength="40" placeholder="项目名称，如：姓名 / 口味 / 到场人数" value="' + esc(label || '') + '">' +
        '<select class="if-type">' +
          '<option value="text">文本</option><option value="number">数字</option>' +
          '<option value="select">单选</option><option value="multi">多选</option>' +
        '</select>' +
        '<label class="chk if-req" title="必填"><input type="checkbox"> 必填</label>' +
        '<button type="button" class="icon-btn if-del" title="删除本项目">×</button>' +
      '</div>' +
      '<div class="if-opts hidden">' +
        '<div class="if-opts-list"></div>' +
        '<button type="button" class="btn ghost mini if-opt-add">＋ 添加选项</button>' +
      '</div>';
    const sel = row.querySelector('.if-type');
    sel.value = type || 'text';
    const optsBox = row.querySelector('.if-opts');
    const optsList = row.querySelector('.if-opts-list');
    function addOptRow(val) {
      const line = document.createElement('div');
      line.className = 'if-opt';
      line.innerHTML =
        '<input class="if-opt-input" maxlength="40" placeholder="选项内容，如：冰 / 常温 / 热" value="' + esc(val || '') + '">' +
        '<button type="button" class="icon-btn if-opt-del" title="删除该选项">×</button>';
      line.querySelector('.if-opt-del').onclick = () => line.remove();
      optsList.appendChild(line);
      return line;
    }
    const initOpts = String(options || '').split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
    if (initOpts.length) initOpts.forEach((v) => addOptRow(v)); else addOptRow('');
    row.querySelector('.if-opt-add').onclick = () => { const l = addOptRow(''); l.querySelector('.if-opt-input').focus(); };
    const syncOpt = () => {
      const need = (sel.value === 'select' || sel.value === 'multi');
      optsBox.classList.toggle('hidden', !need);
      if (need && !optsList.children.length) addOptRow('');
    };
    sel.onchange = syncOpt;
    syncOpt();
    row.querySelector('.if-del').onclick = () => row.remove();
    host.appendChild(row);
  }
  function collectFields() {
    const out = [];
    document.querySelectorAll('#interact-fields .if-row').forEach((r) => {
      const label = r.querySelector('.if-label').value.trim();
      if (!label) return;
      const type = r.querySelector('.if-type').value;
      const options = [...r.querySelectorAll('.if-opts-list .if-opt-input')].map((i) => i.value.trim()).filter(Boolean);
      out.push({ label, type, options, required: r.querySelector('.if-req input').checked });
    });
    return out;
  }
  function publishForm() {
    if (!state.conv) return;
    const title = $('interact-title-input').value.trim();
    if (!title) return toast('请填写标题');
    const fields = collectFields();
    if (!fields.length) return toast('请至少添加一个项目');
    socket.emit('form:publish', {
      convId: state.conv.convId, kind: state.interactKind, title,
      desc: $('interact-desc').value.trim(),
      anonymous: $('interact-anon').checked, fields,
    }, (res) => {
      if (res && res.error) return toast(res.error);
      $('modal-interact').classList.add('hidden');
      toast('已发起，等待大家填写');
    });
  }
  function formCardEl(m) {
    const info = m.form || {};
    const wrap = document.createElement('div');
    wrap.className = 'msg-bubble interact-bubble' + genderClass(m.from && m.from.id);
    wrap.dataset.formId = info.id || '';
    wrap.innerHTML =
      '<div class="ib-head"><span class="ib-ico">' + (info.kind === 'survey' ? '📝' : '📊') + '</span>' +
      '<span class="ib-kind">' + (info.kind === 'survey' ? '调查表' : '采集统计') + '</span>' +
      (info.anonymous ? '<span class="ib-anon">匿名</span>' : '') + '</div>' +
      '<div class="ib-title">' + esc(info.title || '') + '</div>' +
      (info.desc ? '<div class="ib-desc">' + esc(info.desc) + '</div>' : '') +
      '<div class="ib-meta">共 ' + (info.fieldCount || 0) + ' 个项目 · 发起人 ' + esc(info.ownerNick || (m.from && m.from.nick) || '') + '</div>' +
      '<div class="ib-actions"><button class="btn primary mini ib-open">填写 / 查看</button></div>';
    wrap.querySelector('.ib-open').onclick = () => openFormModal(info.id);
    return wrap;
  }
  function openFormModal(formId) {
    if (!formId) return;
    socket.emit('form:info', { formId }, (res) => {
      if (!res || res.error) return toast((res && res.error) || '无法打开该表单');
      state.formData = res;
      renderFormModal();
      $('modal-form').classList.remove('hidden');
    });
  }
  function renderFormModal() {
    const r = state.formData;
    if (!r || !r.form) return;
    const f = r.form;
    const mine = r.mine || {};
    $('form-modal-title').textContent = (f.kind === 'survey' ? '📝 调查表 · ' : '📊 采集统计 · ') + f.title;
    let html = '<div class="fm-head"><div class="fm-line"><span class="ib-kind">' + (f.kind === 'survey' ? '调查表' : '采集统计') + '</span>' +
      (f.anonymous ? '<span class="ib-anon">匿名</span>' : '') +
      '<span class="fm-by">发起人 ' + esc(f.ownerNick || '') + ' · 已填写 ' + (r.submittedCount || 0) + ' 人</span></div>' +
      (f.desc ? '<div class="fm-desc">' + esc(f.desc) + '</div>' : '') +
      (f.closed ? '<div class="fm-closed">该表单已结束，仅供查看</div>' : '') + '</div>';
    html += '<div class="fm-fields">';
    (f.fields || []).forEach((fd) => {
      const v = mine[fd.id];
      html += '<div class="fm-field" data-fid="' + fd.id + '"><div class="fm-label">' + esc(fd.label) + (fd.required ? ' <span class="req">*</span>' : '') + '</div>';
      if (fd.type === 'number') html += '<input class="fm-input" type="number" value="' + esc(v == null ? '' : v) + '">';
      else if (fd.type === 'select') {
        html += '<select class="fm-input"><option value="">请选择</option>' + (fd.options || []).map((o) => '<option' + (v === o ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select>';
      } else if (fd.type === 'multi') {
        const arr = Array.isArray(v) ? v : [];
        html += '<div class="fm-multi">' + (fd.options || []).map((o) => '<label class="chk"><input type="checkbox" value="' + esc(o) + '"' + (arr.indexOf(o) >= 0 ? ' checked' : '') + '> ' + esc(o) + '</label>').join('') + '</div>';
      } else html += '<input class="fm-input" maxlength="300" value="' + esc(v == null ? '' : v) + '">';
      html += '</div>';
    });
    html += '</div>';
    if (r.canView) {
      html += '<div class="fm-results"><div class="fm-results-title">📊 填写数据（仅发起人可见）</div>';
      (r.summary || []).forEach((sm) => {
        html += '<div class="fm-sum"><div class="fm-sum-label">' + esc(sm.label) + '</div>';
        if (sm.counts) {
          const total = Object.keys(sm.counts).reduce((a, k) => a + sm.counts[k], 0) || 1;
          html += Object.keys(sm.counts).map((k) => '<div class="fm-bar"><span class="fm-bar-k">' + esc(k) + '</span><div class="fm-bar-bg"><div class="fm-bar-fill" style="width:' + Math.round(sm.counts[k] / total * 100) + '%"></div></div><span class="fm-bar-v">' + sm.counts[k] + '</span></div>').join('');
        } else {
          html += '<div class="fm-samples">' + ((sm.samples || []).length ? (sm.samples || []).map((x) => '<span class="fm-chip">' + esc(x) + '</span>').join('') : '<span class="fm-empty">暂无数据</span>') + '</div>';
        }
        html += '</div>';
      });
      html += '<div class="fm-rows-title">逐条明细</div><div class="fm-table-wrap"><table class="fm-table"><thead><tr><th>#</th><th>' + (f.anonymous ? '填写人' : '用户名（账号）') + '</th>' + (f.fields || []).map((fd) => '<th>' + esc(fd.label) + '</th>').join('') + '<th>时间</th></tr></thead><tbody>';
      (r.rows || []).forEach((row, i) => {
        html += '<tr><td>' + (i + 1) + '</td><td>' + esc(f.anonymous ? '匿名' : (row.nick + '（' + row.account + '）')) + '</td>' +
          (f.fields || []).map((fd) => '<td>' + esc(Array.isArray(row.values[fd.id]) ? (row.values[fd.id] || []).join('、') : (row.values[fd.id] || '')) + '</td>').join('') +
          '<td>' + fmtFull(row.ts) + '</td></tr>';
      });
      html += '</tbody></table></div></div>';
    } else {
      html += '<div class="fm-mine-tip">' + (r.mine ? '你已经填写过了，可再次修改后提交。' : '填写后提交，只有发起人可以看到具体数据。') + '</div>';
    }
    $('form-modal-body').innerHTML = html;
    const acts = $('form-modal-actions');
    acts.innerHTML = '';
    const btnClose = document.createElement('button');
    btnClose.className = 'btn ghost';
    btnClose.textContent = '关闭';
    btnClose.onclick = () => $('modal-form').classList.add('hidden');
    acts.appendChild(btnClose);
    const btnSubmit = document.createElement('button');
    btnSubmit.className = 'btn primary';
    btnSubmit.textContent = r.mine ? '更新我的填写' : '提交';
    btnSubmit.disabled = !!f.closed;
    btnSubmit.onclick = () => submitForm(f);
    acts.appendChild(btnSubmit);
    if (r.canView) {
      const btnToggle = document.createElement('button');
      btnToggle.className = 'btn ghost';
      btnToggle.textContent = f.closed ? '重新开启' : '结束填写';
      btnToggle.onclick = () => socket.emit('form:close', { formId: f.id, closed: !f.closed }, (res) => {
        if (res && res.error) return toast(res.error);
        openFormModal(f.id);
      });
      const btnDel = document.createElement('button');
      btnDel.className = 'btn danger';
      btnDel.textContent = '删除表单';
      btnDel.onclick = () => {
        if (!window.confirm('确定删除该表单及其全部填写数据？')) return;
        socket.emit('form:remove', { formId: f.id }, (res) => {
          if (res && res.error) return toast(res.error);
          $('modal-form').classList.add('hidden');
          state.formData = null;
          toast('已删除');
        });
      };
      acts.appendChild(btnToggle);
      acts.appendChild(btnDel);
    }
  }
  function submitForm(f) {
    const values = {};
    document.querySelectorAll('#form-modal-body .fm-field').forEach((el) => {
      const fid = el.dataset.fid;
      const fd = (f.fields || []).find((x) => x.id === fid);
      if (!fd) return;
      if (fd.type === 'multi') {
        values[fid] = Array.from(el.querySelectorAll('input[type=checkbox]:checked')).map((c) => c.value);
      } else {
        const inp = el.querySelector('.fm-input');
        values[fid] = inp ? inp.value : '';
      }
    });
    socket.emit('form:submit', { formId: f.id, values }, (res) => {
      if (res && res.error) return toast(res.error);
      toast('已提交');
      openFormModal(f.id);
    });
  }

  /* ============================ 互动：娱乐小游戏 ============================ */
  /* 当前会话内可挑战的在线成员（排除自己；大厅用在线用户，群聊用群内在线成员） */
  function gameInviteCandidates() {
    if (!state.conv || state.conv.type !== 'group') return [];
    let uids;
    if (convIsHall(state.conv)) uids = state.users.map((u) => u.id);
    else { const g = groupOf(state.conv); uids = g ? g.members.slice() : []; }
    return uids
      .filter((id) => id !== state.me.id && state.online.has(id))
      .map((id) => userById(id))
      .filter(Boolean);
  }
  function startGame(kind) {
    if (!state.conv || state.conv.type !== 'group') return toast('娱乐小游戏仅支持在大厅和群聊中发起');
    const modeEl = document.querySelector('input[name="gp-mode"]:checked');
    const mode = modeEl ? modeEl.value : 'all';
    let inviteeId = '';
    if (mode === 'duo') {
      inviteeId = $('gp-invitee') ? $('gp-invitee').value : '';
      if (!inviteeId) return toast('请选择要挑战的在线用户');
    }
    socket.emit('game:start', { convId: state.conv.convId, kind, mode, inviteeId }, (res) => {
      if (res && res.error) return toast(res.error);
    });
    if ($('game-pop')) $('game-pop').classList.add('hidden');
  }
  function gameCardEl(m) {
    const wrap = document.createElement('div');
    wrap.className = 'msg-bubble game-bubble' + genderClass(m.from && m.from.id);
    wrap.dataset.gameId = (m.game && m.game.id) || '';
    renderGameBody(wrap, null, m.game || {});
    return wrap;
  }
  const RPS_ICON = { rock: '✊', scissors: '✌️', paper: '✋' };
  function renderGameBody(card, g, info) {
    info = info || {};
    const gid = card.dataset.gameId;
    if (!g) {
      card.innerHTML = '<div class="gb-head">' + esc(info.title || '娱乐小游戏') + '</div><div class="gb-tip">加载中…</div>';
      return;
    }
    const open = g.state === 'open';
    const myId = state.me.id;
    const isOwner = g.ownerId === myId || state.isAdmin;
    const duo = g.mode === 'duo';
    const canPlay = g.inGame !== false;
    const modeTag = duo ? '<span class="gb-mode duo">1v1 · ' + esc(g.ownerNick) + ' VS ' + esc(g.inviteNick || '') + '</span>'
                        : '<span class="gb-mode all">👥 全员参与</span>';
    let html = '<div class="gb-top">' + modeTag +
      '<span class="gb-state ' + (open ? 'on' : 'off') + '">' + (open ? '进行中 · 第 ' + (g.round || 1) + ' 轮' : '已结束') + '</span></div>';

    if (g.kind === 'rps') {
      html += '<div class="gb-title">✊ 石头剪子布 <span class="gb-sub">' + (duo ? '两人各出一手后自动揭晓' : '所有人出完手，发起人揭晓（两人以上两两比）') + '</span></div>';
      const players = g.players || [];
      const revealed = !!g.revealed;
      const myMove = (players.find((p) => p.uid === myId) || {}).move;
      html += '<div class="gb-actions">';
      ['rock', 'scissors', 'paper'].forEach((mv) => {
        const picked = myMove === mv;
        html += '<button class="gb-btn' + (picked ? ' picked' : '') + '" data-act="play" data-val="' + mv + '"' +
          ((!open || !canPlay || revealed || myMove) ? ' disabled' : '') + '>' + RPS_ICON[mv] + ' ' +
          (mv === 'rock' ? '石头' : mv === 'scissors' ? '剪刀' : '布') + '</button>';
      });
      html += '</div>';
      if (!revealed) {
        html += '<div class="gb-wait">已出手 <b>' + players.length + '</b> 人' + (players.length ? '：' + players.map((p) => esc(p.nick)).join('、') : '') + '</div>';
      } else {
        html += '<div class="gb-dice-result">本轮揭晓</div>';
        html += '<div class="gb-list">' + (g.last || []).map((p) =>
          '<div class="gb-player"><span class="gbp-name">' + esc(p.nick) + '</span><span class="gbp-move">' + (RPS_ICON[p.move] || '✊') + ' ' + esc(p.moveName || '') + '</span></div>'
        ).join('') + '</div>';
      }
      const sc = g.scores || {};
      const scoreUsers = players.map((p) => p.uid);
      if (scoreUsers.length) {
        html += '<div class="gb-score">积分榜：' + scoreUsers.map((uid) => {
          const u = userById(uid); return esc((u && u.nick) || '玩家') + ' ' + (sc[uid] || 0) + ' 分';
        }).join('　') + '</div>';
      }
      if (open && isOwner) {
        if (revealed) html += '<button class="gb-next" data-act="next">🔁 再来一轮</button>';
        else if (!duo) html += '<button class="gb-reveal" data-act="reveal"' + (players.length < 2 ? ' disabled' : '') + '>📢 揭晓本轮</button>';
      }
      if (duo && open && !canPlay) html += '<div class="gb-watch">👀 这是 1v1 对局，你正在观战</div>';
    } else if (g.kind === 'dice') {
      html += '<div class="gb-title">🎲 摇骰子猜大小 <span class="gb-sub">玩家下注，发起人开奖（4-6 为大，1-3 为小）</span></div>';
      const players = g.players || [];
      const revealed = g.bigSmall === 'big' || g.bigSmall === 'small';
      const myGuess = (players.find((p) => p.uid === myId) || {}).guess;
      html += '<div class="gb-actions">';
      html += '<button class="gb-btn big' + (myGuess === 'big' ? ' picked' : '') + '" data-act="guess" data-val="big"' +
        ((!open || !canPlay || revealed || myGuess) ? ' disabled' : '') + '>大（4-6）</button>';
      html += '<button class="gb-btn small' + (myGuess === 'small' ? ' picked' : '') + '" data-act="guess" data-val="small"' +
        ((!open || !canPlay || revealed || myGuess) ? ' disabled' : '') + '>小（1-3）</button>';
      html += '</div>';
      if (!revealed) {
        html += '<div class="gb-wait">已下注 <b>' + players.length + '</b> 人' + (players.length ? '：' + players.map((p) => esc(p.nick)).join('、') : '') + '</div>';
      } else {
        html += '<div class="gb-dice-result">开奖点数 <b class="dice-num">' + g.roll + '</b> · ' + (g.bigSmall === 'big' ? '大' : '小') + '</div>';
        html += '<div class="gb-list">' + (g.last || []).map((p) =>
          '<div class="gb-player ' + (p.win ? 'win' : 'lose') + '"><span class="gbp-name">' + esc(p.nick) + '</span>' +
          '<span class="gbp-move">猜' + esc(p.guessName || '') + '</span><span class="gbp-res">' + (p.win ? '✅ 猜中' : '❌ 未中') + '</span></div>'
        ).join('') + '</div>';
      }
      const sc = g.scores || {};
      const scoreUsers = players.map((p) => p.uid);
      if (scoreUsers.length) {
        html += '<div class="gb-score">命中榜：' + scoreUsers.map((uid) => {
          const u = userById(uid); return esc((u && u.nick) || '玩家') + ' ' + (sc[uid] || 0) + ' 次';
        }).join('　') + '</div>';
      }
      if (open && isOwner) {
        if (revealed) html += '<button class="gb-next" data-act="next">🔁 再来一轮</button>';
        else if (!duo) html += '<button class="gb-reveal" data-act="roll"' + (players.length < 2 ? ' disabled' : '') + '>🎲 开奖</button>';
      }
      if (duo && open && !canPlay) html += '<div class="gb-watch">👀 这是 1v1 对局，你正在观战</div>';
    } else if (g.kind === 'idiom') {
      html += '<div class="gb-title">🐉 成语接龙 <span class="gb-sub">用上一个成语末字接新的四字成语' + (duo ? '（仅两位对战者可接）' : '，大家轮流接') + '</span></div>';
      html += '<div class="gb-current">当前：<b>' + esc(g.current || '') + '</b> → 请以「<b class="gb-key">' + esc((g.current || '').slice(-1)) + '</b>」开头</div>';
      if (open && canPlay) {
        html += '<div class="gb-actions"><input class="gb-input" maxlength="4" placeholder="输入 4 个汉字的成语"><button class="gb-btn primary" data-act="chain">接龙</button></div>';
      } else if (open && !canPlay) {
        html += '<div class="gb-watch">👀 这是 1v1 对局，你正在观战，等待 ' + esc(g.ownerNick) + ' / ' + esc(g.inviteNick || '') + ' 接龙</div>';
      }
      html += '<div class="gb-chain">' + (g.chain || []).map((w) => esc(w)).join(' → ') + '</div>';
    }
    html += '<div class="gb-foot"><span>发起人 ' + esc(g.ownerNick || '') + '</span>' + (open ? '<button class="gb-stop">结束本局</button>' : '') + '</div>';
    card.innerHTML = html;

    card.querySelectorAll('.gb-btn').forEach((b) => {
      b.onclick = () => {
        const act = b.dataset.act;
        const input = card.querySelector('.gb-input');
        const val = act === 'chain' ? (input ? input.value.trim() : '') : b.dataset.val;
        if (act === 'chain' && !val) return toast('请输入成语');
        b.disabled = true;
        socket.emit('game:action', { gameId: gid, action: act === 'play' ? 'play' : act, value: val }, (res) => {
          b.disabled = false;
          if (res && res.error) return toast(res.error);
          if (input) input.value = '';
          if (res && res.hint) toast('接龙成功！可接：' + res.hint);
        });
      };
    });
    const next = card.querySelector('.gb-next');
    if (next) next.onclick = () => socket.emit('game:next', { gameId: gid }, (res) => { if (res && res.error) toast(res.error); });
    const stop = card.querySelector('.gb-stop');
    if (stop) stop.onclick = () => socket.emit('game:stop', { gameId: gid }, (res) => { if (res && res.error) toast(res.error); });
  }
  function refreshGameCards() {
    document.querySelectorAll('.game-bubble').forEach((card) => {
      const gid = card.dataset.gameId;
      if (!gid || card.dataset.loaded === gid) return;
      socket.emit('game:info', { gameId: gid }, (res) => {
        if (!res || !res.ok) return;
        card.dataset.loaded = gid;
        renderGameBody(card, res.game);
      });
    });
  }

  function renderMsgs() {
    const box = $('msgs');
    box.innerHTML = '';
    if (!state.conv) return;
    const list = state.msgs[state.conv.convId] || [];
    list.forEach((m) => box.appendChild(msgEl(m)));
    box.scrollTop = box.scrollHeight;
    refreshGameCards();
  }

  function scrollBottom() {
    const box = $('msgs');
    box.scrollTop = box.scrollHeight;
  }

  function pushMsg(m) {
    const arr = state.msgs[m.convId] || (state.msgs[m.convId] = []);
    if (m.id && arr.some((x) => x.id === m.id)) return;
    arr.push(m);
    const active = state.conv && state.conv.convId === m.convId;
    if (active) {
      $('msgs').appendChild(msgEl(m));
      scrollBottom();
      if (m.type === 'game') refreshGameCards();
    } else if (m.type !== 'system') {
      // 收到来自未聊过的好友的私聊时，先把对方加入私聊列表，再渲染侧栏，保证会话可见
      if (m.from && m.from.id !== state.me.id && m.convId.startsWith('p:') && !state.dmList.includes(m.from.id)) {
        state.dmList.push(m.from.id);
        localStorage.setItem('lanchat_dms', JSON.stringify(state.dmList));
      }
      state.unread[m.convId] = (state.unread[m.convId] || 0) + 1;
      renderSidebar();
      updateFaviconBadge();
      notifyIncoming(m);
      if (m.from && m.from.id !== state.me.id) {
        const isDm = m.convId.startsWith('p:');
        toast((isDm ? '私聊 ' : '') + m.from.nick + '：' + (m.type === 'text' ? (m.text || '').slice(0, 20) : '[文件/媒体]'));
      }
    } else if (pageIdle() && m.type !== 'system' && m.from && m.from.id !== state.me.id) {
      // 当前会话在后台标签页 / 窗口失焦时收到消息：提示音 + 标题
      notifyIncoming(m);
    }
  }

  /* ============================ 新消息提醒（提示音 + 标题闪烁） ============================ */
  let audioCtx = null;
  function playDing() {
    if (!state.soundOn) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      // 两声清脆“叮咚”
      [880, 660].forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const t0 = now + i * 0.16;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(t0); osc.stop(t0 + 0.16);
      });
    } catch (e) { /* 浏览器不支持时静默 */ }
  }
  let docTitleBase = '局域网聊天室';
  let titleTimer = null;
  let titleFlashing = false;
  /** 当前是否处于“不在看聊天页”的状态：窗口失焦或标签页隐藏 */
  function pageIdle() {
    let focused = true;
    try { focused = document.hasFocus(); } catch (e) { focused = true; }
    return !focused || document.visibilityState === 'hidden';
  }
  function startTitleFlash() {
    if (!pageIdle()) return;
    if (titleFlashing) return;
    titleFlashing = true;
    let on = false;
    titleTimer = setInterval(() => {
      on = !on;
      document.title = on ? '【您有新的消息】' : docTitleBase;
    }, 800);
  }
  function stopTitleFlash() {
    if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
    titleFlashing = false;
    document.title = docTitleBase;
  }
  window.addEventListener('focus', stopTitleFlash);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') stopTitleFlash(); });
  function totalUnread() { return Object.values(state.unread).reduce((a, b) => a + (Number(b) || 0), 0); }
  function updateFaviconBadge() {
    const n = totalUnread();
    let link = document.querySelector("link[rel='icon']");
    if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
    if (!n) { link.href = 'data:,'; return; }
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const x = c.getContext('2d');
    x.fillStyle = '#ef4444'; x.beginPath(); x.arc(32, 32, 28, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#fff'; x.font = 'bold ' + (n > 99 ? 22 : 30) + 'px sans-serif';
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(n > 99 ? '99+' : String(n), 32, 34);
    link.href = c.toDataURL('image/png');
  }
  /** 收到他人消息且不在当前会话（或页面不在前台）时提醒 */
  function notifyIncoming(m) {
    if (!m || m.type === 'system') return;
    if (m.from && m.from.id === state.me.id) return;
    playDing();
    if (pageIdle()) startTitleFlash();
  }

  /* ============================ 发送 ============================ */
  function sendText() {
    const box = $('input');
    const text = box.value.trim();
    if (!text) return;
    if (!state.conv) return toast('请先选择一个会话');
    const tpayload = { convId: state.conv.convId, type: 'text', text };
    if (state.quoteMsg) tpayload.quote = state.quoteMsg;
    const ms = collectMentions(text);
    if (ms.length) tpayload.mentions = ms;
    if (isBotConv(state.conv) && $('bot-model') && $('bot-model').value) tpayload.model = $('bot-model').value;
    socket.emit('chat:send', tpayload, (res) => {
      if (res && res.error) toast(res.error);
    });
    box.value = '';
    clearQuote();
    hideMention();
    autoGrow();
  }

  function guessType(mime, name) {
    const n = String(name || '').toLowerCase();
    if (/^image\//.test(mime) || /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/.test(n)) return 'image';
    if (/^audio\//.test(mime) || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/.test(n)) return 'audio';
    if (/^video\//.test(mime) || /\.(mp4|webm|mov|mkv|avi)$/.test(n)) return 'video';
    return 'file';
  }

  /** 头像统一处理：居中裁剪为正方形，缩放到 size×size，输出 jpeg，保证各处尺寸一致 */
  function cropAvatar(file, size) {
    size = size || 256;
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
          if (!side) { URL.revokeObjectURL(url); return reject(new Error('图片尺寸无效')); }
          const sx = ((img.naturalWidth || img.width) - side) / 2;
          const sy = ((img.naturalHeight || img.height) - side) / 2;
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          URL.revokeObjectURL(url);
          canvas.toBlob((blob) => {
            if (blob) resolve(blob); else reject(new Error('图片编码失败'));
          }, 'image/jpeg', 0.9);
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败')); };
      img.src = url;
    });
  }

  function uploadOne(file, cb) {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      setProgress(e.loaded / e.total, file.name);
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
      if (xhr.status !== 200) return cb(new Error(data.error || '上传失败'));
      cb(null, data);
    };
    xhr.onerror = () => cb(new Error('网络错误'));
    const fd = new FormData();
    fd.append('file', file, file.name);
    xhr.send(fd);
  }

  function uploadMediaFile(file, convId, cb) {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload-media');
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(e.loaded / e.total, file.name); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
      if (xhr.status !== 200) return cb(new Error(data.error || '上传失败'));
      cb(null, data);
    };
    xhr.onerror = () => cb(new Error('网络错误'));
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('convId', convId);
    xhr.send(fd);
  }

  function setProgress(ratio, name) {
    $('upload-bar').classList.remove('hidden');
    $('upload-fill').style.width = Math.round(ratio * 100) + '%';
    $('upload-text').textContent = '上传中 ' + Math.round(ratio * 100) + '% · ' + (name || '');
  }

  async function handleFiles(files) {
    if (!state.conv) return toast('请先选择一个会话');
    if (state.settings && state.settings.fileUpload === false && !state.isAdmin) return toast('管理员已关闭文件 / 图片发送');
    const list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    for (const file of list) {
      await new Promise((resolve) => {
        uploadOne(file, (err, info) => {
          if (err) { toast('上传失败：' + err.message); return resolve(); }
          const type = guessType(file.type, info.name);
          const isDm = String(state.conv.convId).startsWith('p:');
          const burn = !!(state.burnNext && type === 'image' && isDm);
          socket.emit('chat:send', {
            convId: state.conv.convId,
            type,
            file: info,
            burn,
          }, (res) => { if (res && res.error) toast(res.error); });
          resolve();
        });
      });
    }
    $('upload-bar').classList.add('hidden');
    $('upload-fill').style.width = '0';
  }

  /* ============================ 媒体面板 ============================ */
  /* ---- 播放水印图片预览 ---- */
  function renderWmPreview() {
    const box = $('wm-preview');
    const input = $('media-wm-image');
    if (!box || !input) return;
    const url = input.value.trim();
    if (!url) { box.classList.add('hidden'); box.innerHTML = '<img id="wm-preview-img" alt="水印预览">'; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<img id="wm-preview-img" src="' + esc(url) + '" alt="水印预览" onerror="this.style.display=\'none\'">';
  }

  /* ---- 媒体搜索（在线音乐 / 影视采集） ---- */
  function msSwitchTab(name) {
    state.msMode = name;
    document.querySelectorAll('.ms-tab').forEach((t) => t.classList.toggle('active', t.dataset.ms === name));
    document.querySelectorAll('.ms-pane').forEach((pk) => pk.classList.toggle('hidden', pk.dataset.mspane !== name));
    state.msResults = []; state.msSel = [];
    msRender();
  }
  function msRender() {
    const box = $('ms-results');
    if (!box) return;
    box.innerHTML = '';
    const list = state.msResults || [];
    if (!list.length) {
      box.innerHTML = '<div class="ms-empty">输入关键词后点击搜索</div>';
    } else {
      list.forEach((it, i) => {
        const div = document.createElement('div');
        div.className = 'ms-item' + (state.msSel.includes(i) ? ' sel' : '');
        const pic = it.pic ? '<img src="' + esc(it.pic) + '" alt="">' : '<img alt="">';
        div.innerHTML = pic + '<div class="ms-name">' + esc(it.name) + (it.direct === false ? '<span class="ms-tag">需解析</span>' : '') +
          '<div class="ms-sub">' + esc((it.artist || it.remarks || '') + (it.sourceName ? (((it.artist || it.remarks) ? ' · ' : '') + it.sourceName) : '')) + '</div></div>';
        div.onclick = () => {
          const idx = state.msSel.indexOf(i);
          if (idx >= 0) state.msSel.splice(idx, 1); else state.msSel.push(i);
          msRender();
        };
        box.appendChild(div);
      });
    }
    const c = $('ms-sel-count');
    if (c) c.textContent = '已选 ' + state.msSel.length + ' 项';
  }
  async function msSearchMusic() {
    const kw = ($('music-kw').value || '').trim();
    if (!kw) return toast('请输入歌曲 / 歌手名');
    const source = $('music-source').value;
    $('ms-results').innerHTML = '<div class="ms-empty">搜索中…</div>';
    try {
      const r = await fetch('/api/music/search?source=' + encodeURIComponent(source) + '&count=20&kw=' + encodeURIComponent(kw), { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json();
      if (j.error) { toast(j.error); return msRender(); }
      state.msResults = (j.list || []).map((x) => ({ name: x.name, artist: x.artist, pic: x.pic, source: x.source, id: x.id, type: 'music' }));
      state.msSel = [];
      msRender();
      if (!state.msResults.length) toast(j.note || '没有找到相关歌曲');
    } catch (e) { toast('搜索失败：' + e.message); msRender(); }
  }
  async function msSearchVod() {
    const kw = ($('vod-kw').value || '').trim();
    if (!kw) return toast('请输入影片名称');
    const src = $('vod-source') ? $('vod-source').value : '';
    $('ms-results').innerHTML = '<div class="ms-empty">搜索中…</div>';
    try {
      const r = await fetch('/api/vod/search?wd=' + encodeURIComponent(kw) + (src ? '&src=' + encodeURIComponent(src) : ''), { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json();
      if (j.error) { toast(j.error); return msRender(); }
      state.msResults = (j.list || []).map((x) => ({ name: x.name, remarks: x.remarks, pic: x.pic, url: x.url, direct: x.direct !== false, sourceName: x.sourceName, sourceId: x.sourceId, type: 'video' }));
      state.msSel = [];
      msRender();
      if (!state.msResults.length) toast('没有找到相关影片');
    } catch (e) { toast('搜索失败：' + e.message); msRender(); }
  }

  // 加载影视采集源列表供选择（节流，避免频繁请求）
  function loadVodSources(force) {
    const sel = $('vod-source');
    if (!sel) return;
    const now = Date.now();
    if (!force && state.vodSourcesAt && now - state.vodSourcesAt < 10000) return;
    state.vodSourcesAt = now;
    fetch('/api/vod/sources', { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => r.json())
      .then((j) => {
        const cur = sel.value;
        const list = (j && j.sources) || [];
        state.vodSources = list;
        sel.innerHTML = '<option value="">全部采集源</option>' +
          list.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>').join('');
        if (cur && list.some((x) => x.id === cur)) sel.value = cur;
      })
      .catch(() => {});
  }
  async function msAddSelected() {
    if (!state.conv) return toast('请先选择会话');
    if (!canControlMedia(state.conv)) return toast('你没有添加播放内容的权限');
    const picks = state.msSel.map((i) => state.msResults[i]).filter(Boolean);
    if (!picks.length) return toast('请先选择要添加的条目');
    let ok = 0, fail = 0, warned = 0;
    for (const it of picks) {
      let url = it.url;
      try {
        if (it.type === 'music') {
          const r = await fetch('/api/music/url?id=' + encodeURIComponent(it.id) + '&source=' + encodeURIComponent(it.source || 'netease') + '&br=320', { headers: { Authorization: 'Bearer ' + token } });
          const j = await r.json();
          if (j.error || !j.url) { fail++; continue; }
          url = j.url;
        }
        if (!url) { fail++; continue; }
        await new Promise((resolve) => {
          socket.emit('media:add', { convId: state.conv.convId, url, title: it.name + (it.artist ? ' - ' + it.artist : '') }, (res) => {
            if (res && res.error) fail++; else { ok++; if (res && res.warn) warned++; }
            resolve();
          });
        });
      } catch (e) { fail++; }
    }
    state.msSel = [];
    msRender();
    toast('已添加 ' + ok + ' 项到播放列表' + (fail ? '，' + fail + ' 项失败' : '') + (warned ? '，其中 ' + warned + ' 项为网页地址（播放时自动用解析接口）' : ''));
  }

  /* 从夹带 HTML 标签 / 「集名$直链」的脏文本中抽出真正可播放的地址（与服务器同一套规则） */
  function scanMediaInput(raw) {
    const isMed = (u) => /m3u8/i.test(u) || /\.(mp4|m3u8|mp3|m4a|aac|flac|wav|flv|mkv|ts|webm|mov|avi)([?#]|$)/i.test(u);
    const trim = (u) => String(u).trim().replace(/[)\]}>.,;:'"]+$/g, '').replace(/&amp;/gi, '&');
    const grab = (seg) => (seg.match(/https?:\/\/[^\s"'<>\\]+/gi) || []).map(trim).filter(isMed);
    let text = String(raw == null ? '' : raw).trim()
      .replace(/<!\[CDATA\[|\]\]>/g, '')
      .replace(/\\\//g, '/')
      .replace(/&#x2f;|&#47;/gi, '/')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\uFF04/g, '$');
    const attrs = [];
    text = text.replace(/(?:href|src|data-src|data-url|data-original)\s*=\s*["']([^"']+)["']/gi, (m, u) => { attrs.push(u); return ' '; });
    text = text.replace(/<[^>]*>/g, '\n');
    for (const segRaw of (text + '\n' + attrs.join('\n')).split(/[#\n]/)) {
      let seg = segRaw.replace(/\s+/g, ' ').trim();
      if (!seg) continue;
      seg = seg.split('$$$')[0];
      const di = seg.lastIndexOf('$');
      if (di >= 0) seg = seg.slice(di + 1);
      const urls = grab(seg);
      if (urls.length) return urls[0];
    }
    return '';
  }
  /* 解析粘贴 / 编辑的播放内容，返回 { url, direct }：
     direct=true 拿到 m3u8 / mp4 等直链；direct=false 只识别出网页地址（需解析接口）。 */
  function resolveMediaInput(raw) {
    const isMed = (u) => /m3u8/i.test(u) || /\.(mp4|m3u8|mp3|m4a|aac|flac|wav|flv|mkv|ts|webm|mov|avi)([?#]|$)/i.test(u);
    const trim = (u) => String(u).trim().replace(/[)\]}>.,;:'"]+$/g, '').replace(/&amp;/gi, '&');
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return { url: '', direct: false };
    if (/^https?:\/\/[^\s"'<>\\]+$/i.test(s) && isMed(s)) return { url: trim(s), direct: true };
    let hit = scanMediaInput(s);
    if (!hit && /%[0-9a-f]{2}/i.test(s)) {
      try { hit = scanMediaInput(decodeURIComponent(s)); } catch (e) { hit = ''; }
    }
    if (hit) return { url: hit, direct: true };
    const m = s.match(/https?:\/\/[^\s"'<>\\]+/i);
    if (m) return { url: trim(m[0]), direct: false };
    return { url: '', direct: false };
  }
  function cleanMediaUrl(raw) {
    const r = resolveMediaInput(raw);
    return r.direct ? r.url : '';
  }

  function mediaOf(convId) { return state.media[convId] || null; }

  function renderPlaylist() {
    const conv = state.conv;
    const ul = $('playlist');
    ul.innerHTML = '';
    if (!conv) return;
    const m = mediaOf(conv.convId);
    const can = canControlMedia(conv);
    const list = (m && m.playlist) || [];
    if (!list.length) {
      ul.innerHTML = '<li class="pl-empty">播放列表为空</li>';
      return;
    }
    list.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'pl-item' + (m.current === item.id ? ' playing' : '');
      const icon = item.kind === 'audio' ? '🎵' : '🎬';
      li.innerHTML = '<span class="pl-icon">' + icon + '</span><span class="pl-title">' + esc(item.title) + '</span>' +
        (item.status === 'pending' ? '<span class="pl-pending">待审核</span>' : '') +
        (item.kind === 'page' ? '<span class="pl-page">需解析</span>' : '') +
        (can ? '<span class="pl-edit" title="修改链接 / 标题">✎</span><span class="pl-del" title="删除">×</span>' : '');
      li.onclick = () => {
        if (!can) return toast('你没有切换播放内容的权限');
        if (item.status === 'pending') return toast('该片源待管理员审核通过后才能播放');
        socket.emit('media:select', { convId: conv.convId, itemId: item.id, time: 0 }, (res) => {
          if (res && res.error) toast(res.error);
        });
      };
      const del = li.querySelector('.pl-del');
      if (del) del.onclick = (ev) => {
        ev.stopPropagation();
        socket.emit('media:remove', { convId: conv.convId, itemId: item.id }, () => {});
      };
      const ed = li.querySelector('.pl-edit');
      if (ed) ed.onclick = (ev) => {
        ev.stopPropagation();
        editPlaylistItem(conv.convId, item);
      };
      ul.appendChild(li);
    });
  }

  /* 修改片源：链接与标题 */
  function editPlaylistItem(convId, item) {
    promptInput('修改播放链接', '标题（可留空）', item.title || '', (title) => {
      promptInput('修改播放链接', '播放直链（http/https，m3u8 / mp4 / mp3）', item.url || '', (url) => {
        const picked = resolveMediaInput(url);
        if (!picked.url) return toast('未能识别出有效播放地址');
        socket.emit('media:edit', { convId, itemId: item.id, url: picked.url, title }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('片源已更新');
        });
      });
    });
  }

  const MEDIA_MODE_LABEL = { sequence: '按顺序', loop: '循环', shuffle: '随机' };
  let mediaFoldConvId;
  function renderMediaPanel() {
    const conv = state.conv;
    const can = canControlMedia(conv);
    const m = conv ? mediaOf(conv.convId) : null;
    // 切换会话时，把「播放设置 / 添加片源」恢复为默认折叠
    const curConvId = conv ? conv.convId : null;
    if ($('media-fold') && mediaFoldConvId !== curConvId) {
      mediaFoldConvId = curConvId;
      $('media-fold').removeAttribute('open');
    }
    $('media-form').classList.toggle('hidden', !can);
    $('media-tools').classList.toggle('hidden', !can);
    if ($('media-search')) $('media-search').classList.toggle('hidden', !can);
    $('media-guest-tip').classList.toggle('hidden', can || !conv);
    loadVodSources();
    renderMediaWindowTip(conv);
    // 群聊 / 私聊：一起看 / 听 只允许设置播放水印，且水印内容统一取自后台
    const isHallConv = curConvId === 'g:hall';
    const wmOnly = !!curConvId && !isHallConv;
    if ($('media-mode-row')) $('media-mode-row').classList.toggle('hidden', wmOnly);
    if ($('media-wm-edit')) $('media-wm-edit').classList.toggle('hidden', wmOnly);
    if ($('media-wm-note')) $('media-wm-note').classList.toggle('hidden', !wmOnly);
    if (m && !state.wmDirty) {
      $('media-mode').value = m.mode || 'sequence';
      $('media-wm-enabled').checked = !!(m.watermark && m.watermark.enabled);
      $('media-wm-text').value = (m.watermark && m.watermark.text) || '';
      if ($('media-wm-image')) $('media-wm-image').value = (m.watermark && m.watermark.image) || '';
      renderWmPreview();
    }
    if ($('media-fold-state')) {
      if (can) {
        const wm = m && m.watermark;
        const wmOn = !!(wm && wm.enabled && ((wm.text || '').trim() || (wm.image || '').trim()));
        $('media-fold-state').textContent = wmOnly
          ? '（' + (wmOn ? '水印开' : '水印关') + '）'
          : '（' + (MEDIA_MODE_LABEL[(m && m.mode) || 'sequence'] || '按顺序') + ' · ' + (wmOn ? '水印开' : '水印关') + '）';
      } else {
        $('media-fold-state').textContent = '';
      }
    }
    renderPlaylist();
    if (!conv) return;
    const cur = m && (m.playlist || []).find((i) => i.id === m.current);
    $('now-playing').textContent = cur ? ('正在播放：' + cur.title) : '当前会话未播放';
    // 面板只展示当前会话的片源列表；播放器本身跟随全局“正在播放的会话”，切走不停止
    syncPlayer();
    renderPlayerChat();
  }

  /** 当前播放器应跟随的会话：正在播放的会话优先，否则跟随当前打开会话 */
  function effectivePlayerConvId() {
    if (state.playerConvId && isConvPlaying(state.playerConvId)) return state.playerConvId;
    if (state.conv && isConvPlaying(state.conv.convId)) return state.conv.convId;
    return state.conv ? state.conv.convId : null;
  }
  function isConvPlaying(convId) {
    const m = state.media[convId];
    return !!(m && m.current && m.playback && m.playback.state === 'playing');
  }
  function convDisplayName(convId) {
    if (!convId) return '';
    if (convId === 'g:hall') return '公共大厅';
    if (convId.startsWith('g:')) {
      const g = state.groups.find((x) => 'g:' + x.id === convId);
      return g ? g.name : '群聊';
    }
    const parts = convId.split(':');
    const other = parts[1] === state.me.id ? parts[2] : parts[1];
    const u = userById(other);
    return u ? ('与 ' + u.nick + ' 的私聊') : '私聊';
  }
  /** 把全局正在播放会话的状态推给播放器，播放不受切会话 / 打开面板影响 */
  function syncPlayer() {
    const followId = effectivePlayerConvId();
    const m = followId ? state.media[followId] : null;
    const conv = followId && followId.startsWith('p:')
      ? { type: 'dm', convId: followId }
      : (followId ? { type: 'group', id: followId.slice(2), convId: followId } : null);
    const can = followId ? canControlMedia(conv) : false;
    const cur = m && (m.playlist || []).find((i) => i.id === m.current);

    // 顶部提示：正在播放其他会话时可一键跳回
    const bar = $('player-bar');
    if (bar) {
      if (followId && cur && (!state.conv || state.conv.convId !== followId)) {
        bar.classList.remove('hidden');
        $('player-bar-name').textContent = '正在 ' + convDisplayName(followId) + ' 播放：' + (cur.title || '媒体');
      } else {
        bar.classList.add('hidden');
      }
    }

    MediaRoom.setState({
      convId: followId,
      canControl: can,
      playlist: (m && m.playlist) || [],
      current: m ? m.current : null,
      playback: m ? m.playback : null,
      watermark: m ? m.watermark : null,
    });
    renderPlayerChat();
  }

  function applyMediaState(p) {
    const wasPlaying = isConvPlaying(p.convId);
    state.media[p.convId] = {
      playlist: p.playlist || [],
      current: p.current || null,
      playback: p.playback || null,
      mode: p.mode || 'sequence',
      watermark: p.watermark || { enabled: false, text: '' },
    };
    // 只要该会话处于播放中，播放器就跟随它；人为暂停 / 片源移除后跟随规则自动回退
    if (p.current && p.playback && p.playback.state === 'playing') {
      state.playerConvId = p.convId;
    } else if (state.playerConvId === p.convId && !(p.current && p.playback && p.playback.state === 'playing')) {
      // 该会话被人为暂停或清空：释放绑定，播放器回退到当前打开会话
      state.playerConvId = null;
    }
    void wasPlaying;
    if (state.conv && state.conv.convId === p.convId) renderMediaPanel();
    else syncPlayer();
    renderPlayerChat();
  }

  /* ============ 一键清屏 / 播放时段 / 播放时同步聊天 ============ */
  function canClearConv(conv) {
    if (!conv) return false;
    if (conv.convId === 'g:hall') return !!state.isAdmin;
    if (conv.type === 'group') {
      const g = state.groups.find((x) => x.id === conv.id);
      return !!state.isAdmin || !!(g && g.ownerId === state.me.id);
    }
    return true;   // 私聊：双方均可
  }
  function clearCurrentConv() {
    const conv = state.conv;
    if (!conv) return;
    if (!canClearConv(conv)) return toast('你没有一键清屏的权限');
    if (!confirm('确定清空「' + convDisplayName(conv.convId) + '」的聊天记录？该操作不可恢复。')) return;
    socket.emit('chat:clear', { convId: conv.convId }, (res) => {
      if (res && res.error) return toast(res.error);
      toast('已清空');
    });
  }

  function mediaWindowKind(conv) {
    if (!conv) return null;
    if (conv.convId === 'g:hall') return 'hall';
    if (conv.type === 'group') return 'group';
    if (conv.type === 'dm') return 'dm';
    return null;
  }
  function mediaWindowText(conv) {
    const mw = state.mediaWindow;
    const k = mediaWindowKind(conv);
    const w = k && mw && mw[k];
    if (!w || !w.enabled) return '';
    return w.from + '–' + w.to;
  }
  function inMediaWindow(conv) {
    const k = mediaWindowKind(conv);
    const w = k && state.mediaWindow && state.mediaWindow[k];
    if (!w || !w.enabled) return true;
    const toMin = (x) => { const p = String(x || '0:0').split(':'); return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0); };
    const d = new Date();
    const cur = d.getHours() * 60 + d.getMinutes();
    const a = toMin(w.from); const b = toMin(w.to);
    if (a === b) return true;
    return a < b ? (cur >= a && cur < b) : (cur >= a || cur < b);
  }
  function renderMediaWindowTip(conv) {
    const el = $('media-window-tip');
    if (!el) return;
    const t = mediaWindowText(conv);
    if (!t) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.textContent = inMediaWindow(conv)
      ? ('⏰ 允许播放时段：' + t + '（当前可播放）')
      : ('⏰ 允许播放时段：' + t + '（当前不可播放，非管理员无法添加 / 播放）');
  }

  /* 正在播放且属于大厅 / 群聊的会话：播放视频时左侧同屏展示聊天 */
  function playerChatConvId() {
    let id = state.playerConvId;
    if (!id && state.conv && isConvPlaying(state.conv.convId)) id = state.conv.convId;
    if (!id) return null;
    if (id === 'g:hall' || id.indexOf('g:') === 0) return id;
    return null;
  }
  function renderPlayerChat() {
    const box = $('player-chat');
    if (!box) return;
    const pbox = $('player-box');
    const chip = $('btn-player-chat-show');
    const cid = playerChatConvId();
    // 边看边聊仅在视频全屏状态下显示（未全屏一律不展示，效果类似直播）
    if (!cid || !state.playerFull) {
      box.classList.add('hidden');
      if (chip) chip.classList.add('hidden');
      if (pbox) pbox.classList.remove('has-chat');
      return;
    }
    if (state.playerChatHidden) {
      box.classList.add('hidden');
      if (chip) chip.classList.remove('hidden');
      if (pbox) pbox.classList.remove('has-chat');
      return;
    }
    box.classList.remove('hidden');
    if (chip) chip.classList.add('hidden');
    if (pbox) pbox.classList.add('has-chat');
    if (state.playerChatPlayConv !== cid) {
      state.playerChatPlayConv = cid;
      if (!state.msgs[cid]) {
        state.msgs[cid] = [];
        socket.emit('chat:history', { convId: cid, limit: 100 }, (res) => {
          if (res && !res.error) {
            state.msgs[cid] = res.msgs || [];
            if (state.playerChatPlayConv === cid) renderPlayerChat();
          }
        });
      }
    }
    const listEl = $('player-chat-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    const arr = state.msgs[cid] || [];
    arr.slice(-80).forEach((m) => {
      const el = msgEl(m);
      el.classList.add('pc-row');
      listEl.appendChild(el);
    });
    listEl.scrollTop = listEl.scrollHeight;
  }
  function sendPlayerChat() {
    const cid = playerChatConvId();
    const inp = $('player-chat-input');
    if (!cid || !inp) return;
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    socket.emit('chat:send', { convId: cid, type: 'text', text }, (res) => {
      if (res && res.error) toast(res.error);
    });
  }

  /* ============================ 违规举报 ============================ */
  const REPORT_TYPES = ['涉黄赌毒', '涉及政治', '人身攻击', '造谣传谣', '危害国家安全稳定', '其他违规'];
  function renderReportTypes() {
    const box = $('report-types');
    if (!box) return;
    box.innerHTML = '';
    REPORT_TYPES.forEach((t) => {
      const b = document.createElement('button');
      b.className = 'report-type' + (state.reportType === t ? ' active' : '');
      b.textContent = t;
      b.onclick = () => { state.reportType = t; renderReportTypes(); };
      box.appendChild(b);
    });
  }
  function openReport(m) {
    state.reportMsg = m;
    state.reportType = '';
    const target = m.from ? (m.from.nick + '（@' + m.from.account + '）') : '未知用户';
    $('report-target').textContent = '举报对象：' + target + ' · 所在会话：' + (state.conv ? state.conv.name : '—');
    let preview = m.text || '';
    if (!preview && m.file) preview = '[文件] ' + (m.file.name || '');
    if (!preview) preview = '[非文本内容]';
    $('report-quote').textContent = preview.slice(0, 300);
    $('report-note').value = '';
    renderReportTypes();
    $('modal-report').classList.remove('hidden');
  }
  function closeReport() {
    $('modal-report').classList.add('hidden');
    state.reportMsg = null;
    state.reportType = '';
  }
  function submitReport() {
    const m = state.reportMsg;
    if (!m) return;
    if (!state.reportType) return toast('请选择举报类型');
    socket.emit('report:submit', {
      type: state.reportType,
      note: $('report-note').value.trim(),
      targetId: m.from ? m.from.id : '',
      targetNick: m.from ? m.from.nick : '',
      targetAccount: m.from ? m.from.account : '',
      convId: m.convId || (state.conv ? state.conv.convId : ''),
      convName: state.conv ? state.conv.name : '',
      msgId: m.id || '',
      text: (m.text || '').slice(0, 500),
    }, (res) => {
      if (res && res.error) return toast(res.error);
      toast('举报已提交，感谢你的反馈');
      closeReport();
    });
  }

  /* ============================ 查看用户资料 ============================ */
  let userCardId = null;
  function setUcText(id, val) {
    const el = $(id);
    if (el) el.textContent = val || '未填写';
  }
  function openUserCard(uid) {
    if (!uid || uid === state.me.id) return;
    userCardId = uid;
    socket.emit('user:profile', { userId: uid }, (res) => {
      if (!res || res.error || !res.user) return toast((res && res.error) || '无法获取用户资料');
      const u = res.user;
      $('uc-nick').textContent = u.nick || '—';
      $('uc-account').textContent = u.account || '—';
      $('uc-status').textContent = u.online ? '在线' : '离线';
      $('uc-status').className = u.online ? 'uc-online' : 'uc-offline';
      $('uc-role').textContent = u.role === 'admin' ? '🛡️ 管理员' : '';
      const av = $('uc-avatar');
      if (u.avatar) av.innerHTML = '<img src="' + esc(u.avatar) + '" alt="">';
      else { av.textContent = avatarText(u.nick); av.style.background = ''; }
      setUcText('uc-gender', u.gender);
      setUcText('uc-age', u.age ? u.age + ' 岁' : '');
      setUcText('uc-region', u.region);
      setUcText('uc-education', u.education);
      const ulv = Math.max(0, Number(u.level) || 0);
      if ($('uc-level')) $('uc-level').textContent = levelIcons(ulv) + ' Lv' + ulv + ' · 活跃 ' + (Number(u.days) || 0) + ' 天';
      setUcText('uc-email', u.email);
      setUcText('uc-qq', u.qq);
      setUcText('uc-wechat', u.wechat);
      setUcText('uc-weibo', u.weibo);
      $('uc-created').textContent = u.createdAt ? fmtFull(u.createdAt) : '—';
      $('btn-usercard-dm').disabled = !!u.banned && !state.isAdmin;
      $('modal-usercard').classList.remove('hidden');
    });
  }
  function closeUserCard() { $('modal-usercard').classList.add('hidden'); userCardId = null; }

  /* ============================ 成员面板 ============================ */
  function renderMembers() {
    const g = groupOf(state.conv);
    const ul = $('member-list');
    const tools = $('member-tools');
    ul.innerHTML = '';
    if (!g) {
      tools.classList.add('hidden');
      ul.innerHTML = '<li style="color:#6b7280">私聊会话没有成员列表</li>';
      return;
    }
    const isOwner = g.ownerId === state.me.id || state.isAdmin;
    tools.classList.toggle('hidden', !isOwner);
    if (isOwner) {
      const rn = $('group-name-input');
      if (rn) { rn.value = ''; rn.placeholder = '新的群名称（当前：' + (g.name || '') + '）'; }
      const sel = $('invite-select');
      sel.innerHTML = '<option value="">— 选择要邀请的用户 —</option>';
      state.users.filter((u) => !g.members.includes(u.id)).forEach((u) => {
        const o = document.createElement('option');
        o.value = u.id;
        o.textContent = u.nick + '（@' + u.account + '）';
        sel.appendChild(o);
      });
    }
    g.members.slice().sort((a, b) => (a === g.ownerId ? -1 : b === g.ownerId ? 1 : 0)).forEach((uid) => {
      const u = userById(uid);
      if (!u) return;
      const muted = (g.muted || []).includes(uid);
      const li = document.createElement('li');
      li.innerHTML =
        '<span class="dot ' + (state.online.has(uid) ? '' : 'off') + '"></span>' +
        '<div class="m-name"><div>' + esc(u.nick) + (uid === g.ownerId ? ' <span class="tag-owner">群主</span>' : '') +
        (muted ? ' <span class="tag-banned">已禁言</span>' : '') + '</div>' +
        '<div class="m-acc">@' + esc(u.account) + ' · <span class="msg-level">' + levelIcons(levelOfUser(u)) + ' Lv' + levelOfUser(u) + '</span></div></div>';
      li.title = userTitle(u);
      li.onclick = () => { if (uid !== state.me.id) openDm(uid); };
      li.ondblclick = () => { if (uid !== state.me.id) openUserCard(uid); };
      ul.appendChild(li);
    });
  }

  /* ============================ 面板切换 ============================ */
  function switchPanel(name) {
    document.querySelectorAll('.panel-view').forEach((v) => v.classList.toggle('hidden', v.dataset.view !== name));
    document.querySelectorAll('.panel-tab').forEach((t) => t.classList.toggle('active', t.dataset.panel === name));
    if (window.Share) Share.setPanelOpen(name === 'share');
    if (name === 'admin') loadAdminOverview();
    if (name === 'media') { renderMediaPanel(); loadVodSources(true); }
    if (name === 'members') renderMembers();
    if (name === 'share' && state.conv && window.Share) Share.setConv(state.conv, state.isAdmin, canShareTo(state.conv));
  }

  /* ============================ 管理员面板（聊天页内） ============================ */
  function loadAdminOverview() {
    if (!state.isAdmin) return;
    socket.emit('admin:overview', {}, (res) => {
      if (!res || res.error) return;
      state.admin = res;
      renderAdmin();
    });
  }

  function mkBtn(text, fn, kind) {
    const b = document.createElement('button');
    b.className = 'admin-btn' + (kind ? ' ' + kind : '');
    b.textContent = text;
    b.onclick = fn;
    return b;
  }
  function afterAdmin(res) {
    if (res && res.error) { toast(res.error); return; }
    loadAdminOverview();
  }

  function renderAdmin() {
    const d = state.admin;
    if (!d) return;
    const s = d.stats || {};
    const addr = (s.addresses || []).map((a) => a + ':' + (s.port || '')).join(' / ') || '—';
    $('admin-stats').innerHTML =
      '<div class="admin-stat"><b>' + (s.onlineUsers || 0) + '</b><span>在线</span></div>' +
      '<div class="admin-stat"><b>' + (s.totalUsers || 0) + '</b><span>账号</span></div>' +
      '<div class="admin-stat"><b>' + (s.totalGroups || 0) + '</b><span>群组</span></div>' +
      '<div class="admin-stat"><b>' + (s.totalMessages || 0) + '</b><span>消息</span></div>' +
      '<div class="admin-addr">端口 ' + (s.port || '') + ' · 局域网 ' + addr + '</div>';

    const ul = $('admin-users');
    ul.innerHTML = '';
    (d.users || []).slice().sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return String(a.nick).localeCompare(String(b.nick), 'zh');
    }).forEach((u) => {
      const myself = u.id === state.me.id;
      const li = document.createElement('li');
      li.innerHTML =
        '<div class="au-head"><span class="dot ' + (u.online ? '' : 'off') + '"></span>' +
          '<span class="au-nick">' + esc(u.nick) + '</span>' +
          (u.role === 'admin' ? '<span class="tag-admin">管理员</span>' : '') +
          (u.builtin ? '<span class="tag-builtin">内置</span>' : '') +
          (u.banned ? '<span class="tag-banned">已禁言</span>' : '') +
          (myself ? '<span class="tag-me">我</span>' : '') +
        '</div>' +
        '<div class="au-sub">@' + esc(u.account) + ' · IP ' + esc(u.ip) + ' · 注册于 ' + fmtFull(u.createdAt) + '</div>' +
        '<div class="au-actions"></div>';
      const actions = li.querySelector('.au-actions');
      if (!myself) {
        actions.appendChild(mkBtn(u.banned ? '解除禁言' : '禁言', () => {
          socket.emit('admin:ban', { userId: u.id, banned: !u.banned }, afterAdmin);
        }, u.banned ? 'ok' : 'warn'));
        actions.appendChild(mkBtn('踢下线', () => {
          socket.emit('admin:kick', { userId: u.id }, afterAdmin);
        }, 'warn'));
      }
      actions.appendChild(mkBtn('改密码', () => {
        promptInput('重置「' + u.nick + '」的密码', '新密码（至少 4 位）', '', (v) => {
          if (!v) return;
          socket.emit('admin:resetPwd', { userId: u.id, password: v }, (res) => {
            if (res && res.error) return toast(res.error);
            toast('已重置密码');
          });
        });
      }, ''));
      ul.appendChild(li);
    });
    $('admin-user-count').textContent = '(' + (d.users || []).length + ')';

    const gl = $('admin-groups');
    gl.innerHTML = '';
    (d.groups || []).forEach((g) => {
      const li = document.createElement('li');
      li.innerHTML =
        '<div class="au-head"><span class="dot"></span><span class="au-nick">' + esc(g.name) + '</span>' +
          (g.hall ? '<span class="tag-builtin">大厅</span>' : '') + '</div>' +
        '<div class="au-sub">群主 ' + esc(g.ownerName) + ' · ' + g.memberCount + ' 人</div>' +
        '<div class="au-actions"></div>';
      const actions = li.querySelector('.au-actions');
      actions.appendChild(mkBtn('进入', () => {
        if (state.groups.some((x) => x.id === g.id)) { openGroup(g.id); document.body.classList.remove('panel-open'); }
        else toast('你不在该群中，请让群主邀请后再进入');
      }, ''));
      actions.appendChild(mkBtn('清空消息', () => {
        if (!confirm('确定清空「' + g.name + '」的全部聊天记录？不可恢复。')) return;
        socket.emit('admin:clearConv', { convId: 'g:' + g.id }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('已清空该群聊天记录');
        });
      }, 'warn'));
      gl.appendChild(li);
    });
    $('admin-group-count').textContent = '(' + (d.groups || []).length + ')';
  }

  /* ============================ 链接安全确认 ============================ */
  let linkPending = '';
  function confirmOpenLink(url) {
    linkPending = url;
    $('link-full').textContent = url;
    $('modal-link').classList.remove('hidden');
  }
  function openLinkNow() {
    const url = linkPending;
    $('modal-link').classList.add('hidden');
    if (!url) return;
    const w = window.open(url, '_blank');
    if (w) w.opener = null;
  }

  /* ============================ 主题 ============================ */
  function resolveTheme(mode) {
    if (mode === 'auto') {
      const h = new Date().getHours();
      return (h >= 7 && h < 19) ? 'day' : 'night';
    }
    return mode === 'night' ? 'night' : 'day';
  }
  function applyTheme() {
    const mode = state.theme || 'auto';
    document.body.dataset.theme = resolveTheme(mode);
    document.body.dataset.themeMode = mode;
    document.querySelectorAll('input[name="theme"]').forEach((r) => {
      r.checked = (r.value === mode);
      const lab = r.closest('.theme-opt');
      if (lab) lab.classList.toggle('sel', r.checked);
    });
  }
  function setTheme(mode) {
    state.theme = mode;
    localStorage.setItem('lanchat_theme', mode);
    applyTheme();
  }

  /* ============================ 阅后即焚 ============================ */
  let burnPreviewTimer = null;
  function syncBurnBtn() {
    const b = $('btn-burn');
    if (!b) return;
    b.classList.toggle('active', !!state.burnNext);
    b.title = state.burnNext ? '阅后即焚已开启（私聊图片，对方查看 5 秒后自动销毁）' : '阅后即焚（私聊图片，对方查看 5 秒后自动销毁）';
  }
  function viewBurn(m) {
    socket.emit('chat:view', { convId: m.convId, msgId: m.id }, (res) => {
      if (res && res.error) return toast(res.error);
      const f = m.file || {};
      if (f.url) showBurnPreview(f.url, res && res.burnAt);
    });
  }
  function showBurnPreview(url, burnAt) {
    showImage(url);
    const tip = $('burn-preview');
    if (!tip) return;
    tip.classList.remove('hidden');
    const at = Number(burnAt) || (Date.now() + 5000);
    const tick = () => {
      const left = Math.ceil((at - Date.now()) / 1000);
      if (left <= 0) {
        tip.classList.add('hidden');
        $('modal-image').classList.add('hidden');
        clearInterval(burnPreviewTimer);
        return;
      }
      $('burn-preview-sec').textContent = String(left);
    };
    tick();
    clearInterval(burnPreviewTimer);
    burnPreviewTimer = setInterval(tick, 400);
  }
  function startBurnTicker() {
    setInterval(() => {
      document.querySelectorAll('[data-burn-at]').forEach((el) => {
        const left = Math.ceil((Number(el.dataset.burnAt) - Date.now()) / 1000);
        if (left <= 0) {
          el.removeAttribute('data-burn-at');
          el.classList.add('burn-dead');
          el.textContent = '🔥 该图片已销毁';
          return;
        }
        const sec = el.querySelector('.burn-sec');
        if (sec) sec.textContent = String(left);
      });
    }, 500);
  }

  /* ============================ 聊天记录（30 天 + 下载 / 导入） ============================ */
  let historyData = [];      // 当前展示的合并后记录
  let historyServer = [];    // 服务器（30 天内）记录
  let historyImported = [];  // 本地导入的记录
  let historyConvId = null;

  function openHistory() {
    if (!state.conv) return toast('请先选择一个会话');
    historyConvId = state.conv.convId;
    $('history-title').textContent = '聊天记录 · ' + state.conv.name;
    $('history-search').value = '';
    historyImported = loadImportedHistory(historyConvId);
    $('history-list').innerHTML = '<div class="history-empty">载入中…</div>';
    $('modal-history').classList.remove('hidden');
    socket.emit('chat:history', { convId: historyConvId, limit: 500 }, (res) => {
      if (!res || res.error) { $('history-list').innerHTML = '<div class="history-empty">' + esc((res && res.error) || '读取失败') + '</div>'; historyServer = []; return; }
      historyServer = res.msgs || [];
      renderHistory();
    });
  }

  /** 合并服务器记录与导入记录，按 id / 时间去重并升序排列 */
  function mergeHistory() {
    const seen = new Set();
    const out = [];
    historyServer.concat(historyImported).forEach((m) => {
      const key = m.id || ('imp_' + m.ts + '_' + ((m.from || {}).id || '') + '_' + (m.text || (m.file || {}).name || ''));
      if (seen.has(key)) return;
      seen.add(key);
      out.push(m);
    });
    return out.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }

  function historyBody(m) {
    if (m.recalled) return '<span class="hi-dim">撤回了一条消息</span>';
    if (m.burned) return '<span class="hi-dim">图片已销毁</span>';
    if (m.file) {
      const ico = m.type === 'image' ? '🖼️ ' : m.type === 'audio' ? '🎵 ' : m.type === 'video' ? '🎬 ' : '📄 ';
      if (m.file.alive === false) {
        return ico + esc(m.file.name || '') + ' <span class="hi-miss">（文件已不在本机，请在接收文件 IP ' + esc(m.file.host || '—') + ' 的电脑打开）</span>';
      }
      return ico + '[文件] ' + esc(m.file.name || '');
    }
    return esc(m.text || '');
  }

  function renderHistory() {
    historyData = mergeHistory();
    const kw = $('history-search').value.trim().toLowerCase();
    const box = $('history-list');
    box.innerHTML = '';
    const rows = historyData.filter((m) => {
      if (!kw) return true;
      const hay = [m.text, (m.from || {}).nick, (m.file || {}).name].map((x) => String(x || '').toLowerCase()).join(' ');
      return hay.includes(kw);
    });
    if (!rows.length) { box.innerHTML = '<div class="history-empty">没有匹配的聊天记录</div>'; return; }
    rows.forEach((m) => {
      const div = document.createElement('div');
      div.className = 'history-item' + (m.imported ? ' imported' : '');
      div.innerHTML = '<div class="hi-head"><span class="hi-nick">' + esc((m.from || {}).nick || '系统') +
        (m.imported ? ' <span class="hi-tag">导入</span>' : '') +
        '</span><span class="hi-time">' + fmtFull(m.ts) + '</span></div>' +
        '<div class="hi-body">' + historyBody(m) + '</div>';
      box.appendChild(div);
    });
  }

  /* ---------- 下载：导出当前会话完整记录（服务器 + 已导入）为 JSON 文件 ---------- */
  function exportHistory() {
    if (!historyConvId || !state.conv) return toast('请先选择一个会话');
    const payload = {
      app: 'lanchat-history',
      version: 1,
      convId: state.conv.convId,
      convName: state.conv.name,
      exportedAt: new Date().toISOString(),
      account: state.me.account,
      msgs: mergeHistory().map((m) => ({
        id: m.id, convId: m.convId || state.conv.convId, type: m.type || 'text',
        text: m.text || '', file: m.file || null, burn: m.burn || null,
        recalled: !!m.recalled, burned: !!m.burned, ts: m.ts,
        from: m.from ? { id: m.from.id, account: m.from.account, nick: m.from.nick } : null,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '聊天记录_' + state.conv.name + '_' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('已导出 ' + payload.msgs.length + ' 条记录');
  }

  /* ---------- 导入：读取之前下载的 JSON，校验后存到本机浏览器，仅当前会话可看 ---------- */
  const importedStoreKey = (convId) => 'lanchat_history_import_' + state.me.id + '_' + convId;
  function loadImportedHistory(convId) {
    try { return JSON.parse(localStorage.getItem(importedStoreKey(convId)) || '[]'); } catch (e) { return []; }
  }
  function saveImportedHistory(convId, list) {
    try { localStorage.setItem(importedStoreKey(convId), JSON.stringify(list.slice(-5000))); }
    catch (e) { toast('本机存储空间不足，已保留最近的记录'); }
  }
  function importHistory(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); } catch (e) { return toast('文件格式错误，请选择本系统导出的聊天记录 JSON'); }
      if (!data || data.app !== 'lanchat-history' || !Array.isArray(data.msgs)) {
        return toast('不是有效的聊天记录文件');
      }
      if (data.convId && historyConvId && data.convId !== historyConvId) {
        if (!confirm('该记录来自会话「' + (data.convName || data.convId) + '」，与当前会话不一致，仍要导入到当前记录中查看吗？')) return;
      }
      const clean = data.msgs
        .filter((m) => m && (m.ts || m.text || m.file))
        .map((m) => Object.assign({}, m, { imported: true, convId: historyConvId }));
      const old = loadImportedHistory(historyConvId);
      const merged = old.concat(clean);
      const seen = new Set();
      const dedup = merged.filter((m) => {
        const key = m.id || ('imp_' + m.ts + '_' + ((m.from || {}).id || '') + '_' + (m.text || (m.file || {}).name || ''));
        if (seen.has(key)) return false;
        seen.add(key); return true;
      }).sort((a, b) => (a.ts || 0) - (b.ts || 0));
      saveImportedHistory(historyConvId, dedup);
      historyImported = dedup;
      renderHistory();
      toast('已导入 ' + clean.length + ' 条记录（仅保存在本机浏览器）');
    };
    reader.onerror = () => toast('文件读取失败');
    reader.readAsText(file);
  }

  /* ============================ 水印 ============================ */
  /* 设备标签：设备名 + 机号 + 房间号（未绑定时只显示设备名 / 设备号） */
  function deviceLabel() {
    const d = state.device;
    const parts = [];
    if (d && d.name) parts.push(d.name);
    else parts.push('设备 ' + (state.deviceId || DEVICE_ID || ''));
    if (d && d.machine) parts.push('机号 ' + d.machine);
    if (d && d.room) parts.push('房间 ' + d.room);
    return parts.join(' ');
  }
  function renderWatermark() {
    const now = new Date();
    const timeStr = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    const el = $('watermark');
    if (el && window.Watermark) {
      Watermark.apply(el, [
        state.me.nick + ' · ' + state.me.account,
        'IP ' + (state.ip || '-') + (deviceLabel() ? ' · ' + deviceLabel() : ''),
        '设备号 ' + (state.deviceId || DEVICE_ID || '-'),
        timeStr,
      ]);
    }
  }

  /* ============================ 个人资料 ============================ */
  const PROVINCES = ['北京市', '天津市', '河北省', '山西省', '内蒙古自治区', '辽宁省', '吉林省', '黑龙江省',
    '上海市', '江苏省', '浙江省', '安徽省', '福建省', '江西省', '山东省', '河南省', '湖北省', '湖南省',
    '广东省', '广西壮族自治区', '海南省', '重庆市', '四川省', '贵州省', '云南省', '西藏自治区', '陕西省',
    '甘肃省', '青海省', '宁夏回族自治区', '新疆维吾尔自治区', '香港特别行政区', '澳门特别行政区', '台湾省'];

  function fillProvinces() {
    const sel = $('pf-province');
    if (!sel || sel.dataset.built) return;
    sel.innerHTML = '<option value="">未填写</option>' + PROVINCES.map((p) => '<option>' + p + '</option>').join('');
    sel.dataset.built = '1';
  }

  let avatarDraft = null;
  function openProfile() {
    fillProvinces();
    socket.emit('profile:get', {}, (res) => {
      const u = (res && res.user) || state.me;
      const pf = u.profile || {};
      $('pf-nick').value = u.nick || '';
      const plv = Math.max(0, Number(u.level) || 0);
      if ($('pf-level')) $('pf-level').textContent = levelIcons(plv) + ' Lv' + plv + ' · 活跃 ' + (Number(u.days) || 0) + ' 天';
      $('pf-gender').value = pf.gender || '';
      $('pf-age').value = pf.age || '';
      $('pf-province').value = pf.province || '';
      $('pf-city').value = pf.city || '';
      $('pf-district').value = pf.district || '';
      $('pf-education').value = pf.education || '';
      $('pf-phone').value = pf.phone || '';
      $('pf-email').value = pf.email || '';
      $('pf-qq').value = pf.qq || '';
      $('pf-wechat').value = pf.wechat || '';
      $('pf-weibo').value = pf.weibo || '';
      $('pf-remark').value = pf.remark || '';
      avatarDraft = u.avatar || null;
      renderPfAvatar();
      $('modal-profile').classList.remove('hidden');
    });
  }
  function renderPfAvatar() {
    const el = $('pf-avatar');
    if (avatarDraft) el.innerHTML = '<img src="' + esc(avatarDraft) + '" alt="">';
    else el.textContent = avatarText($('pf-nick').value || state.me.nick);
  }
  function closeProfile() { $('modal-profile').classList.add('hidden'); }
  function saveProfile() {
    const payload = {
      nick: $('pf-nick').value.trim(),
      avatar: avatarDraft || '',
      gender: $('pf-gender').value,
      age: $('pf-age').value,
      province: $('pf-province').value,
      city: $('pf-city').value.trim(),
      district: $('pf-district').value.trim(),
      education: $('pf-education').value.trim(),
      phone: $('pf-phone').value.trim(),
      email: $('pf-email').value.trim(),
      qq: $('pf-qq').value.trim(),
      wechat: $('pf-wechat').value.trim(),
      weibo: $('pf-weibo').value.trim(),
      remark: $('pf-remark').value.trim(),
    };
    socket.emit('profile:update', payload, (res) => {
      if (res && res.error) return toast(res.error);
      state.me = res.user;
      localStorage.setItem('lanchat_user', JSON.stringify(res.user));
      renderMeCard();
      closeProfile();
      toast('资料已保存');
    });
  }

  /* ============================ 顶部个人卡片 ============================ */
  function renderMeCard() {
    $('me-nick').textContent = state.me.nick || state.me.account;
    $('me-sub').textContent = '账号：' + state.me.account + ' · IP：' + state.ip + (deviceLabel() ? ' · ' + deviceLabel() : '');
    $('me-sub').title = '设备号 ' + (state.deviceId || DEVICE_ID || '-');
    const lv = levelOfUser(state.me);
    const lvEl = $('me-level');
    if (lvEl) lvEl.textContent = levelIcons(lv) + ' Lv' + lv + ' · 活跃 ' + (Number(state.me.days) || 0) + ' 天';
    const av = $('me-avatar');
    if (state.me.avatar) av.innerHTML = '<img src="' + esc(state.me.avatar) + '" alt="">';
    else av.textContent = avatarText(state.me.nick);
    av.title = userTitle(state.me);
  }

  /* ============================ 离开锁定 ============================ */
  function lockScreen() {
    state.locked = true;
    $('lock-account').textContent = state.me.nick + '（@' + state.me.account + '）';
    $('lock-password').value = '';
    $('lock-overlay').classList.remove('hidden');
    document.body.classList.add('locked');
    setTimeout(() => $('lock-password').focus(), 50);
  }
  function unlockScreen() {
    const pwd = $('lock-password').value;
    if (!pwd) return toast('请输入密码');
    fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ password: pwd }),
    }).then((r) => r.json()).then((res) => {
      if (!res.ok) return toast('密码错误，请重试');
      state.locked = false;
      document.body.classList.remove('locked');
      $('lock-overlay').classList.add('hidden');
    }).catch(() => toast('解锁失败，请重试'));
  }

  function logout(switchUser) {
    const msg = switchUser ? '确定切换到其他账号？当前账号将退出登录。' : '确定退出登录？';
    if (!confirm(msg)) return;
    try { socket.disconnect(); } catch (e) { /* ignore */ }
    localStorage.removeItem('lanchat_token');
    localStorage.removeItem('lanchat_user');
    location.href = '/index.html';
  }

  /* ============================ 通用弹窗 ============================ */
  let promptCb = null;
  function promptInput(title, placeholder, def, cb) {
    $('prompt-title').textContent = title;
    $('prompt-input').placeholder = placeholder || '';
    $('prompt-input').value = def || '';
    $('modal-prompt').classList.remove('hidden');
    promptCb = cb;
    setTimeout(() => $('prompt-input').focus(), 30);
  }
  function closePrompt() {
    $('modal-prompt').classList.add('hidden');
    promptCb = null;
  }
  function showImage(url) {
    $('image-preview').src = url;
    $('modal-image').classList.remove('hidden');
  }

  /* ============================ 输入框 ============================ */
  function autoGrow() {
    const box = $('input');
    box.style.height = 'auto';
    box.style.height = Math.min(box.scrollHeight, 140) + 'px';
  }

  /* ============================ 事件绑定 ============================ */
  function bindUI() {
    $('btn-send').onclick = sendText;

    // 头像悬浮菜单：鼠标移入展开，移开收起（收起后显示完整的用户名与账号）
    const avWrap = $('me-avatar-wrap');
    const meMenu = $('me-menu');
    if (avWrap && meMenu) {
      let menuTimer = null;
      const showMenu = () => { clearTimeout(menuTimer); meMenu.classList.remove('hidden'); };
      const hideMenu = () => { menuTimer = setTimeout(() => meMenu.classList.add('hidden'), 220); };
      avWrap.addEventListener('mouseenter', showMenu);
      avWrap.addEventListener('mouseleave', hideMenu);
      meMenu.addEventListener('mouseenter', showMenu);
      meMenu.addEventListener('mouseleave', hideMenu);
      $('me-avatar').addEventListener('click', (e) => {
        e.stopPropagation();
        if (meMenu.classList.contains('hidden')) meMenu.classList.remove('hidden');
        else meMenu.classList.add('hidden');
      });
    }

    // 违规举报弹窗
    if ($('btn-report-close')) $('btn-report-close').onclick = closeReport;
    if ($('btn-report-cancel')) $('btn-report-cancel').onclick = closeReport;
    if ($('btn-report-submit')) $('btn-report-submit').onclick = submitReport;

    $('input').addEventListener('input', () => { autoGrow(); updateMention(); });
    $('input').addEventListener('keydown', (e) => {
      if (state.mention.list.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); state.mention.sel = (state.mention.sel + 1) % state.mention.list.length; renderMention(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); state.mention.sel = (state.mention.sel - 1 + state.mention.list.length) % state.mention.list.length; renderMention(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applyMention(state.mention.list[state.mention.sel]); return; }
        if (e.key === 'Escape') { hideMention(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
    });
    $('input').addEventListener('blur', () => setTimeout(hideMention, 150));

    // Emoji
    $('btn-emoji').onclick = (e) => {
      e.stopPropagation();
      EmojiPicker.toggle(!EmojiPicker.isOpen());
    };
    document.addEventListener('click', (e) => {
      const panel = $('emoji-panel');
      if (EmojiPicker.isOpen() && !panel.contains(e.target) && e.target !== $('btn-emoji')) EmojiPicker.close();
    });

    // 文件 / 图片
    $('btn-file').onclick = () => $('file-input').click();
    $('btn-image').onclick = () => $('image-input').click();
    $('file-input').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
    $('image-input').onchange = (e) => { handleFiles(e.target.files); e.target.value = ''; };
    if ($('btn-folder')) $('btn-folder').onclick = () => $('folder-input').click();
    if ($('folder-input')) $('folder-input').onchange = (e) => { handleFolder(e.target.files); e.target.value = ''; };
    if ($('btn-quote-clear')) $('btn-quote-clear').onclick = clearQuote;

    // 播放器全屏：让水印随容器一起进入全屏
    if ($('btn-player-full')) $('btn-player-full').onclick = () => {
      const box = $('player-box');
      if (!box) return;
      if (document.fullscreenElement === box) { document.exitFullscreen(); return; }
      if (box.requestFullscreen) box.requestFullscreen().catch(() => toast('当前浏览器不支持全屏'));
      else toast('当前浏览器不支持全屏');
    };
    // 全屏状态变化 → 决定是否显示「边看边聊」
    document.addEventListener('fullscreenchange', () => {
      state.playerFull = (document.fullscreenElement === $('player-box'));
      renderPlayerChat();
    });
    // 播放时左侧同屏聊天
    if ($('btn-player-chat-hide')) $('btn-player-chat-hide').onclick = () => { state.playerChatHidden = true; renderPlayerChat(); };
    if ($('btn-player-chat-show')) $('btn-player-chat-show').onclick = () => { state.playerChatHidden = false; renderPlayerChat(); };
    if ($('btn-player-chat-send')) $('btn-player-chat-send').onclick = sendPlayerChat;
    if ($('player-chat-input')) $('player-chat-input').onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendPlayerChat(); }
    };

    // 转发弹窗
    if ($('btn-forward-close')) $('btn-forward-close').onclick = hideForward;
    if ($('btn-forward-cancel')) $('btn-forward-cancel').onclick = hideForward;
    // 文件在线查看弹窗
    if ($('btn-doc-close')) $('btn-doc-close').onclick = () => { $('modal-doc').classList.add('hidden'); $('doc-body').innerHTML = ''; };

    $('search').addEventListener('input', (e) => {
      state.filter = e.target.value.trim();
      renderSidebar();
    });

    $('btn-new-group').onclick = () => {
      promptInput('创建群聊', '输入群名称', '', (name) => {
        if (!name) return;
        socket.emit('group:create', { name }, (res) => {
          if (res && res.error) return toast(res.error);
          openGroup(res.group.id);
        });
      });
    };

    // 群主修改群名称
    if ($('btn-group-rename')) $('btn-group-rename').onclick = () => {
      const g = groupOf(state.conv);
      if (!g) return;
      if (!(g.ownerId === state.me.id || state.isAdmin)) return toast('只有群主可以修改群名称');
      const name = ($('group-name-input').value || '').trim();
      if (!name) return toast('请输入新的群名称');
      socket.emit('group:rename', { groupId: g.id, name }, (res) => {
        if (res && res.error) return toast(res.error);
        $('group-name-input').value = '';
        toast('群名称已修改');
      });
    };

    // 群聊标题旁的改名入口（群主 / 管理员）
    if ($('btn-head-rename')) $('btn-head-rename').onclick = () => {
      const conv = state.conv;
      if (!conv || conv.type !== 'group') return;
      const g = state.groups.find((x) => x.id === conv.id);
      if (!g) return;
      if (!(g.ownerId === state.me.id || state.isAdmin)) return toast('只有群主可以修改群名称');
      promptInput('修改群名称', '输入新的群名称', g.name || '', (name) => {
        if (!name) return;
        socket.emit('group:rename', { groupId: g.id, name }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('群名称已修改');
        });
      });
    };

    document.querySelectorAll('.panel-tab').forEach((tab) => {
      tab.onclick = () => switchPanel(tab.dataset.panel);
    });
    $('btn-media').onclick = () => { switchPanel('media'); document.body.classList.remove('panel-collapsed'); document.body.classList.add('panel-open'); };
    $('btn-members').onclick = () => { switchPanel('members'); document.body.classList.remove('panel-collapsed'); document.body.classList.add('panel-open'); };
    if ($('btn-toggle-panel')) $('btn-toggle-panel').onclick = () => document.body.classList.toggle('panel-collapsed');
    $('btn-close-panel').onclick = () => { document.body.classList.remove('panel-open'); document.body.classList.add('panel-collapsed'); if (window.Share) Share.setPanelOpen(false); };
    $('btn-open-panel').onclick = () => document.body.classList.add('panel-open');
    $('btn-open-sidebar').onclick = () => document.body.classList.add('sidebar-open');
    document.addEventListener('click', (e) => {
      if (document.body.classList.contains('sidebar-open') && !$('sidebar').contains(e.target) && !$('btn-open-sidebar').contains(e.target)) {
        document.body.classList.remove('sidebar-open');
      }
    });

    // 互动：采集统计 / 调查表
    if ($('btn-interact')) $('btn-interact').onclick = openInteract;
    if ($('btn-interact-close')) $('btn-interact-close').onclick = () => $('modal-interact').classList.add('hidden');
    if ($('btn-interact-cancel')) $('btn-interact-cancel').onclick = () => $('modal-interact').classList.add('hidden');
    if ($('btn-interact-publish')) $('btn-interact-publish').onclick = publishForm;
    if ($('btn-add-field')) $('btn-add-field').onclick = () => addFieldRow('', 'text', '');
    document.querySelectorAll('.ik-tab').forEach((t) => {
      t.onclick = () => {
        state.interactKind = t.dataset.ik;
        document.querySelectorAll('.ik-tab').forEach((x) => x.classList.toggle('active', x === t));
        if ($('interact-anon-row')) $('interact-anon-row').classList.toggle('hidden', state.interactKind !== 'survey');
        if ($('interact-title')) $('interact-title').textContent = state.interactKind === 'survey' ? '发起调查表' : '发起采集统计';
      };
    });
    if ($('btn-form-close')) $('btn-form-close').onclick = () => $('modal-form').classList.add('hidden');
    // 互动：娱乐小游戏
    if ($('btn-game')) $('btn-game').onclick = (e) => {
      e.stopPropagation();
      if (state.conv && state.conv.type === 'group') $('game-pop').classList.toggle('hidden');
      else toast('娱乐小游戏仅支持在大厅和群聊中发起');
    };
    document.querySelectorAll('#game-pop button[data-game]').forEach((b) => { b.onclick = () => startGame(b.dataset.game); });
    // 游戏模式：全员 / 指定用户 1v1
    const syncInviteeOptions = () => {
      const sel = $('gp-invitee');
      if (!sel) return;
      const list = gameInviteCandidates();
      sel.innerHTML = '<option value="">选择在线用户…</option>' +
        list.map((u) => '<option value="' + esc(u.id) + '">' + esc(u.nick) + '（' + esc(u.account) + '）</option>').join('');
    };
    document.querySelectorAll('input[name="gp-mode"]').forEach((r) => {
      r.onchange = () => {
        const duo = document.querySelector('input[name="gp-mode"]:checked').value === 'duo';
        const sel = $('gp-invitee');
        if (sel) {
          sel.classList.toggle('hidden', !duo);
          if (duo) syncInviteeOptions();
        }
      };
    });
    if ($('btn-game')) $('btn-game').addEventListener('click', () => {
      const sel = $('gp-invitee');
      const all = document.querySelector('input[name="gp-mode"][value="all"]');
      if (all) all.checked = true;
      if (sel) { sel.classList.add('hidden'); sel.value = ''; }
    });
    document.addEventListener('click', (e) => {
      if ($('game-pop') && !$('game-pop').classList.contains('hidden') && $('game-wrap') && !$('game-wrap').contains(e.target)) $('game-pop').classList.add('hidden');
    });
    // 本地视频 / 音频：上传为片源
    if ($('btn-local-video')) $('btn-local-video').onclick = () => {
      if (!state.conv) return toast('请先选择一个会话');
      $('local-video-input').click();
    };
    if ($('local-video-input')) $('local-video-input').onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      e.target.value = '';
      if (!/^(video|audio)\//.test(file.type)) return toast('请选择视频或音频文件');
      const convId = state.conv && state.conv.convId;
      if (!convId) return toast('请先选择一个会话');
      toast('正在上传本地文件…');
      uploadMediaFile(file, convId, (err, info) => {
        if (err) return toast('上传失败：' + err.message);
        if ($('media-url')) $('media-url').value = info.url;
        if ($('media-title')) $('media-title').value = info.name || '';
        socket.emit('media:add', { convId, url: info.url, title: info.name || '' }, (res) => {
          if (res && res.error) return toast(res.error);
          if ($('media-url')) $('media-url').value = '';
          if ($('media-title')) $('media-title').value = '';
          toast('本地文件已上传并加入播放列表');
        });
      });
    };

    // 媒体：添加链接
    $('btn-add-media').onclick = () => {
      if (!state.conv) return;
      const raw = $('media-url').value.trim();
      const title = $('media-title').value.trim();
      if (!raw) return toast('请粘贴 m3u8 / MP4 / MP3 直链');
      const picked = resolveMediaInput(raw);
      if (!picked.url) return toast('未能识别出有效播放地址，请检查是否为 m3u8 / MP4 / MP3 直链');
      socket.emit('media:add', { convId: state.conv.convId, url: picked.url, title }, (res) => {
        if (res && res.error) return toast(res.error);
        $('media-url').value = '';
        $('media-title').value = '';
        toast((res && res.warn) || '已添加到播放列表');
      });
    };

    // 媒体：播放形式 + 水印
    $('media-mode').onchange = () => {
      if (!state.conv) return;
      socket.emit('media:mode', { convId: state.conv.convId, mode: $('media-mode').value }, (res) => {
        if (res && res.error) toast(res.error);
      });
    };
    $('btn-media-wm').onclick = () => {
      if (!state.conv) return;
      socket.emit('media:watermark', {
        convId: state.conv.convId,
        enabled: $('media-wm-enabled').checked,
        text: $('media-wm-text').value.trim(),
        image: ($('media-wm-image') && $('media-wm-image').value.trim()) || '',
      }, (res) => {
        if (res && res.error) return toast(res.error);
        state.wmDirty = false;
        toast('播放设置已保存');
      });
    };
    ['media-wm-enabled', 'media-wm-text'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('input', () => { state.wmDirty = true; });
      el.addEventListener('change', () => { state.wmDirty = true; });
    });
    if ($('media-wm-image')) $('media-wm-image').addEventListener('input', () => { state.wmDirty = true; renderWmPreview(); });
    if ($('btn-wm-upload')) $('btn-wm-upload').onclick = () => $('wm-file').click();
    if ($('wm-file')) $('wm-file').onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (!/^image\//.test(f.type)) { toast('请选择图片文件'); e.target.value = ''; return; }
      toast('正在上传水印图片…');
      uploadOne(f, (err, info) => {
        if (err) return toast('上传失败：' + err.message);
        if ($('media-wm-image')) $('media-wm-image').value = info.url;
        state.wmDirty = true;
        renderWmPreview();
        toast('水印图片已上传，请点击「保存播放设置」生效');
      });
      e.target.value = '';
    };
    document.querySelectorAll('.ms-tab').forEach((t) => { t.onclick = () => msSwitchTab(t.dataset.ms); });
    if ($('btn-music-search')) $('btn-music-search').onclick = msSearchMusic;
    if ($('btn-vod-search')) $('btn-vod-search').onclick = msSearchVod;
    if ($('music-kw')) $('music-kw').addEventListener('keydown', (e) => { if (e.key === 'Enter') msSearchMusic(); });
    if ($('vod-kw')) $('vod-kw').addEventListener('keydown', (e) => { if (e.key === 'Enter') msSearchVod(); });
    if ($('btn-ms-add')) $('btn-ms-add').onclick = msAddSelected;

    // 成员邀请
    $('btn-invite').onclick = () => {
      const g = groupOf(state.conv);
      if (!g) return;
      const uid = $('invite-select').value;
      if (!uid) return toast('请选择要邀请的用户');
      socket.emit('group:invite', { groupId: g.id, userId: uid }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('已邀请');
      });
    };

    // 公告
    $('btn-announce').onclick = () => {
      const box = $('announce-text');
      const text = box.value.trim();
      if (!text) return toast('请输入公告内容');
      socket.emit('admin:announce', { text }, (res) => {
        if (res && res.error) return toast(res.error);
        box.value = '';
        toast('公告已广播');
      });
    };

    // 个人资料 / 切换 / 锁定 / 退出
    $('btn-profile').onclick = openProfile;
    $('btn-profile-close').onclick = closeProfile;
    $('btn-profile-cancel').onclick = closeProfile;
    $('btn-profile-save').onclick = saveProfile;
    $('btn-pf-avatar').onclick = () => $('pf-avatar-file').click();
    $('pf-avatar-file').onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (!/^image\//.test(file.type)) { toast('请选择图片文件'); e.target.value = ''; return; }
      toast('正在处理头像…');
      cropAvatar(file, 256).then((blob) => {
        const f2 = new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
        uploadOne(f2, (err, info) => {
          if (err) return toast('头像上传失败：' + err.message);
          avatarDraft = info.url;
          renderPfAvatar();
          toast('头像已更新，保存资料后生效');
        });
      }).catch((err) => toast('头像处理失败：' + err.message));
      e.target.value = '';
    };
    $('pf-nick').addEventListener('input', renderPfAvatar);
    $('btn-switch').onclick = () => logout(true);
    $('btn-logout').onclick = () => logout(false);
    $('btn-lock').onclick = lockScreen;
    $('btn-unlock').onclick = unlockScreen;
    $('lock-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlockScreen(); });

    // 主题 / 阅后即焚 / 聊天记录 / 链接确认
    $('btn-theme').onclick = () => { applyTheme(); $('modal-theme').classList.remove('hidden'); };
    $('btn-theme-close').onclick = () => $('modal-theme').classList.add('hidden');
    document.querySelectorAll('input[name="theme"]').forEach((r) => {
      r.onchange = () => { if (r.checked) { setTheme(r.value); toast('主题已切换'); } };
    });
    $('btn-burn').onclick = () => {
      state.burnNext = !state.burnNext;
      syncBurnBtn();
      if (state.burnNext) {
        const isDm = state.conv && state.conv.type === 'dm';
        toast(isDm ? '已开启阅后即焚：发出的图片对方查看 5 秒后自动销毁' : '阅后即焚仅对个人私聊中的图片生效');
      }
    };
    $('btn-history').onclick = openHistory;
    $('btn-history-close').onclick = () => $('modal-history').classList.add('hidden');
    $('btn-history-export').onclick = exportHistory;
    $('btn-history-import').onclick = () => $('history-import-file').click();
    if ($('btn-history-clear')) $('btn-history-clear').onclick = clearCurrentConv;
    $('history-import-file').onchange = (e) => {
      const f = e.target.files[0];
      if (f) importHistory(f);
      e.target.value = '';
    };
    $('btn-player-jump').onclick = () => {
      const id = state.playerConvId;
      if (!id) return;
      if (id === 'g:hall') { openGroup('hall'); return; }
      if (id.startsWith('g:')) openGroup(id.slice(2));
      else { const parts = id.split(':'); openDm(parts[1] === state.me.id ? parts[2] : parts[1]); }
    };
    // 用户资料卡
    $('btn-usercard-close').onclick = closeUserCard;
    $('btn-usercard-close2').onclick = closeUserCard;
    $('btn-usercard-dm').onclick = () => { const id = userCardId; closeUserCard(); if (id) openDm(id); };
    $('history-search').addEventListener('input', () => renderHistory());
    $('btn-link-close').onclick = () => $('modal-link').classList.add('hidden');
    $('btn-link-cancel').onclick = () => $('modal-link').classList.add('hidden');
    $('btn-link-open').onclick = openLinkNow;

    // 共享画面弹窗
    $('btn-share-close').onclick = () => $('modal-share').classList.add('hidden');
    $('btn-image-close').onclick = () => $('modal-image').classList.add('hidden');

    // 通用弹窗
    $('btn-prompt-ok').onclick = () => {
      const v = $('prompt-input').value.trim();
      const cb = promptCb;
      closePrompt();
      if (cb) cb(v);
    };
    $('btn-prompt-cancel').onclick = closePrompt;
    $('prompt-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('btn-prompt-ok').click(); }
      if (e.key === 'Escape') closePrompt();
    });
  }

  /* ============================ Socket 事件 ============================ */
  socket.on('init', (p) => {
    state.me = p.user || state.me;
    localStorage.setItem('lanchat_user', JSON.stringify(state.me));
    state.ip = p.ip || '-';
    if (p.device) { state.device = p.device; state.deviceId = p.device.id; }
    reportLanIp();
    renderWatermark(); // 立即刷新水印中的 IP，无需等 30 秒定时器
    state.groups = p.groups || [];
    state.users = p.users || [];
    state.online = new Set(p.online || []);
    state.isAdmin = !!p.isAdmin;
    state.banned = !!p.banned;
    state.settings = p.settings || {};
    state.site = p.site || {};
    state.perms = (state.me && state.me.perms) || {};
    state.mediaWindow = p.mediaWindow || null;
    applySite();
    if (p.bot) { state.bot = p.bot; renderBotBar(); }
    // 恢复历史私聊会话列表（服务端返回已存在私聊记录的对方）
    let dmChanged = false;
    (p.dms || []).forEach((id) => { if (!state.dmList.includes(id)) { state.dmList.push(id); dmChanged = true; } });
    if (dmChanged) localStorage.setItem('lanchat_dms', JSON.stringify(state.dmList));
    // 公共大厅：把群对象里的媒体信息一并放入 state.media
    state.groups.forEach((g) => {
      state.media['g:' + g.id] = {
        playlist: g.playlist || [], current: g.current || null,
        playback: g.playback || null, mode: g.mode || 'sequence',
        watermark: g.watermark || { enabled: false, text: '' },
      };
    });
    renderMeCard();
    applyAdminUI();
    renderSidebar();
    applyRoomSettings();
    if (!state.groups.length) return;
    const hallG = state.groups.find((g) => g.id === 'hall') || state.groups[0];
    openGroup(hallG.id);
    if (state.isAdmin) loadAdminOverview();
    if (state.banned) toast('你当前已被管理员禁言');
  });

  /* ============================ 站点名称 / 图标 ============================ */
  function setFavicon(url) {
    let l = document.getElementById('site-icon');
    if (!l) { l = document.createElement('link'); l.id = 'site-icon'; l.rel = 'icon'; document.head.appendChild(l); }
    l.href = url;
  }
  function applySite() {
    const site = state.site || {};
    const name = (site.name || '').trim() || '局域网聊天室';
    docTitleBase = name;
    document.title = name;
    const brand = $('site-brand');
    if (brand) brand.textContent = name;
    const logo = $('site-logo');
    if (logo) {
      if (site.icon) logo.innerHTML = '<img src="' + esc(site.icon) + '" alt="">';
      else if (logo.querySelector('img')) logo.textContent = '💬';
    }
    if (site.icon) setFavicon(site.icon);
  }

  function applyRoomSettings() {
    const s = state.settings || {};
    const admin = !!state.isAdmin;
    const perms = state.perms || {};
    const fileOff = (!admin && (s.fileUpload === false || perms.sendFile === false)) || !groupPerm(state.conv, 'sendFile');
    const folderOff = (!admin && (s.fileUpload === false || perms.shareFolder === false)) || !groupPerm(state.conv, 'shareFolder');
    $('btn-file').classList.toggle('hidden', fileOff);
    $('btn-image').classList.toggle('hidden', fileOff);
    if ($('btn-folder')) $('btn-folder').classList.toggle('hidden', folderOff);
    // 阅后即焚：仅私聊可用
    const burnBtn = $('btn-burn');
    if (burnBtn) burnBtn.classList.toggle('hidden', !(state.conv && state.conv.type === 'dm'));

    // 一起看 / 听
    const mediaOff = s.mediaRoom === false && !admin;
    $('btn-media').classList.toggle('hidden', mediaOff);
    // 共享屏幕（整个面板入口）
    const shareOff = s.screenShare === false && !admin;
    const shareTab = document.querySelector('.panel-tab[data-panel="share"]');
    if (shareTab) shareTab.classList.toggle('hidden', shareOff);
    if (shareOff && window.Share) Share.setPanelOpen(false);
    // 私聊：关闭后隐藏私聊区（已存在的会话仍可查看）
    const dmOff = s.privateChat === false && !admin;
    const dmTitle = document.querySelectorAll('.nav .section-title');
    if (dmTitle && dmTitle[1]) dmTitle[1].classList.toggle('hidden', dmOff);
    $('dm-list').classList.toggle('hidden', dmOff);
    // 大厅发言
    const hallOff = s.hallChat === false && !admin && state.conv && state.conv.convId === 'g:hall';
    $('btn-send').disabled = !!hallOff;
    $('input').placeholder = hallOff ? '管理员已关闭公共大厅发言' : '输入消息…（Enter 发送，Shift + Enter 换行）';
    // 商店入口：仅后台开启后显示
    const shopEntry = $('shop-entry');
    if (shopEntry) shopEntry.classList.toggle('hidden', s.shopEnabled === false);
  }

  socket.on('users:list', (list) => {
    state.users = list || [];
    if (state.conv && state.conv.type === 'dm') {
      const u = userById(state.conv.id);
      if (u) { state.conv.name = u.nick; $('conv-name').textContent = u.nick; }
    }
    renderSidebar();
    renderMembers();
  });

  socket.on('online:list', (p) => {
    state.online = new Set((p && p.uids) || []);
    renderSidebar();
    renderMembers();
  });

  function showOnlinePop(p) {
    if (!p || !p.user) return;
    if (p.user.id === state.me.id) return;
    const host = $('online-toasts');
    if (!host) return;
    const u = p.user;
    const g = u.gender === '男' ? '#4f7cff' : (u.gender === '女' ? '#ec6ba8' : '#6b7488');
    const el = document.createElement('div');
    el.className = 'online-pop';
    el.innerHTML =
      '<div class="op-avatar" style="background:' + g + '">' + esc(avatarText(u.nick)) + '</div>' +
      '<div class="op-body">' +
        '<div class="op-name">🟢 ' + esc(u.nick) + ' 已上线</div>' +
        '<div class="op-sub">账号：' + esc(u.account || '-') + '</div>' +
        '<div class="op-ip">IP：' + esc(p.ip || '-') + (p.deviceName ? ' · 设备 ' + esc(p.deviceName) : '') + '</div>' +
      '</div>';
    host.appendChild(el);
    // 5 秒后淡化，再 0.6 秒移除
    setTimeout(() => el.classList.add('fade'), 5000);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 5700);
  }
  socket.on('presence:online', showOnlinePop);
  socket.on('init:ip', (p) => {
    if (!p || !p.ip) return;
    state.ip = p.ip;
    if (state.me) state.me.ip = p.ip;
    if (p.device) { state.device = p.device; state.deviceId = p.device.id; }
    renderWatermark();
    renderMeCard();
  });

  socket.on('game:updated', (g) => {
    if (!g || !g.id) return;
    const card = document.querySelector('.game-bubble[data-game-id="' + g.id + '"]');
    if (card) { card.dataset.loaded = g.id; renderGameBody(card, g); }
  });
  socket.on('form:updated', (p) => {
    if (state.formData && state.formData.form && p && p.formId === state.formData.form.id) openFormModal(p.formId);
  });
  socket.on('form:submitted', (p) => { if (p) toast('📋 「' + (p.title || '') + '」收到新的填写（' + (p.from || '') + '）'); });
  socket.on('form:removed', (p) => {
    if (state.formData && state.formData.form && p && p.formId === state.formData.form.id) { $('modal-form').classList.add('hidden'); state.formData = null; }
    const card = document.querySelector('.interact-bubble[data-form-id="' + (p && p.formId) + '"]');
    if (card) card.innerHTML = '<div class="ib-gone">该表单已被发起人删除</div>';
  });

  socket.on('group:added', (g) => {
    if (!state.groups.some((x) => x.id === g.id)) state.groups.push(g);
    state.media['g:' + g.id] = {
      playlist: g.playlist || [], current: g.current || null,
      playback: g.playback || null, mode: g.mode || 'sequence',
      watermark: g.watermark || { enabled: false, text: '' },
    };
    renderSidebar();
    toast('你被邀请加入了群「' + g.name + '」');
  });

  socket.on('group:update', (g) => {
    const i = state.groups.findIndex((x) => x.id === g.id);
    const media = state.media['g:' + g.id] || {};
    if (i >= 0) state.groups[i] = g; else state.groups.push(g);
    state.media['g:' + g.id] = Object.assign({
      playlist: g.playlist || media.playlist || [], current: g.current || null,
      playback: g.playback || media.playback || null, mode: g.mode || media.mode || 'sequence',
      watermark: g.watermark || media.watermark || { enabled: false, text: '' },
    });
    if (state.conv && convIsHall(state.conv) && state.conv.id === g.id) state.conv.sub = g.members.length + ' 人';
    if (state.conv && state.conv.type === 'group' && state.conv.id === g.id) {
      state.conv.name = g.name;
      $('conv-name').textContent = g.name;
    }
    if (state.conv) updateConvActions(state.conv);
    renderSidebar();
    renderMembers();
    if (state.conv && state.conv.type === 'group' && state.conv.id === g.id) renderMediaPanel();
  });

  socket.on('group:removed', (p) => {
    state.groups = state.groups.filter((g) => g.id !== p.groupId);
    delete state.media['g:' + p.groupId];
    if (state.conv && state.conv.convId === 'g:' + p.groupId) {
      state.conv = null;
      $('msgs').innerHTML = '';
      $('conv-name').textContent = '会话已关闭';
      $('conv-sub').textContent = '该群已解散';
    }
    renderSidebar();
    toast('群已解散或你已退出');
  });

  socket.on('chat:new', (m) => pushMsg(m));

  /** 重新渲染某条消息（撤回 / 焚毁等状态变化） */
  function updateMsgEl(convId, msgId) {
    if (!state.conv || state.conv.convId !== convId) return;
    const arr = state.msgs[convId] || [];
    const m = arr.find((x) => x.id === msgId);
    if (!m) return;
    const old = $('msgs').querySelector('[data-mid="' + msgId + '"]');
    if (old) old.replaceWith(msgEl(m));
  }

  socket.on('chat:recalled', (p) => {
    const arr = state.msgs[p.convId] || [];
    const m = arr.find((x) => x.id === p.msgId);
    if (m) { m.recalled = true; m.text = ''; m.file = undefined; m.burn = undefined; }
    updateMsgEl(p.convId, p.msgId);
  });

  socket.on('chat:burning', (p) => {
    const arr = state.msgs[p.convId] || [];
    const m = arr.find((x) => x.id === p.msgId);
    if (m && m.burn) { m.burn.viewAt = Date.now(); m.burn.burnAt = p.burnAt; }
    updateMsgEl(p.convId, p.msgId);
  });

  socket.on('chat:burned', (p) => {
    const arr = state.msgs[p.convId] || [];
    const m = arr.find((x) => x.id === p.msgId);
    if (m) { m.burned = true; m.file = undefined; m.text = ''; if (m.burn) m.burn.burned = true; }
    updateMsgEl(p.convId, p.msgId);
    if (!$('modal-image').classList.contains('hidden') && state.conv && state.conv.convId === p.convId) {
      $('modal-image').classList.add('hidden');
      if ($('burn-preview')) $('burn-preview').classList.add('hidden');
    }
  });
  socket.on('chat:cleared', (p) => {
    state.msgs[p.convId] = [];
    if (state.conv && state.conv.convId === p.convId) renderMsgs();
    renderPlayerChat();
    const mine = !!(p && p.by && state.me && p.by.id === state.me.id);
    toast(mine ? '已清空本会话聊天记录' : ('该会话的聊天记录已被 ' + ((p && p.by && p.by.nick) || '管理员') + ' 清空'));
  });

  socket.on('media:state', (p) => applyMediaState(p));

  socket.on('admin:announce', (p) => toast('📢 公告：' + p.text));

  socket.on('admin:kicked', (p) => {
    toast((p && p.reason) || '你已被管理员下线');
    localStorage.removeItem('lanchat_token');
    setTimeout(() => { location.href = '/index.html'; }, 1500);
  });

  socket.on('admin:banned', (p) => {
    state.banned = !!(p && p.banned);
    toast(state.banned ? '你已被管理员禁言，暂时无法发言' : '你的禁言已解除');
  });

  socket.on('admin:roleChanged', (p) => {
    state.isAdmin = (p && p.role) === 'admin';
    applyAdminUI();
    applyRoomSettings();
    toast(state.isAdmin ? '你已被设为管理员' : '你的管理员身份已被取消');
    if (state.isAdmin) loadAdminOverview();
  });

  socket.on('admin:pwdChanged', () => toast('你的密码已被管理员重置，请使用新密码登录'));

  socket.on('room:settings', (s) => { state.settings = s || {}; applyRoomSettings(); });

  /* 活跃天数变化（看完视频等）→ 刷新本人等级 */
  socket.on('stat:self', (p) => {
    if (!p) return;
    state.me.level = p.level;
    state.me.days = p.days;
    try { localStorage.setItem('lanchat_user', JSON.stringify(state.me)); } catch (e) { /* ignore */ }
    renderMeCard();
  });

  /* 管理员：收到新的违规举报时即时提示 */
  socket.on('admin:report', (r) => {
    if (!state.isAdmin) return;
    toast('🚩 收到新的违规举报：' + ((r && r.type) || ''));
    if (state.admin) loadAdminOverview();
  });

  socket.on('media:window', (w) => {
    state.mediaWindow = w || null;
    if (state.conv) renderMediaPanel();
  });

  socket.on('admin:perms', (p) => {
    state.me.perms = (p && p.perms) || {};
    state.perms = state.me.perms;
    try { localStorage.setItem('lanchat_user', JSON.stringify(state.me)); } catch (e) { /* ignore */ }
    applyRoomSettings();
    toast('你的文件 / 共享权限已被管理员更新');
  });

  socket.on('bot:config', (b) => {
    state.bot = b;
    renderSidebar();
    if (state.conv && isBotConv(state.conv)) renderBotBar();
  });

  socket.on('meeting:started', (p) => {
    state.meeting = { groupId: p.groupId, host: p.host, kind: p.kind, participants: p.participants || [] };
    if (state.conv && state.conv.type === 'group' && state.conv.id === p.groupId) {
      toast('👥 ' + ((p.host && p.host.nick) || '群主') + ' 发起了' + (p.kind === 'audio' ? '语音' : '视频') + '会议，点击「会议」加入');
    }
  });
  socket.on('meeting:ended', (p) => {
    if (state.meeting && state.meeting.groupId === (p && p.groupId)) state.meeting = null;
  });

  socket.on('chat:mention', (p) => {
    if (!p || !p.from || p.from.id === state.me.id) return;
    toast('📣 ' + p.from.nick + ' 在' + convDisplayName(p.convId) + '提到了你：' + (p.text || '').slice(0, 40));
    playDing();
    if (pageIdle()) startTitleFlash();
  });

  /* ============================ 启动 ============================ */
  /* ============================ 用户端商店 ============================ */
  const Shop = (function () {
    let data = { enabled: false, payAccount: '', categories: [], items: [], bind: null, myOrders: [] };
    let cat = '__all__';
    let cart = {};                 // id -> qty
    let view = 'goods';            // goods | my
    const money = (n) => (Math.round(Number(n || 0) * 100) / 100).toFixed(2);

    function refresh(done) {
      socket.emit('shop:get', {}, (res) => {
        if (res && res.error) { toast(res.error); return; }
        if (res) {
          data = res;
          // 清理购物车里已下架 / 不存在的商品
          Object.keys(cart).forEach((id) => { if (!data.items.some((it) => it.id === id)) delete cart[id]; });
          render();
        }
        if (done) done(res);
      });
    }
    function open() { cat = '__all__'; view = 'goods'; refresh(() => { $('shop-modal-mask').classList.remove('hidden'); }); }
    function close() { $('shop-modal-mask').classList.add('hidden'); }

    function render() {
      const tabs = $('shop-cat-tabs');
      const body = $('shop-body');
      const cartBar = $('shop-cart-bar');
      tabs.style.display = view === 'goods' ? 'flex' : 'none';
      cartBar.style.display = view === 'goods' ? 'flex' : 'none';

      if (view === 'my') { renderMy(body); return; }

      tabs.innerHTML =
        '<button class="shop-tab' + (cat === '__all__' ? ' active' : '') + '" data-cat="__all__">全部</button>' +
        data.categories.map((c) =>
          '<button class="shop-tab' + (cat === c ? ' active' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '</button>'
        ).join('');
      tabs.querySelectorAll('[data-cat]').forEach((b) => { b.onclick = () => { cat = b.dataset.cat; render(); }; });

      const list = data.items.filter((it) => cat === '__all__' || it.category === cat).filter((it) => it.stock > 0 || cart[it.id]);
      const bindTxt = data.bind ? ('配送位置：' + [data.bind.deviceName, data.bind.machine && ('机号 ' + data.bind.machine), data.bind.room && ('房间 ' + data.bind.room)].filter(Boolean).join(' · ')) : '';
      body.innerHTML =
        (bindTxt ? '<div class="shop-pay-note">📍 ' + esc(bindTxt) + '　下单 IP：' + esc(data.bind.ip || '') + '</div>' : '') +
        (data.payAccount ? '<div class="shop-pay-note">💳 收单账号 / 收款说明：' + esc(data.payAccount) + '</div>' : '') +
        '<div class="shop-grid">' +
        list.map((it) => {
          const qty = cart[it.id] || 0;
          return '<div class="shop-card">' +
            '<div class="sc-name">' + esc(it.name) + '</div>' +
            '<div class="sc-spec">' + esc(it.spec || '') + ' · ' + esc(it.category) + '</div>' +
            '<div class="sc-price">¥' + money(it.price) + '</div>' +
            '<div class="sc-stock">库存 ' + it.stock + (it.note ? ' · ' + esc(it.note) : '') + '</div>' +
            '<div class="shop-stepper sc-add">' +
              '<button data-dec="' + esc(it.id) + '">−</button>' +
              '<input readonly value="' + qty + '">' +
              '<button data-inc="' + esc(it.id) + '">＋</button>' +
            '</div></div>';
        }).join('') +
        (list.length ? '' : '<p class="muted">该分类暂无可购买商品</p>') +
        '</div>';
      body.querySelectorAll('[data-inc]').forEach((b) => {
        b.onclick = () => {
          const it = data.items.find((x) => x.id === b.dataset.inc);
          const cur = cart[it.id] || 0;
          if (cur + 1 > it.stock) return toast('库存不足');
          cart[it.id] = cur + 1; render();
        };
      });
      body.querySelectorAll('[data-dec]').forEach((b) => {
        b.onclick = () => {
          const id = b.dataset.dec; const cur = cart[id] || 0;
          if (cur <= 1) delete cart[id]; else cart[id] = cur - 1;
          render();
        };
      });
      renderCart();
    }
    function renderCart() {
      let count = 0; let total = 0;
      Object.keys(cart).forEach((id) => {
        const it = data.items.find((x) => x.id === id); if (!it) return;
        count += cart[id]; total += it.price * cart[id];
      });
      $('shop-cart-count').textContent = count;
      $('shop-cart-total').textContent = '¥' + money(total);
    }
    let pendingOrder = null;
    function submit() {
      const items = Object.keys(cart).map((id) => ({ id, qty: cart[id] }));
      if (!items.length) return toast('请先选择商品');
      const remark = $('shop-remark').value.trim();
      socket.emit('shop:order', { items, remark }, (res) => {
        if (res && res.error) return toast(res.error);
        cart = {}; $('shop-remark').value = '';
        const order = res.order || res;
        refresh(() => { view = 'my'; render(); });
        if ((data.qrcodes || []).length) openPay(order);
        else toast('下单成功，等待商家确认（现金支付，送到再付）');
      });
    }
    /* 收款码弹窗 */
    const QR_META = {
      wechat: { name: '微信支付', cls: 'wechat' },
      alipay: { name: '支付宝', cls: 'alipay' },
      unionpay: { name: '云闪付', cls: 'unionpay' },
    };
    function openPay(order) {
      pendingOrder = order;
      $('pay-total').textContent = '¥' + money(order.total);
      const qrs = (data.qrcodes || []);
      $('pay-qrs').innerHTML = qrs.map((q) => {
        const m = QR_META[q.type] || { name: '扫码支付', cls: 'wechat' };
        return '<div class="pay-qr ' + m.cls + '"><div class="pq-badge">' + m.name + '</div><img src="' + esc(q.url) + '" alt="' + m.name + '收款码"></div>';
      }).join('');
      $('pay-account').textContent = data.payAccount ? ('收款说明：' + data.payAccount) : '';
      const blocked = !!data.payOnlineBlocked;
      const warn = $('pay-warn');
      const btnOnline = $('btn-paid-online');
      if (blocked) {
        warn.textContent = '⚠️ 因此前存在未实际到账却点击「支付完成」的记录，你已被限制在线支付，请使用现金支付或联系管理员。';
        btnOnline.disabled = true; btnOnline.classList.add('disabled');
      } else {
        warn.textContent = '请使用对应 App 扫码完成支付；未实际付款请勿点「支付完成」，否则被商家取消后将无法再使用在线支付。';
        btnOnline.disabled = false; btnOnline.classList.remove('disabled');
      }
      $('pay-mask').classList.remove('hidden');
    }
    function closePay() { $('pay-mask').classList.add('hidden'); pendingOrder = null; }
    function choosePay(method) {
      if (!pendingOrder) return;
      if (method === 'online' && data.payOnlineBlocked) {
        return toast('你已被限制使用「支付完成」，请选择现金支付');
      }
      socket.emit('shop:pay', { id: pendingOrder.id, method }, (res) => {
        if (res && res.error) { toast(res.error); return; }
        closePay();
        refresh(() => { view = 'my'; render(); });
        toast(method === 'cash' ? '已选择现金支付，送到后付款' : '已通知商家核对收款');
      });
    }
    function myTag(o) {
      const s = o.status || 'pending';
      const payMap = { online: '扫码已付', cash: '现金' };
      const pay = o.payMethod ? '<span class="shop-pay-mini">' + (payMap[o.payMethod] || o.payMethod) + '</span>' : '';
      if (s === 'done') return pay + '<span class="shop-tag ok">已完成</span>';
      if (s === 'received') return pay + '<span class="shop-tag wait">已收货 · 待商家确认收款</span>';
      if (s === 'delivering') return pay + '<span class="shop-tag ship">配送中</span>';
      if (s === 'confirmed') return pay + '<span class="shop-tag ok">' + (o.payMethod === 'cash' ? '已接单（送到再付）' : '已接单 · 已收款') + '</span>';
      if (s === 'cancelled') return pay + '<span class="shop-tag void">已取消</span>';
      if (s === 'revoked') return pay + '<span class="shop-tag void">已撤销</span>';
      return pay + '<span class="shop-tag wait">待确认</span>';
    }
    function myOps(o) {
      const s = o.status || 'pending';
      if (s === 'pending') return '<button class="btn ghost mini" data-my-cancel="' + esc(o.id) + '">取消订单</button>';
      if (s === 'delivering') return '<button class="btn ok mini" data-my-receipt="' + esc(o.id) + '">确认收货</button>';
      if (s === 'confirmed') return '<span class="muted">商家备货中，请等待配送</span>';
      if (s === 'received') return '<span class="muted">待商家确认收款</span>';
      return '—';
    }
    function renderMy(body) {
      const list = data.myOrders || [];
      body.innerHTML = '<h3 style="margin:4px 0 10px">我的订单</h3>' +
        (data.payAccount ? '<div class="shop-pay-note">💳 收单账号 / 收款说明：' + esc(data.payAccount) + '</div>' : '') +
        '<table class="shop-table shop-myorders"><thead><tr><th>订单号</th><th>时间</th><th>物品</th><th>总价</th><th>备注</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
        list.map((o) =>
          '<tr><td>' + esc(o.no) + '</td><td>' + fmtTime(o.ts) + '</td>' +
          '<td>' + o.items.map((r) => esc(r.name) + '（' + esc(r.spec || '') + '）×' + r.qty).join('；') + '</td>' +
          '<td>¥' + money(o.total) + '</td><td>' + esc(o.remark || '—') + '</td>' +
          '<td>' + myTag(o) + '</td>' +
          '<td>' + myOps(o) + '</td></tr>'
        ).join('') +
        (list.length ? '' : '<tr><td colspan="7" class="muted">暂无订单</td></tr>') +
        '</tbody></table>';
      body.querySelectorAll('[data-my-cancel]').forEach((b) => {
        b.onclick = () => {
          if (!confirm('确定取消该订单？')) return;
          socket.emit('shop:cancel', { id: b.dataset.myCancel }, (res) => {
            if (res && res.error) return toast(res.error);
            toast('订单已取消'); refresh(() => render());
          });
        };
      });
      body.querySelectorAll('[data-my-receipt]').forEach((b) => {
        b.onclick = () => {
          if (!confirm('确认已收到货？确认后订单将进入完成流程。')) return;
          socket.emit('shop:receipt', { id: b.dataset.myReceipt }, (res) => {
            if (res && res.error) return toast(res.error);
            toast(res.order && res.order.status === 'done' ? '已确认收货，订单完成' : '已确认收货，等待商家确认收款');
            refresh(() => render());
          });
        };
      });
    }
    function bind() {
      $('btn-open-shop').onclick = open;
      $('shop-modal-close').onclick = close;
      $('shop-modal-mask').onclick = (e) => { if (e.target === $('shop-modal-mask')) close(); };
      $('btn-shop-submit').onclick = submit;
      // 支付弹窗
      if ($('pay-close')) $('pay-close').onclick = closePay;
      if ($('pay-mask')) $('pay-mask').addEventListener('click', (e) => { if (e.target === $('pay-mask')) closePay(); });
      if ($('btn-paid-online')) $('btn-paid-online').onclick = () => choosePay('online');
      if ($('btn-paid-cash')) $('btn-paid-cash').onclick = () => choosePay('cash');
      $('shop-tab-my').onclick = () => { view = (view === 'my' ? 'goods' : 'my'); $('shop-tab-my').textContent = view === 'my' ? '返回点单' : '我的订单'; refresh(() => render()); };
      // 商店数据变更（物品 / 订单 / 库存）时，若弹窗开着则静默刷新
      socket.on('shop:changed', () => { if (!$('shop-modal-mask').classList.contains('hidden')) refresh(); });
      // 新订单广播给管理员时普通用户忽略；管理员若在聊天页也提示
      socket.on('shop:order:new', (o) => {
        if (state.isAdmin && o) toast('🛎️ 新订单：' + o.nick + '（' + o.account + '）共 ¥' + money(o.total));
      });
    }
    return { bind, refresh, open, close };
  })();

  bindUI();
  Shop.bind();
  EmojiPicker.init('emoji-panel', (emoji) => {
    const box = $('input');
    const start = box.selectionStart || 0;
    const end = box.selectionEnd || 0;
    box.value = box.value.slice(0, start) + emoji + box.value.slice(end);
    box.selectionStart = box.selectionEnd = start + emoji.length;
    box.focus();
    autoGrow();
  });
  MediaRoom.init({
    onControl: (action, time) => {
      const convId = state.playerConvId && isConvPlaying(state.playerConvId)
        ? state.playerConvId
        : (state.conv ? state.conv.convId : null);
      if (!convId) return;
      socket.emit('media:control', { convId, action, time });
    },
    onEnded: (itemId) => {
      const convId = state.playerConvId || (state.conv ? state.conv.convId : null);
      if (!convId) return;
      socket.emit('media:ended', { convId, itemId });
    },
    onVideoEnd: (itemId) => {
      // 本地视频/影视播放到结尾 → 计入活跃天数（+0.2 天），任何观看者都可累计
      const convId = state.playerConvId || (state.conv ? state.conv.convId : null);
      const room = convId ? state.media[convId] : null;
      const item = room && (room.playlist || []).find((i) => i.id === itemId);
      if (item && item.kind !== 'audio') socket.emit('stat:video', { convId, itemId });
    },
    // 拉取播放候选 / 媒体中转时需要登录凭据（HLS 与原生播放都经此带 token）
    getToken: () => token,
  });
  Share.init({
    socket, toast, me: state.me,
    openSharePanel: () => { switchPanel('share'); document.body.classList.remove('panel-collapsed'); document.body.classList.add('panel-open'); },
  });
  if (window.RTC) {
    RTC.init({
      socket, me: state.me, toast,
      getCallConv: () => (state.conv && state.conv.type === 'dm'
        ? { convId: state.conv.convId, type: 'dm', id: state.conv.id, peerId: state.conv.id } : null),
      getMeeting: () => state.meeting,
    });
  }

  applyTheme();
  syncBurnBtn();
  const soundBtn = $('btn-sound');
  if (soundBtn) {
    soundBtn.textContent = state.soundOn ? '🔔' : '🔕';
    soundBtn.title = '新消息提示音：' + (state.soundOn ? '开' : '关');
  }
  updateFaviconBadge();
  startBurnTicker();
  // 自动主题：每 5 分钟按当前时间重新判断
  setInterval(() => { if ((state.theme || 'auto') === 'auto') applyTheme(); }, 5 * 60 * 1000);

  setInterval(renderWatermark, 30000);
  renderWatermark();
  window.addEventListener('beforeunload', () => { try { socket.disconnect(); } catch (e) { /* ignore */ } });
})();
