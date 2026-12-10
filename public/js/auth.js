/* 登录 / 注册页脚本 */
(function () {
  const msgEl = document.getElementById('auth-msg');
  const formLogin = document.getElementById('form-login');
  const formRegister = document.getElementById('form-register');

  function show(text, ok) {
    msgEl.textContent = text;
    msgEl.className = 'msg ' + (ok ? 'ok' : 'err');
  }

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const isLogin = tab.dataset.tab === 'login';
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      formLogin.classList.toggle('hidden', !isLogin);
      formRegister.classList.toggle('hidden', isLogin);
      msgEl.textContent = '';
    });
  });

  async function post(url, body) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, data };
    } catch (e) {
      return { ok: false, data: { error: '无法连接服务器，请确认服务已启动' } };
    }
  }

  // 站点名称 / 图标
  function applySite(site) {
    if (!site) return;
    var name = (site.name || '').trim() || '局域网聊天室';
    document.title = name + ' · 登录 / 注册';
    var h1 = document.getElementById('site-name-h1');
    if (h1) h1.textContent = name;
    if (site.icon) {
      var l = document.getElementById('site-icon');
      if (!l) { l = document.createElement('link'); l.id = 'site-icon'; l.rel = 'icon'; document.head.appendChild(l); }
      l.href = site.icon;
    }
  }

  // 管理员若关闭了注册，隐藏注册入口并提示；同时套用站点名称 / 图标
  fetch('/api/settings').then((r) => r.json()).then((d) => {
    applySite(d && d.site);
    const room = (d && d.room) || {};
    if (room.registrationOpen === false) {
      const regTab = document.querySelector('.tab[data-tab="register"]');
      if (regTab) { regTab.classList.add('hidden'); regTab.disabled = true; }
      show(room.closedNote || '管理员已暂时关闭注册，请使用已有账号登录', false);
    }
  }).catch(() => {});

  function enter(data) {
    localStorage.setItem('lanchat_token', data.token);
    localStorage.setItem('lanchat_user', JSON.stringify(data.user));
    location.href = '/chat.html';
  }

  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    show('登录中…');
    const f = e.target;
    const r = await post('/api/login', {
      account: f.account.value.trim(),
      password: f.password.value,
    });
    if (!r.ok) return show(r.data.error || '登录失败');
    if (r.data.banned) return show('该账号已被管理员禁止发言，请联系管理员解除', false);
    enter(r.data);
  });

  formRegister.addEventListener('submit', async (e) => {
    e.preventDefault();
    show('注册中…');
    const f = e.target;
    const r = await post('/api/register', {
      account: f.account.value.trim(),
      nick: f.nick.value.trim(),
      password: f.password.value,
    });
    if (!r.ok) return show(r.data.error || '注册失败');
    enter(r.data);
  });

  // 已登录则直接进入聊天页
  if (localStorage.getItem('lanchat_token')) {
    fetch('/api/me', { headers: { Authorization: 'Bearer ' + localStorage.getItem('lanchat_token') } })
      .then((r) => { if (r.ok) location.href = '/chat.html'; })
      .catch(() => {});
  }
})();
