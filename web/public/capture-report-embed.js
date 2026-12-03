// Single-frame Timeline has its own small sample blocks. Load aggregate data
// when the user opens a stack view or approaches the module table.
document.documentElement.classList.add('catalogReport');
document.addEventListener('DOMContentLoaded', () => {
  const oldPanelScript = document.querySelector('#capture-frequency-panel:not([data-default-open])');
  const detail = document.getElementById('detail');
  if (oldPanelScript && detail) {
    // Archived viewers recreate the panel when a recording changes.
    const expandNewPanel = () => {
      const panel = detail.querySelector('.cpu-frequency-panel:not([data-initialized])');
      if (panel) {
        panel.dataset.initialized = 'true';
        panel.open = true;
      }
    };
    expandNewPanel();
    new MutationObserver(expandNewPanel).observe(detail, {childList:true});
  }
  if (document.querySelector('main')) parent.postMessage('capture-report-ready', location.origin);
});
window.captureThreadText = async function captureThreadText(key) {
  const modules = document.getElementById('modules');
  const range = document.getElementById('rangeStack');
  const tree = document.getElementById('treeDetails');
  if (modules && range?.hidden && tree && !tree.open) {
    await new Promise(resolve => {
      const viewport = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) finish();
      }, { rootMargin: '180px' });
      const change = new MutationObserver(() => {
        if (!range.hidden || tree.open || !modules.isConnected) finish();
      });
      function finish() {
        viewport.disconnect();
        change.disconnect();
        resolve();
      }
      viewport.observe(modules);
      change.observe(range, { attributes: true, attributeFilter: ['hidden'] });
      change.observe(tree, { attributes: true, attributeFilter: ['open'] });
      change.observe(document.getElementById('detail'), { childList: true });
    });
  }
  const response = await fetch('thread-data/' + encodeURIComponent(key));
  if (!response.ok) throw Error('读取调用栈失败（HTTP ' + response.status + '）');
  return response.text();
};
