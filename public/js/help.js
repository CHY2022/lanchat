/* 右下角悬浮帮助：聊天页为「普通用户帮助」，后台为「管理员帮助」。
   纯原生实现，不依赖 socket；自动查找页面中的 #help-fab / #help-mask / #help-body。 */
(function () {
  var ADMIN_DOCS = [
    { h: '一、登录与后台入口', items: [
      '后台独立登录页：浏览器打开 http://本机IP:8080/admin。',
      '默认管理员账号 admin，初始密码 admin123，登录后请尽快修改。',
      '忘记密码：在 lanchat 目录执行 node server.js --reset-admin 重置为 admin123。' ] },
    { h: '二、注册与开关（门窗）', items: [
      '在「房间开关」可关闭/开放注册、大厅发言、私聊、文件、屏幕共享、一起看/听、商店等。',
      '关闭注册时可填写访客提示语；黑名单可按 IP 或账号封禁。',
      '收单账号/收款说明下方可上传微信（绿）、支付宝（蓝）、云闪付（红）收款码，至少传一张，保存后用户下单即可扫码。' ] },
    { h: '三、用户与群组', items: [
      '用户管理可按用户名/账号筛选，可禁言、封禁、设管理员，单独控制其发送文件/共享文件夹权限。',
      '群组管理可解散群、清聊天记录、禁言成员、设置群组级文件/一起看听权限。',
      '群成员上传的片源默认待审核：点击片名或「预览」可直接播放确认合法性，再点通过/拒绝。' ] },
    { h: '四、商店与订单', items: [
      '先在开关里开启商店，再到「商店·物品管理」添加分类与商品、设置库存。',
      '「商店·IP 绑定」把 IP 绑定到机号/房间号后，订单管理与历史账单的 IP 列会自动显示机号/房间号（历史单也会按当前绑定补全）。',
      '用户点「支付完成」的订单显示【确认收款】；选「现金支付」的显示【确认订单】。',
      '若用户谎称已付款，点【取消】后系统会永久禁止该用户使用「支付完成」（仅可现金支付），取消前会二次确认。',
      '历史账单可按机号/房间号/IP/账号关键字检索；费用管理按确认人汇总。' ] },
    { h: '五、一起看 / 听与片源', items: [
      '可配置大厅/群聊/私聊允许播放的时间段（支持跨零点），管理员始终不受限。',
      '大厅片源仅管理员可加；群聊仅群主可加且需管理员审核；播放水印、聊天室名称图标在对应卡片设置。',
      '支持 m3u8 / MP4 直链，也支持上传本地视频音频（固定用服务器局域网 IP 生成直链）。' ] },
    { h: '六、安全与数据', items: [
      '聊天记录保留 30 天，超期自动清理；文件/图片只存在本机，换机仅显示图标与来源 IP 提示。',
      '聊天界面带账号、昵称、时间、IP 水印；用户可对六类违规内容举报，管理员在后台处理。' ] },
  ];
  var USER_DOCS = [
    { h: '一、注册与登录', items: [
      '同一局域网内访问 http://服务器IP:8080，每台电脑都需要先注册账号再登录。',
      '忘记密码请联系管理员重置；换电脑登录后，旧电脑上收发的文件仍只存在原电脑。' ] },
    { h: '二、聊天与群聊', items: [
      '可在公共大厅发言、创建/加入群聊、与好友私聊；消息 2 分钟内可撤回。',
      '男性气泡蓝色、女性粉色；表情面板鼠标悬停分类标签即可切换。',
      '界面自带账号、昵称、时间、IP 水印，请文明发言，可对违规内容点「举报」。',
      '聊天记录保留 30 天；各会话都可一键清屏（仅清自己屏幕）。' ] },
    { h: '三、文件 / 图片 / 文件夹', items: [
      '可发送文件、图片，也可共享文件夹（对方只能浏览树状目录、不能改）。',
      'Word/Excel/TXT/PDF 可直接在线预览；文件只存在发送者电脑，换机只显示图标，请到对应 IP 电脑打开。' ] },
    { h: '四、一起看 / 听', items: [
      '大厅由管理员、群聊由群主发起「一起看/听」，可粘贴 m3u8/MP4 链接或上传本机视频音频。',
      '支持循环、随机、按顺序播放，仅在管理员设定的时间段开放；全屏时右下角可边看边聊。' ] },
    { h: '五、采集统计 / 调查表 / 小游戏', items: [
      '大厅和群聊可发起采集统计、实名/匿名调查表，只有发起人能查看具体数据。',
      '石头剪子布、摇骰子猜大小、成语接龙为玩家之间对战：可选「全员参与」统一揭晓，也可指定某位在线用户发起 1v1。' ] },
    { h: '六、商店点单与支付', items: [
      '点右下/顶部「🛒 商店」选商品、填备注提交。若商家上传了收款码，提交后会弹出微信/支付宝/云闪付收款码。',
      '扫码付完款点【支付完成】，商家核对到账后【确认收款】；未转账请勿点，否则被取消后将不能再用支付完成。',
      '当面付现金请点【现金支付】，送货/送到机位时再付款，商家显示【确认订单】。',
      '已绑定机号/房间号的电脑，订单会自动带上机位信息，方便配送。' ] },
    { h: '七、屏幕共享与音视频', items: [
      '私聊可双人音视频；群聊可由群主发起会议；可把自己的屏幕共享给对方一起看。' ] },
  ];

  function esc(s) {
    var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => map[c]);
  }
  function render(docs, title) {
    var body = document.getElementById('help-body');
    var t = document.getElementById('help-title');
    if (t) t.textContent = title;
    if (!body) return;
    body.innerHTML = docs.map((sec) =>
      '<div class="help-sec"><h4>' + esc(sec.h) + '</h4><ul>' +
      sec.items.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></div>'
    ).join('');
  }

  function injectStyle() {
    if (document.getElementById('help-fab-style')) return;
    var css =
      '.help-fab{position:fixed;right:20px;bottom:20px;z-index:99990;width:52px;height:52px;border-radius:50%;' +
      'background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;border:none;cursor:pointer;font-size:24px;' +
      'box-shadow:0 6px 20px rgba(37,99,235,.45);display:flex;align-items:center;justify-content:center}' +
      '.help-fab:hover{transform:scale(1.08)}' +
      '.help-mask{position:fixed;inset:0;z-index:99991;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:20px}' +
      '.help-mask.hidden{display:none}' +
      '.help-win{background:#fff;color:#1f2937;width:min(760px,96vw);max-height:88vh;border-radius:14px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.35)}' +
      '.help-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;background:#2563eb;color:#fff}' +
      '.help-head b{font-size:16px}.help-close{background:none;border:none;color:#fff;font-size:24px;cursor:pointer;line-height:1}' +
      '#help-body{padding:16px 22px;overflow:auto;font-size:14px;line-height:1.75;background:#fff}' +
      '#help-body .help-sec{margin-bottom:14px}#help-body h4{margin:0 0 6px;font-size:15px;color:#111827;border-left:4px solid #2563eb;padding-left:8px}' +
      '#help-body ul{margin:0 0 0 20px;padding:0}#help-body li{margin:3px 0;color:#374151}';
    var st = document.createElement('style');
    st.id = 'help-fab-style';
    st.textContent = css;
    document.head.appendChild(st);
  }

  document.addEventListener('DOMContentLoaded', () => {
    injectStyle();
    var fab = document.getElementById('help-fab');
    var mask = document.getElementById('help-mask');
    if (!fab || !mask) return;
    var isAdmin = /(^|\/)admin(\.html)?(\?|$)/.test(location.pathname);
    var docs = isAdmin ? ADMIN_DOCS : USER_DOCS;
    var title = isAdmin ? '管理员帮助' : '使用帮助';
    fab.textContent = '❔';
    fab.title = title;
    var open = () => { render(docs, title); mask.classList.remove('hidden'); };
    var close = () => mask.classList.add('hidden');
    fab.addEventListener('click', open);
    var btn = document.getElementById('help-close');
    if (btn) btn.addEventListener('click', close);
    mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  });
})();
