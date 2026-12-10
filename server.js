'use strict';
/**
 * 局域网聊天室 · 服务端
 * Node.js + Express + Socket.IO + Multer
 *
 * 功能：
 *   1) 账号注册 / 登录（局域网内同样需要先注册登录），个人资料
 *   2) 群聊（公共大厅 + 自建群）、私聊（一对一）
 *   3) 文件 / 图片 / 语音发送与下载
 *   4) 全量 Emoji 表情面板（数据见 public/data/emoji.json）
 *   5) 一起听 / 一起看：可分别针对私聊、群组（群主）、公共大厅（管理员）；
 *      管理员可为大厅设置播放形式（顺序 / 循环 / 随机）与播放器右上角水印
 *   6) 共享屏幕：把自己的屏幕共享给私聊对象、自己所在的群（群主）或公共大厅（管理员）
 *   7) 在线提示：用户上线后所有已登录页面自动刷新列表，并全站提示昵称 / IP
 *   8) 聊天水印：账号 / 昵称 / 时间 / IP
 *   9) 独立管理员后台 /admin：聊天室开关（门窗）、用户 / 群组管理、
 *      大厅媒体与播放形式、黑名单（IP / 账号）、全员消息等
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const MSG_DIR = path.join(DATA_DIR, 'messages');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const PORT = Number(process.env.PORT) || 8080;

[DATA_DIR, MSG_DIR, UPLOAD_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));

/* ============================== JSON 持久化 ============================== */
const F = {
  users: path.join(DATA_DIR, 'users.json'),
  groups: path.join(DATA_DIR, 'groups.json'),
  sessions: path.join(DATA_DIR, 'sessions.json'),
  settings: path.join(DATA_DIR, 'settings.json'),
  rooms: path.join(DATA_DIR, 'media_rooms.json'),
  reports: path.join(DATA_DIR, 'reports.json'),
  shop: path.join(DATA_DIR, 'shop.json'),
  forms: path.join(DATA_DIR, 'forms.json'),
  games: path.join(DATA_DIR, 'games.json'),
  devices: path.join(DATA_DIR, 'devices.json'),
};

function readJSON(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return def; }
}
const saveTimers = {};
function saveJSON(file, obj, immediate) {
  clearTimeout(saveTimers[file]);
  const run = () => {
    try { fs.writeFileSync(file, JSON.stringify(obj, null, 2)); }
    catch (e) { console.error('[保存失败]', file, e.message); }
  };
  if (immediate) run();
  else saveTimers[file] = setTimeout(run, 80);
}

let users = readJSON(F.users, []);
let groups = readJSON(F.groups, []);
let sessions = readJSON(F.sessions, {});
let mediaRooms = readJSON(F.rooms, {});
let reports = readJSON(F.reports, []);
/* 互动 · 采集统计 / 调查表 */
let forms = readJSON(F.forms, null) || { forms: [], responses: [] };
if (!Array.isArray(forms.forms)) forms.forms = [];
if (!Array.isArray(forms.responses)) forms.responses = [];
const saveForms = (immediate) => saveJSON(F.forms, forms, immediate);
/* 互动 · 娱乐小游戏 */
let games = readJSON(F.games, []);
if (!Array.isArray(games)) games = [];
const saveGames = (immediate) => saveJSON(F.games, games, immediate);

/* ============================== 商店 ============================== */
const SHOP_DEFAULT_CATS = ['饮料', '酒水', '零食', '水果', '肉类'];
let shop = readJSON(F.shop, null) || {};
if (!Array.isArray(shop.binds)) shop.binds = [];
if (!Array.isArray(shop.categories) || !shop.categories.length) shop.categories = SHOP_DEFAULT_CATS.slice();
if (!Array.isArray(shop.items)) shop.items = [];
if (!Array.isArray(shop.orders)) shop.orders = [];
const saveShop = (immediate) => saveJSON(F.shop, shop, immediate);

/* ============================== 设备档案 ==============================
   局域网里经过二级路由 / NAT 上网时，服务端在 TCP 层只能看到“最后一跳路由”的地址，
   同一台路由器下的所有设备会被显示成同一个 IP，无法区分。
   为此引入“设备唯一标识 deviceId”：每台浏览器首次访问即生成一个持久 ID（存本机 localStorage），
   以「设备」为单位记录来源 IP、本机 IP、机号 / 房间号，水印、上线提醒、商店配送都按设备显示，
   即便多台设备共用一个出口 IP 也能一一区分。 */
let devices = readJSON(F.devices, null) || {};
if (typeof devices !== 'object' || Array.isArray(devices)) devices = {};
const saveDevices = (immediate) => saveJSON(F.devices, devices, immediate);
const normDid = (v) => String(v == null ? '' : v).trim().replace(/[^0-9a-zA-Z_-]/g, '').slice(0, 40);
function deviceRec(did) {
  if (!did) return null;
  if (!devices[did]) {
    devices[did] = {
      id: did, name: '', machine: '', room: '', account: '', nick: '',
      tcpIp: '-', lanIp: '-', ua: '', firstSeen: Date.now(), lastSeen: Date.now(),
    };
  }
  return devices[did];
}
/* 设备名：管理员自定义优先，否则按 ID 自动生成“设备-XXXX” */
function deviceNameOf(did) {
  const d = did && devices[did];
  if (!d) return '';
  if (d.name) return d.name;
  const tail = String(did).replace(/[^0-9a-zA-Z]/g, '').slice(-4).toUpperCase();
  return '设备-' + (tail || '0000');
}
function touchDevice(did, patch) {
  const d = deviceRec(did);
  if (!d) return null;
  if (patch) Object.assign(d, patch);
  d.lastSeen = Date.now();
  return d;
}
function devicePub(did) {
  const d = did && devices[did];
  if (!d) return null;
  return {
    id: d.id, name: deviceNameOf(did), machine: d.machine || '', room: d.room || '',
    account: d.account || '', nick: d.nick || '', tcpIp: d.tcpIp || '-', lanIp: d.lanIp || '-',
    ua: d.ua || '', firstSeen: d.firstSeen || 0, lastSeen: d.lastSeen || 0,
    online: Date.now() - (d.lastSeen || 0) < 90 * 1000,
  };
}
const deviceListView = () => Object.keys(devices)
  .map((did) => devicePub(did)).filter(Boolean)
  .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
/* 待确认订单数（用于后台浏览器标题提醒） */
const shopPendingCount = () => shop.orders.filter((o) => (o.status || 'pending') === 'pending').length;
/* 广播商店数据变化（携带待确认订单数） */
const emitShopChanged = () => io.emit('shop:changed', { pending: shopPendingCount() });
const shopEnabled = () => !!settings.room.shopEnabled;
/* 在售物品（管理员看全部，用户看未删除的） */
const shopPubItems = () => shop.items.filter((it) => !it.deleted);
const normIpCmp = (ip) => String(ip || '').trim().replace(/^::ffff:/, '');
/* 按 IP 的手工绑定（仅用于没有设备标识的历史订单） */
const shopBindOfIp = (ip) => {
  const key = normIpCmp(ip);
  return shop.binds.find((b) => !b.deviceId && normIpCmp(b.ip) === key) || null;
};
/* 按设备的绑定：同一路由出口下区分不同设备的依据 */
const shopBindOfDevice = (did) => (did ? (shop.binds.find((b) => b.deviceId && b.deviceId === did) || null) : null);
/* 综合解析“设备 / 机号 / 房间号”：设备档案优先，其次绑定表，最后历史快照 */
function shopBindForView(me, ip, did) {
  const d = did ? devices[did] : null;
  const rec = shopBindOfDevice(did)
    || shopBindOfIp(ip)
    || (!d ? shopBindOfIp(me && me.lastIp) : null)
    || null;
  const machine = (d && d.machine) || (rec && rec.machine) || '';
  const room = (d && d.room) || (rec && rec.room) || '';
  const deviceName = deviceNameOf(did) || (rec && rec.name) || '';
  if (!(machine || room || deviceName)) return null;
  return { deviceId: did || '', deviceName, machine, room, ip: normIpCmp(ip) };
}
/* 订单对外视图：实时补全“设备 / 机号 / 房间号”，先下单后绑定也能显示 */
const shopOrderView = (o) => {
  const bind = shopBindForView(null, o.ip, o.deviceId) || o.bind || null;
  return Object.assign({}, o, { deviceName: deviceNameOf(o.deviceId) || (o.bind && o.bind.deviceName) || '', bind });
};
function shopPublicView(me, ip, did) {
  return {
    enabled: shopEnabled(),
    payAccount: settings.room.shopPayAccount || '',
    qrcodes: (settings.room.shopQrcodes || []).filter((q) => q && q.url),
    payOnlineBlocked: !!(me && me.flags && me.flags.payOnlineBlocked),
    categories: shop.categories.slice(),
    items: shopPubItems().map((it) => ({
      id: it.id, category: it.category, name: it.name, spec: it.spec,
      price: Number(it.price) || 0, stock: Math.max(0, Number(it.stock) || 0), note: it.note || '',
    })),
    bind: shopBindForView(me, ip, did),
    myOrders: shop.orders.filter((o) => o.userId === me.id).slice(-100).reverse().map(shopOrderView),
  };
}
function shopAdminView() {
  return {
    enabled: shopEnabled(),
    payAccount: settings.room.shopPayAccount || '',
    qrcodes: (settings.room.shopQrcodes || []).filter((q) => q && q.url),
    binds: shop.binds.slice(),
    devices: deviceListView(),
    categories: shop.categories.slice(),
    items: shop.items.slice(),
    orders: shop.orders.slice().reverse().map(shopOrderView),
  };
}

/* 违规举报类型（六类） */
const REPORT_TYPES = ['涉黄赌毒', '涉及政治', '人身攻击', '造谣传谣', '危害国家安全稳定', '其他违规'];

const DEFAULT_SETTINGS = {
  room: {
    registrationOpen: true,   // 开放注册
    hallChat: true,           // 允许在公共大厅发言
    privateChat: true,        // 允许私聊
    fileUpload: true,         // 允许发送文件 / 图片
    screenShare: true,        // 允许共享屏幕
    mediaRoom: true,          // 允许一起看 / 听
    closedNote: '',           // 关闭注册时给访客的提示
    shopEnabled: false,       // 商店功能（网吧 / 网咖 / 机房 / 酒店点餐购物）
    shopPayAccount: '',       // 收单账号（收款码 / 收款账号说明）
    shopQrcodes: [],          // 收款二维码 [{type:'wechat'|'alipay'|'unionpay', url}]
  },
  blacklist: { ips: [], accounts: [] },
  vod: { sources: [], type: 'auto' },    // 影视采集接口（可配置多个，苹果CMS 风格，支持 json / xml）
  bot: {                                  // 聊天机器人（多平台多模型）
    enabled: true,
    activeModel: 'agnes-2.5-flash',
    agnesBase: 'https://api.agnes-ai.cn/v1',
    agnesKey: '',
    sfBase: 'https://api.siliconflow.cn/v1',
    sfKey: '',
    system: '你是局域网聊天室里的 AI 助手“小助手”，回答简洁友好、条理清晰，默认使用中文。',
  },
  site: {                                 // 聊天室名称与图标
    name: '局域网聊天室',
    icon: '',
  },
  mediaWindow: {                          // 一起看 / 听 允许播放的时间段（按会话类型分别设置）
    hall: { enabled: false, from: '00:00', to: '23:59' },
    group: { enabled: false, from: '00:00', to: '23:59' },
    dm: { enabled: false, from: '00:00', to: '23:59' },
  },
  media: {                                // 一起看 / 听 播放：m3u8 解析接口（可多个，一个不行自动切下一个）
    proxy: true,                          // 服务端中转播放：解决跨域 / Referer 防盗链导致的无法播放
    parsers: [],                          // 解析接口 [{ id, name, url }]，url 支持 {url} 占位或直接前缀拼接
  },
};
let settings = readJSON(F.settings, null) || JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
settings.room = Object.assign({}, DEFAULT_SETTINGS.room, settings.room || {});
settings.blacklist = Object.assign({}, DEFAULT_SETTINGS.blacklist, settings.blacklist || {});
if (!Array.isArray(settings.blacklist.ips)) settings.blacklist.ips = [];
if (!Array.isArray(settings.blacklist.accounts)) settings.blacklist.accounts = [];
settings.vod = Object.assign({}, DEFAULT_SETTINGS.vod, settings.vod || {});
if (!Array.isArray(settings.vod.sources)) settings.vod.sources = [];
// 兼容旧版单条 apiUrl 配置，自动迁移为一条采集源
if (!settings.vod.sources.length && typeof settings.vod.apiUrl === 'string' && settings.vod.apiUrl.trim()) {
  settings.vod.sources.push({ id: 'src_1', name: '采集源 1', url: settings.vod.apiUrl.trim(), type: ['json', 'xml', 'auto'].includes(settings.vod.type) ? settings.vod.type : 'auto' });
}
delete settings.vod.apiUrl;
settings.bot = Object.assign({}, DEFAULT_SETTINGS.bot, settings.bot || {});
settings.site = Object.assign({}, DEFAULT_SETTINGS.site, settings.site || {});
settings.mediaWindow = Object.assign({}, DEFAULT_SETTINGS.mediaWindow, settings.mediaWindow || {});
settings.media = Object.assign({}, DEFAULT_SETTINGS.media, settings.media || {});
if (!Array.isArray(settings.media.parsers)) settings.media.parsers = [];
['hall', 'group', 'dm'].forEach((k) => {
  settings.mediaWindow[k] = Object.assign({}, DEFAULT_SETTINGS.mediaWindow[k], settings.mediaWindow[k] || {});
});

/* 影视采集源：过滤空地址、补默认名称与格式 */
function getVodSources() {
  const out = [];
  const seen = new Set();
  (settings.vod.sources || []).forEach((s, i) => {
    if (!s) return;
    const url = String(s.url || '').trim();
    if (!url) return;
    let id = String(s.id || '').trim() || ('src_' + (i + 1));
    if (seen.has(id)) id = id + '_' + (i + 1);
    seen.add(id);
    out.push({
      id,
      name: String(s.name || '').trim() || ('采集源 ' + (out.length + 1)),
      url: url.slice(0, 300),
      type: ['json', 'xml', 'auto'].includes(String(s.type)) ? String(s.type) : 'auto',
    });
  });
  return out;
}
/* ---------- 一起看 / 听：m3u8 解析接口 + 媒体中转 ---------- */
const MEDIA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

