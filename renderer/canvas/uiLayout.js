/**
 * 界面布局管理器 v2（纯 UI 层，不参与任何业务逻辑）
 *
 * 职责：
 *  1. 右侧面板（素材库 / 提示词库 / 适配器诊断）出现或消失时，
 *     给 .canvas-app 切换 .is-panel-open，让画布让位而不是被盖住；
 *     提示词库是需要「侧栏 + 卡片网格」的宽面板，额外切 .is-panel-wide。
 *  2. 同一时刻只允许一个右侧面板——用户打开素材库时，自动收起注入面板，避免叠层。
 *  3. 给左工具栏按钮补上快捷键提示（title），这些快捷键本来就在应用里生效，
 *     这里只是把它们显示出来（Delete 删除 / Ctrl|Cmd+Z 撤销删除）。
 *
 * 约束：不 reparent 任何 React 管理的节点，不拦截、不改写任何事件。
 */
(() => {
  'use strict';

  var PANEL_SELECTORS = ['.material-library', '.jsb-dock-panel'];

  function appRoot() {
    return document.querySelector('.canvas-app');
  }

  function visiblePanels() {
    var found = [];
    PANEL_SELECTORS.forEach(function (sel) {
      var nodes = document.querySelectorAll(sel);
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n.isConnected) continue;
        var style = window.getComputedStyle(n);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        found.push(n);
      }
    });
    return found;
  }

  function syncPanelState() {
    var app = appRoot();
    if (!app) return;
    var panels = visiblePanels();
    app.classList.toggle('is-panel-open', panels.length > 0);

    // 宽面板（提示词库）需要更大的槽位放「分类侧栏 + 卡片网格」
    var wide = panels.some(function (p) {
      return p.classList.contains('jsb-dock-panel--wide');
    });
    app.classList.toggle('is-panel-wide', wide && panels.length > 0);

    // 同一时刻只允许一个右侧面板：素材库优先，其余（注入面板）自动收起
    if (panels.length > 1) {
      var hasLibrary = panels.some(function (p) {
        return p.classList.contains('material-library');
      });
      if (hasLibrary) {
        panels.forEach(function (p) {
          if (p.classList.contains('jsb-dock-panel')) {
            var closeBtn = p.querySelector('[data-jsb-dock-close]');
            if (closeBtn) closeBtn.click();
            else p.remove();
          }
        });
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * 左工具栏装饰：只补快捷键提示，不改顺序、不加文字、不动行为           *
   * ------------------------------------------------------------------ */
  var TOOL_HINTS = {
    移动画布: '移动画布 / 平移视图（按住空格拖动也可平移）',
    上传图像: '上传图片到画布（也可直接拖拽或粘贴）',
    新增文字节点: '新增文字节点（在画布空白处双击可快速创建）',
    新增生图节点: '新增生图任务节点（在画布空白处双击可快速创建）'
  };
  var EXTRA_HINT = '　·　Del 删除选中　·　Ctrl/⌘+Z 撤销删除';

  function decorateToolbar() {
    var bar = document.querySelector('.canvas-toolbar');
    if (!bar || bar.dataset.jsbUiDecorated === '1') return;
    var buttons = bar.querySelectorAll('button');
    if (!buttons.length) return;
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      var label = btn.getAttribute('aria-label') || '';
      if (TOOL_HINTS[label]) btn.title = TOOL_HINTS[label] + EXTRA_HINT;
    }
    bar.dataset.jsbUiDecorated = '1';
  }

  function scan() {
    syncPanelState();
    decorateToolbar();
  }

  function observe() {
    var frame = 0;
    function scheduleScan() {
      if (frame) return;
      frame = window.requestAnimationFrame(function () {
        frame = 0;
        scan();
      });
    }
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    var scheduler = globalThis.__jsbDomScheduler;
    if (scheduler && scheduler.register) {
      scheduler.register('uiLayout', scan, { selectors: ['.topbar-actions', '.jsb-panel', '.react-flow__panel'] });
    } else {
      var mo = new MutationObserver(scheduleScan);
      mo.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true
      });
    }
    window.addEventListener('load', scheduleScan, { once: true });
    window.addEventListener('resize', scheduleScan, { passive: true });
  }

  function init() {
    scan();
    observe();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  // 供注入面板在开关时主动通知
  window.__jsbUiSyncPanels = syncPanelState;
})();
