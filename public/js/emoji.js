/* 全量 Emoji 选择面板：数据来自 /data/emoji.json（Unicode 官方分组，共 3700+ 个） */
(function () {
  'use strict';

  const GROUP_CN = {
    'Smileys & Emotion': '表情',
    'People & Body': '人物',
    'Animals & Nature': '动物自然',
    'Food & Drink': '食物饮品',
    'Travel & Places': '旅行地点',
    'Activities': '活动',
    'Objects': '物品',
    'Symbols': '符号',
    'Flags': '旗帜',
    'Component': '组件',
  };

  /* 中文关键词（供中文搜索使用） */
  const CN_KEYWORDS = {
    '笑': ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '😊', '😇', '😉', '😌', '😋', '😛', '😜', '🤪', '😝', '🤗', '😸'],
    '哭': ['😢', '😭', '🥹', '😦', '😧', '😨', '😰', '😥', '😿'],
    '生气': ['😠', '😡', '🤬', '👿', '😤', '💢', '😾'],
    '爱心': ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟'],
    '心': ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝'],
    '花': ['🌸', '💮', '🏵️', '🌹', '🥀', '🌺', '🌻', '🌼', '🌷', '💐'],
    '猫': ['🐱', '🐈', '🐈‍⬛', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'],
    '狗': ['🐶', '🐕', '🦮', '🐩', '🐕‍🦺'],
    '树': ['🌲', '🌳', '🌴', '🌵', '🎄'],
    '吃': ['🍽️', '🍴', '🥄', '🍚', '🍜', '🍔', '🍕', '🍟', '🍗', '🍖', '🥗', '🍲'],
    '水果': ['🍎', '🍏', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝'],
    '饮料': ['☕', '🍵', '🥤', '🧃', '🍺', '🍻', '🍷', '🥂', '🍸', '🍹', '🧋', '🥛'],
    '车': ['🚗', '🚕', '🚙', '🚌', '🚎', '🏎️', '🚓', '🚑', '🚒', '🚐', '🚚', '🚛', '🚜', '🛵', '🏍️', '🚲'],
    '飞机': ['✈️', '🛫', '🛬', '🛩️', '🚀', '🛸', '🚁'],
    '钟表': ['🕐', '🕑', '🕒', '🕓', '🕔', '🕕', '🕖', '🕗', '🕘', '🕙', '🕚', '🕛', '⏰', '⏱️', '⌚'],
    '钱': ['💰', '💵', '💴', '💶', '💷', '💸', '💳', '🪙', '🧧'],
    '太阳': ['☀️', '🌞', '🌤️', '⛅', '🌥️', '☁️', '🌦️', '🌧️', '⛈️', '🌩️', '🌨️', '❄️'],
    '月亮': ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘', '🌙', '🌚', '🌛', '🌜'],
    '星星': ['⭐', '🌟', '✨', '💫', '🌠'],
    '火': ['🔥', '💥', '💫'],
    '手势': ['👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '✋', '🤚', '🖐️', '🖖', '👋', '🤝', '🙏', '👏', '🙌', '👐'],
    '点赞': ['👍', '👏', '🙌', '🔥', '💯', '⭐'],
    '工具': ['🔧', '🔨', '⚒️', '🛠️', '⛏️', '🪚', '🔩', '⚙️', '🧰', '🪛'],
    '办公': ['💻', '🖥️', '⌨️', '🖱️', '🖨️', '📱', '☎️', '📞', '📠', '📁', '📂', '📅', '📇', '📈', '📉', '📊'],
    '书': ['📕', '📗', '📘', '📙', '📚', '📖', '📓', '📔', '📒', '📝'],
    '音乐': ['🎵', '🎶', '🎼', '🎤', '🎧', '🎷', '🎸', '🎹', '🎺', '🎻', '🥁', '🪘'],
    '运动': ['⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏉', '🎱', '🏓', '🏸', '🥊', '🎯', '🎳', '🏹'],
    '游戏': ['🎮', '🕹️', '🎲', '🃏', '🀄', '🎰', '🧩'],
    '交通标志': ['🚦', '🚥', '🛑', '⛔', '🚧'],
    '天气': ['☀️', '🌤️', '⛅', '🌧️', '⛈️', '🌨️', '❄️', '🌪️', '🌊', '🌈', '☂️', '☔'],
    '节日': ['🎄', '🎃', '🎆', '🎇', '🧨', '🎉', '🎊', '🎈', '🎁', '🧧'],
    '医疗': ['💊', '💉', '🩺', '🏥', '🚑', '🩹', '🧬', '🦠'],
    '国旗': ['🇨🇳', '🇺🇸', '🇯🇵', '🇰🇷', '🇬🇧', '🇫🇷', '🇩🇪', '🇷🇺', '🇮🇳', '🇧🇷'],
  };

  const state = {
    data: null,
    order: [],
    group: null,
    panel: null,
    onPick: null,
    list: [],
    rendered: 0,
    CHUNK: 252,
  };

  const $ = (id) => document.getElementById(id);

  function buildShell(panel) {
    panel.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'emoji-head';
    const input = document.createElement('input');
    input.placeholder = '搜索表情（支持中文，如：笑、爱心、猫）';
    input.id = 'emoji-search';
    head.appendChild(input);
    panel.appendChild(head);

    const tabs = document.createElement('div');
    tabs.className = 'emoji-tabs';
    tabs.id = 'emoji-tabs';
    panel.appendChild(tabs);

    const grid = document.createElement('div');
    grid.className = 'emoji-grid';
    grid.id = 'emoji-grid';
    panel.appendChild(grid);

    input.addEventListener('input', () => {
      const q = input.value.trim();
      if (!q) { renderGroup(state.group); return; }
      renderSearch(q);
    });

    // 面板内部点击不冒泡到 document，避免切换分类时面板被误关闭
    panel.addEventListener('click', (ev) => ev.stopPropagation());
  }

  function setActiveTab() {
    const tabs = $('emoji-tabs');
    if (!tabs) return;
    Array.prototype.forEach.call(tabs.children, (b) => {
      b.classList.toggle('active', b.dataset.group === state.group);
    });
  }

  function renderTabs() {
    const tabs = $('emoji-tabs');
    if (tabs.dataset.built === '1') { setActiveTab(); return; }
    tabs.innerHTML = '';
    state.order.forEach((g) => {
      const count = (state.data[g] || []).length;
      if (!count) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-tab';
      b.dataset.group = g;
      b.textContent = (GROUP_CN[g] || g) + ' ' + count;
      const go = () => {
        const q = $('emoji-search');
        if (q && q.value) q.value = '';
        if (state.group === g) { setActiveTab(); return; }
        renderGroup(g);
      };
      // 鼠标移到标签上即自动切换该分类；点击保留给触屏设备
      b.addEventListener('mouseenter', go);
      b.addEventListener('click', (ev) => { ev.stopPropagation(); go(); });
      tabs.appendChild(b);
    });
    tabs.dataset.built = '1';
    setActiveTab();
  }

  function makeButton(item) {
    const b = document.createElement('button');
    b.className = 'emoji-item';
    b.type = 'button';
    b.textContent = item.e;
    b.title = item.n;
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (state.onPick) state.onPick(item.e);
    });
    return b;
  }

  function flush() {
    const grid = $('emoji-grid');
    const old = grid.querySelector('.emoji-more');
    if (old) old.remove();
    const end = Math.min(state.rendered + state.CHUNK, state.list.length);
    const frag = document.createDocumentFragment();
    for (let i = state.rendered; i < end; i++) frag.appendChild(makeButton(state.list[i]));
    grid.appendChild(frag);
    state.rendered = end;
    if (state.rendered < state.list.length) {
      const more = document.createElement('div');
      more.className = 'emoji-more';
      more.textContent = '加载更多（已显示 ' + state.rendered + ' / ' + state.list.length + '）';
      more.addEventListener('click', flush);
      grid.appendChild(more);
    }
  }

  function renderGroup(g) {
    state.group = g;
    state.list = state.data[g] || [];
    state.rendered = 0;
    $('emoji-grid').innerHTML = '';
    renderTabs();
    flush();
    const grid = $('emoji-grid');
    grid.onscroll = () => {
      if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 40 && state.rendered < state.list.length) flush();
    };
  }

  function renderSearch(q) {
    const lower = q.toLowerCase();
    const hits = new Set();
    Object.keys(CN_KEYWORDS).forEach((k) => {
      if (k.includes(lower) || lower.includes(k)) CN_KEYWORDS[k].forEach((e) => hits.add(e));
    });
    const out = [];
    const seen = new Set();
    state.order.forEach((g) => {
      (state.data[g] || []).forEach((it) => {
        const match = hits.has(it.e) || (it.n && it.n.toLowerCase().includes(lower));
        if (match && !seen.has(it.e)) { seen.add(it.e); out.push(it); }
      });
    });
    state.list = out;
    state.rendered = 0;
    $('emoji-grid').innerHTML = '';
    if (!out.length) {
      const box = $('emoji-grid');
      box.innerHTML = '<div class="emoji-more">没有找到匹配的表情</div>';
      return;
    }
    flush();
  }

  window.EmojiPicker = {
    /** panel 元素、选中回调 */
    init(panelId, onPick) {
      state.panel = document.getElementById(panelId);
      state.onPick = onPick;
      buildShell(state.panel);
      fetch('/data/emoji.json')
        .then((r) => r.json())
        .then((data) => {
          state.data = data;
          state.order = Object.keys(data);
          const first = state.order.find((g) => (data[g] || []).length) || state.order[0];
          renderGroup(first);
        })
        .catch(() => {
          $('emoji-grid').innerHTML = '<div class="emoji-more">表情数据加载失败</div>';
        });
    },
    toggle(show) {
      if (!state.panel) return;
      state.panel.classList.toggle('hidden', show === undefined ? undefined : !show);
    },
    isOpen() { return state.panel && !state.panel.classList.contains('hidden'); },
    close() { if (state.panel) state.panel.classList.add('hidden'); },
  };
})();
