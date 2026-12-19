/*
 * 首屏主题引导（普通外部脚本，无模块依赖、无内联）：
 * 读取 localStorage['hoso-theme']（仅接受 light|dark），否则跟随系统 prefers-color-scheme；
 * 写 document.documentElement.dataset.theme，并同步 meta[name="theme-color"]。
 */
(function () {
  var theme = null;
  try {
    var stored = window.localStorage.getItem('hoso-theme');
    if (stored === 'light' || stored === 'dark') theme = stored;
  } catch (error) {
    theme = null;
  }
  if (theme === null) {
    try {
      theme =
        window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    } catch (error) {
      theme = 'light';
    }
  }

  var root = document.documentElement;
  root.dataset.theme = theme;

  var color = theme === 'dark' ? '#191919' : '#f4f4f2';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    (document.head || root).appendChild(meta);
  }
  meta.setAttribute('content', color);
})();
