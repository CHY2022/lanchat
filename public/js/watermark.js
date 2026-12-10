/* 聊天水印：账号 / 昵称 / 时间 / IP —— 平铺在消息区之上，防止截屏外泄 */
(function () {
  'use strict';
  const W = 300, H = 200;
  let cachedUrl = '';
  let cachedKey = '';

  function build(lines) {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    g.save();
    g.translate(34, 70);
    g.rotate(-Math.PI / 7);
    g.font = '600 13px "Microsoft YaHei", "PingFang SC", Arial, sans-serif';
    g.fillStyle = 'rgba(92, 104, 134, 0.16)';
    lines.forEach((t, i) => g.fillText(t, 0, i * 22));
    g.restore();
    return c.toDataURL('image/png');
  }

  window.Watermark = {
    /** 更新平铺水印内容，lines 为若干行文字 */
    apply(el, lines) {
      if (!el) return;
      const key = lines.join('\u0001');
      if (key !== cachedKey) {
        cachedUrl = build(lines);
        cachedKey = key;
      }
      el.style.backgroundImage = 'url(' + cachedUrl + ')';
      el.style.backgroundRepeat = 'repeat';
      el.style.backgroundSize = W + 'px ' + H + 'px';
    },
    clear(el) {
      if (!el) return;
      el.style.backgroundImage = '';
    },
  };
})();
