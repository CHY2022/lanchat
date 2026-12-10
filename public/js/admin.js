/* 独立管理后台 · 脚本 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const ROOM_LABELS = {
    registrationOpen: '开放注册（允许新用户注册）',
    hallChat: '允许在公共大厅发言',
    privateChat: '允许私聊',
    fileUpload: '允许发送文件 / 图片',
    screenShare: '允许共享屏幕',
    mediaRoom: '允许一起看 / 听',
    shopEnabled: '开启商店功能（网吧 / 网咖 / 机房 / 酒店点餐购物）',
  };

  /* 后台分组：同一分组下的分区以子标签形式呈现 */
  const ADMIN_GROUPS = {
    overview: [{ sec: 'overview', label: '运行概览' }],
    room: [{ sec: 'switch', label: '聊天室开关' }, { sec: 'site', label: '聊天室设置' }],
    users: [{ sec: 'users', label: '用户管理' }],
    groups: [{ sec: 'groups', label: '群组管理' }],
    shop: [{ sec: 'shopbind', label: '设备 / IP 绑定' }, { sec: 'shopitems', label: '物品管理' }, { sec: 'shoporders', label: '订单管理' }, { sec: 'shophistory', label: '历史账单' }, { sec: 'shopfee', label: '费用管理' }],
    media: [{ sec: 'hall', label: '大厅一起看 / 听' }, { sec: 'mediawin', label: '一起看 / 听时段' }, { sec: 'vod', label: '影视采集 / 解析接口' }],
    bot: [{ sec: 'bot', label: 'AI 聊天机器人' }],
    blacklist: [{ sec: 'blacklist', label: '黑名单' }],
    reports: [{ sec: 'reports', label: '违规举报' }],
    message: [{ sec: 'message', label: '全员消息' }],
  };
  let userFilter = { kw: '', field: 'both' };

  let token = localStorage.getItem('lanchat_admin_token') || '';
  let socket = null;
  let admin = null;
  let snapshot = null;
  let hallMedia = null;
  let vodSources = [];
  let vodEditIndex = -1;
  let mediaParsers = [];
  let prsProxy = true;
  let prsEditIndex = -1;
  let admMs = { mode: 'music', results: [], sel: [] };
  let shopData = { binds: [], devices: [], categories: [], items: [], orders: [] };
  let shopItemEditId = '';
  let shopOnlyPending = true;

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  const pad2 = (n) => String(n).padStart(2, '0');
  function fmtFull(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  /* 等级图标：4 星星 = 1 月亮，4 月亮 = 1 地球，4 地球 = 1 太阳，4 太阳 = 1 皇冠 */
  function levelIcons(level) {
    let n = Math.max(0, Math.floor(Number(level) || 0));
    const crown = Math.floor(n / 256); n %= 256;
    const sun = Math.floor(n / 64); n %= 64;
    const earth = Math.floor(n / 16); n %= 16;
    const moon = Math.floor(n / 4); n %= 4;
    return '👑'.repeat(crown) + '☀️'.repeat(sun) + '🌏'.repeat(earth) + '🌙'.repeat(moon) + '⭐'.repeat(n);
  }

  function mkBtn(text, fn, kind) {
    const b = document.createElement('button');
    b.className = 'admin-btn' + (kind ? ' ' + kind : '');
    b.textContent = text;
    b.onclick = fn;
    return b;
  }

  /* ---------------- 登录 ---------------- */
  async function login() {
    const account = $('al-account').value.trim();
    const password = $('al-password').value;
    $('al-err').textContent = '';
    if (!account || !password) { $('al-err').textContent = '请输入账号和密码'; return; }
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { $('al-err').textContent = data.error || '登录失败'; return; }
      token = data.token;
      admin = data.user;
      localStorage.setItem('lanchat_admin_token', token);
      connect();
    } catch (e) {
      $('al-err').textContent = '无法连接服务器，请确认服务已启动';
    }
  }

  function logout() {
    localStorage.removeItem('lanchat_admin_token');
    if (socket) socket.disconnect();
    location.reload();
  }

  /* ---------------- 连接 ---------------- */
  function connect() {
    socket = io({ auth: { token } });
    socket.on('connect_error', () => {
      localStorage.removeItem('lanchat_admin_token');
      showLogin();
      $('al-err').textContent = '登录状态已失效，请重新登录';
    });
    socket.on('init', (p) => {
      admin = p.user || admin;
      showApp();
      $('admin-who').textContent = admin ? (admin.nick + '（@' + admin.account + '）') : '';
      requestOverview();
      showGroup('overview');
      socket.emit('media:sync', { convId: 'g:hall' });
      loadShop();
    });
    socket.on('admin:announce', (p) => toast('📢 ' + p.text));
    socket.on('media:state', (p) => { if (p.convId === 'g:hall') { hallMedia = p; renderHall(); } });
    socket.on('users:list', () => requestOverview());
    socket.on('admin:report', (r) => { toast('🚩 收到新的违规举报：' + ((r && r.type) || '')); requestOverview(); });
    socket.on('shop:changed', (p) => { if (p && typeof p.pending === 'number') setShopPending(p.pending); loadShop(); });
    socket.on('shop:order:new', (o) => { toast('🛎️ 新订单：' + ((o && o.nick) || '') + ' 共 ¥' + money((o && o.total) || 0)); loadShop(); });
    socket.on('shop:order:cancelled', () => loadShop());
  }

  function requestOverview() {
    if (!socket) return;
    socket.emit('admin:overview', {}, (res) => {
      if (!res || res.error) { toast((res && res.error) || '加载失败'); return; }
      snapshot = res;
      renderAll();
    });
  }

  function after(res) {
    if (res && res.error) { toast(res.error); return; }
    requestOverview();
  }

  /* ---------------- 渲染 ---------------- */
  function renderAll() {
    if (!snapshot) return;
    renderOverview();
    renderSwitch();
    renderUsers();
    renderGroups();
    renderHall();
    renderBlacklist();
    renderBot();
    renderVod();
    renderParsers();
    renderSite();
    renderMediaWin();
    renderReports();
  }

  /* 分组子标签：切换主分组时重建子标签并显示首个分区 */
  function showGroup(name) {
    const subs = ADMIN_GROUPS[name] || ADMIN_GROUPS.overview;
    const nav = $('admin-subnav');
    if (nav) {
      nav.innerHTML = '';
      nav.classList.toggle('hidden', subs.length <= 1);
      subs.forEach((it, i) => {
        const b = document.createElement('button');
        b.textContent = it.label;
        b.dataset.sec = it.sec;
        if (i === 0) b.classList.add('active');
        b.onclick = () => {
          nav.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
          showSec(it.sec);
        };
        nav.appendChild(b);
      });
    }
    showSec(subs[0].sec);
  }
  function showSec(sec) {
    document.querySelectorAll('.admin-sec').forEach((s) => s.classList.toggle('hidden', s.dataset.sec !== sec));
    if (sec === 'hall') loadAdmVodSources();
    if (sec === 'reports') renderReports();
    if (sec.indexOf('shop') === 0) loadShop(sec);
  }
  function loadShop(sec) {
    if (!socket) return;
    socket.emit('admin:shop:get', {}, (res) => {
      if (res && res.error) return toast(res.error);
      shopData = { binds: res.binds || [], devices: res.devices || [], categories: res.categories || [], items: res.items || [], orders: res.orders || [] };
      setShopPending(shopData.orders.filter((o) => (o.status || 'pending') === 'pending').length);
      renderShopBinds(); renderShopDevices(); renderShopItems(); renderShopOrders(); renderShopFeeInit(); renderShopHistoryInit();
      if (sec) {
        if (sec === 'shopbind') { renderShopBinds(); renderShopDevices(); }
        if (sec === 'shopitems') renderShopItems();
        if (sec === 'shoporders') renderShopOrders();
        if (sec === 'shophistory') queryShopHistory();
      }
    });
  }

  const MEDIAWIN_LABELS = { hall: '公共大厅', group: '群聊', dm: '私聊' };
  function renderMediaWin() {
    const grid = $('mediawin-grid');
    if (!grid) return;
    const mw = (snapshot.settings && snapshot.settings.mediaWindow) || {};
    grid.innerHTML = '';
    ['hall', 'group', 'dm'].forEach((k) => {
      const w = mw[k] || { enabled: false, from: '00:00', to: '23:59' };
      const row = document.createElement('div');
      row.className = 'mediawin-row';
      row.innerHTML =
        '<label class="chk"><input type="checkbox" data-mw="' + k + '" data-f="enabled"' + (w.enabled ? ' checked' : '') + '> 限制' + MEDIAWIN_LABELS[k] + '</label>' +
        '<input type="time" data-mw="' + k + '" data-f="from" value="' + esc(w.from) + '">' +
        '<span class="muted">至</span>' +
        '<input type="time" data-mw="' + k + '" data-f="to" value="' + esc(w.to) + '">';
      grid.appendChild(row);
    });
  }

  function renderBot() {
    const b = snapshot.bot || {};
    if ($('bot-enabled')) $('bot-enabled').checked = !!b.enabled;
    if ($('bot-agnes-base')) $('bot-agnes-base').value = b.agnesBase || 'https://api.agnes-ai.cn/v1';
    if ($('bot-sf-base')) $('bot-sf-base').value = b.sfBase || 'https://api.siliconflow.cn/v1';
    if ($('bot-system')) $('bot-system').value = b.system || '';
    const sel = $('bot-active-model');
    if (sel) {
      sel.innerHTML = '';
      (b.models || []).forEach((m) => {
        const o = document.createElement('option');
        o.value = m.id;
        o.textContent = m.label + '(' + (m.provider === 'agnes' ? 'Agnes' : '硅基流动') + ')';
        sel.appendChild(o);
      });
      sel.value = b.activeModel || '';
    }
    const st = $('bot-key-status');
    if (st) st.textContent = '当前状态：Agnes 密钥' + (b.hasAgnesKey ? '已配置' : '未配置') + ' · 硅基流动密钥' + (b.hasSfKey ? '已配置' : '未配置');
  }

  function renderVod() {
    const v = snapshot.vod || {};
    if (!renderVod._inited) {
      vodSources = (v.sources || []).map((s) => ({ id: s.id, name: s.name, url: s.url, type: s.type || 'auto' }));
      renderVod._inited = true;
    }
    const ul = $('vod-src-list');
    if (!ul) return;
    ul.innerHTML = '';
    if (!vodSources.length) { ul.innerHTML = '<li class="muted">尚未添加采集源</li>'; return; }
    vodSources.forEach((s, i) => {
      const li = document.createElement('li');
      li.className = 'vod-src-item';
      li.innerHTML = '<div class="vod-src-main"><b>' + esc(s.name || ('采集源 ' + (i + 1))) + '</b>' +
        '<span class="muted">' + esc(s.url) + ' · ' + esc(s.type) + '</span></div>';
      li.appendChild(mkBtn('编辑', () => {
        $('vod-src-name').value = s.name || '';
        $('vod-src-url').value = s.url || '';
        $('vod-src-type').value = s.type || 'auto';
        vodEditIndex = i;
        const b = $('btn-vod-src-add'); if (b) b.textContent = '保存修改';
        toast('已载入到上方表单，修改后点「保存修改」');
      }, 'ghost'));
      li.appendChild(mkBtn('测试', () => admTestVod(s), 'ghost'));
      li.appendChild(mkBtn('删除', () => { vodSources.splice(i, 1); renderVod(); }, 'danger'));
      ul.appendChild(li);
    });
  }

  /* m3u8 解析接口列表 */
  function renderParsers() {
    const m = snapshot.media || {};
    if (!renderParsers._inited) {
      mediaParsers = (m.parsers || []).map((s) => ({ id: s.id, name: s.name, url: s.url }));
      prsProxy = m.proxy !== false;
      renderParsers._inited = true;
    }
    if ($('prs-proxy')) $('prs-proxy').checked = !!prsProxy;
    const ul = $('prs-list');
    if (!ul) return;
    ul.innerHTML = '';
    if (!mediaParsers.length) { ul.innerHTML = '<li class="muted">尚未添加解析接口（播放不通时仍有服务器中转兜底）</li>'; return; }
    mediaParsers.forEach((s, i) => {
      const li = document.createElement('li');
      li.className = 'vod-src-item';
      li.innerHTML = '<div class="vod-src-main"><b>' + esc(s.name || ('解析接口 ' + (i + 1))) + '</b>' +
        '<span class="muted">' + esc(s.url) + '</span></div>';
      li.appendChild(mkBtn('编辑', () => {
        $('prs-name').value = s.name || '';
        $('prs-url').value = s.url || '';
        prsEditIndex = i;
        const b = $('btn-prs-add'); if (b) b.textContent = '保存修改';
        toast('已载入到上方表单，修改后点「保存修改」');
      }, 'ghost'));
      li.appendChild(mkBtn('删除', () => { mediaParsers.splice(i, 1); renderParsers(); }, 'danger'));
      ul.appendChild(li);
    });
  }

  function renderSite() {
    const st = snapshot.site || {};
    if ($('site-name')) $('site-name').value = st.name || '';
    if ($('site-icon')) $('site-icon').value = st.icon || '';
    renderSitePreview();
  }

  function renderSitePreview() {
    const box = $('site-icon-preview');
    const input = $('site-icon');
    if (!box || !input) return;
    const url = (input.value || '').trim();
    if (!url) { box.classList.add('hidden'); box.innerHTML = '<img alt="图标预览">'; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<img src="' + esc(url) + '" alt="图标预览" onerror="this.style.display=\'none\'">';
  }

  function renderOverview() {
    const s = snapshot.stats || {};
    $('stat-grid').innerHTML =
      '<div class="stat-card"><b>' + (s.onlineUsers || 0) + '</b><span>当前在线</span></div>' +
      '<div class="stat-card"><b>' + (s.totalUsers || 0) + '</b><span>账号总数</span></div>' +
      '<div class="stat-card"><b>' + (s.totalGroups || 0) + '</b><span>群组总数</span></div>' +
      '<div class="stat-card"><b>' + (s.totalMessages || 0) + '</b><span>消息总数</span></div>';
    const addrs = (s.addresses || []).map((a) => 'http://' + a + ':' + s.port).join(' ／ ') || '—';
    $('server-info').innerHTML =
      '<li><span>服务端口</span><b>' + (s.port || '') + '</b></li>' +
      '<li><span>局域网访问</span><b>' + esc(addrs) + '</b></li>' +
      '<li><span>管理后台</span><b>' + '/admin' + '</b></li>' +
      '<li><span>内置管理员</span><b>' + esc(snapshot.adminAccount) + '</b></li>';
  }

  function renderSwitch() {
    const room = (snapshot.settings && snapshot.settings.room) || {};
    $('switch-grid').innerHTML = '';
    Object.keys(ROOM_LABELS).forEach((k) => {
      const row = document.createElement('label');
      row.className = 'switch-row';
      row.innerHTML = '<span>' + ROOM_LABELS[k] + '</span>' +
        '<input type="checkbox" data-k="' + k + '"' + (room[k] ? ' checked' : '') + '>';
      $('switch-grid').appendChild(row);
    });
    $('sw-closed-note').value = room.closedNote || '';
    if ($('sw-shop-pay')) $('sw-shop-pay').value = room.shopPayAccount || '';
    renderShopQrcodes(room.shopQrcodes || []);
  }

  /* ---- 收款二维码：微信 / 支付宝 / 云闪付 ---- */
  const QR_TYPES = [
    { type: 'wechat', label: '微信' },
    { type: 'alipay', label: '支付宝' },
    { type: 'unionpay', label: '云闪付' },
  ];
  let shopQrcodes = [];
  function qrUrlOf(type) { const q = shopQrcodes.find((x) => x.type === type); return q ? q.url : ''; }
  function renderShopQrcodes(list) {
    shopQrcodes = (Array.isArray(list) ? list : []).filter((q) => q && q.url);
    QR_TYPES.forEach(({ type }) => {
      const box = $('qr-pre-' + type);
      if (!box) return;
      const url = qrUrlOf(type);
      box.innerHTML = url ? '<img src="' + esc(url) + '" alt="收款码">' : '<span class="qr-empty">未上传</span>';
    });
  }
  function bindShopQrcodes() {
    QR_TYPES.forEach(({ type, label }) => {
      const file = $('qr-file-' + type);
      const btn = $('qr-btn-' + type);
      const del = $('qr-del-' + type);
      if (btn && file) btn.onclick = () => file.click();
      if (file) file.onchange = () => {
        const f = file.files && file.files[0];
        if (!f) return;
        if (!/^image\//.test(f.type)) { toast('请选择图片文件'); file.value = ''; return; }
        uploadImage(f, (url) => {
          shopQrcodes = shopQrcodes.filter((q) => q.type !== type);
          shopQrcodes.push({ type, url });
          renderShopQrcodes(shopQrcodes);
          file.value = '';
          toast(label + '收款码已上传，点击「保存设置」生效');
        });
      };
      if (del) del.onclick = () => {
        if (!qrUrlOf(type)) return;
        if (!confirm('确定删除' + label + '收款码？删除后需点「保存设置」生效')) return;
        shopQrcodes = shopQrcodes.filter((q) => q.type !== type);
        renderShopQrcodes(shopQrcodes);
      };
    });
  }

  function renderUsers() {
    const ul = $('adm-users');
    ul.innerHTML = '';
    const kw = userFilter.kw.toLowerCase();
    const field = userFilter.field;
    const match = (u) => {
      if (!kw) return true;
      const nick = String(u.nick || '').toLowerCase();
      const acc = String(u.account || '').toLowerCase();
      if (field === 'nick') return nick.includes(kw);
      if (field === 'account') return acc.includes(kw);
      return nick.includes(kw) || acc.includes(kw);
    };
    const list = (snapshot.users || []).filter(match).slice().sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return String(a.account).localeCompare(String(b.account));
    });
    $('users-count').textContent = '(' + list.length + ')';
    list.forEach((u) => {
      const myself = admin && u.id === admin.id;
      const li = document.createElement('li');
      li.className = 'adm-item';
      li.innerHTML =
        '<div class="adm-item-head"><span class="dot ' + (u.online ? '' : 'off') + '"></span>' +
        '<b>' + esc(u.nick) + '</b>' +
        (u.role === 'admin' ? '<span class="tag-admin">管理员</span>' : '') +
        (u.builtin ? '<span class="tag-builtin">内置</span>' : '') +
        (u.banned ? '<span class="tag-banned">已禁言</span>' : '') +
        (myself ? '<span class="tag-me">我</span>' : '') + '</div>' +
        '<div class="adm-item-sub">@' + esc(u.account) + ' · IP ' + esc(u.ip) + ' · ' + fmtFull(u.createdAt) +
        (u.region ? ' · ' + esc(u.region) : '') + ' · 等级 Lv' + (Number(u.level) || 0) + ' ' + levelIcons(Number(u.level) || 0) + '</div>' +
        '<div class="adm-item-actions"></div>';
      const acts = li.querySelector('.adm-item-actions');
      if (!myself) {
        acts.appendChild(mkBtn(u.banned ? '解除禁言' : '禁言', () => {
          socket.emit('admin:ban', { userId: u.id, banned: !u.banned }, after);
        }, u.banned ? 'ok' : 'warn'));
        acts.appendChild(mkBtn('踢下线', () => socket.emit('admin:kick', { userId: u.id }, after), 'warn'));
        acts.appendChild(mkBtn(u.role === 'admin' ? '取消管理员' : '设为管理员', () => {
          socket.emit('admin:setRole', { userId: u.id, role: u.role === 'admin' ? 'user' : 'admin' }, after);
        }));
      } else {
        acts.appendChild(mkBtn('五分钟后自动锁定（示例）', () => toast('内置管理员请通过聊天页「离开锁定」使用'), ''));
      }
      const perms = u.perms || { sendFile: true, shareFolder: true };
      const pSend = perms.sendFile !== false;
      acts.appendChild(mkBtn(pSend ? '发送文件：允许' : '发送文件：已禁止', () => {
        socket.emit('admin:setPerm', { userId: u.id, key: 'sendFile', value: !pSend }, after);
      }, pSend ? 'ghost' : 'warn'));
      const pFolder = perms.shareFolder !== false;
      acts.appendChild(mkBtn(pFolder ? '文件夹共享：允许' : '文件夹共享：已禁止', () => {
        socket.emit('admin:setPerm', { userId: u.id, key: 'shareFolder', value: !pFolder }, after);
      }, pFolder ? 'ghost' : 'warn'));
      acts.appendChild(mkBtn('改密码', () => {
        const v = prompt('重置「' + u.nick + '」的密码（至少 4 位）');
        if (!v) return;
        socket.emit('admin:resetPwd', { userId: u.id, password: v }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('已重置密码');
        });
      }));
      if (!u.builtin && !myself) {
        acts.appendChild(mkBtn('删除账号', () => {
          if (!confirm('确定删除账号「' + u.nick + '」？该操作不可恢复。')) return;
          socket.emit('admin:delUser', { userId: u.id }, after);
        }, 'danger'));
      }
      ul.appendChild(li);
    });
  }

  function renderGroups() {
    const ul = $('adm-groups');
    ul.innerHTML = '';
    (snapshot.groups || []).forEach((g) => {
      const li = document.createElement('li');
      li.className = 'adm-item';
      const head = document.createElement('div');
      head.className = 'adm-item-head';
      head.innerHTML = '<span class="dot"></span><b>' + esc(g.name) + '</b>' +
        (g.hall ? '<span class="tag-builtin">公共大厅</span>' : '') +
        '<span class="muted">群主 ' + esc(g.ownerName) + ' · ' + g.memberCount + ' 人</span>';
      li.appendChild(head);

      const acts = document.createElement('div');
      acts.className = 'adm-item-actions';
      acts.appendChild(mkBtn('清空聊天记录', () => {
        if (!confirm('确定清空「' + g.name + '」的全部聊天记录？')) return;
        socket.emit('admin:clearConv', { convId: 'g:' + g.id }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('已清空');
        });
      }, 'warn'));
      if (!g.hall) {
        acts.appendChild(mkBtn('解散该群', () => {
          if (!confirm('确定解散群「' + g.name + '」？')) return;
          socket.emit('admin:delGroup', { groupId: g.id }, after);
        }, 'danger'));
      }
      li.appendChild(acts);

      // 群内权限：发送文件 / 文件共享 / 一起看听（群主与管理员不受限）
      const gperm = g.perms || { sendFile: true, shareFolder: true, media: true };
      const permBox = document.createElement('div');
      permBox.className = 'adm-item-actions';
      const permLabel = document.createElement('span');
      permLabel.className = 'muted';
      permLabel.style.marginRight = '6px';
      permLabel.textContent = '群内权限（群主 / 管理员不受限）：';
      permBox.appendChild(permLabel);
      [['sendFile', '发送文件'], ['shareFolder', '共享文件夹'], ['media', '一起看 / 听']].forEach(([k, label]) => {
        const on = gperm[k] !== false;
        permBox.appendChild(mkBtn(label + (on ? '：允许' : '：已禁止'), () => {
          socket.emit('admin:groupPerm', { groupId: g.id, key: k, value: !on }, after);
        }, on ? 'ok' : 'warn'));
      });
      li.appendChild(permBox);

      if ((g.pending || []).length) {
        const pd = document.createElement('div');
        pd.className = 'adm-pending';
        pd.innerHTML = '<div class="adm-pending-title">🎬 待审核片源（' + g.pending.length + '）</div>';
        g.pending.forEach((it) => {
          const row = document.createElement('div');
          row.className = 'adm-pending-row';
          const title = document.createElement('b');
          title.className = 'adm-media-title';
          title.textContent = it.title;
          title.title = '点击预览该片源，确认是否合法';
          title.onclick = () => openMediaPreview(it);
          const who = document.createElement('span');
          who.className = 'muted';
          who.textContent = it.addedName;
          row.appendChild(who); row.appendChild(title);
          row.appendChild(mkBtn('预览', () => openMediaPreview(it), 'ghost'));
          row.appendChild(mkBtn('通过', () => socket.emit('admin:review', { groupId: g.id, itemId: it.id, approve: true }, after), 'ok'));
          row.appendChild(mkBtn('拒绝', () => socket.emit('admin:review', { groupId: g.id, itemId: it.id, approve: false }, after), 'danger'));
          pd.appendChild(row);
        });
        li.appendChild(pd);
      }

      const det = document.createElement('details');
      det.className = 'adm-members';
      det.innerHTML = '<summary>禁言指定用户（' + g.memberCount + ' 名成员）</summary>';
      const ml = document.createElement('ul');
      (g.members || []).forEach((m) => {
        const muted = (g.muted || []).includes(m.id);
        const mi = document.createElement('li');
        mi.innerHTML = '<span>' + esc(m.nick) + ' <span class="muted">@' + esc(m.account) + '</span>' +
          (m.owner ? ' <span class="tag-owner">群主</span>' : '') +
          (muted ? ' <span class="tag-banned">已禁言</span>' : '') + '</span>';
        const b = mkBtn(muted ? '解除禁言' : '禁言', () => {
          socket.emit('admin:groupMute', { groupId: g.id, userId: m.id, muted: !muted }, (res) => {
            if (res && res.error) return toast(res.error);
            requestOverview();
          });
        }, muted ? 'ok' : 'warn');
        if (m.owner) b.disabled = true;
        mi.appendChild(b);
        ml.appendChild(mi);
      });
      det.appendChild(ml);
      li.appendChild(det);
      ul.appendChild(li);
    });
  }

  function renderReports() {
    const ul = $('adm-reports');
    if (!ul) return;
    const list = (snapshot.reports || []);
    ul.innerHTML = '';
    if (!list.length) { ul.innerHTML = '<li class="muted">暂未收到举报</li>'; return; }
    list.forEach((r) => {
      const li = document.createElement('li');
      li.className = 'adm-report';
      const done = r.status === 'done';
      li.innerHTML =
        '<div class="adm-report-head">' +
        '<span class="adm-report-type' + (done ? ' done' : '') + '">' + esc(r.type) + '</span>' +
        '<b>' + esc(r.targetNick || '未知用户') + '</b> <span class="muted">@' + esc(r.targetAccount || '—') + '</span>' +
        '<span class="muted">· ' + esc(r.convName || '—') + ' · ' + fmtFull(r.ts) + '</span></div>' +
        '<div class="adm-report-body">举报人：<b>' + esc(r.reporterNick || '—') + '</b> @' + esc(r.reporterAccount || '—') +
        '<br>涉及内容：' + esc(r.text || '（无文本内容）') +
        (r.note ? '<br>补充说明：' + esc(r.note) : '') + '</div>';
      const acts = document.createElement('div');
      acts.className = 'adm-report-acts';
      acts.appendChild(mkBtn(done ? '标记为待处理' : '标记为已处理', () => {
        socket.emit('admin:reportStatus', { id: r.id, status: done ? 'pending' : 'done' }, after);
      }, done ? 'warn' : 'ok'));
      acts.appendChild(mkBtn('删除举报', () => {
        socket.emit('admin:reportStatus', { id: r.id, action: 'remove' }, after);
      }, 'danger'));
      li.appendChild(acts);
      ul.appendChild(li);
    });
  }

  let admWmDirty = false;
  function renderHall() {
    const m = hallMedia || (snapshot && snapshot.hallMedia) || { playlist: [], current: null, mode: 'sequence', watermark: {} };
    if (!admWmDirty) {
      $('hall-mode').value = m.mode || 'sequence';
      $('hall-wm-enabled').checked = !!(m.watermark && m.watermark.enabled);
      $('hall-wm-text').value = (m.watermark && m.watermark.text) || '';
      if ($('hall-wm-image')) $('hall-wm-image').value = (m.watermark && m.watermark.image) || '';
      renderHallWmPreview();
    }
    const ul = $('hall-playlist');
    ul.innerHTML = '';
    const list = m.playlist || [];
    if (!list.length) { ul.innerHTML = '<li class="pl-empty">播放列表为空</li>'; return; }
    list.forEach((it) => {
      const li = document.createElement('li');
      li.className = 'pl-item' + (m.current === it.id ? ' playing' : '');
      li.innerHTML = '<span class="pl-icon">' + (it.kind === 'audio' ? '🎵' : '🎬') + '</span>' +
        '<span class="pl-title">' + esc(it.title) + '</span>' +
        (m.current === it.id ? '<span class="pl-now">播放中</span>' : '') +
        '<span class="pl-del" title="删除">×</span>';
      li.querySelector('.pl-del').onclick = () => {
        socket.emit('media:remove', { convId: 'g:hall', itemId: it.id }, (res) => {
          if (res && res.error) toast(res.error);
        });
      };
      li.onclick = (ev) => {
        if (ev.target && ev.target.classList.contains('pl-del')) return;
        socket.emit('media:select', { convId: 'g:hall', itemId: it.id, time: 0 }, (res) => {
          if (res && res.error) toast(res.error);
        });
      };
      ul.appendChild(li);
    });
  }

  function renderBlacklist() {
    const bl = (snapshot.settings && snapshot.settings.blacklist) || { ips: [], accounts: [] };
    const build = (box, arr, kind) => {
      box.innerHTML = '';
      if (!arr.length) { box.innerHTML = '<li class="muted">暂无</li>'; return; }
      arr.forEach((v) => {
        const li = document.createElement('li');
        li.innerHTML = '<span>' + esc(v) + '</span>';
        li.appendChild(mkBtn('移除', () => {
          socket.emit('admin:blacklist', { kind, value: v, action: 'remove' }, (res) => {
            if (res && res.error) return toast(res.error);
            requestOverview();
          });
        }, 'ok'));
        box.appendChild(li);
      });
    };
    build($('bl-ips'), bl.ips || [], 'ip');
    build($('bl-accounts'), bl.accounts || [], 'account');
  }

  function renderHallWmPreview() {
    const box = $('hall-wm-preview');
    const input = $('hall-wm-image');
    if (!box || !input) return;
    const url = (input.value || '').trim();
    if (!url) { box.classList.add('hidden'); box.innerHTML = '<img alt="水印预览">'; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<img src="' + esc(url) + '" alt="水印预览" onerror="this.style.display=\'none\'">';
  }

  function uploadImage(file, cb) {
    const fd = new FormData();
    fd.append('file', file);
    toast('正在上传图片…');
    fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd })
      .then((r) => r.json())
      .then((j) => { if (j && j.url) cb(j.url); else toast((j && j.error) || '上传失败'); })
      .catch((e) => toast('上传失败：' + e.message));
  }

  /* ---- 后台媒体搜索（加入大厅播放列表） ---- */
  function admSwitchTab(name) {
    admMs.mode = name;
    document.querySelectorAll('.admin-sec[data-sec="hall"] .ms-tab').forEach((t) => t.classList.toggle('active', t.dataset.ms === name));
    document.querySelectorAll('.admin-sec[data-sec="hall"] .ms-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.mspane !== name));
    admMs.results = []; admMs.sel = [];
    admRender();
  }
  function admRender() {
    const box = $('adm-ms-results');
    if (!box) return;
    box.innerHTML = '';
    const list = admMs.results || [];
    if (!list.length) {
      box.innerHTML = '<div class="ms-empty">输入关键词后点击搜索</div>';
    } else {
      list.forEach((it, i) => {
        const div = document.createElement('div');
        div.className = 'ms-item' + (admMs.sel.includes(i) ? ' sel' : '');
        const pic = it.pic ? '<img src="' + esc(it.pic) + '" alt="">' : '<img alt="">';
        const sub = (it.artist || it.remarks || '') + (it.sourceName ? (((it.artist || it.remarks) ? ' · ' : '') + it.sourceName) : '');
        div.innerHTML = pic + '<div class="ms-name">' + esc(it.name) + '<div class="ms-sub">' + esc(sub) + '</div></div>';
        div.onclick = () => {
          const idx = admMs.sel.indexOf(i);
          if (idx >= 0) admMs.sel.splice(idx, 1); else admMs.sel.push(i);
          admRender();
        };
        box.appendChild(div);
      });
    }
    const c = $('adm-ms-count');
    if (c) c.textContent = '已选 ' + admMs.sel.length + ' 项';
  }
  async function admSearchMusic() {
    const kw = ($('adm-music-kw').value || '').trim();
    if (!kw) return toast('请输入歌曲 / 歌手名');
    const source = $('adm-music-source').value;
    $('adm-ms-results').innerHTML = '<div class="ms-empty">搜索中…</div>';
    try {
      const r = await fetch('/api/music/search?source=' + encodeURIComponent(source) + '&count=20&kw=' + encodeURIComponent(kw), { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json();
      if (j.error) { toast(j.error); return admRender(); }
      admMs.results = (j.list || []).map((x) => ({ name: x.name, artist: x.artist, pic: x.pic, source: x.source, id: x.id, type: 'music' }));
      admMs.sel = []; admRender();
      if (!admMs.results.length) toast(j.note || '没有找到相关歌曲');
    } catch (e) { toast('搜索失败：' + e.message); admRender(); }
  }
  async function admSearchVod() {
    const kw = ($('adm-vod-kw').value || '').trim();
    if (!kw) return toast('请输入影片名称');
    const src = $('adm-vod-source') ? $('adm-vod-source').value : '';
    $('adm-ms-results').innerHTML = '<div class="ms-empty">搜索中…</div>';
    try {
      const r = await fetch('/api/vod/search?wd=' + encodeURIComponent(kw) + (src ? '&src=' + encodeURIComponent(src) : ''), { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json();
      if (j.error) { toast(j.error); return admRender(); }
      admMs.results = (j.list || []).map((x) => ({ name: x.name, remarks: x.remarks, pic: x.pic, url: x.url, sourceName: x.sourceName, type: 'video' }));
      admMs.sel = []; admRender();
      if (!admMs.results.length) toast('没有找到相关影片');
    } catch (e) { toast('搜索失败：' + e.message); admRender(); }
  }
  async function admTestVod(src) {
    toast('正在测试「' + (src.name || '采集源') + '」…');
    try {
      const r = await fetch('/api/vod/search?src=' + encodeURIComponent(src.id) + '&wd=' + encodeURIComponent('测试'), { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json();
      if (j.error) return toast('测试失败：' + j.error + '（新加的源请先点「保存采集设置」）');
      const n = (j.list || []).length;
      toast('「' + (src.name || '采集源') + '」连接正常，返回 ' + n + ' 条');
    } catch (e) { toast('测试失败：' + e.message); }
  }
  async function admAddSelected() {
    const picks = admMs.sel.map((i) => admMs.results[i]).filter(Boolean);
    if (!picks.length) return toast('请先选择要添加的条目');
    let ok = 0, fail = 0;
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
          socket.emit('media:add', { convId: 'g:hall', url, title: it.name + (it.artist ? ' - ' + it.artist : '') }, (res) => {
            if (res && res.error) fail++; else ok++;
            resolve();
          });
        });
      } catch (e) { fail++; }
    }
    admMs.sel = []; admRender();
    toast('已添加 ' + ok + ' 项到大厅播放列表' + (fail ? '，' + fail + ' 项失败' : ''));
  }
  function loadAdmVodSources() {
    const sel = $('adm-vod-source');
    if (!sel) return;
    fetch('/api/vod/sources', { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => r.json())
      .then((j) => {
        const list = (j && j.sources) || [];
        sel.innerHTML = '<option value="">全部采集源</option>' + list.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>').join('');
      })
      .catch(() => {});
  }

  /* ---------------- 界面控制 ---------------- */
  function showLogin() {
    $('admin-login').classList.remove('hidden');
    $('admin-app').classList.add('hidden');
  }
  function showApp() {
    $('admin-login').classList.add('hidden');
    $('admin-app').classList.remove('hidden');
  }

  /* ---------------- 事件 ---------------- */
  /* ============================ 商店管理 ============================ */
  const money = (n) => (Math.round(Number(n || 0) * 100) / 100).toFixed(2);
  function renderShopBinds() {
    const tb = $('shop-bind-tbody');
    if (!tb) return;
    tb.innerHTML = shopData.binds.map((b, i) =>
      '<tr><td>' + (i + 1) + '</td><td>' + esc(b.ip) + '</td><td>' + esc(b.machine || '—') +
      '</td><td>' + esc(b.room || '—') + '</td><td><button class="btn danger mini" data-shop-bind-del="' + esc(b.ip) + '">删除</button></td></tr>'
    ).join('') || '<tr><td colspan="5" class="muted">暂无绑定</td></tr>';
    tb.querySelectorAll('[data-shop-bind-del]').forEach((btn) => {
      btn.onclick = () => socket.emit('admin:shop:bind', { action: 'remove', ip: btn.dataset.shopBindDel }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('绑定已删除'); loadShop();
      });
    });
  }
  function renderShopDevices() {
    const tb = $('shop-device-tbody');
    if (!tb) return;
    const list = shopData.devices || [];
    tb.innerHTML = list.map((d) =>
      '<tr data-did="' + esc(d.id) + '">' +
      '<td><input class="dev-name" value="' + esc(d.name || '') + '" placeholder="如 前台 / 3号机"></td>' +
      '<td>' + esc(d.account || '—') + '<br><span class="muted">' + esc(d.nick || '') + '</span></td>' +
      '<td>' + esc(d.tcpIp || '—') + (d.lanIp && d.lanIp !== '-' ? '<br><span class="muted">本机 ' + esc(d.lanIp) + '</span>' : '') + '</td>' +
      '<td><input class="dev-machine" value="' + esc(d.machine || '') + '" placeholder="机号"></td>' +
      '<td><input class="dev-room" value="' + esc(d.room || '') + '" placeholder="房间号"></td>' +
      '<td>' + (d.online ? '<span class="dot"></span> 在线' : esc(fmtFull(d.lastSeen || 0))) + '<br><span class="muted">' + esc(d.id) + '</span></td>' +
      '<td><button class="btn primary mini" data-dev-save>保存</button> <button class="btn danger mini" data-dev-del>清除</button></td>' +
      '</tr>'
    ).join('') || '<tr><td colspan="7" class="muted">暂无设备：请先让客户用浏览器打开聊天页，随后即可在此命名并绑定机号 / 房间号</td></tr>';
    tb.querySelectorAll('[data-dev-save]').forEach((btn) => {
      btn.onclick = () => {
        const tr = btn.closest('tr');
        socket.emit('admin:devices:set', {
          deviceId: tr.dataset.did,
          name: tr.querySelector('.dev-name').value.trim(),
          machine: tr.querySelector('.dev-machine').value.trim(),
          room: tr.querySelector('.dev-room').value.trim(),
        }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('设备已保存'); loadShop();
        });
      };
    });
    tb.querySelectorAll('[data-dev-del]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定清除该设备档案？（不影响聊天，仅移除其机号 / 房间绑定）')) return;
        const tr = btn.closest('tr');
        socket.emit('admin:devices:set', { deviceId: tr.dataset.did, action: 'remove' }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('设备已清除'); loadShop();
        });
      };
    });
  }
  function renderShopCats() {
    const box = $('shop-cat-list');
    if (!box) return;
    box.innerHTML = shopData.categories.map((c) =>
      '<span class="shop-cat-tag">' + esc(c) + ' <b data-shop-cat-del="' + esc(c) + '" title="删除分类">×</b></span>'
    ).join('') || '<span class="muted">暂无分类</span>';
    box.querySelectorAll('[data-shop-cat-del]').forEach((b) => {
      b.onclick = () => socket.emit('admin:shop:category', { action: 'remove', name: b.dataset.shopCatDel }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('分类已删除'); loadShop();
      });
    });
    const sel = $('shop-item-cat');
    if (sel) sel.innerHTML = shopData.categories.map((c) => '<option>' + esc(c) + '</option>').join('');
  }
  function shopItemFormReset() {
    shopItemEditId = '';
    $('shop-item-form-title').textContent = '添加物品';
    $('btn-shop-item-save').textContent = '添加物品';
    ['shop-item-name', 'shop-item-spec', 'shop-item-price', 'shop-item-stock', 'shop-item-note'].forEach((id) => { $(id).value = ''; });
    $('btn-shop-item-cancel').classList.add('hidden');
  }
  function renderShopItems() {
    renderShopCats();
    const tb = $('shop-item-tbody');
    if (!tb) return;
    const list = shopData.items.filter((it) => !it.deleted);
    tb.innerHTML = list.map((it, i) =>
      '<tr>' +
      '<td><input type="checkbox" class="shop-item-check" value="' + esc(it.id) + '"></td>' +
      '<td>' + (i + 1) + '</td><td>' + esc(it.category) + '</td><td>' + esc(it.name) + '</td>' +
      '<td>' + esc(it.spec || '—') + '</td><td>¥' + money(it.price) + '</td><td>' + esc(it.stock) + '</td>' +
      '<td>' + esc(it.note || '—') + '</td>' +
      '<td><button class="btn ghost mini" data-shop-item-edit="' + esc(it.id) + '">编辑</button> ' +
      '<button class="btn danger mini" data-shop-item-del="' + esc(it.id) + '">删除</button></td>' +
      '</tr>'
    ).join('') || '<tr><td colspan="9" class="muted">暂无物品</td></tr>';
    tb.querySelectorAll('[data-shop-item-edit]').forEach((btn) => {
      btn.onclick = () => {
        const it = list.find((x) => x.id === btn.dataset.shopItemEdit);
        if (!it) return;
        shopItemEditId = it.id;
        $('shop-item-form-title').textContent = '编辑物品';
        $('btn-shop-item-save').textContent = '保存修改';
        $('shop-item-cat').value = it.category;
        $('shop-item-name').value = it.name;
        $('shop-item-spec').value = it.spec || '';
        $('shop-item-price').value = it.price;
        $('shop-item-stock').value = it.stock;
        $('shop-item-note').value = it.note || '';
        $('btn-shop-item-cancel').classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
    tb.querySelectorAll('[data-shop-item-del]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定删除该物品？')) return;
        socket.emit('admin:shop:item', { action: 'remove', id: btn.dataset.shopItemDel }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('物品已删除'); loadShop();
        });
      };
    });
  }
  function orderLoc(o) {
    const b = o.bind || {};
    const dev = o.deviceName || b.deviceName || '';
    return '<div class="oloc">' +
      (dev ? '<span class="oloc-dev">' + esc(dev) + '</span>' : '') +
      '<span class="oloc-ip">' + esc(o.ip || '—') + '</span>' +
      '<span class="oloc-m">机号 ' + esc(b.machine || '—') + '</span>' +
      '<span class="oloc-r">房间 ' + esc(b.room || '—') + '</span>' +
      '</div>';
  }
  function orderItemsText(items) {
    return (items || []).map((r) => esc(r.name) + '（' + esc(r.spec || '无规格') + '）× ' + r.qty).join('；');
  }
  function orderPayTag(o) {
    const s = o.status || 'pending';
    const cash = o.payMethod === 'cash';
    if (s !== 'pending') return cash ? '<span class="shop-tag cash">现金</span>' : '<span class="shop-tag online">已扫码付</span>';
    if (cash) return '<span class="shop-tag cash">现金支付（送到再付）</span>';
    if (o.payMethod === 'online') return '<span class="shop-tag online">在线支付（待核款）</span>';
    return '<span class="shop-tag wait">未选择支付方式</span>';
  }
  function orderStatusTag(o) {
    const s = o.status || 'pending';
    const who = esc(o.confirmerName || '');
    if (s === 'done') return '<span class="shop-tag ok">已完成</span>' + (who ? '<br><span class="muted">' + who + '<br>' + fmtFull(o.doneTs || o.confirmTs) + '</span>' : '');
    if (s === 'received') return '<span class="shop-tag wait">已收货 · 待收款</span>';
    if (s === 'delivering') return '<span class="shop-tag ship">配送中</span><br><span class="muted">' + esc(o.dispatcherName || '') + (o.dispatchTs ? '<br>' + fmtFull(o.dispatchTs) : '') + '</span>';
    if (s === 'confirmed') return '<span class="shop-tag ok">' + (o.payMethod === 'cash' ? '已接单（现金 · 未收款）' : '已收款') + '</span><br><span class="muted">' + who + (o.confirmTs ? '<br>' + fmtFull(o.confirmTs) : '') + '</span>';
    if (s === 'cancelled') return '<span class="shop-tag void">已取消</span>';
    if (s === 'revoked') return '<span class="shop-tag void">已撤销</span>';
    if (o.payMethod === 'online') return '<span class="shop-tag wait">待收款</span>';
    return '<span class="shop-tag wait">待确认</span>';
  }
  function orderOps(o) {
    const s = o.status || 'pending';
    let h = '';
    if (s === 'pending') {
      if (o.payMethod === 'online') h += '<button class="btn ok mini" data-shop-order-confirm="' + esc(o.id) + '">确认收款</button> ';
      else h += '<button class="btn primary mini" data-shop-order-confirm="' + esc(o.id) + '">确认订单</button> ';
      h += '<button class="btn ghost mini" data-shop-order-cancel="' + esc(o.id) + '">取消</button> ';
    } else if (s === 'confirmed') {
      h += '<button class="btn ok mini" data-shop-order-dispatch="' + esc(o.id) + '">配送</button> ';
      h += '<button class="btn ghost mini" data-shop-order-revoke="' + esc(o.id) + '">撤销</button> ';
    } else if (s === 'delivering') {
      h += '<span class="muted">等待客户收货</span> ';
      h += '<button class="btn ghost mini" data-shop-order-revoke="' + esc(o.id) + '">撤销</button> ';
    } else if (s === 'received') {
      h += '<button class="btn ok mini" data-shop-order-collect="' + esc(o.id) + '">确认收款</button> ';
      h += '<button class="btn ghost mini" data-shop-order-revoke="' + esc(o.id) + '">撤销</button> ';
    }
    h += '<button class="btn danger mini" data-shop-order-del="' + esc(o.id) + '">删除</button>';
    return h;
  }
  function renderShopOrders() {
    const tb = $('shop-order-tbody');
    if (!tb) return;
    shopOnlyPending = $('shop-order-only-pending') ? $('shop-order-only-pending').checked : shopOnlyPending;
    let list = shopData.orders.slice();
    if (shopOnlyPending) list = list.filter((o) => (o.status || 'pending') === 'pending');
    tb.innerHTML = list.map((o) =>
      '<tr>' +
      '<td>' + esc(o.no) + '</td><td>' + fmtFull(o.ts) + '</td>' +
      '<td class="shop-order-items">' + orderItemsText(o.items) + '</td>' +
      '<td>¥' + money(o.total) + '</td><td>' + orderLoc(o) + '</td>' +
      '<td>' + esc(o.nick) + '（' + esc(o.account) + '）</td><td>' + esc(o.remark || '—') + '</td>' +
      '<td>' + orderPayTag(o) + '</td>' +
      '<td>' + orderStatusTag(o) + '</td>' +
      '<td>' + orderOps(o) + '</td></tr>'
    ).join('') || '<tr><td colspan="10" class="muted">暂无订单</td></tr>';
    tb.querySelectorAll('[data-shop-order-confirm]').forEach((btn) => {
      btn.onclick = () => socket.emit('admin:shop:order', { action: 'confirm', id: btn.dataset.shopOrderConfirm }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('已确认'); loadShop();
      });
    });
    tb.querySelectorAll('[data-shop-order-cancel]').forEach((btn) => {
      btn.onclick = () => {
        const o = shopData.orders.find((x) => x.id === btn.dataset.shopOrderCancel);
        const online = o && o.payMethod === 'online';
        const tip = online
          ? '⚠️ 该单用户已点击「支付完成」。若实际未收到款项，取消后将禁止该用户再次使用「支付完成」。确定取消吗？'
          : '确定取消该订单？库存将回补。';
        if (!confirm(tip)) return;
        socket.emit('admin:shop:order', { action: 'cancel', id: btn.dataset.shopOrderCancel }, (res) => {
          if (res && res.error) return toast(res.error);
          toast(online ? '订单已取消，该用户的「支付完成」已被限制' : '订单已取消'); loadShop();
        });
      };
    });
    tb.querySelectorAll('[data-shop-order-revoke]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定撤销该已确认订单？库存将回补，订单标记为「已撤销」。')) return;
        socket.emit('admin:shop:order', { action: 'revoke', id: btn.dataset.shopOrderRevoke }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('订单已撤销'); loadShop();
        });
      };
    });
    tb.querySelectorAll('[data-shop-order-del]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定删除该订单？未确认订单会回补库存。')) return;
        socket.emit('admin:shop:order', { action: 'remove', id: btn.dataset.shopOrderDel }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('订单已删除'); loadShop();
        });
      };
    });
    tb.querySelectorAll('[data-shop-order-dispatch]').forEach((btn) => {
      btn.onclick = () => socket.emit('admin:shop:order', { action: 'dispatch', id: btn.dataset.shopOrderDispatch }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('已开始配送，客户订单将显示「配送中」'); loadShop();
      });
    });
    tb.querySelectorAll('[data-shop-order-collect]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确认已收到该订单款项？确认后订单完成。')) return;
        socket.emit('admin:shop:order', { action: 'collect', id: btn.dataset.shopOrderCollect }, (res) => {
          if (res && res.error) return toast(res.error);
          toast('已收款，订单完成'); loadShop();
        });
      };
    });
  }
  function renderShopFeeInit() {
    if (!$('shop-fee-from').value) {
      const d = new Date();
      const iso = d.toISOString().slice(0, 10);
      $('shop-fee-to').value = iso;
      d.setDate(d.getDate() - 6);
      $('shop-fee-from').value = d.toISOString().slice(0, 10);
    }
  }
  function queryShopFee() {
    const from = $('shop-fee-from').value;
    const to = $('shop-fee-to').value;
    if (!from || !to) return toast('请选择起止日期');
    socket.emit('admin:shop:fee', { from, to }, (res) => {
      if (res && res.error) return toast(res.error);
      $('shop-fee-summary').innerHTML =
        '<div class="shop-fee-big">' + from + ' 至 ' + to + '　已确认 <b>' + res.count + '</b> 单　费用合计 <b>¥' + money(res.total) + '</b></div>';
      $('shop-fee-tbody').innerHTML = (res.byConfirmer || []).map((x) =>
        '<tr><td>' + esc(x.confirmer) + '</td><td>' + x.count + '</td><td>¥' + money(x.amount) + '</td></tr>'
      ).join('') || '<tr><td colspan="3" class="muted">该时段暂无已确认订单</td></tr>';
      $('shop-fee-detail-tbody').innerHTML = (res.orders || []).map((o) =>
        '<tr><td>' + esc(o.no) + '</td><td>' + fmtFull(o.confirmTs) + '</td><td>' + esc(o.nick) +
        '（' + esc(o.account) + '）</td><td>¥' + money(o.total) + '</td><td>' + esc(o.confirmerName || '—') + '</td></tr>'
      ).join('') || '<tr><td colspan="5" class="muted">无明细</td></tr>';
    });
  }

  function renderShopHistoryInit() {
    if (!$('shop-his-from') || $('shop-his-from').value) return;
    const d = new Date();
    $('shop-his-to').value = d.toISOString().slice(0, 10);
    d.setDate(d.getDate() - 29);
    $('shop-his-from').value = d.toISOString().slice(0, 10);
  }
  function queryShopHistory() {
    if (!$('shop-his-from')) return;
    const from = $('shop-his-from').value;
    const to = $('shop-his-to').value;
    if (!from || !to) return toast('请选择起止日期');
    socket.emit('admin:shop:history', { from, to, status: $('shop-his-status').value, kw: $('shop-his-kw').value.trim() }, (res) => {
      if (res && res.error) return toast(res.error);
      const stLabels = { pending: '待确认', confirmed: '已接单', delivering: '配送中', received: '待收款', done: '已完成', cancelled: '已取消', revoked: '已撤销' };
      const parts = Object.keys(res.byStatus || {}).map((k) => (stLabels[k] || k) + ' ' + res.byStatus[k].count + ' 单 / ¥' + money(res.byStatus[k].amount)).join('　');
      $('shop-his-summary').innerHTML =
        '<div class="shop-fee-big">' + from + ' 至 ' + to + '　共 <b>' + res.count + '</b> 单　已确认费用合计 <b>¥' + money(res.total) + '</b></div>' +
        (parts ? '<div class="muted">' + parts + '</div>' : '');
      $('shop-his-tbody').innerHTML = (res.orders || []).map((o) =>
        '<tr><td>' + esc(o.no) + '</td><td>' + fmtFull(o.ts) + '</td>' +
        '<td class="shop-order-items">' + orderItemsText(o.items) + '</td>' +
        '<td>¥' + money(o.total) + '</td><td>' + orderLoc(o) + '</td>' +
        '<td>' + esc(o.nick) + '（' + esc(o.account) + '）</td><td>' + esc(o.remark || '—') + '</td>' +
        '<td>' + orderPayTag(o) + '</td>' +
        '<td>' + orderStatusTag(o) + '</td></tr>'
      ).join('') || '<tr><td colspan="9" class="muted">该条件下暂无账单</td></tr>';
    });
  }

  /* ---- 浏览器标题提醒：有待确认订单时显示【您有新的订单】 ---- */
  const ADMIN_TITLE_BASE = '聊天室管理后台';
  let shopPending = 0;
  function applyShopTitle() {
    document.title = shopPending > 0 ? ('【您有新的订单】(' + shopPending + ') ' + ADMIN_TITLE_BASE) : ADMIN_TITLE_BASE;
  }
  function setShopPending(n) {
    shopPending = Math.max(0, parseInt(n, 10) || 0);
    applyShopTitle();
    const badge = document.getElementById('nav-badge-shop');
    if (badge) {
      if (shopPending > 0) {
        badge.textContent = shopPending > 99 ? '99+' : String(shopPending);
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }
  }

  function bind() {
    $('btn-admin-login').onclick = login;
    $('al-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
    $('btn-admin-logout').onclick = logout;
    $('btn-admin-refresh').onclick = () => { requestOverview(); socket.emit('media:sync', { convId: 'g:hall' }); };

    document.querySelectorAll('.admin-nav button').forEach((b) => {
      b.onclick = () => {
        document.querySelectorAll('.admin-nav button').forEach((x) => x.classList.toggle('active', x === b));
        showGroup(b.dataset.group);
      };
    });

    // 用户筛选：按用户名 / 账号查找
    if ($('user-filter')) $('user-filter').oninput = (e) => { userFilter.kw = e.target.value.trim(); renderUsers(); };
    if ($('user-filter-field')) $('user-filter-field').onchange = (e) => { userFilter.field = e.target.value; renderUsers(); };
    if ($('btn-user-filter-clear')) $('btn-user-filter-clear').onclick = () => {
      userFilter = { kw: '', field: 'both' };
      if ($('user-filter')) $('user-filter').value = '';
      if ($('user-filter-field')) $('user-filter-field').value = 'both';
      renderUsers();
    };

    $('btn-save-settings').onclick = () => {
      const room = {};
      $('switch-grid').querySelectorAll('input[type=checkbox]').forEach((c) => { room[c.dataset.k] = c.checked; });
      room.closedNote = $('sw-closed-note').value.trim();
      if ($('sw-shop-pay')) room.shopPayAccount = $('sw-shop-pay').value.trim();
      room.shopQrcodes = shopQrcodes.slice();
      socket.emit('admin:saveSettings', { room }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('设置已保存并立即生效');
        requestOverview();
      });
    };

    if ($('btn-save-bot')) $('btn-save-bot').onclick = () => {
      const bot = {
        enabled: $('bot-enabled').checked,
        agnesBase: $('bot-agnes-base').value.trim(),
        sfBase: $('bot-sf-base').value.trim(),
        activeModel: $('bot-active-model').value,
        system: $('bot-system').value.trim(),
      };
      const ak = $('bot-agnes-key').value.trim(); if (ak) bot.agnesKey = ak;
      const sk = $('bot-sf-key').value.trim(); if (sk) bot.sfKey = sk;
      socket.emit('admin:saveSettings', { bot }, (res) => {
        if (res && res.error) return toast(res.error);
        $('bot-agnes-key').value = ''; $('bot-sf-key').value = '';
        toast('机器人设置已保存');
        requestOverview();
      });
    };

    if ($('btn-vod-src-add')) $('btn-vod-src-add').onclick = () => {
      const name = $('vod-src-name').value.trim();
      const url = $('vod-src-url').value.trim();
      const type = $('vod-src-type').value;
      if (!url) return toast('请填写采集接口地址');
      if (!/^https?:\/\//i.test(url)) return toast('采集接口需以 http:// 或 https:// 开头');
      if (vodEditIndex >= 0 && vodSources[vodEditIndex]) {
        vodSources[vodEditIndex].name = name || vodSources[vodEditIndex].name;
        vodSources[vodEditIndex].url = url;
        vodSources[vodEditIndex].type = type;
        vodEditIndex = -1;
        if ($('btn-vod-src-add')) $('btn-vod-src-add').textContent = '添加采集源';
        $('vod-src-name').value = ''; $('vod-src-url').value = ''; $('vod-src-type').value = 'auto';
        renderVod();
        return toast('已修改采集源，点击「保存采集设置」生效');
      }
      vodSources.push({ id: 'src_' + Date.now().toString(36), name: name || ('采集源 ' + (vodSources.length + 1)), url, type });
      $('vod-src-name').value = ''; $('vod-src-url').value = ''; $('vod-src-type').value = 'auto';
      renderVod();
      toast('已添加采集源，点击「保存采集设置」生效');
    };
    if ($('btn-prs-add')) $('btn-prs-add').onclick = () => {
      const name = $('prs-name').value.trim();
      const url = $('prs-url').value.trim();
      if (!url) return toast('请填写解析接口地址');
      if (!/^https?:\/\//i.test(url)) return toast('解析接口需以 http:// 或 https:// 开头');
      if (prsEditIndex >= 0 && mediaParsers[prsEditIndex]) {
        mediaParsers[prsEditIndex].name = name || mediaParsers[prsEditIndex].name;
        mediaParsers[prsEditIndex].url = url;
        prsEditIndex = -1;
        if ($('btn-prs-add')) $('btn-prs-add').textContent = '添加解析接口';
        $('prs-name').value = ''; $('prs-url').value = '';
        renderParsers();
        return toast('已修改解析接口，点击「保存采集与解析设置」生效');
      }
      mediaParsers.push({ id: 'prs_' + Date.now().toString(36), name: name || ('解析接口 ' + (mediaParsers.length + 1)), url });
      $('prs-name').value = ''; $('prs-url').value = '';
      renderParsers();
      toast('已添加解析接口，点击「保存采集与解析设置」生效');
    };
    if ($('prs-proxy')) $('prs-proxy').onchange = () => { prsProxy = $('prs-proxy').checked; };
    if ($('btn-save-vod')) $('btn-save-vod').onclick = () => {
      const media = { parsers: mediaParsers, proxy: $('prs-proxy') ? $('prs-proxy').checked : prsProxy };
      socket.emit('admin:saveSettings', { vod: { sources: vodSources }, media }, (res) => {
        if (res && res.error) return toast(res.error);
        if (res && res.vod) snapshot.vod = res.vod;
        if (res && res.media) snapshot.media = res.media;
        renderVod._inited = false;
        renderParsers._inited = false;
        renderParsers();
        toast('采集与解析设置已保存');
        requestOverview();
      });
    };

    if ($('btn-save-site')) $('btn-save-site').onclick = () => {
      socket.emit('admin:saveSettings', { site: { name: $('site-name').value.trim(), icon: $('site-icon').value.trim() } }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('聊天室名称 / 图标已保存');
        requestOverview();
      });
    };
    if ($('site-icon')) $('site-icon').addEventListener('input', renderSitePreview);
    if ($('btn-site-icon-upload')) $('btn-site-icon-upload').onclick = () => $('site-icon-file').click();
    if ($('site-icon-file')) $('site-icon-file').onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (!/^image\//.test(f.type)) { toast('请选择图片文件'); e.target.value = ''; return; }
      uploadImage(f, (url) => { $('site-icon').value = url; renderSitePreview(); toast('图标已上传，点击「保存」生效'); });
      e.target.value = '';
    };

    if ($('btn-save-mediawin')) $('btn-save-mediawin').onclick = () => {
      const mediaWindow = {};
      ['hall', 'group', 'dm'].forEach((k) => {
        const en = document.querySelector('input[data-mw="' + k + '"][data-f="enabled"]');
        const fr = document.querySelector('input[data-mw="' + k + '"][data-f="from"]');
        const to = document.querySelector('input[data-mw="' + k + '"][data-f="to"]');
        mediaWindow[k] = { enabled: !!(en && en.checked), from: (fr && fr.value) || '00:00', to: (to && to.value) || '23:59' };
      });
      socket.emit('admin:saveSettings', { mediaWindow }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('播放时段已保存并立即生效');
        requestOverview();
      });
    };

    document.querySelectorAll('.admin-sec[data-sec="hall"] .ms-tab').forEach((t) => { t.onclick = () => admSwitchTab(t.dataset.ms); });
    if ($('btn-adm-music-search')) $('btn-adm-music-search').onclick = admSearchMusic;
    if ($('btn-adm-vod-search')) $('btn-adm-vod-search').onclick = admSearchVod;
    if ($('adm-music-kw')) $('adm-music-kw').addEventListener('keydown', (e) => { if (e.key === 'Enter') admSearchMusic(); });
    if ($('adm-vod-kw')) $('adm-vod-kw').addEventListener('keydown', (e) => { if (e.key === 'Enter') admSearchVod(); });
    if ($('btn-adm-ms-add')) $('btn-adm-ms-add').onclick = admAddSelected;

    $('btn-add-user').onclick = () => {
      const account = $('nu-account').value.trim();
      const nick = $('nu-nick').value.trim();
      const password = $('nu-password').value;
      const role = $('nu-admin').checked ? 'admin' : 'user';
      socket.emit('admin:addUser', { account, nick, password, role }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('已添加用户');
        $('nu-account').value = ''; $('nu-nick').value = ''; $('nu-password').value = ''; $('nu-admin').checked = false;
        requestOverview();
      });
    };

    $('btn-hall-add').onclick = () => {
      const url = $('hall-url').value.trim();
      const title = $('hall-title').value.trim();
      if (!url) return toast('请填写直链');
      socket.emit('media:add', { convId: 'g:hall', url, title }, (res) => {
        if (res && res.error) return toast(res.error);
        $('hall-url').value = ''; $('hall-title').value = '';
        toast('已添加到大厅播放列表');
      });
    };
    $('btn-hall-save').onclick = () => {
      socket.emit('media:mode', { convId: 'g:hall', mode: $('hall-mode').value }, (res) => {
        if (res && res.error) return toast(res.error);
        socket.emit('media:watermark', {
          convId: 'g:hall',
          enabled: $('hall-wm-enabled').checked,
          text: $('hall-wm-text').value.trim(),
          image: ($('hall-wm-image') && $('hall-wm-image').value.trim()) || '',
        }, (res2) => {
          if (res2 && res2.error) return toast(res2.error);
          admWmDirty = false;
          toast('播放设置已保存');
        });
      });
    };
    if ($('hall-wm-image')) $('hall-wm-image').addEventListener('input', () => { admWmDirty = true; renderHallWmPreview(); });
    ['hall-wm-enabled', 'hall-wm-text', 'hall-mode'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('input', () => { admWmDirty = true; });
      el.addEventListener('change', () => { admWmDirty = true; });
    });
    if ($('btn-hall-wm-upload')) $('btn-hall-wm-upload').onclick = () => $('hall-wm-file').click();
    if ($('hall-wm-file')) $('hall-wm-file').onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (!/^image\//.test(f.type)) { toast('请选择图片文件'); e.target.value = ''; return; }
      uploadImage(f, (url) => { $('hall-wm-image').value = url; admWmDirty = true; renderHallWmPreview(); toast('水印图片已上传，请点击「保存播放设置」生效'); });
      e.target.value = '';
    };

    $('btn-bl-ip').onclick = () => {
      const v = $('bl-ip').value.trim();
      if (!v) return toast('请输入 IP');
      socket.emit('admin:blacklist', { kind: 'ip', value: v }, (res) => {
        if (res && res.error) return toast(res.error);
        $('bl-ip').value = '';
        toast('已禁止该 IP');
        requestOverview();
      });
    };
    $('btn-bl-account').onclick = () => {
      const v = $('bl-account').value.trim();
      if (!v) return toast('请输入账号');
      socket.emit('admin:blacklist', { kind: 'account', value: v }, (res) => {
        if (res && res.error) return toast(res.error);
        $('bl-account').value = '';
        toast('已禁止该账号');
        requestOverview();
      });
    };

    $('btn-send-msg').onclick = () => {
      const text = $('msg-text').value.trim();
      if (!text) return toast('请输入消息内容');
      socket.emit('admin:message', { text }, (res) => {
        if (res && res.error) return toast(res.error);
        $('msg-text').value = '';
        toast('已发送给全部用户');
      });
    };
    $('btn-send-ann').onclick = () => {
      const text = $('ann-text').value.trim();
      if (!text) return toast('请输入公告内容');
      socket.emit('admin:announce', { text }, (res) => {
        if (res && res.error) return toast(res.error);
        $('ann-text').value = '';
        toast('公告已广播');
      });
    };

    /* ---- 商店：刷新设备列表 ---- */
    if ($('btn-dev-refresh')) $('btn-dev-refresh').onclick = () => { toast('正在刷新设备列表'); loadShop(); };
    /* ---- 商店：IP 绑定 ---- */
    if ($('btn-shop-bind-add')) $('btn-shop-bind-add').onclick = () => {
      const ip = $('shop-bind-ip').value.trim();
      if (!ip) return toast('请输入 IP');
      socket.emit('admin:shop:bind', {
        action: 'save', ip,
        machine: $('shop-bind-machine').value.trim(),
        room: $('shop-bind-room').value.trim(),
      }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('绑定已保存');
        $('shop-bind-ip').value = ''; $('shop-bind-machine').value = ''; $('shop-bind-room').value = '';
        loadShop();
      });
    };
    /* ---- 商店：分类 ---- */
    if ($('btn-shop-cat-add')) $('btn-shop-cat-add').onclick = () => {
      const name = $('shop-cat-name').value.trim();
      if (!name) return toast('请输入分类名称');
      socket.emit('admin:shop:category', { action: 'add', name }, (res) => {
        if (res && res.error) return toast(res.error);
        $('shop-cat-name').value = '';
        toast('分类已添加'); loadShop();
      });
    };
    /* ---- 商店：物品保存 / 取消 / 批量删除 ---- */
    if ($('btn-shop-item-save')) $('btn-shop-item-save').onclick = () => {
      const item = {
        category: $('shop-item-cat').value,
        name: $('shop-item-name').value.trim(),
        spec: $('shop-item-spec').value.trim(),
        price: $('shop-item-price').value,
        stock: $('shop-item-stock').value,
        note: $('shop-item-note').value.trim(),
      };
      if (!item.name) return toast('请填写物品名称');
      socket.emit('admin:shop:item', { action: shopItemEditId ? 'edit' : 'add', id: shopItemEditId, item }, (res) => {
        if (res && res.error) return toast(res.error);
        toast(shopItemEditId ? '物品已更新' : '物品已添加');
        shopItemFormReset(); loadShop();
      });
    };
    if ($('btn-shop-item-cancel')) $('btn-shop-item-cancel').onclick = () => shopItemFormReset();
    if ($('btn-shop-item-batchdel')) $('btn-shop-item-batchdel').onclick = () => {
      const ids = [...document.querySelectorAll('.shop-item-check:checked')].map((c) => c.value);
      if (!ids.length) return toast('请先勾选要删除的物品');
      if (!confirm('确定批量删除选中的 ' + ids.length + ' 个物品？')) return;
      socket.emit('admin:shop:item', { action: 'batchRemove', ids }, (res) => {
        if (res && res.error) return toast(res.error);
        toast('已批量删除'); loadShop();
      });
    };
    if ($('shop-check-all')) $('shop-check-all').onchange = (e) => {
      document.querySelectorAll('.shop-item-check').forEach((c) => { c.checked = e.target.checked; });
    };
    /* ---- 商店：订单筛选 / 刷新 ---- */
    if ($('shop-order-only-pending')) $('shop-order-only-pending').onchange = renderShopOrders;
    if ($('btn-shop-his-query')) $('btn-shop-his-query').onclick = queryShopHistory;
    if ($('btn-shop-order-refresh')) $('btn-shop-order-refresh').onclick = () => loadShop('shoporders');
    /* ---- 商店：费用统计 ---- */
    if ($('btn-shop-fee-query')) $('btn-shop-fee-query').onclick = queryShopFee;
  }

  /* ---- 收款码上传控件绑定（仅设置页存在） ---- */
  bindShopQrcodes();

  /* ---- 片源审核预览弹窗（支持 MP4 / m3u8） ---- */
  let mpHls = null;
  function closeMediaPreview() {
    const mask = $('media-preview-mask');
    if (mask) mask.classList.add('hidden');
    const v = $('mp-video');
    if (v) { try { v.pause(); } catch (e) { /* ignore */ } v.removeAttribute('src'); v.load(); }
    if (mpHls) { try { mpHls.destroy(); } catch (e) { /* ignore */ } mpHls = null; }
  }
  function openMediaPreview(it) {
    const mask = $('media-preview-mask');
    if (!mask || !it || !it.url) return;
    $('mp-title').textContent = '片源预览：' + (it.title || '未命名');
    $('mp-url').textContent = it.url;
    const tip = mask.querySelector('.mp-m3u8-tip');
    const v = $('mp-video');
    if (mpHls) { try { mpHls.destroy(); } catch (e) { /* ignore */ } mpHls = null; }
    tip.style.display = 'none';
    v.style.display = '';
    mask.classList.remove('hidden');
    const isHls = /\.m3u8(\?|#|$)/i.test(it.url);
    if (isHls && window.Hls && window.Hls.isSupported()) {
      mpHls = new window.Hls({ lowLatencyMode: true });
      mpHls.loadSource(it.url);
      mpHls.attachMedia(v);
      mpHls.on(window.Hls.Events.ERROR, (e, data) => {
        tip.textContent = '⚠️ 片源加载失败（' + ((data && data.type) || '网络') + '），可能链接无效或不允许跨域，请直接查看链接合法性。';
        tip.style.display = '';
      });
    } else {
      v.src = it.url;
      v.play().catch(() => { /* 等用户手动点播放 */ });
    }
  }
  const mpCloseBtn = $('mp-close');
  if (mpCloseBtn) mpCloseBtn.onclick = closeMediaPreview;
  const mpMaskEl = $('media-preview-mask');
  if (mpMaskEl) mpMaskEl.addEventListener('click', (e) => { if (e.target === mpMaskEl) closeMediaPreview(); });

  /* ---------------- 启动 ---------------- */
  bind();
  if (token) {
    fetch('/api/me', { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { if (d && d.isAdmin) connect(); else showLogin(); })
      .catch(() => showLogin());
  } else {
    showLogin();
  }
})();