/* 解析接口清单：过滤空地址、补齐默认名称 */
function getMediaParsers() {
  const out = [];
  const seen = new Set();
  ((settings.media && settings.media.parsers) || []).forEach((s, i) => {
    if (!s) return;
    const url = String(s.url || '').trim();
    if (!url) return;
    let id = String(s.id || '').trim() || ('prs_' + (i + 1));
    if (seen.has(id)) id = id + '_' + (i + 1);
    seen.add(id);
    out.push({ id, name: String(s.name || '').trim() || ('解析接口 ' + (out.length + 1)), url: url.slice(0, 300) });
  });
  return out;
}
const mediaProxyOn = () => !(settings.media && settings.media.proxy === false);
const b64u = (s) => Buffer.from(String(s), 'utf8').toString('base64url');
const unb64u = (s) => { try { return Buffer.from(String(s || ''), 'base64url').toString('utf8'); } catch (e) { return ''; } };
function absUrl(base, rel) {
  try { return new URL(String(rel), String(base)).href; } catch (e) { return ''; }
}
/* 中转链接：带 token，便于 HLS 分片请求与原生 video 标签直接通过鉴权 */
function proxyLink(targetUrl, token) {
  let link = '/api/media/proxy?u=' + b64u(targetUrl);
  if (token) link += '&token=' + encodeURIComponent(token);
  return link;
}
/* 按解析接口配置拼出请求地址：支持 {url} 占位，或以 = / & 结尾的直接前缀拼接 */
function buildParserUrl(tpl, target) {
  const t = String(tpl || '').trim();
  if (/\{url\}/i.test(t)) return t.replace(/\{url\}/ig, encodeURIComponent(target));
  if (/[=&]$/.test(t)) return t + encodeURIComponent(target);
  return t + (t.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(target);
}
function normalizeText(s) { return String(s || '').replace(/\\\//g, '/').replace(/&amp;/gi, '&'); }
/* 从任意文本（HTML / 脚本 / 纯文本）中提取媒体直链 */
function extractMediaUrls(text) {
  const out = [];
  const src = normalizeText(text);
  const re = /https?:\/\/[^"'<>\s\\]+/g;
  let m;
  while ((m = re.exec(src))) {
    const u = cleanUrlText(m[0]);
    if (!isMediaUrl(u)) continue;
    if (!out.includes(u)) out.push(u);
    if (out.length >= 8) break;
  }
  // 同一段文本里既有页面地址又有 m3u8 时，优先用 m3u8
  out.sort((a, b) => (/m3u8/i.test(b) ? 1 : 0) - (/m3u8/i.test(a) ? 1 : 0));
  return out;
}
function deepFindMedia(o, depth) {
  depth = depth || 0;
  if (depth > 6 || o == null) return '';
  if (typeof o === 'string') {
    // 只认真正的媒体地址：接口把「页面地址</dd><dd flag="subm3u8">正片$xxx.m3u8</dd>」整段丢回来时，
    // 也在这里抽回里面的 m3u8，而不是把整段脏文本当播放地址
    return cleanPlayUrl(o) || '';
  }
  if (Array.isArray(o)) {
    for (const v of o) { const r = deepFindMedia(v, depth + 1); if (r) return r; }
    return '';
  }
  if (typeof o === 'object') {
    for (const k of ['url', 'data', 'playUrl', 'play_url', 'src', 'link', 'm3u8', 'video', 'content', 'path']) {
      if (k in o) { const r = deepFindMedia(o[k], depth + 1); if (r) return r; }
    }
    for (const k of Object.keys(o)) { const r = deepFindMedia(o[k], depth + 1); if (r) return r; }
  }
  return '';
}
/* 结果校验：必须是 http(s)，且不得指回本站媒体接口（避免自我递归） */
function sanitizeTarget(u) {
  const s = String(u || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  if (/[\s"'<>]/.test(s)) return '';   // 夹带 HTML / 空白的脏地址一律判无效
  try {
    const p = new URL(s);
    if (p.pathname.indexOf('/api/media/') === 0) return '';
  } catch (e) { return ''; }
  return s;
}
async function fetchUpstream(target, opts) {
  const headers = { 'User-Agent': MEDIA_UA, 'Accept': '*/*', 'Accept-Language': 'zh-CN,zh;q=0.9' };
  try { headers.Referer = new URL(target).origin + '/'; } catch (e) { /* ignore */ }
  if (opts && opts.range) headers.Range = String(opts.range);
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, (opts && opts.timeout) || 15000);
  try {
    return await fetch(target, { headers, redirect: (opts && opts.manual) ? 'manual' : 'follow', signal: ctrl.signal });
  } finally { clearTimeout(timer); }
}
/* 依次尝试解析接口：支持 302 跳转、JSON 结果、HTML 内嵌链接、以及接口本身即 m3u8 网关 */
async function expandParser(tpl, target) {
  let purl = '';
  try { purl = buildParserUrl(tpl, target); } catch (e) { return ''; }
  let r;
  try { r = await fetchUpstream(purl, { manual: true, timeout: 6000 }); } catch (e) { return ''; }
  if (!r) return '';
  if (r.status >= 300 && r.status < 400) {
    const loc = r.headers.get('location');
    const abs = loc ? absUrl(purl, loc) : '';
    return abs ? sanitizeTarget(abs) : '';
  }
  let text = '';
  try { text = await r.text(); } catch (e) { text = ''; }
  const ct = String(r.headers.get('content-type') || '').toLowerCase();
  const s = String(text || '').trim();
  if (/^#EXTM3U/i.test(s)) return sanitizeTarget(purl) || purl;
  if (/mpegurl/i.test(ct) && s && s.charAt(0) !== '{' && s.charAt(0) !== '[') return sanitizeTarget(purl) || purl;
  if (s.charAt(0) === '{' || s.charAt(0) === '[') {
    try { const u = deepFindMedia(JSON.parse(s)); if (u) return sanitizeTarget(u); } catch (e) { /* ignore */ }
  }
  const found = extractMediaUrls(s);
  if (found.length) return sanitizeTarget(found[0]);
  const dirty = pickMediaUrl(s);   // 接口原样吐回「集名$直链」这类脏文本时也能救回来
  if (dirty) return sanitizeTarget(dirty);
  return '';
}
/* 把 m3u8 内部的相对 / 绝对地址统统改写成中转链接，绕开跨域与防盗链 */
function rewriteM3u8(text, baseUrl, token) {
  const lines = String(text).split(/\r?\n/);
  return lines.map((ln) => {
    const s = ln.trim();
    if (!s) return ln;
    if (s.charAt(0) === '#') {
      return ln.replace(/URI="([^"]*)"/g, (m, u) => {
        const abs = absUrl(baseUrl, u);
        return abs ? 'URI="' + proxyLink(abs, token) + '"' : m;
      });
    }
    const abs = absUrl(baseUrl, s);
    return abs ? proxyLink(abs, token) : ln;
  }).join('\n');
}
async function sendProxied(req, res, target) {
  let r;
  try { r = await fetchUpstream(target, { range: req.headers.range, timeout: 15000 }); }
  catch (e) { return res.status(502).type('text/plain').send('上游资源请求失败'); }
  const ct = String(r.headers.get('content-type') || '').toLowerCase();
  const isM3u8 = /mpegurl/i.test(ct) || /\.m3u8(\?|#|$)/i.test(target);
  if (isM3u8) {
    let text = '';
    try { text = await r.text(); } catch (e) { text = ''; }
    if (!/^#EXTM3U/i.test(String(text || '').trim())) {
      res.set('Content-Type', ct || 'application/octet-stream');
      return res.status(r.status || 200).send(text);
    }
    res.set('Content-Type', 'application/vnd.apple.mpegurl');
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cache-Control', 'no-store');
    return res.status(200).send(rewriteM3u8(text, target, req.token));
  }
  res.status(r.status || 200);
  ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified'].forEach((h) => {
    const v = r.headers.get(h); if (v) res.set(h, v);
  });
  res.set('Access-Control-Allow-Origin', '*');
  try {
    const stream = require('stream');
    if (r.body && typeof stream.Readable.fromWeb === 'function') { stream.Readable.fromWeb(r.body).pipe(res); }
    else if (r.body) { const buf = Buffer.from(await r.arrayBuffer()); res.send(buf); }
    else res.end();
  } catch (e) { try { res.end(); } catch (e2) { /* ignore */ } }
}

/* 聊天室名称与图标 */
function siteMeta() {
  const s = settings.site || {};
  const name = String(s.name || '').trim().slice(0, 40) || '局域网聊天室';
  return { name, icon: String(s.icon || '').trim().slice(0, 300) };
}

const saveUsers = (immediate) => saveJSON(F.users, users, immediate);
const saveGroups = (immediate) => saveJSON(F.groups, groups, immediate);
const saveSessions = (immediate) => saveJSON(F.sessions, sessions, immediate);
const saveSettings = (immediate) => saveJSON(F.settings, settings, immediate);
const saveRooms = (immediate) => saveJSON(F.rooms, mediaRooms, immediate);

/* ============================== 工具函数 ============================== */
const HALL_ID = 'hall';

/* ---------- 等级体系：活跃天数 → 等级 ----------
   升级所需天数参照等级规则：达到等级 N 需累计 N × (N + 4) 天
   （N=1→5 天、2→12、3→21、4→32、5→45 ……），
   满 4 级 = 1 个月亮 🌙，4 月亮 = 1 地球 🌏，4 地球 = 1 太阳 ☀️，4 太阳 = 1 皇冠 👑。
   活跃天数累计规则：每天在线满 2 小时记 1 天；在聊天中看完 1 部视频（播放到结尾）记 0.2 天。 */
const pad2s = (n) => String(n).padStart(2, '0');
const dayStr = (t) => {
  const d = t ? new Date(t) : new Date();
  return d.getFullYear() + '-' + pad2s(d.getMonth() + 1) + '-' + pad2s(d.getDate());
};
function ensureStats(u) {
  if (!u.stats || typeof u.stats !== 'object') u.stats = {};
  const s = u.stats;
  if (typeof s.days !== 'number') s.days = 0;
  if (typeof s.todaySec !== 'number') s.todaySec = 0;
  if (typeof s.todayDays !== 'number') s.todayDays = 0;
  if (typeof s.todayVideos !== 'number') s.todayVideos = 0;
  if (s.day !== dayStr()) { s.day = dayStr(); s.todaySec = 0; s.todayDays = 0; s.todayVideos = 0; }
  return s;
}
const levelNeed = (lv) => lv * (lv + 4);          // 达到 lv 级需累计天数
function levelOf(u) {
  const st = ensureStats(u);
  const d = Math.max(0, Number(st.days) || 0);
  const level = Math.max(0, Math.floor((-4 + Math.sqrt(16 + 4 * d)) / 2));
  const toNext = Math.max(0, Math.round((levelNeed(level + 1) - d) * 10) / 10);
  return { level, days: Math.round(d * 10) / 10, toNext, curNeed: levelNeed(level), nextNeed: levelNeed(level + 1) };
}
function levelIcons(level) {
  let n = Math.max(0, Math.floor(Number(level) || 0));
  const crown = Math.floor(n / 256); n %= 256;
  const sun = Math.floor(n / 64); n %= 64;
  const earth = Math.floor(n / 16); n %= 16;
  const moon = Math.floor(n / 4); n %= 4;
  return '👑'.repeat(crown) + '☀️'.repeat(sun) + '🌏'.repeat(earth) + '🌙'.repeat(moon) + '⭐'.repeat(n);
}
const lvOf = (u) => (u && u.role === 'bot' ? { level: 0, days: 0, toNext: 0 } : levelOf(u));
const ADMIN_ACCOUNT = 'admin';
const ADMIN_DEFAULT_PWD = 'admin123';
const rid = (p, n) => p + crypto.randomBytes(n || 6).toString('hex');
const pub = (u) => (u ? {
  id: u.id, account: u.account, nick: u.nick,
  role: u.role || 'user', banned: !!u.banned, avatar: u.avatar || '',
  gender: ((u.profile || {}).gender) || '', bot: u.role === 'bot',
  level: lvOf(u).level, days: lvOf(u).days,
  icons: (u.role === 'bot') ? '' : levelIcons(lvOf(u).level),
} : null);
const pubSelf = (u) => (u ? Object.assign(pub(u), {
  profile: u.profile || {}, lastIp: u.lastIp || '-', createdAt: u.createdAt,
  perms: normPerms(u.perms),
}) : null);
const isAdmin = (u) => !!(u && u.role === 'admin');
const userById = (id) => users.find((u) => u.id === id);

/* ---------- 用户细粒度权限（默认全部允许，管理员可单独关闭） ---------- */
const PERM_KEYS = ['sendFile', 'shareFolder'];   // 发送文件 / 图片、共享文件夹
const normPerms = (p) => {
  const o = {};
  PERM_KEYS.forEach((k) => { o[k] = !(p && p[k] === false); });
  return o;
};
/* 返回 true = 允许 */
const hasPerm = (u, k) => !(u && u.perms && u.perms[k] === false);

/* ---------- 群组级权限（群主可自行开关；管理员不受限） ---------- */
const GROUP_PERM_KEYS = ['sendFile', 'shareFolder', 'media'];   // 发送文件 / 图片、共享文件夹、一起看 / 听
const GROUP_PERM_LABELS = { sendFile: '发送文件 / 图片', shareFolder: '共享文件夹', media: '一起看 / 听' };
const normGroupPerms = (p) => {
  const o = {};
  GROUP_PERM_KEYS.forEach((k) => { o[k] = !(p && p[k] === false); });
  return o;
};
/* 群是否允许「一起看 / 听」（群主或管理员始终允许） */
function groupMediaAllowed(uid, convId) {
  if (!String(convId).startsWith('g:')) return true;
  const g = groups.find((x) => 'g:' + x.id === String(convId));
  if (!g) return true;
  const u = userById(uid);
  if (isAdmin(u) || g.ownerId === uid) return true;
  return !!normGroupPerms(g.perms).media;
}

function normIp(ip) {
  if (!ip) return '-';
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  if (ip === '::1') return '127.0.0.1';
  return ip;
}
function clientIp(req) {
  // 局域网直连部署：TCP 对端地址才是真实客户端 IP。
  // 不再读取 X-Forwarded-For —— 该头可被浏览器插件 / 代理软件 / 反向代理随意伪造，
  // 曾导致所有人的 IP 被显示成网关地址（如 192.168.123.1）。
  // 确需在 Nginx 等反向代理后部署时，请在启动前设置环境变量 TRUST_PROXY=1。
  if (process.env.TRUST_PROXY === '1') {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) return normIp(String(fwd).split(',')[0].trim());
  }
  return normIp(req.socket.remoteAddress);
}
const isPrivateIpv4 = (ip) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return false;
  const a = +m[1], b = +m[2], c = +m[3], d = +m[4];
  if ([a, b, c, d].some((x) => x > 255)) return false;
  let priv = false;
  if (a === 10) priv = true;                        // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) priv = true; // 172.16.0.0/12
  if (a === 192 && b === 168) priv = true;           // 192.168.0.0/16
  if (!priv) return false;
  // 排除网络地址(.0)、常见网关(.1) 与广播地址(.255)：客户端机器 IP 主机位通常 >=2
  if (d === 0 || d === 1 || d === 255) return false;
  return true;
};
/* socket 的展示 IP：客户端通过 WebRTC 探测到的真实局域网 IP 优先，其次 TCP 对端地址 */
const socketIp = (s) => normIp((s.data && s.data.lanIp) || s.handshake.address);

/* 聊天机器人可用模型（按用户指定清单） */
const BOT_MODELS = [
  { id: 'agnes-2.5-flash', provider: 'agnes', label: 'Agnes 2.5 Flash' },
  { id: 'deepseek-ai/DeepSeek-R1-0528-Qwen3-8B', provider: 'siliconflow', label: 'DeepSeek-R1-0528-Qwen3-8B' },
  { id: 'tencent/Hunyuan-MT-7B', provider: 'siliconflow', label: 'Hunyuan-MT-7B' },
  { id: 'THUDM/GLM-Z1-9B-0414', provider: 'siliconflow', label: 'GLM-Z1-9B-0414' },
  { id: 'Qwen/Qwen2.5-7B-Instruct', provider: 'siliconflow', label: 'Qwen2.5-7B-Instruct' },
  { id: 'XingChenAGI/Xing4.0-29B', provider: 'siliconflow', label: 'Xing4.0-29B' },
];
const modelById = (id) => BOT_MODELS.find((m) => m.id === id);

/** 根据链接判断媒体类型 */
function detectKind(url) {
  const u = String(url).split('#')[0].split('?')[0].toLowerCase();
  if (u.endsWith('.m3u8')) return 'hls';
  if (/\.(mp3|m4a|aac|wav|flac|opus)$/.test(u)) return 'audio';
  if (/\.(mp4|webm|mov|m4v|mkv|ogv)$/.test(u)) return 'video';
  return 'video';
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

const isIpBlocked = (ip) => settings.blacklist.ips.map((x) => String(x).trim()).includes(String(ip).trim());
const isAccountBlocked = (account) => settings.blacklist.accounts
  .map((x) => String(x).trim().toLowerCase()).includes(String(account || '').trim().toLowerCase());

/* ============================== 数据初始化 ============================== */
const hall = () => groups.find((g) => g.id === HALL_ID);

function newPlayback() { return { state: 'paused', time: 0, updatedAt: Date.now() }; }

function ensureHall() {
  let g = hall();
  if (!g) {
    g = {
      id: HALL_ID, name: '公共大厅', ownerId: null, members: [], createdAt: Date.now(),
      playlist: [], current: null, playback: newPlayback(),
      mode: 'sequence', watermark: { enabled: false, text: '' }, muted: [],
      perms: normGroupPerms(null),
    };
    groups.push(g);
    saveGroups();
  }
  if (!g.playlist) g.playlist = [];
  if (!g.playback) g.playback = newPlayback();
  if (!g.mode) g.mode = 'sequence';
  if (!g.watermark) g.watermark = { enabled: false, text: '' };
  if (!Array.isArray(g.muted)) g.muted = [];
  if (!g.perms) g.perms = normGroupPerms(g.perms);
  return g;
}
ensureHall();

/* 内置管理员：首次启动自动创建，账号 admin / 密码 admin123（可在后台重置） */
let adminInfo = { created: false };
function ensureAdmin() {
  let a = users.find((u) => u.role === 'admin');
  if (a) { adminInfo = { created: false, user: a }; return a; }
  a = users.find((u) => u.account.toLowerCase() === ADMIN_ACCOUNT);
  if (a) {
    a.role = 'admin'; a.banned = false;
    saveUsers(true);
    adminInfo = { created: false, user: a, promoted: true };
    return a;
  }
  a = {
    id: rid('u_', 4), account: ADMIN_ACCOUNT, nick: '系统管理员',
    passHash: bcrypt.hashSync(ADMIN_DEFAULT_PWD, 10),
    role: 'admin', banned: false, builtin: true, createdAt: Date.now(),
    profile: {}, avatar: '',
  };
  users.push(a);
  saveUsers(true);
  adminInfo = { created: true, user: a };
  return a;
}
const adminUser = ensureAdmin();
{
  const g = ensureHall();
  if (!g.members.includes(adminUser.id)) g.members.push(adminUser.id);
  saveGroups();
}

/* 内置 AI 小助手：可在私聊中与它对话，模型与密钥由管理员在后台配置 */
const BOT_ACCOUNT = 'assistant';
function ensureBot() {
  let b = users.find((u) => u.role === 'bot');
  if (!b) {
    b = {
      id: 'u_bot', account: BOT_ACCOUNT, nick: 'AI 小助手', role: 'bot',
      passHash: '', banned: false, builtin: true, createdAt: Date.now(), profile: {}, avatar: '',
    };
    users.push(b);
    saveUsers(true);
  }
  const g = ensureHall();
  if (!g.members.includes(b.id)) { g.members.push(b.id); saveGroups(); }
  return b;
}
const botUser = ensureBot();
const isBot = (id) => id === botUser.id;
if (process.argv.includes('--reset-admin')) {
  adminUser.passHash = bcrypt.hashSync(ADMIN_DEFAULT_PWD, 10);
  adminUser.role = 'admin';
  adminUser.banned = false;
  saveUsers(true);
  console.log('[管理员] 账号 ' + ADMIN_ACCOUNT + ' 的密码已重置为 ' + ADMIN_DEFAULT_PWD);
}

function pubGroup(g) {
  return {
    id: g.id, name: g.name, ownerId: g.ownerId, members: g.members.slice(),
    createdAt: g.createdAt, playlist: g.playlist, current: g.current,
    playback: g.playback, mode: g.mode || 'sequence',
    watermark: g.watermark || { enabled: false, text: '' },
    muted: (g.muted || []).slice(),
    perms: normGroupPerms(g.perms),
    hall: g.id === HALL_ID,
  };
}
const isMember = (gid, uid) => {
  const g = groups.find((x) => x.id === gid);
  return !!g && g.members.includes(uid);
};
const dmId = (a, b) => 'p:' + [a, b].sort().join(':');
/** 已存在私聊记录的对方用户 id 列表（用于刷新/重登后恢复私聊会话列表） */
function dmPeerUids(uid) {
  const out = [];
  users.forEach((u) => {
    if (u.id === uid) return;
    try { if (fs.existsSync(msgFile(dmId(uid, u.id)))) out.push(u.id); } catch (e) {}
  });
  return out;
}

/* ---------- 媒体房间（群用群对象，私聊用 rooms 表） ---------- */
function roomOf(convId) {
  convId = String(convId || '');
  if (convId.startsWith('g:')) {
    const g = groups.find((x) => x.id === convId.slice(2));
    if (!g) return null;
    if (!g.playlist) g.playlist = [];
    if (!g.playback) g.playback = newPlayback();
    if (!g.mode) g.mode = 'sequence';
    if (!g.watermark) g.watermark = { enabled: false, text: '' };
    if (!g.perms) g.perms = normGroupPerms(g.perms);
    return g;
  }
  if (!convId.startsWith('p:')) return null;
  let r = mediaRooms[convId];
  if (!r) {
    r = mediaRooms[convId] = {
      playlist: [], current: null, playback: newPlayback(),
      mode: 'sequence', watermark: { enabled: false, text: '' },
    };
    saveRooms();
  }
  return r;
}
function roomSave(convId) {
  if (String(convId).startsWith('g:')) saveGroups();
  else saveRooms();
}
/* 后台「播放形式与播放水印」中的水印作为全局模板：大厅存储该模板，群聊 / 私聊沿用其文字与图片 */
function hallWatermarkTemplate() {
  const h = hall();
  const w = (h && h.watermark) || {};
  return { text: String(w.text || ''), image: String(w.image || '') };
}
function mediaStatePayload(convId) {
  const r = roomOf(convId);
  if (!r) return { convId, current: null, playback: newPlayback(), playlist: [], mode: 'sequence', watermark: { enabled: false, text: '' } };
  const isHall = String(convId) === 'g:' + HALL_ID;
  let wm = r.watermark || { enabled: false, text: '' };
  if (!isHall) {
    const t = hallWatermarkTemplate();
    wm = { enabled: !!wm.enabled, text: t.text, image: t.image };
  }
  return {
    convId, current: r.current, playback: r.playback, playlist: r.playlist,
    mode: r.mode || 'sequence', watermark: wm,
  };
}

/* 消息存储（内存缓存 + 延迟落盘） */
const msgCache = new Map();
const msgFile = (convId) => path.join(MSG_DIR, Buffer.from(convId).toString('base64url') + '.json');
function getMsgs(convId) {
  if (!msgCache.has(convId)) msgCache.set(convId, readJSON(msgFile(convId), []));
  return msgCache.get(convId);
}
function pushMsg(convId, msg) {
  const arr = getMsgs(convId);
  arr.push(msg);
  if (arr.length > 1000) arr.splice(0, arr.length - 1000);
  saveJSON(msgFile(convId), arr);
  return msg;
}

/* ---------- 聊天记录保留 30 天；超期记录与未被引用的文件自动清理 ---------- */
const MSG_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const safeExists = (p) => { try { return fs.existsSync(p); } catch (e) { return false; } };

function pruneOldMessages() {
  const cutoff = Date.now() - MSG_TTL_MS;
  let removed = 0;
  try {
    for (const f of fs.readdirSync(MSG_DIR)) {
      if (!f.endsWith('.json')) continue;
      const file = path.join(MSG_DIR, f);
      const arr = readJSON(file, []);
      const kept = arr.filter((m) => (m.ts || 0) >= cutoff);
      if (kept.length !== arr.length) {
        removed += arr.length - kept.length;
        saveJSON(file, kept, true);
        for (const [cid, list] of msgCache) {
          if (msgFile(cid) === file) { msgCache.set(cid, kept); break; }
        }
      }
    }
  } catch (e) { /* ignore */ }
  return removed;
}
function pruneOldUploads() {
  const cutoff = Date.now() - MSG_TTL_MS;
  const refs = new Set();
  try {
    for (const f of fs.readdirSync(MSG_DIR)) {
      if (!f.endsWith('.json')) continue;
      readJSON(path.join(MSG_DIR, f), []).forEach((m) => {
        if (m.file && m.file.url) refs.add(path.basename(m.file.url));
      });
    }
  } catch (e) { /* ignore */ }
  try {
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      const p = path.join(UPLOAD_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff && !refs.has(f)) fs.unlinkSync(p); }
      catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}

/* ---------- 阅后即焚（私聊图片）计时器 ---------- */
const burnTimers = new Map();   // msgId -> timeout

/* ---------- 撤回文件 ---------- */
function removeUpload(url) {
  if (!url) return;
  try { fs.unlinkSync(path.join(UPLOAD_DIR, path.basename(url))); } catch (e) { /* ignore */ }
}

/** 出参装饰：为文件 / 图片消息补充“文件是否仍在本机”标记 */
const isLegacyPresenceMsg = (m) => {
  if (!m) return false;
  const t = String(m.text || '');
  const bySystem = m.fromId === 'system' || (m.from && m.from.id === 'system');
  return bySystem && (/(已上线|已下线|上线了|下线了|进入聊天室|离开聊天室)(\s*[·:：]?\s*IP\s*[\d.]+)?/.test(t));
};
function decorateMsg(m) {
  if (!m) return m;
  if (m.folder && Array.isArray(m.folder.entries)) {
    const entries = m.folder.entries.map((e) => Object.assign({}, e, {
      alive: safeExists(path.join(UPLOAD_DIR, path.basename(e.url || ''))),
    }));
    return Object.assign({}, m, { folder: Object.assign({}, m.folder, { entries }) });
  }
  if (!m.file || !m.file.url) return m;
  const alive = safeExists(path.join(UPLOAD_DIR, path.basename(m.file.url)));
  return Object.assign({}, m, { file: Object.assign({}, m.file, { alive }) });
}

/** 引用 / 转发的展示快照：只保留必要字段，防止伪造他人身份 */
function snapContent(src) {
  if (!src || typeof src !== 'object') return undefined;
  const type = ['text', 'file', 'image', 'audio', 'video', 'folder'].includes(src.type) ? src.type : 'text';
  const sf = src.file && src.file.url ? {
    url: String(src.file.url).slice(0, 400), name: String(src.file.name || '').slice(0, 200),
    size: Number(src.file.size) || 0, mime: String(src.file.mime || '').slice(0, 120),
  } : undefined;
  return {
    id: String(src.id || '').slice(0, 40),
    fromId: String(src.fromId || (src.from && src.from.id) || '').slice(0, 40),
    fromNick: String(src.fromNick || (src.from && src.from.nick) || '').slice(0, 40),
    type, text: String(src.text || '').slice(0, 600), file: sf,
  };
}



/* ============================== 互动 · 采集统计 / 调查表 ============================== */
const FORM_KINDS = { collection: '采集统计', survey: '调查表' };
const FORM_FIELD_TYPES = { text: '文本', number: '数字', select: '单选', multi: '多选' };
const formById = (id) => forms.forms.find((f) => f.id === id);
const formResponses = (id) => forms.responses.filter((r) => r.formId === id);
const canManageForm = (uid, f) => !!f && (f.ownerId === uid || isAdmin(userById(uid)));
function formPublic(f) {
  return {
    id: f.id, convId: f.convId, kind: f.kind, title: f.title, desc: f.desc || '',
    anonymous: !!f.anonymous, fields: f.fields || [], ownerId: f.ownerId, ownerNick: f.ownerNick,
    createdAt: f.createdAt, closed: !!f.closed, responseCount: formResponses(f.id).length,
  };
}
/* 仅发起人（或管理员）可见的汇总数据 */
function formResultsView(f) {
  const rs = formResponses(f.id);
  const fields = f.fields || [];
  const summary = fields.map((fd) => {
    if (fd.type === 'select' || fd.type === 'multi') {
      const counts = {};
      (fd.options || []).forEach((op) => { counts[op] = 0; });
      rs.forEach((r) => {
        const v = (r.values || {})[fd.id];
        if (v == null || v === '') return;
        if (Array.isArray(v)) v.forEach((x) => { counts[x] = (counts[x] || 0) + 1; });
        else counts[v] = (counts[v] || 0) + 1;
      });
      return { id: fd.id, label: fd.label, type: fd.type, counts };
    }
    const samples = rs.map((r) => (r.values || {})[fd.id]).filter((x) => x != null && x !== '').slice(0, 200);
    return { id: fd.id, label: fd.label, type: fd.type, samples };
  });
  return {
    form: formPublic(f),
    rows: rs.map((r) => ({ userId: r.userId, account: r.account, nick: r.nick, anonymous: !!r.anonymous, values: r.values || {}, ts: r.ts })),
    summary,
  };
}

/* ============================== 互动 · 娱乐小游戏 ============================== */
const IDIOMS = ('一心一意,意气风发,发扬光大,大展宏图,图穷匕见,见义勇为,为所欲为,为民除害,害群之马,马到成功,'
  + '功成名就,就地取材,用武之地,地大物博,博采众长,长驱直入,入木三分,分道扬镳,'
  + '人山人海,海阔天空,空前绝后,后来居上,上下一心,心花怒放,放虎归山,山清水秀,秀外慧中,中流砥柱,'
  + '天长地久,久别重逢,逢凶化吉,吉祥如意,意味深长,长年累月,月明星稀,稀奇古怪,'
  + '风和日丽,天马行空,空穴来风,风调雨顺,顺理成章,'
  + '水到渠成,成千上万,万众一心,心旷神怡,怡然自得,得心应手,手到擒来,来日方长,'
  + '三心二意,四面八方,五光十色,六神无主,七上八下,八面威风,九牛一毛,十全十美,'
  + '百发百中,千军万马,万紫千红,红颜薄命,'
  + '生龙活虎,虎头蛇尾,光明磊落,落花流水,水落石出,出神入化,化险为夷,'
  + '大公无私,念念不忘,忘恩负义,义不容辞,辞旧迎新,新陈代谢,谢天谢地,'
  + '天衣无缝,井井有条,条分缕析,自食其力,力挽狂澜,'
  + '一鸣惊人,人定胜天,天下太平,平易近人,人杰地灵,灵机一动,动人心弦,'
  + '前程似锦,锦上添花,花好月圆,圆满成功,石破天惊,惊弓之鸟,鸟语花香,香车宝马,'
  + '草木皆兵,兵强马壮,壮志凌云,云开见日,眼疾手快,快马加鞭,鞭长莫及,及时行乐,'
  + '妙不可言,言简意赅,相得益彰,兴致勃勃,勃然大怒,怒气冲天,何乐不为,为富不仁,仁至义尽,尽善尽美,'
  + '安然无恙,安居乐业,业精于勤,勤能补拙,拙嘴笨舌,舌灿莲花,'
  + '光宗耀祖,祖祖辈辈,背水一战,战无不胜,胜券在握,握手言欢,欢天喜地,地久天长,'
  + '精益求精,精打细算,算无遗策,策马奔腾,腾云驾雾,雾里看花,'
  + '名副其实,实事求是,是非分明,明知故问,问心无愧,愧不敢当,当机立断,断章取义,'
  + '爱不释手,手忙脚乱,乱七八糟,糟糠之妻,妻离子散,'
  + '义正词严,严阵以待,待人接物,物美价廉,廉洁奉公,公事公办,'
  + '四海为家,家常便饭,饭来张口,口若悬河,河清海晏,'
  + '雨过天晴,晴空万里,里应外合,合情合理,理直气壮,'
  + '真心实意,意气用事,事半功倍,倍道兼行,行云流水,'
  + '一举两得,得寸进尺,尺短寸长,长此以往,往事如烟,'
  + '一帆风顺,顺水推舟,舟车劳顿,顿开茅塞,塞翁失马,'
  + '三言两语,语重心长,长话短说,说一不二,二话不说,说三道四,'
  + '无独有偶,偶一为之,之乎者也,'
  + '自相矛盾,盾矛相向,'
  + '风起云涌,涌泉相报,报仇雪恨,恨之入骨,骨肉相连,连绵不断,'
  + '百折不挠,挠痒挠腮,'
  + '胸有成竹,竹报平安,安居乐业,'
  + '马不停蹄,蹄疾步稳,'
  + '龙飞凤舞,舞文弄墨,墨守成规,规行矩步,步步高升,升堂入室,'
  + '虎背熊腰,腰缠万贯,贯古通今,今非昔比,比翼双飞,飞黄腾达,达官显贵').split(',').filter(Boolean);

const RPS_NAME = { rock: '✊ 石头', scissors: '✌️ 剪刀', paper: '✋ 布' };
const RPS_BEAT = { rock: 'scissors', scissors: 'paper', paper: 'rock' };
const RPS_LOSE = { rock: 'paper', scissors: 'rock', paper: 'scissors' };
function rpsJudge(a, b) { if (a === b) return 'draw'; return RPS_BEAT[a] === b ? 'win' : 'lose'; }
const GAME_KINDS = { rps: '石头剪子布', dice: '摇骰子猜大小', idiom: '成语接龙' };

function idiomCanFollow(prev, next) {
  if (!prev || !next) return false;
  return String(next).charAt(0) === String(prev).charAt(String(prev).length - 1);
}
/* 广播视图：未揭晓时所有人只见“谁已出手”，揭晓后全员可见 */
function gamePublicBroadcast(g) {
  return gamePublic('__broadcast__')(g);
}
function gamePublic(viewerId) {
  return function (g) {
    const base = {
      id: g.id, convId: g.convId, kind: g.kind, title: g.title || GAME_KINDS[g.kind],
      ownerId: g.ownerId, ownerNick: g.ownerNick, createdAt: g.createdAt, state: g.state || 'open',
      mode: g.mode || 'all', inviteId: g.inviteId || '', inviteNick: g.inviteNick || '',
      round: g.round || 1, phase: g.phase || 'play', scores: g.scores || {},
    };
    const inGame = (g.mode !== 'duo') || (viewerId === g.ownerId || viewerId === g.inviteId);
    if (g.kind === 'rps') {
      const revealed = g.phase === 'reveal';
      const mv = g.moves || {};
      base.players = Object.keys(mv).map((uid) => ({
        uid, nick: (mv[uid].nick || ''),
        move: (revealed || uid === viewerId) ? mv[uid].move : '',
        moveName: (revealed || uid === viewerId) ? mv[uid].moveName : '已出手',
        ready: true,
      }));
      base.revealed = revealed;
      base.last = revealed ? (g.lastRound || []) : [];
    } else if (g.kind === 'dice') {
      const revealed = g.phase === 'reveal';
      const gs = g.guesses || {};
      base.players = Object.keys(gs).map((uid) => ({
        uid, nick: (gs[uid].nick || ''),
        guess: revealed ? gs[uid].guess : '',
        guessName: revealed ? gs[uid].guessName : '已下注',
        ready: true,
      }));
      base.roll = revealed ? (g.roll || 0) : 0;
      base.bigSmall = revealed ? (g.roll >= 4 ? 'big' : 'small') : '';
      base.last = revealed ? (g.lastRound || []) : [];
    } else if (g.kind === 'idiom') {
      base.chain = (g.chain || []).slice(-30);
      base.current = g.current || ''; base.deadline = g.deadline || 0;
      base.count = (g.chain || []).length;
      base.lastBy = g.lastBy || ''; base.lastByName = g.lastByName || '';
    }
    base.inGame = inGame;
    return base;
  };
}
function idiomHint(word) {
  const last = String(word || '').slice(-1);
  const hit = IDIOMS.find((w) => w.charAt(0) === last && w !== word);
  return hit || '';
}

/* ============================== HTTP 服务 ============================== */
const app = express();
app.use(express.json({ limit: '8mb' }));

/* 黑名单 IP：直接拒绝访问（含页面与接口） */
function blockedPage(ip) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>访问受限</title><style>body{font-family:"Microsoft YaHei",Arial;background:#1d2333;color:#e6e9f0;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0}div{text-align:center;max-width:520px;line-height:1.9}
h1{font-size:24px}small{color:#9aa3b5}</style></head><body><div>
<h1>🚫 访问受限</h1><p>当前 IP <b>${ip}</b> 已被管理员禁止访问本聊天室。</p>
${settings.room.closedNote ? '<p>' + escapeHtml(settings.room.closedNote) + '</p>' : ''}
<p><small>如需恢复，请联系管理员。</small></p></div></body></html>`;
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
app.use((req, res, next) => {
  const ip = clientIp(req);
  if (isIpBlocked(ip)) return res.status(403).send(blockedPage(ip));
  next();
});

// HTML 页面与脚本 / 样式不缓存：避免升级后浏览器继续使用旧版 app.js / admin.js 导致新功能不生效。
// setHeaders 会在 express.static 写出最终响应前设置，避免被其默认的 public, max-age=0 覆盖。
const noCacheStatic = {
  etag: false,
  lastModified: false,
  cacheControl: false,
  setHeaders(res) { res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate'); },
};
app.use(express.static(PUBLIC_DIR, noCacheStatic));
app.use('/uploads', express.static(UPLOAD_DIR, noCacheStatic));

/* 独立管理员后台页面：http://<ip>:<port>/admin */
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));

function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : String(req.query.token || '');
  const s = sessions[token];
  const u = s && userById(s.uid);
  if (!u) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
  if (isAccountBlocked(u.account)) return res.status(403).json({ error: '该账号已被禁止访问' });
  req.user = u; req.token = token;
  next();
}
function requireAdminAuth(req, res, next) {
  requireAuth(req, res, () => {
    if (!isAdmin(req.user)) return res.status(403).json({ error: '需要管理员权限' });
    next();
  });
}

app.post('/api/register', async (req, res) => {
  try {
    const b = req.body || {};
    const account = String(b.account || '').trim();
    const nick = String(b.nick || '').trim();
    const password = String(b.password || '');
    if (!settings.room.registrationOpen) {
      return res.status(403).json({ error: settings.room.closedNote || '管理员已暂时关闭注册，请稍后再试' });
    }
    if (isIpBlocked(clientIp(req))) return res.status(403).json({ error: '当前 IP 已被禁止访问' });
    if (isAccountBlocked(account)) return res.status(403).json({ error: '该账号已被禁止访问' });
    if (!/^[A-Za-z0-9_]{3,20}$/.test(account)) return res.status(400).json({ error: '账号需为 3-20 位字母、数字或下划线' });
    if (nick.length < 1 || nick.length > 20) return res.status(400).json({ error: '昵称长度需为 1-20 个字符' });
    if (password.length < 4) return res.status(400).json({ error: '密码至少 4 位' });
    if (users.some((u) => u.account.toLowerCase() === account.toLowerCase())) {
      return res.status(400).json({ error: '该账号已被注册，请换一个' });
    }
    const user = {
      id: rid('u_', 4), account, nick,
      passHash: await bcrypt.hash(password, 10), createdAt: Date.now(),
      role: 'user', banned: false, lastIp: clientIp(req), profile: {}, avatar: '',
    };
    users.push(user);
    const g = ensureHall();
    if (!g.members.includes(user.id)) g.members.push(user.id);
    if (!g.ownerId) g.ownerId = user.id;
    saveUsers(true); saveGroups();
    const token = rid('t_', 24);
    sessions[token] = { uid: user.id, createdAt: Date.now(), ip: clientIp(req) };
    saveSessions();
    io.emit('users:list', users.map(pub));
    res.json({ token, user: pubSelf(user), ip: clientIp(req), isAdmin: isAdmin(user) });
  } catch (e) {
    res.status(500).json({ error: '注册失败：' + e.message });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const b = req.body || {};
    const account = String(b.account || '').trim();
    const password = String(b.password || '');
    if (isIpBlocked(clientIp(req))) return res.status(403).json({ error: '当前 IP 已被禁止访问本聊天室' });
    if (isAccountBlocked(account)) return res.status(403).json({ error: '该账号已被禁止访问本聊天室' });
    const user = users.find((u) => u.account.toLowerCase() === account.toLowerCase());
    if (!user || !(await bcrypt.compare(password, user.passHash))) {
      return res.status(400).json({ error: '账号或密码错误' });
    }
    user.lastIp = clientIp(req);
    user.lastSeen = Date.now();
    saveUsers();
    const token = rid('t_', 24);
    sessions[token] = { uid: user.id, createdAt: Date.now(), ip: clientIp(req) };
    saveSessions();
    res.json({ token, user: pubSelf(user), ip: clientIp(req), isAdmin: isAdmin(user), banned: !!user.banned });
  } catch (e) {
    res.status(500).json({ error: '登录失败：' + e.message });
  }
});

/* 管理员后台独立登录：只有管理员账号可通过 */
app.post('/api/admin/login', async (req, res) => {
  try {
    const b = req.body || {};
    const account = String(b.account || '').trim();
    const password = String(b.password || '');
    if (isIpBlocked(clientIp(req))) return res.status(403).json({ error: '当前 IP 已被禁止访问' });
    const user = users.find((u) => u.account.toLowerCase() === account.toLowerCase());
    if (!user || !(await bcrypt.compare(password, user.passHash))) {
      return res.status(400).json({ error: '账号或密码错误' });
    }
    if (!isAdmin(user)) return res.status(403).json({ error: '该账号不是管理员账号' });
    const token = rid('t_', 24);
    sessions[token] = { uid: user.id, createdAt: Date.now(), ip: clientIp(req), admin: true };
    saveSessions();
    res.json({ token, user: pubSelf(user), ip: clientIp(req), isAdmin: true });
  } catch (e) {
    res.status(500).json({ error: '登录失败：' + e.message });
  }
});

app.get('/api/me', requireAuth, (req, res) => {
  const g = hall();
  res.json({
    user: pubSelf(req.user), ip: clientIp(req), isAdmin: isAdmin(req.user),
    banned: !!req.user.banned, isHallOwner: !!(g && g.ownerId === req.user.id),
  });
});

/* 离开锁定：校验当前账号密码 */
app.post('/api/verify', requireAuth, async (req, res) => {
  const pw = String((req.body || {}).password || '');
  const ok = await bcrypt.compare(pw, req.user.passHash);
  res.json({ ok });
});

app.get('/api/lan', (req, res) => res.json({ port: PORT, addresses: lanAddresses() }));
app.get('/api/settings', (req, res) => res.json({ room: settings.room, site: siteMeta(), mediaWindow: settings.mediaWindow }));

/* ---------- 在线音乐搜索（代理 music-api.gdstudio.xyz） ---------- */
async function httpGetText(url, accept) {
  const r = await fetch(url, { headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
    'Accept': accept || '*/*',
  } });
  return await r.text();
}
const MUSIC_SOURCES = ['netease', 'tencent', 'kugou', 'kuwo', 'joox', 'spotify', 'ytmusic'];

app.get('/api/music/sources', requireAuth, (req, res) => res.json({ sources: MUSIC_SOURCES }));

app.get('/api/music/search', requireAuth, async (req, res) => {
  try {
    const kw = String(req.query.kw || '').trim();
    const source = MUSIC_SOURCES.includes(String(req.query.source)) ? String(req.query.source) : 'netease';
    const count = Math.min(Math.max(Number(req.query.count) || 20, 1), 50);
    if (!kw) return res.status(400).json({ error: '请输入要搜索的歌曲 / 歌手名' });
    const api = 'https://music-api.gdstudio.xyz/api.php?types=search&source=' + encodeURIComponent(source)
      + '&name=' + encodeURIComponent(kw) + '&count=' + count + '&pages=1';
    const txt = await httpGetText(api);
    let data; try { data = JSON.parse(txt); } catch (e) { data = null; }
    if (!Array.isArray(data)) return res.json({ list: [], note: '音乐接口暂时无响应，请稍后重试' });
    const list = data.map((x) => ({
      id: String(x.id), name: String(x.name || ''), artist: (x.artist || []).join(' / '),
      album: String(x.album || ''), source: String(x.source || source),
      pic: x.pic_id ? ('/api/music/pic?source=' + encodeURIComponent(source) + '&id=' + encodeURIComponent(x.pic_id)) : '',
    }));
    res.json({ list });
  } catch (e) { res.status(500).json({ error: '音乐搜索失败：' + e.message }); }
});

app.get('/api/music/pic', requireAuth, async (req, res) => {
  try {
    const source = String(req.query.source || 'netease');
    const id = String(req.query.id || '');
    const api = 'https://music-api.gdstudio.xyz/api.php?types=pic&source=' + encodeURIComponent(source) + '&id=' + encodeURIComponent(id) + '&size=300';
    const r = await fetch(api, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'image/*' } });
    if (!r.ok) return res.status(404).end();
    const buf = Buffer.from(await r.arrayBuffer());
    res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (e) { res.status(404).end(); }
});

app.get('/api/music/url', requireAuth, async (req, res) => {
  try {
    const source = String(req.query.source || 'netease');
    const id = String(req.query.id || '');
    const br = Math.min(Math.max(Number(req.query.br) || 320, 64), 999);
    if (!id) return res.status(400).json({ error: '缺少歌曲 id' });
    const api = 'https://music-api.gdstudio.xyz/api.php?types=url&source=' + encodeURIComponent(source) + '&id=' + encodeURIComponent(id) + '&br=' + br;
    const txt = await httpGetText(api);
    let data; try { data = JSON.parse(txt); } catch (e) { data = null; }
    if (!data || !data.url) return res.status(400).json({ error: '无法获取该歌曲的播放地址（可能为付费 / 无版权）' });
    res.json({ url: data.url, br: data.br || br, size: data.size || 0 });
  } catch (e) { res.status(500).json({ error: '获取播放地址失败：' + e.message }); }
});

/* ---------- 影视采集搜索（苹果CMS 风格，支持 json / xml） ---------- */
/* 判断是否像媒体直链（m3u8 / mp4 / mp3 ...） */
const isMediaUrl = (u) => /m3u8/i.test(u) ||
  /\.(mp4|m3u8|mp3|m4a|aac|flac|wav|flv|mkv|ts|webm|mov|avi)([?#]|$)/i.test(String(u || ''));
/* 去掉网址尾部误带的标点、还原被转义的实体 */
function cleanUrlText(u) {
  return String(u == null ? '' : u).trim()
    .replace(/[)\]}>.,;:'"]+$/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ');
}
/* 从采集结果 / 用户粘贴的任意文本中稳健地提取可播放地址（只认真正的媒体直链）：
   支持苹果 CMS 的「集名$直链」、多集「集名1$url1#集名2$url2」、多播放组「$$$」分隔，
   也能从夹带 HTML 的脏数据里抽回真地址，例如
   「https://play.x.com/play/abc</dd><dd flag="subm3u8">正片$https://play.x.com/play/abc/index.m3u8</dd>」
   会被解析成 https://play.x.com/play/abc/index.m3u8，而页面地址本身不会被当成播放地址。 */
function scanMediaEntries(raw) {
  let text = String(raw == null ? '' : raw)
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
  // 标签属性里的 href / src 本身就是直链，先抽出来，免得被整段剥掉
  const attrs = [];
  text = text.replace(/(?:href|src|data-src|data-url|data-original)\s*=\s*["']([^"']+)["']/gi, (m, u) => {
    attrs.push(u);
    return ' ';
  });
  // 标签统一换成换行：多个 <dd> 相邻时不会被粘成一段，避免丢掉靠前的集数
  text = text.replace(/<[^>]*>/g, '\n');
  const segs = (text + '\n' + attrs.join('\n')).split(/[#\n]/);
  const out = [];
  const push = (name, u) => {
    const url = cleanUrlText(u);
    if (!/^https?:\/\//i.test(url) || url.length > 2000) return;
    if (!isMediaUrl(url)) return;
    const nm = /:\/\//.test(name) ? '' : String(name || '').trim().slice(0, 60);
    if (!out.some((e) => e.url === url)) out.push({ name: nm, url });
  };
  for (const segRaw of segs) {
    let seg = segRaw.replace(/\s+/g, ' ').trim();
    if (!seg) continue;
    seg = seg.split('$$$')[0];
    let name = '';
    const di = seg.lastIndexOf('$');
    if (di >= 0) { name = seg.slice(0, di).trim(); seg = seg.slice(di + 1); }
    (seg.match(/https?:\/\/[^\s"'<>\\]+/gi) || []).forEach((u) => push(name, u));
  }
  return out;
}
function pickMediaEntries(raw) {
  const src = String(raw == null ? '' : raw);
  const first = scanMediaEntries(src);
  if (first.length) return first;
  // 整段被 URL 编码（如 %3C%2Fdd%3E、https%3A%2F%2F…）时，再解一次
  if (/%[0-9a-f]{2}/i.test(src)) {
    try {
      const dec = decodeURIComponent(src);
      if (dec !== src) return scanMediaEntries(dec);
    } catch (e) { /* 不是合法的编码串，忽略 */ }
  }
  return first;
}
const extractPlayEntries = pickMediaEntries;
function firstPlayUrl(raw) {
  const e = extractPlayEntries(raw);
  return e.length ? e[0].url : '';
}
/* 文本里第一个 http(s) 地址（可能只是影片页面地址，交给后台配置的解析接口处理） */
function firstHttpUrl(raw) {
  const t = String(raw == null ? '' : raw).replace(/\\\//g, '/').replace(/&amp;/gi, '&').replace(/<[^>]*>/g, ' ');
  const m = t.match(/https?:\/\/[^\s"'<>\\]+/i);
  return m ? cleanUrlText(m[0]) : '';
}
/* 清洗粘贴 / 编辑的播放链接：从脏数据里抽出真正可播放的地址；找不到媒体直链就返回空串
   （页面地址不会被当成播放地址，避免把不能播的网址加进播放列表） */
function cleanPlayUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/^https?:\/\/[^\s"'<>\\]+$/i.test(s) && isMediaUrl(s)) return cleanUrlText(s);
  const e = extractPlayEntries(s);
  return e.length ? e[0].url : '';
}
/* 解析用户填写的播放内容：
   direct=true  已拿到 m3u8 / mp4 等直链，可直接播放；
   direct=false 只识别出网页地址，需要解析接口去解析（没有配置解析接口时不允许入列） */
function resolvePlayInput(raw) {
  const media = cleanPlayUrl(raw);
  if (media) return { url: media, direct: true };
  const page = firstHttpUrl(raw);
  if (page) return { url: page, direct: false };
  return { url: '', direct: false };
}
const pickMediaUrl = (raw) => cleanPlayUrl(raw);
/* 从链接里取一个像样的片名（避免解码异常把服务端带崩） */
function decodeName(u) {
  try {
    const t = decodeURIComponent(String(u).split('/').pop().split('?')[0]);
    return String(t || '').slice(0, 120) || '片源';
  } catch (e) { return '片源'; }
}
function parseVodXml(xml) {
  const out = [];
  const re = /<video>([\s\S]*?)<\/video>/gi;
  let m;
  const pick = (block, tags) => {
    for (const t of tags) {
      const r = new RegExp('<' + t + '>([\\s\\S]*?)</' + t + '>', 'i').exec(block);
      if (r) return r[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    }
    return '';
  };
  while ((m = re.exec(xml))) {
    const b = m[1];
    out.push({
      id: pick(b, ['id', 'vod_id']), name: pick(b, ['name', 'vod_name']),
      pic: pick(b, ['pic', 'vod_pic']), remarks: pick(b, ['note', 'vod_remarks']),
      playUrl: pick(b, ['dl', 'vod_play_url']),
    });
  }
  return out;
}
function parseVodJson(j) {
  const arr = (j && (j.list || j.data || (Array.isArray(j) ? j : null))) || [];
  if (!Array.isArray(arr)) return [];
  return arr.map((x) => ({
    id: String(x.vod_id || x.id || ''), name: String(x.vod_name || x.name || ''),
    pic: String(x.vod_pic || x.pic || ''), remarks: String(x.vod_remarks || x.note || ''),
    playUrl: String(x.vod_play_url || x.dl || ''),
  }));
}
app.get('/api/vod/sources', requireAuth, (req, res) => {
  res.json({ sources: getVodSources().map((s) => ({ id: s.id, name: s.name })) });
});

app.get('/api/vod/search', requireAuth, async (req, res) => {
  try {
    const all = getVodSources();
    if (!all.length) return res.status(400).json({ error: '管理员尚未在后台配置影视采集接口' });
    const wd = String(req.query.wd || '').trim();
    const pg = Math.max(Number(req.query.pg) || 1, 1);
    const srcId = String(req.query.src || '').trim();
    const sources = srcId ? all.filter((s) => s.id === srcId) : all;
    if (!sources.length) return res.status(400).json({ error: '指定的采集接口不存在' });
    const merged = [];
    for (const s of sources) {
      try {
        const sep = s.url.includes('?') ? '&' : '?';
        let url = s.url + sep + 'ac=videolist&wd=' + encodeURIComponent(wd) + '&pg=' + pg;
        if (s.type === 'json') url += '&at=json';
        const txt = String((await httpGetText(url)) || '').trim();
        let list = [];
        if (s.type !== 'xml' && (txt.startsWith('{') || txt.startsWith('['))) {
          let j; try { j = JSON.parse(txt); } catch (e) { j = null; }
          if (j) list = parseVodJson(j);
        }
        if (!list.length && /<video[\s>]/i.test(txt)) list = parseVodXml(txt);
        if (!list.length && s.type === 'auto' && !txt.startsWith('{')) {
          try { list = parseVodJson(JSON.parse(await httpGetText(url + '&at=json'))); } catch (e) { /* ignore */ }
        }
        list.forEach((x) => merged.push({ id: x.id, name: x.name, pic: x.pic, remarks: x.remarks, playUrl: x.playUrl, sourceName: s.name, sourceId: s.id }));
      } catch (e) { /* 单个采集源失败不影响其他源 */ }
    }
    const out = merged.filter((x) => x.name).slice(0, 60).map((x) => {
      const direct = firstPlayUrl(x.playUrl);
      return {
        id: x.id, name: x.name, pic: x.pic, remarks: x.remarks,
        url: direct || firstHttpUrl(x.playUrl), direct: !!direct,
        sourceName: x.sourceName, sourceId: x.sourceId,
      };
    });
    res.json({ list: out, sources: all.map((s) => ({ id: s.id, name: s.name })) });
  } catch (e) { res.status(500).json({ error: '影视采集搜索失败：' + e.message }); }
});

/* ---------- 一起看 / 听：播放候选（不支持时自动按顺序切换）与媒体中转 ---------- */
app.get('/api/media/candidates', requireAuth, (req, res) => {
  const picked = resolvePlayInput(req.query.u);
  if (!picked.url) return res.status(400).json({ error: '请提供可播放的 m3u8 / MP4 / MP3 地址' });
  const u = picked.url;
  const isM3u8 = /\.m3u8(\?|#|$)/i.test(u) || /m3u8/i.test(u);
  const tk = req.token;
  // 直链候选：原始直链 → 服务器中转（跨域 / 防盗链兜底）
  const plain = [{ label: '原始直链', url: u, hls: isM3u8 }];
  if (mediaProxyOn()) plain.push({ label: '服务器中转', url: proxyLink(u, tk), hls: isM3u8 });
  // 后台配置的解析接口：按顺序逐个尝试
  const parsed = getMediaParsers().map((p) => ({
    label: p.name,
    url: '/api/media/parse?pid=' + encodeURIComponent(p.id) + '&u=' + b64u(u) + '&token=' + encodeURIComponent(tk),
    hls: true,
  }));
  // 识别出的是网页地址时，直接走解析接口，不让浏览器先在无用源上白等；直链 / 中转降为兜底
  const list = picked.direct
    ? plain.concat(parsed)
    : parsed.concat(plain.map((x) => ({ label: x.label + '（兜底）', url: x.url, hls: x.hls })));
  res.json({ candidates: list, proxy: mediaProxyOn(), parsers: parsed.length, direct: picked.direct });
});

app.get('/api/media/proxy', requireAuth, async (req, res) => {
  const target = unb64u(req.query.u);
  if (!/^https?:\/\//i.test(target)) return res.status(400).type('text/plain').send('无效地址');
  await sendProxied(req, res, target);
});

app.get('/api/media/parse', requireAuth, async (req, res) => {
  const pid = String(req.query.pid || '');
  const raw = unb64u(req.query.u);
  const p = getMediaParsers().find((x) => x.id === pid);
  if (!p) return res.status(404).type('text/plain').send('解析接口不存在');
  if (!/^https?:\/\//i.test(raw)) return res.status(400).type('text/plain').send('无效地址');
  const real = await expandParser(p.url, raw);
  if (!real) return res.status(502).type('text/plain').send('解析失败：该接口未返回可播放地址');
  await sendProxied(req, res, real);
});

/* 文件上传 */
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = String(path.extname(file.originalname || '')).slice(0, 12).replace(/[^\w.]/g, '');
    cb(null, Date.now() + '_' + crypto.randomBytes(4).toString('hex') + ext);
  },
});
const upload = multer({ storage, limits: { fileSize: 1024 * 1024 * 1024 } });

app.post('/api/upload', requireAuth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '未收到文件' });
  if (!isAdmin(req.user) && (!settings.room.fileUpload || (!hasPerm(req.user, 'sendFile') && !hasPerm(req.user, 'shareFolder')))) {
    try { fs.unlinkSync(req.file.path); } catch (e) { /* ignore */ }
    return res.status(403).json({ error: '管理员已关闭你的文件 / 图片发送权限' });
  }
  let name = req.file.originalname || 'file';
  try {
    const fixed = Buffer.from(name, 'latin1').toString('utf8');
    if (fixed && !fixed.includes('\ufffd')) name = fixed;
  } catch (e) { /* 保持原名 */ }
  // host：实际保存该文件的电脑 IP（局域网地址），供离线时提示“请在接收文件 IP 的电脑打开”
  const host = lanAddresses()[0] || clientIp(req);
  res.json({ url: '/uploads/' + req.file.filename, name, size: req.file.size, mime: req.file.mimetype || '', host });
});

/* 本地视频 / 音频上传为片源：返回 http://<host>/uploads/xxx 形式的直链 */
app.post('/api/upload-media', requireAuth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '未收到文件' });
  const convId = String((req.body && req.body.convId) || '');
  if (!canControlMedia(req.user.id, convId)) {
    try { fs.unlinkSync(req.file.path); } catch (e) { /* ignore */ }
    return res.status(403).json({ error: '你没有在该会话添加播放链接的权限' });
  }
  let name = req.file.originalname || 'media';
  try { const fixed = Buffer.from(name, 'latin1').toString('utf8'); if (fixed && !fixed.includes('�')) name = fixed; } catch (e) { /* 保持原名 */ }
  const rel = '/uploads/' + req.file.filename;
  // 固定用本机局域网 IP 拼直链：本机用 localhost 打开时，分享给别人的链接也能正常播放
  const lan = lanAddresses()[0];
  const host = lan ? (lan + ':' + PORT) : (req.headers.host || ('127.0.0.1:' + PORT));
  res.json({ url: 'http://' + host + rel, path: rel, name, size: req.file.size, mime: req.file.mimetype || '' });
});

app.use((err, req, res, next) => {
  if (!err) return next();
  const msg = err.code === 'LIMIT_FILE_SIZE' ? '文件超过 1GB 限制' : err.message;
  res.status(400).json({ error: msg });
});

/* ============================== Socket.IO ============================== */
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1.2e8, pingInterval: 20000, pingTimeout: 30000 });

io.use((socket, next) => {
  const auth = socket.handshake.auth || {};
  const s = sessions[auth.token];
  const u = s && userById(s.uid);
  if (!u) return next(new Error('unauthorized'));
  if (isIpBlocked(socketIp(socket))) return next(new Error('ip-blocked'));
  if (isAccountBlocked(u.account)) return next(new Error('account-blocked'));
  socket.data.uid = u.id;
  socket.data.role = 'web';
  socket.data.deviceId = normDid(auth.deviceId);
  next();
});

const online = new Map();          // uid -> Set<socketId>（网页端）
const presenceSeen = new Map();    // uid -> ts（上线提示防抖）
const shareSessions = new Map();   // convId -> { from, ts }
const meetings = new Map();        // "g:<gid>" -> { host, kind, participants:[uid], ts }
const calls = new Map();           // convId -> { from, kind, state, ts }

const socketsOf = (uid) => online.get(uid) || new Set();
function sendToUid(uid, ev, data, except) {
  for (const sid of socketsOf(uid)) if (sid !== except) io.to(sid).emit(ev, data);
}
const onlineUids = () => [...online.keys()];
function broadcastOnline() {
  io.emit('online:list', { uids: onlineUids() });
}
const convRoom = (convId) => 'conv:' + convId;
const shareRoom = (convId) => 'sw:' + convId;

/* ---------- 会话访问与权限 ---------- */
function canAccessConv(uid, convId) {
  if (!convId) return false;
  if (String(convId).startsWith('g:')) return isMember(String(convId).slice(2), uid);
  const parts = String(convId).split(':');
  return parts.length === 3 && (uid === parts[1] || uid === parts[2]);
}
function requireOwner(gid, uid) {
  const g = groups.find((x) => x.id === gid);
  if (!g) return null;
  if (g.ownerId === uid) return g;
  if (isAdmin(userById(uid))) return g;   // 管理员拥有与群主等同的群管理权限
  return null;
}
function canControlMedia(uid, convId) {
  convId = String(convId || '');
  if (convId === 'g:' + HALL_ID) return isAdmin(userById(uid));
  if (convId.startsWith('g:')) {
    const g = groups.find((x) => 'g:' + x.id === convId);
    return !!g && (g.ownerId === uid || isAdmin(userById(uid)));
  }
  return canAccessConv(uid, convId);   // 私聊：双方均可
}
/** 共享屏幕的发起权限：私聊=双方；群=群主；大厅=管理员 */
function canShareTo(uid, convId) {
  convId = String(convId || '');
  if (convId === 'g:' + HALL_ID) return isAdmin(userById(uid));
  if (convId.startsWith('g:')) {
    const g = groups.find((x) => 'g:' + x.id === convId);
    return !!g && (g.ownerId === uid || isAdmin(userById(uid)));
  }
  return canAccessConv(uid, convId);
}

/* 一键清屏权限：大厅=管理员；群=群主 / 管理员；私聊=双方 */
function canClearConv(uid, convId) {
  convId = String(convId || '');
  if (convId === 'g:' + HALL_ID) return isAdmin(userById(uid));
  if (convId.startsWith('g:')) {
    const g = groups.find((x) => 'g:' + x.id === convId);
    return !!g && (g.ownerId === uid || isAdmin(userById(uid)));
  }
  return canAccessConv(uid, convId);
}
/* 一起看 / 听 的允许播放时间段（按大厅 / 群聊 / 私聊分别设置） */
function mediaWindowKind(convId) {
  convId = String(convId || '');
  if (convId === 'g:' + HALL_ID) return 'hall';
  if (convId.startsWith('g:')) return 'group';
  if (convId.startsWith('p:')) return 'dm';
  return null;
}
function mediaWindowText(convId) {
  const k = mediaWindowKind(convId);
  const w = k && settings.mediaWindow && settings.mediaWindow[k];
  return w ? (w.from + '–' + w.to) : '';
}
function inMediaWindow(convId) {
  const k = mediaWindowKind(convId);
  if (!k) return true;
  const w = settings.mediaWindow && settings.mediaWindow[k];
  if (!w || !w.enabled) return true;
  const toMin = (x) => { const p = String(x || '0:0').split(':'); return (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0); };
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  const a = toMin(w.from); const b = toMin(w.to);
  if (a === b) return true;
  return a < b ? (cur >= a && cur < b) : (cur >= a || cur < b);
}

function emitToConv(convId, ev, data, except) {
  if (String(convId).startsWith('g:')) { io.to(convRoom(convId)).emit(ev, data); return; }
  const parts = String(convId).split(':');
  sendToUid(parts[1], ev, data, except);
  sendToUid(parts[2], ev, data, except);
}
function emitMediaState(convId) {
  emitToConv(convId, 'media:state', mediaStatePayload(convId));
}
function advanceMedia(convId, itemId) {
  const r = roomOf(convId);
  if (!r) return;
  const list = (r.playlist || []).filter((i) => i.status !== 'pending');
  if (!list.length) return;
  const idx = list.findIndex((i) => i.id === itemId);
  const mode = r.mode || 'sequence';
  let next = null;
  if (mode === 'loop') next = idx >= 0 ? list[idx] : list[0];
  else if (mode === 'shuffle') next = list[Math.floor(Math.random() * list.length)];
  else next = (idx >= 0 && idx + 1 < list.length) ? list[idx + 1] : null;
  if (!next) { r.current = null; r.playback = newPlayback(); }
  else { r.current = next.id; r.playback = { state: 'playing', time: 0, updatedAt: Date.now() }; }
  roomSave(convId);
  emitMediaState(convId);
}

/* ---------- 管理员数据快照 ---------- */
function totalMessages() {
  let n = 0;
  try {
    for (const f of fs.readdirSync(MSG_DIR)) {
      if (f.endsWith('.json')) n += readJSON(path.join(MSG_DIR, f), []).length;
    }
  } catch (e) { /* ignore */ }
  return n;
}
function adminSnapshot() {
  return {
    reports: reports.slice(0, 100),
    users: users.map((u) => ({
      id: u.id, account: u.account, nick: u.nick, role: u.role || 'user',
      banned: !!u.banned, builtin: !!u.builtin, ip: u.lastIp || '-',
      createdAt: u.createdAt, online: online.has(u.id),
      avatar: u.avatar || '', gender: (u.profile || {}).gender || '',
      region: [(u.profile || {}).province, (u.profile || {}).city, (u.profile || {}).district].filter(Boolean).join(' '),
      phone: (u.profile || {}).phone || '', perms: normPerms(u.perms),
      level: lvOf(u).level, days: lvOf(u).days,
    })),
    groups: groups.map((g) => ({
      id: g.id, name: g.name, ownerId: g.ownerId,
      ownerName: ((userById(g.ownerId) || {}).nick) || '—',
      memberCount: g.members.length, hall: g.id === HALL_ID,
      createdAt: g.createdAt, muted: (g.muted || []).slice(),
      perms: normGroupPerms(g.perms),
      pending: (g.playlist || []).filter((i) => i.status === 'pending').map((i) => ({
        id: i.id, title: i.title, url: i.url, ts: i.ts,
        addedName: ((userById(i.addedBy) || {}).nick) || '—',
      })),
      members: g.members.map((mid) => {
        const mu = userById(mid) || {};
        return { id: mid, nick: mu.nick || '—', account: mu.account || '—', owner: g.ownerId === mid };
      }),
    })),
    stats: {
      port: PORT, addresses: lanAddresses(),
      totalUsers: users.length, onlineUsers: online.size,
      totalGroups: groups.length, totalMessages: totalMessages(),
    },
    settings: { room: settings.room, blacklist: settings.blacklist, mediaWindow: settings.mediaWindow },
    hallMedia: mediaStatePayload('g:' + HALL_ID),
    adminAccount: ADMIN_ACCOUNT,
    bot: Object.assign(botPublic(), {
      system: settings.bot.system,
      agnesBase: settings.bot.agnesBase,
      sfBase: settings.bot.sfBase,
    }),
    vod: { sources: getVodSources(), type: settings.vod.type },
    media: { parsers: getMediaParsers(), proxy: mediaProxyOn() },
    site: siteMeta(),
  };
}

/* ---------- 上线提示 ---------- */
function announcePresence(me, ip, did) {
  const now = Date.now();
  const last = presenceSeen.get(me.id) || 0;
  presenceSeen.set(me.id, now);
  if (now - last < 15000) return;   // 15 秒内重复重连不再提示，避免刷新刷屏；超时后再次上线仍弹出浮窗
  // 上线提醒只下发左下角浮窗（头像 / 用户名 / 账号 / IP），不再写入大厅聊天记录
  const payload = { user: pub(me), ip, deviceId: did || '', deviceName: deviceNameOf(did), ts: now };
  io.emit('presence:online', payload);
}

function endShare(convId, reason) {
  const s = shareSessions.get(convId);
  if (!s) return;
  shareSessions.delete(convId);
  emitToConv(convId, 'share:stop', { convId, reason: reason || '屏幕共享已结束' });
}

/* ---------- 聊天机器人：公开配置 + 模型调用 ---------- */
function botPublic() {
  return {
    enabled: !!settings.bot.enabled,
    activeModel: settings.bot.activeModel,
    models: BOT_MODELS,
    hasAgnesKey: !!settings.bot.agnesKey,
    hasSfKey: !!settings.bot.sfKey,
    botId: botUser.id, botAccount: BOT_ACCOUNT, botNick: botUser.nick,
  };
}

async function callModel(modelId, messages) {
  const m = modelById(modelId) || BOT_MODELS[0];
  const isAgnes = m.provider === 'agnes';
  const base = String(isAgnes ? settings.bot.agnesBase : settings.bot.sfBase || '').replace(/\/+$/, '');
  const key = isAgnes ? settings.bot.agnesKey : settings.bot.sfKey;
  if (!key) throw new Error((isAgnes ? 'Agnes' : '硅基流动') + ' 未配置 API Key，请联系管理员在后台填写');
  const r = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: m.id, messages, stream: false, max_tokens: 1200 }),
  });
  const txt = await r.text();
  let j; try { j = JSON.parse(txt); } catch (e) { j = null; }
  if (!r.ok) {
    const msg = (j && (j.message || (j.error && (j.error.message || j.error.code)))) || ('HTTP ' + r.status);
    throw new Error(String(msg));
  }
  const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  return String(content || '').trim() || '（模型没有返回内容）';
}

async function replyAsBot(convId, modelId) {
  const ctx = getMsgs(convId).filter((m) => m.type === 'text' && !m.recalled).slice(-12)
    .map((m) => ({
      role: (m.from && m.from.id === botUser.id) ? 'assistant' : 'user',
      content: String(m.text || '').slice(0, 2000),
    }))
    .filter((m) => m.content);
  const messages = [{ role: 'system', content: settings.bot.system || '你是一个友好的中文助手。' }].concat(ctx);
  let text;
  try { text = await callModel(modelId || settings.bot.activeModel, messages); }
  catch (e) { text = '⚠️ 调用模型失败：' + e.message; }
  const msg = { id: rid('m_', 6), convId, type: 'text', text, from: pub(botUser), ts: Date.now(), bot: true };
  pushMsg(convId, msg);
  emitToConv(convId, 'chat:new', decorateMsg(msg));
}

/* ---------- 连接 ---------- */
io.on('connection', (socket) => {
  const uid = socket.data.uid;
  const me = userById(uid);
  if (!me) return socket.disconnect(true);

  /* ---------- 网页端上线 ---------- */
  const firstSocket = !online.has(uid);
  if (!online.has(uid)) online.set(uid, new Set());
  online.get(uid).add(socket.id);
  groups.filter((g) => g.members.includes(uid)).forEach((g) => socket.join(convRoom('g:' + g.id)));

  /* 设备档案：记录本设备对应的账号 / 来源 IP / 浏览器，同一 NAT 出口下据此区分设备 */
  if (socket.data.deviceId) {
    touchDevice(socket.data.deviceId, {
      account: me.account, nick: me.nick,
      tcpIp: normIp(socket.handshake.address),
      ua: String((socket.handshake.headers && socket.handshake.headers['user-agent']) || '').slice(0, 140),
    });
    saveDevices();
  }

  // 上线浮窗：等客户端上报真实局域网 IP 后再广播（最多等 2.5 秒）
  let presenceSent = false;
  const firePresence = () => {
    if (!firstSocket || presenceSent) return;
    presenceSent = true;
    announcePresence(me, socketIp(socket), socket.data.deviceId);
  };
  socket.data.presenceTimer = setTimeout(firePresence, 2500);
  socket.on('client:lanIp', (p) => {
    const ip = normIp(p && p.ip);
    // 只接受合法的私网 IPv4（防止伪造公网 / 网关地址）
    if (isPrivateIpv4(ip)) {
      socket.data.lanIp = ip;
      me.lastIp = ip;
      if (socket.data.deviceId) touchDevice(socket.data.deviceId, { lanIp: ip, account: me.account, nick: me.nick });
      saveUsers(true); saveDevices();
      socket.emit('init:ip', { ip, device: devicePub(socket.data.deviceId) });
      broadcastOnline();              // 让后台用户列表 / 在线列表及时拿到真实 IP
      clearTimeout(socket.data.presenceTimer);
      firePresence();
    }
  });

  socket.emit('init', {
    user: pubSelf(me),
    ip: socketIp(socket),
    serverTime: Date.now(),
    groups: groups.filter((g) => g.members.includes(uid)).map(pubGroup),
    users: users.map(pub),
    online: onlineUids(),
    hallOwner: hall() ? hall().ownerId : null,
    isAdmin: isAdmin(me),
    banned: !!me.banned,
    device: devicePub(socket.data.deviceId),
    settings: settings.room,
    site: siteMeta(),
    dms: dmPeerUids(uid),
    bot: botPublic(),
    mediaWindow: settings.mediaWindow,
  });
  broadcastOnline();

  /* ---------- 历史消息 ---------- */
  socket.on('chat:history', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    const limit = Math.min(Number(p.limit) || 200, 500);
    const msgs = getMsgs(convId).filter((m) => !isLegacyPresenceMsg(m));
    ack && ack({ msgs: msgs.slice(-limit).map(decorateMsg) });
  });

  /* ---------- 发送消息 ---------- */
  socket.on('chat:send', (p, ack) => {
    p = p || {};
    const convId = p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权发送到该会话' });
    const admin = isAdmin(me);
    if (me.banned && !admin) return ack && ack({ error: '你已被管理员禁言，无法发送消息' });
    if (convId === 'g:' + HALL_ID && !settings.room.hallChat && !admin) {
      return ack && ack({ error: '管理员已暂时关闭公共大厅发言' });
    }
    if (String(convId).startsWith('p:') && !settings.room.privateChat && !admin) {
      return ack && ack({ error: '管理员已暂时关闭私聊' });
    }
    if (String(convId).startsWith('g:')) {
      const g = groups.find((x) => 'g:' + x.id === convId);
      if (g && (g.muted || []).includes(uid) && g.ownerId !== uid && !admin) {
        return ack && ack({ error: '你已被群主 / 管理员在本群禁言' });
      }
    }
    let type = ['text', 'file', 'image', 'audio', 'video', 'folder'].includes(p.type) ? p.type : 'text';
    // 文件 / 文件夹发送权限（管理员豁免）
    if (!admin) {
      if (type === 'folder') {
        if (!hasPerm(me, 'shareFolder')) return ack && ack({ error: '管理员已关闭你的文件夹共享权限' });
      } else if (['file', 'image', 'audio', 'video'].includes(type)) {
        if (!hasPerm(me, 'sendFile')) return ack && ack({ error: '管理员已关闭你的文件发送权限' });
      }
    }
    // 群组权限：群主 / 管理员豁免
    if (!admin && String(convId).startsWith('g:')) {
      const gg = groups.find((x) => 'g:' + x.id === convId);
      if (gg && gg.ownerId !== uid) {
        const gp = normGroupPerms(gg.perms);
        if (type === 'folder' && !gp.shareFolder) return ack && ack({ error: '本群未开放文件夹共享权限' });
        if (['file', 'image', 'audio', 'video'].includes(type) && !gp.sendFile) {
          return ack && ack({ error: '本群未开放文件发送权限' });
        }
      }
    }
    const isDm = String(convId).startsWith('p:');
    // 共享文件夹：一次性携带整棵目录（只读），最多 1000 个文件
    let folder = (type === 'folder' && p.folder && Array.isArray(p.folder.entries)) ? {
      name: String(p.folder.name || '共享文件夹').slice(0, 120),
      count: 0, size: Number(p.folder.size) || 0,
      entries: p.folder.entries.slice(0, 1000).map((e) => ({
        path: String(e.path || '').slice(0, 300), name: String(e.name || '').slice(0, 200),
        url: String(e.url || '').slice(0, 400), size: Number(e.size) || 0,
        mime: String(e.mime || '').slice(0, 120),
      })).filter((e) => e.url),
    } : null;
    if (folder) folder.count = folder.entries.length;
    if (type === 'folder' && (!folder || !folder.entries.length)) type = 'text';
    // 阅后即焚：仅私聊图片支持，对方查看后 5 秒自动销毁
    const burn = !!p.burn && type === 'image' && isDm;
    const msg = {
      id: rid('m_', 6), convId, type,
      text: String(p.text || '').slice(0, 8000),
      file: p.file ? {
        url: String(p.file.url || ''), name: String(p.file.name || ''),
        size: Number(p.file.size) || 0, mime: String(p.file.mime || ''),
        host: String(p.file.host || socketIp(socket) || ''),
      } : undefined,
      folder: folder || undefined,
      quote: snapContent(p.quote),
      fwd: snapContent(p.fwd),
      from: pub(me), ts: Date.now(),
    };
    if (burn) msg.burn = { enabled: true, ttl: 5000, viewAt: null, burned: false };
    pushMsg(convId, msg);
    emitToConv(convId, 'chat:new', decorateMsg(msg));
    // @提醒：仅通知有权访问该会话的被提及者
    if (Array.isArray(p.mentions) && p.mentions.length) {
      const seen = new Set();
      p.mentions.slice(0, 30).forEach((mu) => {
        if (!mu || mu === uid || seen.has(mu)) return;
        seen.add(mu);
        if (!canAccessConv(mu, convId)) return;
        sendToUid(mu, 'chat:mention', { convId, from: pub(me), text: msg.text.slice(0, 200), msgId: msg.id });
      });
    }
    if (String(convId).startsWith('p:') && msg.type === 'text' && !burn) {
      const parts = String(convId).split(':');
      const other = parts[1] === uid ? parts[2] : parts[1];
      if (isBot(other) && settings.bot.enabled) {
        const modelId = modelById(p.model) ? p.model : settings.bot.activeModel;
        replyAsBot(convId, modelId).catch((e) => console.error('[机器人]', e.message));
      }
    }
    ack && ack({ ok: true, msg: decorateMsg(msg) });
  });

  /* ---------- 撤回消息（2 分钟内，所有用户，私聊 / 群组 / 大厅） ---------- */
  socket.on('chat:recall', (p, ack) => {
    const convId = p && p.convId;
    const msgId = p && p.msgId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    const arr = getMsgs(convId);
    const msg = arr.find((m) => m.id === msgId);
    if (!msg) return ack && ack({ error: '消息不存在或已被清理' });
    if (msg.type === 'system') return ack && ack({ error: '系统消息不能撤回' });
    if (!msg.from || msg.from.id !== uid) return ack && ack({ error: '只能撤回自己发送的消息' });
    if (msg.recalled) return ack && ack({ ok: true });
    if (Date.now() - (msg.ts || 0) > 120000) return ack && ack({ error: '消息发送已超过 2 分钟，无法撤回' });
    if (msg.file && msg.file.url) removeUpload(msg.file.url);
    if (msg.burn && msg.burn.enabled) { clearTimeout(burnTimers.get(msgId)); burnTimers.delete(msgId); }
    msg.recalled = true;
    msg.text = '';
    msg.file = undefined;
    msg.burn = undefined;
    saveJSON(msgFile(convId), arr, true);
    emitToConv(convId, 'chat:recalled', { convId, msgId, by: pub(me) });
    ack && ack({ ok: true });
  });

  /* ---------- 阅后即焚：对方查看后倒计时销毁 ---------- */
  /* ---------- 一键清屏（大厅=管理员；群=群主 / 管理员；私聊=双方） ---------- */
  socket.on('chat:clear', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    if (!canClearConv(uid, convId)) return ack && ack({ error: '你没有一键清屏的权限' });
    const arr = getMsgs(convId);
    arr.length = 0;
    saveJSON(msgFile(convId), arr, true);
    emitToConv(convId, 'chat:cleared', { convId, by: pub(me), self: true });
    ack && ack({ ok: true });
  });

  socket.on('chat:view', (p, ack) => {
    const convId = p && p.convId;
    const msgId = p && p.msgId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    if (!String(convId).startsWith('p:')) return ack && ack({ error: '仅私聊图片支持阅后即焚' });
    const arr = getMsgs(convId);
    const msg = arr.find((m) => m.id === msgId);
    if (!msg || !msg.burn || !msg.burn.enabled) return ack && ack({ error: '该消息不支持阅后即焚' });
    if (msg.from && msg.from.id === uid) return ack && ack({ error: '这是你发送的图片' });
    if (msg.burned) return ack && ack({ ok: true, burned: true });
    if (msg.burn.viewAt) return ack && ack({ ok: true, burnAt: msg.burn.burnAt, ttl: msg.burn.ttl });
    const ttl = msg.burn.ttl || 5000;
    msg.burn.viewAt = Date.now();
    msg.burn.burnAt = Date.now() + ttl;
    saveJSON(msgFile(convId), arr, true);
    emitToConv(convId, 'chat:burning', { convId, msgId, burnAt: msg.burn.burnAt, ttl });
    clearTimeout(burnTimers.get(msgId));
    burnTimers.set(msgId, setTimeout(() => {
      burnTimers.delete(msgId);
      const list = getMsgs(convId);
      const target = list.find((m) => m.id === msgId);
      if (!target || !target.burn || target.burn.burned) return;
      if (target.file && target.file.url) removeUpload(target.file.url);
      target.burned = true;
      target.burn.burned = true;
      target.file = undefined;
      target.text = '';
      saveJSON(msgFile(convId), list, true);
      emitToConv(convId, 'chat:burned', { convId, msgId });
    }, ttl));
    ack && ack({ ok: true, burnAt: msg.burn.burnAt, ttl });
  });

  /* ---------- 违规举报 ---------- */
  socket.on('report:submit', (p, ack) => {
    p = p || {};
    const type = String(p.type || '').trim();
    if (!REPORT_TYPES.includes(type)) return ack && ack({ error: '请选择举报类型' });
    const item = {
      id: rid('rp_', 5), ts: Date.now(), type,
      note: String(p.note || '').slice(0, 300),
      reporterId: uid, reporterNick: me.nick, reporterAccount: me.account,
      targetId: String(p.targetId || '').slice(0, 40),
      targetNick: String(p.targetNick || '').slice(0, 40),
      targetAccount: String(p.targetAccount || '').slice(0, 40),
      convId: String(p.convId || '').slice(0, 80),
      convName: String(p.convName || '').slice(0, 60),
      msgId: String(p.msgId || '').slice(0, 40),
      text: String(p.text || '').slice(0, 500),
      status: 'pending',
    };
    reports.unshift(item);
    if (reports.length > 500) reports.length = 500;
    saveJSON(F.reports, reports, true);
    users.filter((u) => u.role === 'admin').forEach((a) => sendToUid(a.id, 'admin:report', item));
    ack && ack({ ok: true });
  });

  /* 客户端上报「视频播放到结尾」→ 活跃天数 +0.2 天 */
  socket.on('stat:video', (p, ack) => {
    if (me.role === 'bot') return ack && ack({ ok: false });
    const st = ensureStats(me);
    if (st.todayVideos < 50) {
      st.todayVideos += 1;
      st.days = Math.round((st.days + 0.2) * 10) / 10;
      saveUsers();
    }
    const lv = levelOf(me);
    const self = pubSelf(me);
    socket.emit('stat:self', { level: lv.level, days: lv.days, toNext: lv.toNext, icons: levelIcons(lv.level), user: self });
    io.emit('users:list', users.map(pub));
    ack && ack({ ok: true, days: lv.days, level: lv.level });
  });

  /* ---------- 个人资料 ---------- */
  socket.on('profile:get', (p, ack) => {
    ack && ack({ ok: true, user: pubSelf(me) });
  });

  socket.on('profile:update', (p, ack) => {
    p = p || {};
    const nick = String(p.nick == null ? me.nick : p.nick).trim();
    if (nick.length < 1 || nick.length > 20) return ack && ack({ error: '用户名需为 1-20 个字符' });
    me.nick = nick;
    if (typeof p.avatar === 'string') me.avatar = p.avatar.slice(0, 300);
    const f = ['gender', 'age', 'province', 'city', 'district', 'education', 'phone', 'email', 'qq', 'wechat', 'weibo', 'remark'];
    me.profile = me.profile || {};
    f.forEach((k) => { if (p[k] != null) me.profile[k] = String(p[k]).slice(0, 120); });
    saveUsers(true);
    io.emit('users:list', users.map(pub));
    ack && ack({ ok: true, user: pubSelf(me) });
  });

  /* ---------- 查看他人资料（仅公开字段，不含手机号、备注等隐私） ---------- */
  socket.on('user:profile', (p, ack) => {
    const tid = p && p.userId;
    const tu = userById(tid);
    if (!tu) return ack && ack({ error: '用户不存在' });
    const pf = tu.profile || {};
    ack && ack({
      ok: true,
      user: {
        id: tu.id, account: tu.account, nick: tu.nick, avatar: tu.avatar || '',
        role: tu.role || 'user', banned: !!tu.banned, online: online.has(tu.id),
        level: lvOf(tu).level, days: lvOf(tu).days, icons: (tu.role === 'bot') ? '' : levelIcons(lvOf(tu).level),
        gender: pf.gender || '', age: pf.age || '',
        region: [pf.province, pf.city, pf.district].filter(Boolean).join(' '),
        education: pf.education || '', email: pf.email || '',
        qq: pf.qq || '', wechat: pf.wechat || '', weibo: pf.weibo || '',
        createdAt: tu.createdAt || null,
      },
    });
  });

  /* ---------- 群管理 ---------- */
  socket.on('group:create', (p, ack) => {
    const name = String((p && p.name) || '').trim().slice(0, 24);
    if (!name) return ack && ack({ error: '群名称不能为空' });
    const g = {
      id: rid('g_', 5), name, ownerId: uid, members: [uid], createdAt: Date.now(),
      playlist: [], current: null, playback: newPlayback(),
      mode: 'sequence', watermark: { enabled: false, text: '' }, muted: [],
      perms: normGroupPerms(null),
    };
    groups.push(g);
    saveGroups();
    socket.join(convRoom('g:' + g.id));
    socket.emit('group:added', pubGroup(g));
    ack && ack({ ok: true, group: pubGroup(g) });
  });

  socket.on('group:invite', (p, ack) => {
    const g = requireOwner(p && p.groupId, uid);
    if (!g) return ack && ack({ error: '只有群主可以添加成员' });
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    if (!g.members.includes(target.id)) {
      g.members.push(target.id);
      saveGroups();
      for (const sid of socketsOf(target.id)) {
        const s = io.sockets.sockets.get(sid);
        if (s) { s.join(convRoom('g:' + g.id)); s.emit('group:added', pubGroup(g)); }
      }
    }
    io.to(convRoom('g:' + g.id)).emit('group:update', pubGroup(g));
    ack && ack({ ok: true });
  });

  socket.on('group:leave', (p, ack) => {
    const g = groups.find((x) => x.id === (p && p.groupId));
    if (!g || g.id === HALL_ID) return ack && ack({ error: '公共大厅不能退出' });
    g.members = g.members.filter((x) => x !== uid);
    if (!g.members.length) groups = groups.filter((x) => x.id !== g.id);
    else if (g.ownerId === uid) g.ownerId = g.members[0];
    saveGroups();
    socket.leave(convRoom('g:' + g.id));
    io.to(convRoom('g:' + g.id)).emit('group:update', pubGroup(g));
    socket.emit('group:removed', { groupId: g.id });
    ack && ack({ ok: true });
  });

  socket.on('group:rename', (p, ack) => {
    const g = requireOwner(p && p.groupId, uid);
    if (!g) return ack && ack({ error: '只有群主可以修改群名称' });
    const name = String((p && p.name) || '').trim().slice(0, 24);
    if (!name) return ack && ack({ error: '群名称不能为空' });
    g.name = name;
    saveGroups();
    io.to(convRoom('g:' + g.id)).emit('group:update', pubGroup(g));
    ack && ack({ ok: true });
  });

  /* ---------- 互动：采集统计 / 调查表 ---------- */
  socket.on('form:publish', (p, ack) => {
    p = p || {};
    const convId = String(p.convId || '');
    if (!convId.startsWith('g:')) return ack && ack({ error: '采集统计 / 调查表仅支持在公共大厅和群聊中发起' });
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权在该会话发起' });
    if (convId === 'g:' + HALL_ID && !settings.room.hallChat && !isAdmin(me)) return ack && ack({ error: '管理员已暂时关闭公共大厅' });
    const kind = p.kind === 'survey' ? 'survey' : 'collection';
    const title = String(p.title || '').trim().slice(0, 60);
    if (!title) return ack && ack({ error: '请填写标题' });
    const rawFields = Array.isArray(p.fields) ? p.fields.slice(0, 30) : [];
    const fields = [];
    rawFields.forEach((f, i) => {
      const label = String((f && f.label) || '').trim().slice(0, 60);
      if (!label) return;
      const type = ['text', 'number', 'select', 'multi'].includes(f && f.type) ? f.type : 'text';
      const options = (type === 'select' || type === 'multi')
        ? (Array.isArray(f && f.options) ? f.options : []).map((o) => String(o).trim().slice(0, 40)).filter(Boolean).slice(0, 20)
        : [];
      fields.push({ id: rid('fd_', 4), label: label || ('项目 ' + (i + 1)), type, options, required: !!(f && f.required) });
    });
    if (!fields.length) return ack && ack({ error: '请至少添加一个项目' });
    const form = {
      id: rid('fm_', 6), convId, kind, title,
      desc: String(p.desc || '').trim().slice(0, 200),
      anonymous: kind === 'survey' ? !!p.anonymous : false,
      fields, ownerId: uid, ownerNick: me.nick, createdAt: Date.now(), closed: false,
    };
    forms.forms.push(form);
    saveForms(true);
    const msg = {
      id: rid('m_', 6), convId, type: 'form',
      form: { id: form.id, kind, title: form.title, desc: form.desc, anonymous: form.anonymous, fieldCount: fields.length, ownerNick: me.nick },
      from: pub(me), ts: Date.now(),
    };
    pushMsg(convId, msg);
    emitToConv(convId, 'chat:new', msg);
    ack && ack({ ok: true, form: formPublic(form) });
  });

  socket.on('form:info', (p, ack) => {
    const f = formById(p && p.formId);
    if (!f) return ack && ack({ error: '该表单不存在或已删除' });
    if (!canAccessConv(uid, f.convId)) return ack && ack({ error: '无权查看该表单' });
    const myResp = forms.responses.find((r) => r.formId === f.id && r.userId === uid) || null;
    const out = { ok: true, form: formPublic(f), mine: myResp ? myResp.values : null, canView: canManageForm(uid, f) };
    if (out.canView) Object.assign(out, formResultsView(f));
    out.submittedCount = formResponses(f.id).length;
    ack && ack(out);
  });

  socket.on('form:submit', (p, ack) => {
    p = p || {};
    const f = formById(p.formId);
    if (!f) return ack && ack({ error: '该表单不存在或已删除' });
    if (f.closed) return ack && ack({ error: '该表单已结束，无法再提交' });
    if (!canAccessConv(uid, f.convId)) return ack && ack({ error: '无权提交该表单' });
    if (me.banned && !isAdmin(me)) return ack && ack({ error: '你已被禁言，无法提交' });
    const values = {};
    for (const fd of (f.fields || [])) {
      let v = (p.values || {})[fd.id];
      if (fd.type === 'multi') v = Array.isArray(v) ? v.slice(0, 20).map((x) => String(x).slice(0, 40)) : [];
      else v = v == null ? '' : String(v).slice(0, 300);
      if (fd.required && (v === '' || (Array.isArray(v) && !v.length))) return ack && ack({ error: '「' + fd.label + '」为必填项' });
      values[fd.id] = v;
    }
    const anonymous = f.kind === 'survey' ? !!f.anonymous : false;
    let rec = forms.responses.find((r) => r.formId === f.id && r.userId === uid);
    if (rec) Object.assign(rec, { values, ts: Date.now() });
    else { rec = { id: rid('r_', 6), formId: f.id, userId: uid, account: anonymous ? '' : me.account, nick: anonymous ? '匿名' : me.nick, anonymous, values, ts: Date.now() }; forms.responses.push(rec); }
    saveForms(true);
    emitToConv(f.convId, 'form:updated', { formId: f.id, responseCount: formResponses(f.id).length });
    sendToUid(f.ownerId, 'form:submitted', { formId: f.id, title: f.title, from: anonymous ? '匿名' : me.nick });
    ack && ack({ ok: true });
  });

  socket.on('form:close', (p, ack) => {
    const f = formById(p && p.formId);
    if (!f) return ack && ack({ error: '该表单不存在' });
    if (!canManageForm(uid, f)) return ack && ack({ error: '只有发起人可以结束该表单' });
    f.closed = !!p.closed;
    saveForms(true);
    emitToConv(f.convId, 'form:updated', { formId: f.id, responseCount: formResponses(f.id).length, closed: f.closed });
    ack && ack({ ok: true, closed: f.closed });
  });

  socket.on('form:remove', (p, ack) => {
    const f = formById(p && p.formId);
    if (!f) return ack && ack({ error: '该表单不存在' });
    if (!canManageForm(uid, f)) return ack && ack({ error: '只有发起人可以删除该表单' });
    forms.forms = forms.forms.filter((x) => x.id !== f.id);
    forms.responses = forms.responses.filter((r) => r.formId !== f.id);
    saveForms(true);
    emitToConv(f.convId, 'form:removed', { formId: f.id });
    ack && ack({ ok: true });
  });

  /* ---------- 互动：娱乐小游戏（石头剪子布 / 摇骰子猜大小 / 成语接龙） ---------- */
  function gameCard(convId, g) {
    const msg = {
      id: rid('m_', 6), convId, type: 'game',
      game: { id: g.id, kind: g.kind, title: g.title, mode: g.mode || 'all', inviteNick: g.inviteNick || '' },
      from: pub(me), ts: Date.now(),
    };
    pushMsg(convId, msg);
    emitToConv(convId, 'chat:new', msg);
  }
  const gameById = (id) => games.find((g) => g.id === id);

  socket.on('game:start', (p, ack) => {
    p = p || {};
    const convId = String(p.convId || '');
    const kind = ['rps', 'dice', 'idiom'].includes(p.kind) ? p.kind : '';
    if (!kind) return ack && ack({ error: '未知的游戏类型' });
    if (!convId.startsWith('g:')) return ack && ack({ error: '娱乐小游戏仅支持在公共大厅和群聊中发起' });
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权在该会话发起' });
    if (convId === 'g:' + HALL_ID && !settings.room.hallChat && !isAdmin(me)) return ack && ack({ error: '管理员已暂时关闭公共大厅' });
    const mode = p.mode === 'duo' ? 'duo' : 'all';
    let inviteId = '';
    let inviteNick = '';
    if (mode === 'duo') {
      inviteId = String(p.inviteeId || '');
      const tu = userById(inviteId);
      if (!tu) return ack && ack({ error: '请选择要挑战的用户' });
      if (tu.id === uid) return ack && ack({ error: '不能邀请自己，请选择全员模式' });
      if (!canAccessConv(tu.id, convId)) return ack && ack({ error: '对方不在该会话中，无法挑战' });
      inviteNick = tu.nick;
    }
    const g = {
      id: rid('gm_', 6), convId, kind, title: GAME_KINDS[kind],
      ownerId: uid, ownerNick: me.nick, createdAt: Date.now(), state: 'open',
      mode, inviteId, inviteNick, round: 1,
    };
    if (kind === 'rps') { g.phase = 'play'; g.moves = {}; g.scores = {}; }
    if (kind === 'dice') { g.phase = 'play'; g.guesses = {}; g.scores = {}; }
    if (kind === 'idiom') {
      const seed = IDIOMS[Math.floor(Math.random() * IDIOMS.length)];
      g.chain = [seed]; g.current = seed; g.used = [seed]; g.lastBy = ''; g.lastByName = '';
      g.deadline = Date.now() + 5 * 60 * 1000;
    }
    games.push(g);
    saveGames(true);
    gameCard(convId, g);
    emitToConv(convId, 'game:updated', gamePublicBroadcast(g));
    ack && ack({ ok: true, game: gamePublic(uid)(g) });
  });

  /* 判定本局某玩家是否能出手（1v1 仅两人；成语接龙 1v1 同局仅两人轮流） */
  function canPlay(g, whoId) {
    if (g.mode !== 'duo') return true;
    return whoId === g.ownerId || whoId === g.inviteId;
  }
  function newRound(g) {
    g.round = (g.round || 1) + 1;
    g.phase = 'play';
    if (g.kind === 'rps') g.moves = {};
    if (g.kind === 'dice') { g.guesses = {}; g.roll = 0; g.bigSmall = ''; }
    if (g.kind === 'idiom') g.deadline = Date.now() + 5 * 60 * 1000;
  }
  function rpsTally(g) {
    // 两两比较：每人对其余所有人计一次胜负
    const list = Object.values(g.moves || {});
    list.forEach((x) => { if (typeof g.scores[x.uid] !== 'number') g.scores[x.uid] = 0; });
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const r = rpsJudge(a.move, b.move);
        if (r === 'win') { g.scores[a.uid] += 1; g.scores[b.uid] -= 1; }
        else if (r === 'lose') { g.scores[a.uid] -= 1; g.scores[b.uid] += 1; }
      }
    }
    return list.map((x) => ({ uid: x.uid, nick: x.nick, move: x.move, moveName: x.moveName }));
  }
  function diceTally(g) {
    g.roll = 1 + Math.floor(Math.random() * 6);
    g.bigSmall = g.roll >= 4 ? 'big' : 'small';
    const list = Object.values(g.guesses || {});
    list.forEach((x) => { if (typeof g.scores[x.uid] !== 'number') g.scores[x.uid] = 0; });
    return list.map((x) => {
      const win = x.guess === g.bigSmall;
      if (win) g.scores[x.uid] += 1;
      return { uid: x.uid, nick: x.nick, guess: x.guess, guessName: x.guessName, roll: g.roll, win };
    });
  }

  socket.on('game:action', (p, ack) => {
    p = p || {};
    const g = gameById(p.gameId);
    if (!g) return ack && ack({ error: '该游戏已结束' });
    if (!canAccessConv(uid, g.convId)) return ack && ack({ error: '无权参与' });
    if (g.state !== 'open') return ack && ack({ error: '本局已结束' });
    if (!canPlay(g, uid)) return ack && ack({ error: '这是 ' + g.ownerNick + ' 与 ' + g.inviteNick + ' 的 1v1 对局，暂作观战' });
    const push = () => emitToConv(g.convId, 'game:updated', gamePublicBroadcast(g));
    const actName = String(p.act || p.action || '');

    if (g.kind === 'rps') {
      const act = actName === 'reveal' ? 'reveal' : 'play';
      if (act === 'reveal') {
        if (!(g.ownerId === uid || isAdmin(me))) return ack && ack({ error: '只有发起人可以揭晓 / 开始下一轮' });
        if (Object.keys(g.moves || {}).length < 2) return ack && ack({ error: '至少需要 2 人出手后才能揭晓' });
        g.phase = 'reveal';
        g.lastRound = rpsTally(g);
        saveGames(true); push();
        return ack && ack({ ok: true });
      }
      if (g.phase !== 'play') return ack && ack({ error: '本轮已揭晓，请等发起人开始下一轮' });
      const mv = ['rock', 'scissors', 'paper'].includes(p.value) ? p.value : '';
      if (!mv) return ack && ack({ error: '请选择石头 / 剪刀 / 布' });
      g.moves = g.moves || {};
      g.moves[uid] = { uid, nick: me.nick, move: mv, moveName: RPS_NAME[mv], ts: Date.now() };
      // 1v1：两人都出手自动揭晓
      if (g.mode === 'duo' && g.inviteId && g.moves[g.ownerId] && g.moves[g.inviteId]) {
        g.phase = 'reveal'; g.lastRound = rpsTally(g);
      }
      saveGames(true); push();
      return ack && ack({ ok: true });
    }

    if (g.kind === 'dice') {
      const act = actName === 'roll' ? 'roll' : 'guess';
      if (act === 'roll') {
        if (!(g.ownerId === uid || isAdmin(me))) return ack && ack({ error: '只有发起人可以开奖' });
        if (Object.keys(g.guesses || {}).length < 2) return ack && ack({ error: '至少需要 2 人下注后才能开奖' });
        g.phase = 'reveal';
        g.lastRound = diceTally(g);
        saveGames(true); push();
        return ack && ack({ ok: true });
      }
      if (g.phase !== 'play') return ack && ack({ error: '本轮已开奖，请等发起人开始下一轮' });
      const gs = ['big', 'small'].includes(p.value) ? p.value : '';
      if (!gs) return ack && ack({ error: '请选择大（4-6）或小（1-3）' });
      g.guesses = g.guesses || {};
      g.guesses[uid] = { uid, nick: me.nick, guess: gs, guessName: gs === 'big' ? '大' : '小', ts: Date.now() };
      if (g.mode === 'duo' && g.inviteId && g.guesses[g.ownerId] && g.guesses[g.inviteId]) {
        g.phase = 'reveal'; g.lastRound = diceTally(g);
      }
      saveGames(true); push();
      return ack && ack({ ok: true });
    }

    if (g.kind === 'idiom') {
      if (g.deadline && Date.now() > g.deadline) { g.state = 'closed'; saveGames(true); push(); return ack && ack({ error: '本局已超时结束' }); }
      const word = String(p.value || '').trim().replace(/\s/g, '');
      if (!/^[\u4e00-\u9fa5]{4}$/.test(word)) return ack && ack({ error: '请输入 4 个汉字的成语' });
      if (!idiomCanFollow(g.current, word)) return ack && ack({ error: '首字必须与「' + g.current.slice(-1) + '」相同（上一个成语：' + g.current + '）' });
      if ((g.used || []).includes(word)) return ack && ack({ error: '「' + word + '」已经用过了' });
      g.chain = g.chain || []; g.used = g.used || [];
      g.chain.push(word); g.used.push(word); g.current = word;
      g.lastBy = uid; g.lastByName = me.nick;
      g.deadline = Date.now() + 5 * 60 * 1000;
      saveGames(true); push();
      const hint = idiomHint(word);
      return ack && ack({ ok: true, current: word, hint });
    }
    ack && ack({ error: '未知操作' });
  });

  /* 开始下一轮（rps / dice） */
  socket.on('game:next', (p, ack) => {
    const g = gameById(p && p.gameId);
    if (!g) return ack && ack({ error: '该游戏已结束' });
    if (!(g.ownerId === uid || isAdmin(me))) return ack && ack({ error: '只有发起人可以开始下一轮' });
    if (g.state !== 'open') return ack && ack({ error: '本局已结束' });
    if (g.kind !== 'rps' && g.kind !== 'dice') return ack && ack({ error: '该游戏无需开局' });
    newRound(g);
    saveGames(true);
    emitToConv(g.convId, 'game:updated', gamePublicBroadcast(g));
    ack && ack({ ok: true });
  });

  socket.on('game:info', (p, ack) => {
    const g = gameById(p && p.gameId);
    if (!g) return ack && ack({ error: '该游戏已结束' });
    if (!canAccessConv(uid, g.convId)) return ack && ack({ error: '无权查看' });
    if (g.kind === 'idiom' && g.state === 'open' && g.deadline && Date.now() > g.deadline) { g.state = 'closed'; saveGames(true); }
    ack && ack({ ok: true, game: gamePublic(uid)(g) });
  });

  socket.on('game:stop', (p, ack) => {
    const g = gameById(p && p.gameId);
    if (!g) return ack && ack({ error: '该游戏已结束' });
    if (!(g.ownerId === uid || isAdmin(me))) return ack && ack({ error: '只有发起人可以结束本局' });
    g.state = 'closed';
    g.closedAt = Date.now();
    g.closedBy = me.nick;
    saveGames(true);
    emitToConv(g.convId, 'game:updated', gamePublicBroadcast(g));
    ack && ack({ ok: true });
  });

  /* ---------- 一起听 / 一起看（按会话维度） ---------- */
  socket.on('media:add', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有在该会话添加播放链接的权限' });
    if (!settings.room.mediaRoom && !isAdmin(me)) return ack && ack({ error: '管理员已关闭一起看 / 听' });
    if (!isAdmin(me) && !groupMediaAllowed(uid, convId)) return ack && ack({ error: '本群未开放一起看 / 听' });
    if (!isAdmin(me) && !inMediaWindow(convId)) return ack && ack({ error: '当前不在允许播放的时间段（' + mediaWindowText(convId) + '）' });
    const picked = resolvePlayInput(p && p.url);
    if (!picked.url) return ack && ack({ error: '未能从填写的内容中识别出有效的播放地址，请粘贴 m3u8 / MP4 / MP3 直链' });
    if (!picked.direct && !getMediaParsers().length) {
      return ack && ack({ error: '识别到的是网页地址而不是播放地址：请粘贴 m3u8 / MP4 直链；若要直接填影片页面地址，请先让管理员在后台「一起看 / 听 → 影视采集 / 解析接口」添加解析接口' });
    }
    const url = picked.url;
    const r = roomOf(convId);
    const needReview = String(convId).startsWith('g:') && convId !== 'g:' + HALL_ID && !isAdmin(me);
    const item = {
      id: rid('v_', 4), url,
      title: String((p && p.title) || '').trim() || decodeName(url),
      kind: picked.direct ? detectKind(url) : 'page', addedBy: uid, ts: Date.now(),
      status: needReview ? 'pending' : 'approved',
    };
    r.playlist.push(item);
    roomSave(convId);
    emitMediaState(convId);
    ack && ack({ ok: true, item, direct: picked.direct, warn: picked.direct ? '' : '已添加网页地址，播放时会自动依次尝试解析接口' });
  });

  socket.on('media:remove', (p, ack) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有权限删除播放链接' });
    const r = roomOf(convId);
    if (!r) return ack && ack({ error: '会话不存在' });
    r.playlist = r.playlist.filter((i) => i.id !== (p && p.itemId));
    if (r.current === (p && p.itemId)) { r.current = null; r.playback = newPlayback(); }
    roomSave(convId);
    emitMediaState(convId);
    ack && ack({ ok: true });
  });

  /* 修改已添加的片源（链接 / 标题） */
  socket.on('media:edit', (p, ack) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有权限修改播放链接' });
    const r = roomOf(convId);
    if (!r) return ack && ack({ error: '会话不存在' });
    const item = (r.playlist || []).find((i) => i.id === (p && p.itemId));
    if (!item) return ack && ack({ error: '播放链接不存在' });
    if (p.url != null) {
      const picked = resolvePlayInput(p.url);
      if (!picked.url) return ack && ack({ error: '请填写有效的播放直链（http/https 的 m3u8 / mp4 / mp3 地址）' });
      if (!picked.direct && !getMediaParsers().length) {
        return ack && ack({ error: '识别到的是网页地址而不是播放地址：请粘贴 m3u8 / MP4 直链，或先让管理员在后台添加解析接口' });
      }
      item.url = picked.url;
      item.kind = picked.direct ? detectKind(picked.url) : 'page';
    }
    if (p.title != null) item.title = String(p.title).trim().slice(0, 120) || item.title;
    item.editedAt = Date.now();
    roomSave(convId);
    emitMediaState(convId);
    ack && ack({ ok: true, item });
  });

  socket.on('media:select', (p, ack) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有权限切换播放内容' });
    const r = roomOf(convId);
    if (!r) return ack && ack({ error: '会话不存在' });
    const item = (r.playlist || []).find((i) => i.id === (p && p.itemId));
    if (!item) return ack && ack({ error: '播放链接不存在' });
    if (item.status === 'pending' && !isAdmin(me)) return ack && ack({ error: '该片源待管理员审核通过后才能播放' });
    if (!isAdmin(me) && !groupMediaAllowed(uid, convId)) return ack && ack({ error: '本群未开放一起看 / 听' });
    if (!isAdmin(me) && !inMediaWindow(convId)) return ack && ack({ error: '当前不在允许播放的时间段（' + mediaWindowText(convId) + '）' });
    r.current = item.id;
    r.playback = { state: 'playing', time: Number(p && p.time) || 0, updatedAt: Date.now() };
    roomSave(convId);
    emitMediaState(convId);
    ack && ack({ ok: true });
  });

  socket.on('media:control', (p, ack) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有权限控制播放' });
    const r = roomOf(convId);
    if (!r || !r.current) return ack && ack({ error: '当前没有正在播放的内容' });
    if (p.action === 'play' && !isAdmin(me) && !groupMediaAllowed(uid, convId)) return ack && ack({ error: '本群未开放一起看 / 听' });
    if (p.action === 'play' && !isAdmin(me) && !inMediaWindow(convId)) return ack && ack({ error: '当前不在允许播放的时间段（' + mediaWindowText(convId) + '）' });
    const t = Number(p && p.time) || 0;
    if (p.action === 'play') r.playback = { state: 'playing', time: t, updatedAt: Date.now() };
    else if (p.action === 'pause') r.playback = { state: 'paused', time: t, updatedAt: Date.now() };
    else if (p.action === 'seek') r.playback = { state: r.playback.state, time: t, updatedAt: Date.now() };
    else return ack && ack({ error: '不支持的操作' });
    roomSave(convId);
    emitMediaState(convId);
    ack && ack({ ok: true });
  });

  socket.on('media:ended', (p) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return;
    const r = roomOf(convId);
    if (!r || r.current !== (p && p.itemId)) return;
    advanceMedia(convId, r.current);
  });

  socket.on('media:mode', (p, ack) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有权限修改播放形式' });
    const mode = ['sequence', 'loop', 'shuffle'].includes(p && p.mode) ? p.mode : 'sequence';
    const r = roomOf(convId);
    if (!r) return ack && ack({ error: '会话不存在' });
    r.mode = mode;
    roomSave(convId);
    emitMediaState(convId);
    ack && ack({ ok: true });
  });

  socket.on('media:watermark', (p, ack) => {
    const convId = p && p.convId;
    if (!canControlMedia(uid, convId)) return ack && ack({ error: '你没有权限设置播放水印' });
    const r = roomOf(convId);
    if (!r) return ack && ack({ error: '会话不存在' });
    const isHall = String(convId) === 'g:' + HALL_ID;
    if (isHall) {
      // 大厅：保存全局水印模板（后台「播放形式与播放水印」）
      r.watermark = {
        enabled: !!(p && p.enabled) || !!String((p && p.image) || '').trim() || !!String((p && p.text) || '').trim(),
        text: String((p && p.text) || '').slice(0, 60),
        image: String((p && p.image) || '').slice(0, 300),
      };
    } else {
      // 群聊 / 私聊：只允许开关水印，文字与图片统一采用后台模板
      const t = hallWatermarkTemplate();
      r.watermark = { enabled: !!(p && p.enabled), text: t.text, image: t.image };
    }
    roomSave(convId);
    if (isHall) {
      // 模板变更：同步刷新所有会话的播放水印
      groups.map((g) => 'g:' + g.id).concat(Object.keys(mediaRooms)).forEach((id) => emitMediaState(id));
    } else {
      emitMediaState(convId);
    }
    ack && ack({ ok: true });
  });

  socket.on('media:sync', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    socket.emit('media:state', mediaStatePayload(convId));
    ack && ack({ ok: true });
  });

  /* ---------- 共享屏幕 ---------- */
  socket.on('share:start', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    if (!settings.room.screenShare && !isAdmin(me)) return ack && ack({ error: '管理员已关闭共享屏幕' });
    if (!canShareTo(uid, convId)) return ack && ack({ error: '你没有向该会话共享屏幕的权限（群仅群主、大厅仅管理员可共享）' });
    if (shareSessions.has(convId)) endShare(convId, '发起者开始了新的共享');
    shareSessions.set(convId, { from: uid, ts: Date.now() });
    emitToConv(convId, 'share:start', { convId, from: pub(me), ip: socketIp(socket), ts: Date.now() }, socket.id);
    socket.emit('share:started', { convId });
    ack && ack({ ok: true });
  });

  socket.on('share:frame', (p) => {
    const convId = p && p.convId;
    const s = shareSessions.get(convId);
    if (!s || s.from !== uid) return;
    socket.to(shareRoom(convId)).emit('share:frame', { convId, data: p.data, w: p.w, h: p.h });
  });

  socket.on('share:stop', (p) => {
    const convId = p && p.convId;
    const s = shareSessions.get(convId);
    if (!s || s.from !== uid) return;
    endShare(convId, '共享者已停止共享');
  });

  socket.on('share:watch', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId)) return ack && ack({ error: '无权访问该会话' });
    if (p && p.on === false) {
      socket.leave(shareRoom(convId));
      ack && ack({ ok: true });
      return;
    }
    socket.join(shareRoom(convId));
    const s = shareSessions.get(convId);
    const from = s ? userById(s.from) : null;
    ack && ack({ ok: true, active: !!s, from: pub(from) });
  });

  /* ---------- 群会议模式（仅群主可发起，多人音视频 mesh） ---------- */
  socket.on('meeting:start', (p, ack) => {
    const gid = p && p.groupId;
    const g = groups.find((x) => x.id === gid);
    if (!g) return ack && ack({ error: '群不存在' });
    if (g.ownerId !== uid && !isAdmin(me)) return ack && ack({ error: '只有群主可以发起会议' });
    const kind = (p && p.kind === 'audio') ? 'audio' : 'video';
    meetings.set('g:' + gid, { host: uid, kind, participants: [uid], ts: Date.now() });
    io.to(convRoom('g:' + gid)).emit('meeting:started', { groupId: gid, host: pub(me), kind, participants: [pub(me)] });
    ack && ack({ ok: true, kind });
  });

  socket.on('meeting:join', (p, ack) => {
    const gid = p && p.groupId;
    if (!isMember(gid, uid)) return ack && ack({ error: '你不是本群成员' });
    const mt = meetings.get('g:' + gid);
    if (!mt) return ack && ack({ error: '会议尚未开始' });
    if (!mt.participants.includes(uid)) mt.participants.push(uid);
    const others = mt.participants.filter((x) => x !== uid).map(userById).map(pub).filter(Boolean);
    io.to(convRoom('g:' + gid)).emit('meeting:joined', {
      groupId: gid, user: pub(me),
      participants: mt.participants.map(userById).map(pub).filter(Boolean),
    });
    ack && ack({ ok: true, host: mt.host, kind: mt.kind, others });
  });

  socket.on('meeting:leave', (p) => {
    const gid = p && p.groupId;
    const mt = meetings.get('g:' + gid);
    if (!mt) return;
    mt.participants = mt.participants.filter((x) => x !== uid);
    io.to(convRoom('g:' + gid)).emit('meeting:left', { groupId: gid, user: pub(me), participants: mt.participants.slice() });
    if (!mt.participants.length) meetings.delete('g:' + gid);
  });

  socket.on('meeting:end', (p, ack) => {
    const gid = p && p.groupId;
    const g = groups.find((x) => x.id === gid);
    const mt = meetings.get('g:' + gid);
    if (!mt) return ack && ack({ ok: true });
    if (mt.host !== uid && !isAdmin(me) && !(g && g.ownerId === uid)) {
      return ack && ack({ error: '只有群主可以结束会议' });
    }
    meetings.delete('g:' + gid);
    io.to(convRoom('g:' + gid)).emit('meeting:ended', { groupId: gid, by: pub(me) });
    ack && ack({ ok: true });
  });

  socket.on('meeting:signal', (p) => {
    if (!p || !p.toUid) return;
    sendToUid(p.toUid, 'meeting:signal', { groupId: p.groupId, from: uid, data: p.data });
  });

  /* ---------- 私聊双人音视频通话 ---------- */
  socket.on('call:invite', (p, ack) => {
    const convId = p && p.convId;
    if (!canAccessConv(uid, convId) || !String(convId).startsWith('p:')) {
      return ack && ack({ error: '仅支持私聊通话' });
    }
    const parts = String(convId).split(':');
    const peer = parts[1] === uid ? parts[2] : parts[1];
    if (!peer || isBot(peer)) return ack && ack({ error: '对方不支持通话' });
    const kind = (p && p.kind === 'video') ? 'video' : 'audio';
    calls.set(convId, { from: uid, kind, state: 'ringing', ts: Date.now() });
    sendToUid(peer, 'call:incoming', { convId, from: pub(me), kind });
    ack && ack({ ok: true });
  });

  socket.on('call:accept', (p) => {
    const convId = p && p.convId;
    const c = calls.get(convId);
    if (!c) return;
    c.state = 'active';
    sendToUid(c.from, 'call:accepted', { convId, kind: c.kind });
  });

  socket.on('call:reject', (p) => {
    const convId = p && p.convId;
    const c = calls.get(convId);
    if (!c) return;
    calls.delete(convId);
    sendToUid(c.from, 'call:rejected', { convId });
  });

  socket.on('call:signal', (p) => {
    if (!p || !p.toUid) return;
    sendToUid(p.toUid, 'call:signal', { convId: p.convId, from: uid, data: p.data });
  });

  socket.on('call:end', (p) => {
    const convId = p && p.convId;
    const c = calls.get(convId);
    if (!c) return;
    calls.delete(convId);
    const parts = String(convId).split(':');
    const other = (c.from === uid) ? (parts[1] === uid ? parts[2] : parts[1]) : c.from;
    sendToUid(other, 'call:ended', { convId });
  });

  /* ============================ 商店 ============================ */
  /* 用户端：拉取商店（开关 / 收单账号 / 分类 / 物品 / 本机IP绑定 / 我的订单） */
  socket.on('shop:get', (p, ack) => {
    if (!shopEnabled() && !isAdmin(me)) return ack && ack({ error: '商店暂未开启' });
    ack && ack(shopPublicView(me, socketIp(socket), socket.data.deviceId));
  });

  /* 用户端：下单（物品 [{id, qty}] + 备注），下单即冻结库存，删除订单时回补 */
  socket.on('shop:order', (p, ack) => {
    p = p || {};
    if (!shopEnabled()) return ack && ack({ error: '商店暂未开启' });
    const rows = Array.isArray(p.items) ? p.items : [];
    const picked = [];
    let total = 0;
    for (const r of rows) {
      const it = shop.items.find((x) => x.id === r.id && !x.deleted);
      const qty = Math.max(1, Math.min(999, parseInt(r.qty, 10) || 0));
      if (!it || !qty) continue;
      if (qty > Number(it.stock)) return ack && ack({ error: '「' + it.name + '」库存不足（剩 ' + it.stock + '）' });
      picked.push({ it, qty });
      total += (Number(it.price) || 0) * qty;
    }
    if (!picked.length) return ack && ack({ error: '请先选择商品' });
    /* 扣减库存 */
    picked.forEach(({ it, qty }) => { it.stock = Math.max(0, Number(it.stock) - qty); });
    const now = Date.now();
    const ymd = new Date(now);
    const ds = ymd.getFullYear() + String(ymd.getMonth() + 1).padStart(2, '0') + String(ymd.getDate()).padStart(2, '0');
    const order = {
      id: rid('o_', 8),
      no: 'SP' + ds + String(now).slice(-6),
      ts: now,
      userId: me.id, account: me.account, nick: me.nick,
      ip: socketIp(socket),
      deviceId: socket.data.deviceId || '',
      deviceName: deviceNameOf(socket.data.deviceId) || '',
      bind: shopBindForView(me, socketIp(socket), socket.data.deviceId),
      items: picked.map(({ it, qty }) => ({ id: it.id, name: it.name, spec: it.spec, price: Number(it.price) || 0, qty })),
      total: Math.round(total * 100) / 100,
      remark: String(p.remark || '').trim().slice(0, 200),
      payMethod: '',         // ''=未选择 / online=用户已点支付完成（凭收款码）/ cash=现金支付（送到再付）
      payTs: 0,
      paid: false,           // 是否已收款（在线单确认到账 / 现金单管理员点「已收款」后置 true）
      status: 'pending',     // pending 待确认待收款 -> confirmed 已接单 -> delivering 配送中 -> received 已收货待收款 -> done 已完成；cancelled / revoked
      confirmerId: '', confirmerName: '', confirmTs: 0,
      dispatcherName: '', dispatchTs: 0,
      receiptTs: 0, doneTs: 0,
    };
    shop.orders.push(order);
    saveShop(true);
    users.filter((u) => u.role === 'admin').forEach((a) => sendToUid(a.id, 'shop:order:new', shopOrderView(order)));
    emitShopChanged();
    ack && ack({ ok: true, order });
  });

  /* 用户端：我的订单 */
  socket.on('shop:myOrders', (p, ack) => {
    ack && ack({ myOrders: shop.orders.filter((o) => o.userId === me.id).slice(-100).reverse().map(shopOrderView) });
  });

  /* 用户端：选择支付方式（在线支付完成 / 现金支付） */
  socket.on('shop:pay', (p, ack) => {
    p = p || {};
    const o = shop.orders.find((x) => x.id === p.id && x.userId === me.id);
    if (!o) return ack && ack({ error: '订单不存在' });
    if ((o.status || 'pending') !== 'pending') return ack && ack({ error: '该订单已处理，无法修改支付方式' });
    const method = p.method === 'cash' ? 'cash' : 'online';
    if (method === 'online' && me.flags && me.flags.payOnlineBlocked) {
      return ack && ack({ error: '因此前存在未实际到账却点击「支付完成」的记录，你已被限制使用在线支付，请选择「现金支付」或联系管理员' });
    }
    o.payMethod = method;
    o.payTs = Date.now();
    saveShop(true);
    users.filter((u) => u.role === 'admin').forEach((a) => sendToUid(a.id, 'shop:order:paid', shopOrderView(o)));
    emitShopChanged();
    ack && ack({ ok: true, order: shopOrderView(o) });
  });

  /* 用户端：取消自己的待确认订单（回补库存） */
  socket.on('shop:cancel', (p, ack) => {
    p = p || {};
    const o = shop.orders.find((x) => x.id === p.id && x.userId === me.id);
    if (!o) return ack && ack({ error: '订单不存在' });
    if ((o.status || 'pending') !== 'pending') return ack && ack({ error: '仅待确认订单可自行取消' });
    o.items.forEach((r) => {
      const it = shop.items.find((x) => x.id === r.id);
      if (it) it.stock = Number(it.stock || 0) + Number(r.qty || 0);
    });
    o.status = 'cancelled';
    o.cancelTs = Date.now();
    o.cancelBy = me.nick;
    saveShop(true);
    emitShopChanged();
    users.filter((u) => u.role === 'admin').forEach((a) => sendToUid(a.id, 'shop:order:cancelled', shopOrderView(o)));
    ack && ack({ ok: true, order: o });
  });

  /* 用户端：确认收货（配送中 -> 已收款则完成，未收款则转待收款） */
  socket.on('shop:receipt', (p, ack) => {
    p = p || {};
    const o = shop.orders.find((x) => x.id === p.id && x.userId === me.id);
    if (!o) return ack && ack({ error: '订单不存在' });
    if ((o.status || '') !== 'delivering') return ack && ack({ error: '订单不在配送中，无法确认收货' });
    o.receiptTs = Date.now();
    if (o.paid) { o.status = 'done'; o.doneTs = Date.now(); }
    else { o.status = 'received'; }
    saveShop(true);
    emitShopChanged();
    users.filter((u) => u.role === 'admin').forEach((a) => sendToUid(a.id, 'shop:order:paid', shopOrderView(o)));
    ack && ack({ ok: true, order: shopOrderView(o) });
  });

  /* ---------- 商店管理端 ---------- */
  socket.on('admin:shop:get', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    ack && ack(shopAdminView());
  });

  /* 设备档案：列出 / 改名 / 绑定机号房间 / 清除（同一路由出口下区分每台设备） */
  socket.on('admin:devices:get', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    ack && ack({ devices: deviceListView() });
  });
  socket.on('admin:devices:set', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    const did = normDid(p.deviceId);
    if (!did || !devices[did]) return ack && ack({ error: '设备不存在（请让该设备刷新页面后重试）' });
    const d = devices[did];
    if (p.action === 'remove') {
      delete devices[did];
      shop.binds = shop.binds.filter((b) => !(b.deviceId && b.deviceId === did));
    } else {
      if (p.name != null) d.name = String(p.name || '').trim().slice(0, 40);
      if (p.machine != null) d.machine = String(p.machine || '').trim().slice(0, 40);
      if (p.room != null) d.room = String(p.room || '').trim().slice(0, 40);
      const exist = shop.binds.find((b) => b.deviceId && b.deviceId === did);
      const rec = { deviceId: did, name: d.name, machine: d.machine, room: d.room, ip: normIpCmp(d.tcpIp) };
      if (exist) Object.assign(exist, rec); else shop.binds.push(rec);
    }
    saveDevices(true); saveShop(true);
    emitShopChanged();
    ack && ack({ ok: true, devices: deviceListView() });
  });

  /* IP 绑定：IP -> 机号 / 房间号 */
  socket.on('admin:shop:bind', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    const did = normDid(p.deviceId);
    const ip = String(p.ip || '').trim().slice(0, 60);
    if (p.action === 'remove') {
      if (did) {
        shop.binds = shop.binds.filter((b) => !(b.deviceId && b.deviceId === did));
        if (devices[did]) { devices[did].machine = ''; devices[did].room = ''; }
      } else {
        if (!ip) return ack && ack({ error: 'IP 不能为空' });
        shop.binds = shop.binds.filter((b) => !(!b.deviceId && b.ip === ip));
      }
    } else {
      const machine = String(p.machine || '').trim().slice(0, 40);
      const room = String(p.room || '').trim().slice(0, 40);
      if (did) {
        /* 按设备绑定：写入设备档案（设备名 / 机号 / 房间号），并同步到绑定表 */
        const d = deviceRec(did);
        if (p.name != null) d.name = String(p.name || '').trim().slice(0, 40);
        d.machine = machine; d.room = room;
        if (!d.account) d.account = me.account;
        if (!d.nick) d.nick = me.nick;
        const exist = shop.binds.find((b) => b.deviceId && b.deviceId === did);
        const rec = { deviceId: did, name: d.name, machine, room, ip: normIpCmp(d.tcpIp) };
        if (exist) Object.assign(exist, rec); else shop.binds.push(rec);
      } else {
        if (!ip) return ack && ack({ error: 'IP 不能为空' });
        const exist = shop.binds.find((b) => !b.deviceId && b.ip === ip);
        const rec = { ip, machine, room };
        if (exist) Object.assign(exist, rec); else shop.binds.push(rec);
      }
    }
    saveShop(true); saveDevices(true);
    emitShopChanged();
    ack && ack({ ok: true, binds: shop.binds.slice(), devices: deviceListView() });
  });

  /* 物品分类 */
  socket.on('admin:shop:category', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    const name = String(p.name || '').trim().slice(0, 20);
    if (p.action === 'remove') {
      shop.categories = shop.categories.filter((c) => c !== name);
    } else {
      if (!name) return ack && ack({ error: '分类名称不能为空' });
      if (!shop.categories.includes(name)) shop.categories.push(name);
    }
    saveShop(true);
    emitShopChanged();
    ack && ack({ ok: true, categories: shop.categories.slice() });
  });

  /* 物品：保存（新增/编辑）、单个删除、批量删除（软删除） */
  socket.on('admin:shop:item', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    if (p.action === 'batchRemove') {
      const ids = new Set(Array.isArray(p.ids) ? p.ids : []);
      shop.items.forEach((it) => { if (ids.has(it.id)) it.deleted = true; });
    } else if (p.action === 'remove') {
      const it = shop.items.find((x) => x.id === p.id);
      if (it) it.deleted = true;
    } else {
      const it = (p.item && p.item) || {};
      const name = String(it.name || '').trim().slice(0, 40);
      if (!name) return ack && ack({ error: '物品名称不能为空' });
      const price = Math.max(0, Number(it.price) || 0);
      const stock = Math.max(0, parseInt(it.stock, 10) || 0);
      const rec = {
        category: String(it.category || '').trim().slice(0, 20) || '其他',
        name,
        spec: String(it.spec || '').trim().slice(0, 40),
        price: Math.round(price * 100) / 100,
        stock,
        note: String(it.note || '').trim().slice(0, 100),
      };
      if (!shop.categories.includes(rec.category)) shop.categories.push(rec.category);
      if (p.action === 'edit') {
        const old = shop.items.find((x) => x.id === p.id);
        if (!old) return ack && ack({ error: '物品不存在' });
        old.category = rec.category; old.name = rec.name; old.spec = rec.spec;
        old.price = rec.price; old.stock = rec.stock; old.note = rec.note; old.deleted = false;
      } else {
        shop.items.push(Object.assign({ id: rid('it_', 6), deleted: false }, rec));
      }
    }
    saveShop(true);
    emitShopChanged();
    ack && ack({ ok: true, items: shop.items.slice(), categories: shop.categories.slice() });
  });

  /* 订单：确认接单 / 取消（待确认）/ 撤销（已确认）/ 删除 */
  socket.on('admin:shop:order', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    const o = shop.orders.find((x) => x.id === p.id);
    if (!o) return ack && ack({ error: '订单不存在' });
    const st = o.status || 'pending';
    const restoreStock = () => {
      o.items.forEach((r) => {
        const it = shop.items.find((x) => x.id === r.id);
        if (it) it.stock = Number(it.stock || 0) + Number(r.qty || 0);
      });
    };
    if (p.action === 'confirm') {
      // 在线支付单=确认收款（已到账）；现金单=确认订单（未收款，送到再付）
      if (st === 'cancelled' || st === 'revoked') return ack && ack({ error: '该订单已取消 / 撤销，无法确认' });
      if (st !== 'pending') return ack && ack({ error: '该订单已处理，无需重复确认' });
      o.status = 'confirmed';
      o.confirmerId = me.id;
      o.confirmerName = me.nick;
      o.confirmTs = Date.now();
      if (o.payMethod === 'online') {
        o.paid = true;
        // 在线支付确认到账：解除该用户可能存在的支付限制
        const buyer = users.find((u) => u.id === o.userId);
        if (buyer) { buyer.flags = buyer.flags || {}; buyer.flags.payOnlineBlocked = false; saveUsers(true); }
      } else {
        o.paid = false;
      }
    } else if (p.action === 'dispatch') {
      // 开始配送
      if (st !== 'confirmed') return ack && ack({ error: '仅已接单订单可开始配送' });
      o.status = 'delivering';
      o.dispatcherName = me.nick;
      o.dispatchTs = Date.now();
    } else if (p.action === 'collect') {
      // 现金单已收款 -> 完成
      if (st !== 'delivering' && st !== 'received') return ack && ack({ error: '仅配送中 / 待收款订单可确认收款' });
      o.paid = true;
      o.status = 'done';
      o.doneTs = Date.now();
      if (!o.confirmTs) { o.confirmTs = Date.now(); o.confirmerId = me.id; o.confirmerName = me.nick; }
    } else if (p.action === 'cancel') {
      if (st !== 'pending') return ack && ack({ error: '已接单订单请使用「撤销」' });
      if (st === 'cancelled' || st === 'revoked') return ack && ack({ error: '该订单已取消 / 撤销' });
      // 用户点了「支付完成」却被管理员取消：判定未实际到账，封禁该用户的在线支付
      if (o.payMethod === 'online') {
        const buyer = users.find((u) => u.id === o.userId);
        if (buyer) {
          buyer.flags = buyer.flags || {};
          buyer.flags.payOnlineBlocked = true;
          buyer.flags.payBlockTs = Date.now();
          buyer.flags.payBlockOrder = o.no;
          saveUsers(true);
        }
      }
      restoreStock();
      o.status = 'cancelled';
      o.cancelTs = Date.now();
      o.cancelBy = me.nick;
    } else if (p.action === 'revoke') {
      if (st !== 'confirmed' && st !== 'delivering' && st !== 'received') return ack && ack({ error: '仅已接单未完成的订单可撤销' });
      restoreStock();
      o.status = 'revoked';
      o.revokeTs = Date.now();
      o.revokeBy = me.nick;
    } else if (p.action === 'remove') {
      if (st === 'pending' || st === 'confirmed' || st === 'delivering' || st === 'received') restoreStock();
      shop.orders = shop.orders.filter((x) => x.id !== p.id);
    }
    saveShop(true);
    emitShopChanged();
    ack && ack({ ok: true, orders: shop.orders.slice().reverse().map(shopOrderView) });
  });

  /* 管理员解除某用户的在线支付限制 */
  socket.on('admin:shop:unblockPay', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    const u = users.find((x) => x.id === (p && p.userId));
    if (!u) return ack && ack({ error: '用户不存在' });
    u.flags = u.flags || {};
    u.flags.payOnlineBlocked = false;
    saveUsers(true);
    ack && ack({ ok: true });
  });

  /* 费用管理：统计某日期段内已确认订单的费用，并按确认人（收单人）分组 */
  socket.on('admin:shop:fee', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    const day0 = (d) => { const x = new Date(d + 'T00:00:00'); return isNaN(x) ? null : x.getTime(); };
    const fromTs = p.from ? day0(p.from) : 0;
    let toTs = p.to ? day0(p.to) + 24 * 3600 * 1000 - 1 : Date.now() + 1e12;
    if (!fromTs || !toTs) return ack && ack({ error: '日期格式不正确' });
    const paidOf = (o) => (o.paid === true) || (o.paid == null && o.status === 'confirmed' && o.payMethod !== 'cash');
    const rows = shop.orders.filter((o) => paidOf(o) && o.confirmTs >= fromTs && o.confirmTs <= toTs);
    const byConfirmer = {};
    let total = 0;
    rows.forEach((o) => {
      const key = o.confirmerName || '未记录';
      if (!byConfirmer[key]) byConfirmer[key] = { confirmer: key, count: 0, amount: 0 };
      byConfirmer[key].count += 1;
      byConfirmer[key].amount += Number(o.total) || 0;
      total += Number(o.total) || 0;
    });
    Object.values(byConfirmer).forEach((x) => { x.amount = Math.round(x.amount * 100) / 100; });
    ack && ack({
      ok: true,
      from: p.from || '', to: p.to || '',
      count: rows.length,
      total: Math.round(total * 100) / 100,
      byConfirmer: Object.values(byConfirmer).sort((a, b) => b.amount - a.amount),
      orders: rows.slice().reverse().map(shopOrderView),
    });
  });

  /* 历史账单查询：按订单时间 / 状态 / 关键字（订单号、用户名、账号、IP）检索 */
  socket.on('admin:shop:history', (p, ack) => {
    if (!isAdmin(me)) return ack && ack({ error: '需要管理员权限' });
    p = p || {};
    const day0 = (d) => { const x = new Date(d + 'T00:00:00'); return isNaN(x) ? null : x.getTime(); };
    const fromTs = p.from ? day0(p.from) : 0;
    const toTs = p.to ? day0(p.to) + 24 * 3600 * 1000 - 1 : Date.now() + 1e12;
    if (!fromTs || !toTs) return ack && ack({ error: '日期格式不正确' });
    const st = ['all', 'pending', 'confirmed', 'delivering', 'received', 'done', 'cancelled', 'revoked'].indexOf(p.status) >= 0 ? p.status : 'all';
    const kw = String(p.kw || '').trim().toLowerCase();
    let rows = shop.orders.filter((o) => o.ts >= fromTs && o.ts <= toTs);
    if (st !== 'all') rows = rows.filter((o) => (o.status || 'pending') === st);
    if (kw) rows = rows.filter((o) => {
      const b = shopBindForView(null, o.ip, o.deviceId) || o.bind || {};
      return [o.no, o.account, o.nick, o.ip, o.deviceId, deviceNameOf(o.deviceId), b.machine, b.room]
        .some((v) => String(v == null ? '' : v).toLowerCase().indexOf(kw) >= 0);
    });
    const byStatus = {};
    let confirmedTotal = 0;
    rows.forEach((o) => {
      const k = o.status || 'pending';
      if (!byStatus[k]) byStatus[k] = { count: 0, amount: 0 };
      byStatus[k].count += 1;
      byStatus[k].amount += Number(o.total) || 0;
      if (k !== 'pending' && k !== 'cancelled' && k !== 'revoked') confirmedTotal += Number(o.total) || 0;
    });
    Object.keys(byStatus).forEach((k) => { byStatus[k].amount = Math.round(byStatus[k].amount * 100) / 100; });
    ack && ack({
      ok: true, from: p.from || '', to: p.to || '', status: st, kw: p.kw || '',
      count: rows.length, total: Math.round(confirmedTotal * 100) / 100,
      byStatus, orders: rows.slice().reverse().map(shopOrderView),
    });
  });

  /* ---------- 管理员功能 ---------- */
  const requireAdmin = (ack) => {
    if (!isAdmin(me)) { ack && ack({ error: '需要管理员权限' }); return false; }
    return true;
  };
  const dropSessionsOf = (targetUid) => {
    let changed = false;
    for (const t of Object.keys(sessions)) {
      if (sessions[t].uid === targetUid) { delete sessions[t]; changed = true; }
    }
    if (changed) saveSessions();
  };
  const kickUser = (targetUid, reason) => {
    dropSessionsOf(targetUid);
    for (const sid of [...socketsOf(targetUid)]) {
      const s = io.sockets.sockets.get(sid);
      if (s) { s.emit('admin:kicked', { reason: reason || '管理员已将你下线' }); s.disconnect(true); }
    }
  };

  socket.on('admin:overview', (p, ack) => {
    if (!requireAdmin(ack)) return;
    ack && ack(adminSnapshot());
  });

  socket.on('admin:ban', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    if (isAdmin(target)) return ack && ack({ error: '不能禁言管理员账号' });
    target.banned = !!(p && p.banned);
    saveUsers(true);
    io.emit('users:list', users.map(pub));
    sendToUid(target.id, 'admin:banned', { banned: target.banned });
    ack && ack({ ok: true });
  });

  socket.on('admin:kick', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    if (target.id === uid) return ack && ack({ error: '无需让自己下线' });
    kickUser(target.id);
    ack && ack({ ok: true });
  });

  socket.on('admin:setRole', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    const role = (p && p.role) === 'admin' ? 'admin' : 'user';
    if (target.id === uid && role !== 'admin') return ack && ack({ error: '不能取消自己的管理员身份' });
    if (target.builtin && role !== 'admin') return ack && ack({ error: '内置管理员账号不可降级' });
    target.role = role;
    target.banned = false;
    saveUsers(true);
    io.emit('users:list', users.map(pub));
    sendToUid(target.id, 'admin:roleChanged', { role });
    ack && ack({ ok: true });
  });

  socket.on('admin:resetPwd', async (p, ack) => {
    if (!requireAdmin(ack)) return;
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    const pwd = String((p && p.password) || '');
    if (pwd.length < 4) return ack && ack({ error: '新密码至少 4 位' });
    target.passHash = await bcrypt.hash(pwd, 10);
    saveUsers(true);
    if (target.id !== uid) sendToUid(target.id, 'admin:pwdChanged', {});
    ack && ack({ ok: true });
  });

  socket.on('admin:addUser', async (p, ack) => {
    if (!requireAdmin(ack)) return;
    p = p || {};
    const account = String(p.account || '').trim();
    const nick = String(p.nick || '').trim() || account;
    const pwd = String(p.password || '');
    if (!/^[A-Za-z0-9_]{3,20}$/.test(account)) return ack && ack({ error: '账号需为 3-20 位字母、数字或下划线' });
    if (nick.length > 20) return ack && ack({ error: '昵称不超过 20 个字符' });
    if (pwd.length < 4) return ack && ack({ error: '密码至少 4 位' });
    if (users.some((u) => u.account.toLowerCase() === account.toLowerCase())) {
      return ack && ack({ error: '该账号已存在' });
    }
    const user = {
      id: rid('u_', 4), account, nick,
      passHash: await bcrypt.hash(pwd, 10), createdAt: Date.now(),
      role: p.role === 'admin' ? 'admin' : 'user', banned: false, profile: {}, avatar: '',
    };
    users.push(user);
    const g = ensureHall();
    if (!g.members.includes(user.id)) g.members.push(user.id);
    saveUsers(true); saveGroups();
    io.emit('users:list', users.map(pub));
    ack && ack({ ok: true, userId: user.id });
  });

  socket.on('admin:delUser', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    if (target.builtin) return ack && ack({ error: '内置管理员账号不可删除' });
    if (target.id === uid) return ack && ack({ error: '不能删除自己的账号' });
    kickUser(target.id);
    users = users.filter((u) => u.id !== target.id);
    groups.forEach((g) => {
      g.members = g.members.filter((x) => x !== target.id);
      g.muted = (g.muted || []).filter((x) => x !== target.id);
    });
    saveUsers(true); saveGroups();
    io.emit('users:list', users.map(pub));
    ack && ack({ ok: true });
  });

  socket.on('admin:delGroup', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const gid = p && p.groupId;
    if (gid === HALL_ID) return ack && ack({ error: '公共大厅不可解散' });
    const g = groups.find((x) => x.id === gid);
    if (!g) return ack && ack({ error: '群不存在' });
    io.to(convRoom('g:' + gid)).emit('group:removed', { groupId: gid });
    io.in(convRoom('g:' + gid)).socketsLeave(convRoom('g:' + gid));
    groups = groups.filter((x) => x.id !== gid);
    saveGroups();
    ack && ack({ ok: true });
  });

  socket.on('admin:renameGroup', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const g = groups.find((x) => x.id === (p && p.groupId));
    if (!g) return ack && ack({ error: '群组不存在' });
    const name = String((p && p.name) || '').trim().slice(0, 24);
    if (!name) return ack && ack({ error: '群名称不能为空' });
    g.name = name;
    saveGroups();
    io.to(convRoom('g:' + g.id)).emit('group:update', pubGroup(g));
    ack && ack({ ok: true });
  });

  socket.on('admin:groupMute', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const g = groups.find((x) => x.id === (p && p.groupId));
    if (!g) return ack && ack({ error: '群不存在' });
    const target = userById(p && p.userId);
    if (!target) return ack && ack({ error: '用户不存在' });
    g.muted = g.muted || [];
    if (p && p.muted) { if (!g.muted.includes(target.id)) g.muted.push(target.id); }
    else g.muted = g.muted.filter((x) => x !== target.id);
    saveGroups();
    io.to(convRoom('g:' + g.id)).emit('group:update', pubGroup(g));
    ack && ack({ ok: true });
  });

  socket.on('admin:groupPerm', (p, ack) => {
    if (!requireAdmin(ack)) return;
    p = p || {};
    const g = groups.find((x) => x.id === p.groupId);
    if (!g) return ack && ack({ error: '群组不存在' });
    if (!GROUP_PERM_KEYS.includes(p.key)) return ack && ack({ error: '未知权限项' });
    g.perms = Object.assign({}, normGroupPerms(g.perms), { [p.key]: !!p.value });
    saveGroups();
    io.to(convRoom('g:' + g.id)).emit('group:update', pubGroup(g));
    ack && ack({ ok: true, perms: g.perms });
  });

  socket.on('admin:reportStatus', (p, ack) => {
    if (!requireAdmin(ack)) return;
    p = p || {};
    if (p.action === 'remove') {
      reports = reports.filter((r) => r.id !== p.id);
    } else {
      const r = reports.find((x) => x.id === p.id);
      if (r) r.status = (p.status === 'done' ? 'done' : 'pending');
    }
    saveJSON(F.reports, reports, true);
    ack && ack({ ok: true, reports: reports.slice(0, 100) });
  });

  socket.on('admin:setPerm', (p, ack) => {
    if (!requireAdmin(ack)) return;
    p = p || {};
    const t = userById(p.userId);
    if (!t) return ack && ack({ error: '用户不存在' });
    if (!PERM_KEYS.includes(p.key)) return ack && ack({ error: '未知权限项' });
    t.perms = Object.assign({}, normPerms(t.perms), { [p.key]: !!p.value });
    saveUsers(true);
    sendToUid(t.id, 'admin:perms', { perms: t.perms });
    ack && ack({ ok: true, perms: t.perms });
  });

  socket.on('admin:review', (p, ack) => {
    if (!requireAdmin(ack)) return;
    p = p || {};
    const g = groups.find((x) => x.id === p.groupId);
    if (!g) return ack && ack({ error: '群组不存在' });
    const item = (g.playlist || []).find((i) => i.id === p.itemId);
    if (!item) return ack && ack({ error: '片源不存在或已被删除' });
    if (p.approve) { item.status = 'approved'; item.reviewedAt = Date.now(); }
    else {
      g.playlist = g.playlist.filter((i) => i.id !== item.id);
      if (g.current === item.id) { g.current = null; g.playback = newPlayback(); }
    }
    saveGroups();
    const room = 'g:' + g.id;
    io.to(convRoom(room)).emit('group:update', pubGroup(g));
    emitMediaState(room);
    ack && ack({ ok: true });
  });

  socket.on('admin:clearConv', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const convId = p && p.convId;
    if (!convId) return ack && ack({ error: '缺少会话标识' });
    msgCache.set(convId, []);
    saveJSON(msgFile(convId), [], true);
    emitToConv(convId, 'chat:cleared', { convId });
    ack && ack({ ok: true });
  });

  socket.on('admin:announce', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const text = String((p && p.text) || '').trim().slice(0, 500);
    if (!text) return ack && ack({ error: '公告内容不能为空' });
    io.emit('admin:announce', { text, from: pub(me), ts: Date.now() });
    ack && ack({ ok: true });
  });

  /* 管理员消息：发到公共大厅 + 全站提示 */
  socket.on('admin:message', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const text = String((p && p.text) || '').trim().slice(0, 2000);
    if (!text) return ack && ack({ error: '消息内容不能为空' });
    const hallId = 'g:' + HALL_ID;
    const msg = {
      id: rid('m_', 6), convId: hallId, type: 'text', text,
      from: Object.assign(pub(me), { nick: '管理员 · ' + me.nick }), ts: Date.now(), admin: true,
    };
    pushMsg(hallId, msg);
    io.to(convRoom(hallId)).emit('chat:new', msg);
    io.emit('admin:announce', { text, from: pub(me), ts: Date.now() });
    ack && ack({ ok: true });
  });

  socket.on('admin:saveSettings', (p, ack) => {
    if (!requireAdmin(ack)) return;
    const r = (p && p.room) || {};
    Object.keys(settings.room).forEach((k) => {
      if (typeof r[k] === typeof settings.room[k]) settings.room[k] = r[k];
    });
    if (typeof r.closedNote === 'string') settings.room.closedNote = r.closedNote.slice(0, 200);
    if (Array.isArray(r.shopQrcodes)) {
      settings.room.shopQrcodes = r.shopQrcodes.slice(0, 3).map((q) => ({
        type: ['wechat', 'alipay', 'unionpay'].includes(q && q.type) ? q.type : 'wechat',
        url: String((q && q.url) || '').trim().slice(0, 300),
      })).filter((q) => q.url);
    }
    if (p && p.bot) {
      const b = p.bot;
      if (typeof b.enabled === 'boolean') settings.bot.enabled = b.enabled;
      if (typeof b.activeModel === 'string' && modelById(b.activeModel)) settings.bot.activeModel = b.activeModel;
      ['agnesKey', 'sfKey', 'agnesBase', 'sfBase', 'system'].forEach((k) => {
        if (typeof b[k] === 'string') settings.bot[k] = b[k].slice(0, 300);
      });
      if (!settings.bot.agnesBase) settings.bot.agnesBase = DEFAULT_SETTINGS.bot.agnesBase;
      if (!settings.bot.sfBase) settings.bot.sfBase = DEFAULT_SETTINGS.bot.sfBase;
    }
    if (p && p.vod) {
      const v = p.vod;
      if (Array.isArray(v.sources)) {
        settings.vod.sources = v.sources.slice(0, 12).map((s, i) => ({
          id: String((s && s.id) || ('src_' + (i + 1))).trim().slice(0, 40),
          name: String((s && s.name) || '').trim().slice(0, 40),
          url: String((s && s.url) || '').trim().slice(0, 300),
          type: ['json', 'xml', 'auto'].includes(s && s.type) ? s.type : 'auto',
        })).filter((s) => s.url);
      }
      if (['json', 'xml', 'auto'].includes(v.type)) settings.vod.type = v.type;
    }
    if (p && p.media) {
      const m = p.media;
      if (Array.isArray(m.parsers)) {
        settings.media.parsers = m.parsers.slice(0, 6).map((s, i) => ({
          id: String((s && s.id) || ('prs_' + (i + 1))).trim().slice(0, 40),
          name: String((s && s.name) || '').trim().slice(0, 40),
          url: String((s && s.url) || '').trim().slice(0, 300),
        })).filter((s) => s.url);
      }
      if (typeof m.proxy === 'boolean') settings.media.proxy = m.proxy;
    }
    if (p && p.site) {
      if (typeof p.site.name === 'string') settings.site.name = p.site.name.trim().slice(0, 40);
      if (typeof p.site.icon === 'string') settings.site.icon = p.site.icon.trim().slice(0, 300);
    }
    if (p && p.mediaWindow) {
      const mw = p.mediaWindow;
      const re = /^\d{1,2}:\d{2}$/;
      ['hall', 'group', 'dm'].forEach((k) => {
        const w = mw[k];
        if (!w) return;
        settings.mediaWindow[k] = {
          enabled: !!w.enabled,
          from: re.test(String(w.from || '')) ? String(w.from) : settings.mediaWindow[k].from,
          to: re.test(String(w.to || '')) ? String(w.to) : settings.mediaWindow[k].to,
        };
      });
    }
    saveSettings(true);
    io.emit('room:settings', settings.room);
    io.emit('media:window', settings.mediaWindow);
    io.emit('bot:config', botPublic());
    ack && ack({ ok: true, room: settings.room, mediaWindow: settings.mediaWindow, bot: botPublic(), vod: { sources: getVodSources(), type: settings.vod.type }, media: { parsers: getMediaParsers(), proxy: mediaProxyOn() }, site: siteMeta() });
  });

  socket.on('admin:blacklist', (p, ack) => {
    if (!requireAdmin(ack)) return;
    p = p || {};
    const kind = p.kind === 'account' ? 'accounts' : 'ips';
    const value = String(p.value || '').trim();
    if (!value) return ack && ack({ error: '内容不能为空' });
    let list = settings.blacklist[kind];
    if (p.action === 'remove') {
      settings.blacklist[kind] = list.filter((x) => String(x).trim().toLowerCase() !== value.toLowerCase());
    } else {
      if (!list.some((x) => String(x).trim().toLowerCase() === value.toLowerCase())) list.push(value);
    }
    saveSettings(true);
    if (p.action !== 'remove') {
      if (kind === 'ips') {
        for (const [suid, set] of [...online]) {
          for (const sid of [...set]) {
            const s = io.sockets.sockets.get(sid);
            if (s && socketIp(s) === value) { s.emit('admin:kicked', { reason: '当前 IP 已被管理员禁止访问' }); s.disconnect(true); }
          }
        }
      } else {
        const t = users.find((u) => u.account.toLowerCase() === value.toLowerCase());
        if (t) kickUser(t.id, '该账号已被管理员禁止访问');
      }
    }
    ack && ack({ ok: true, blacklist: settings.blacklist });
  });

  socket.on('disconnect', () => {
    clearTimeout(socket.data.presenceTimer);
    const set = online.get(uid);
    if (set) { set.delete(socket.id); if (!set.size) online.delete(uid); }
    broadcastOnline();
    for (const [cid, s] of [...shareSessions]) {
      if (s.from === uid) endShare(cid, '共享者已离线');
    }
  });
});

/* 在线活跃统计：每 60 秒为在线用户累加 60 秒，累计满 2 小时记 1 活跃天 */
setInterval(() => {
  let dirty = false;
  for (const uid of online.keys()) {
    const u = userById(uid);
    if (!u || u.role === 'bot') continue;
    const st = ensureStats(u);
    st.todaySec += 60;
    if (st.todaySec >= 7200 && st.todayDays < 1) {
      st.todayDays = 1;
      st.days = Math.round((st.days + 1) * 10) / 10;
    }
    dirty = true;
  }
  if (dirty) saveUsers();
}, 60000);

/* 播放状态定时纠偏广播 */
setInterval(() => {
  const convIds = groups.map((g) => 'g:' + g.id).concat(Object.keys(mediaRooms));
  for (const convId of convIds) {
    const r = roomOf(convId);
    if (r && r.current && r.playback && r.playback.state === 'playing') {
      emitMediaState(convId);
    }
  }
}, 8000);

/* 聊天记录保留 30 天：启动时清理一次，之后每 6 小时清理一次 */
try {
  const n = pruneOldMessages();
  pruneOldUploads();
  if (n) console.log('[清理] 已移除 ' + n + ' 条超过 30 天的聊天记录');
} catch (e) { /* ignore */ }
setInterval(() => { try { pruneOldMessages(); pruneOldUploads(); } catch (e) { /* ignore */ } }, 6 * 60 * 60 * 1000);

/* ============================== 启动 ============================== */
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('\n[错误] 端口 ' + PORT + ' 已被占用。请关闭占用该端口的程序，');
    console.error('       或在命令行执行  set PORT=8090 && node server.js  换个端口启动。\n');
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, '0.0.0.0', () => {
  const addrs = lanAddresses();
  console.log('');
  console.log('  ==========================================');
  console.log('        局域网聊天室 已启动');
  console.log('  ==========================================');
  console.log('  本机访问  : http://localhost:' + PORT);
  addrs.forEach((a) => console.log('  局域网访问: http://' + a + ':' + PORT));
  console.log('');
  console.log('  ── 管理员后台（独立登录页）─────────────────');
  console.log('   地址：http://localhost:' + PORT + '/admin');
  addrs.forEach((a) => console.log('         http://' + a + ':' + PORT + '/admin'));
  console.log('   账号：' + ADMIN_ACCOUNT);
  if (adminInfo.created) console.log('   初始密码：' + ADMIN_DEFAULT_PWD + '  ← 请登录后尽快修改');
  else if (adminInfo.promoted) console.log('   已将原有账号 “' + ADMIN_ACCOUNT + '” 提升为管理员，密码不变');
  else console.log('   密码：沿用已有密码（忘记可用  node server.js --reset-admin  重置）');
  console.log('');
});
