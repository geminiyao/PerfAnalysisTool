// Runs inside portable reports and earlier versions of the report opened in Prism.
(() => {
  const detail = document.getElementById('detail');
  if (!detail || typeof D === 'undefined') return;
  const fallback = document.currentScript.dataset;
  fallback.defaultOpen = 'true';
  const style = document.createElement('style');
  style.textContent = '#timelineHost[hidden] + .cpu-frequency-panel{display:none}' +
    '.cpu-frequency-panel{margin:10px 0;padding:8px 12px}' +
    '.cpu-frequency-panel summary{cursor:pointer;font-weight:600}' +
    '.cpu-frequency-panel iframe{display:block;width:100%;height:min(780px,78vh);margin-top:8px;border:0}';
  document.head.append(style);

  function mount() {
    const host = detail.querySelector('#timelineHost');
    if (!host || host.nextElementSibling?.classList.contains('cpu-frequency-panel')) return;
    const selected = detail.querySelector('#record')?.value;
    const run = D.runs.find(item => item.id === selected);
    if (!run) return;
    const inline = run.timing?.frequencyHtml;
    const hash = run?.sources?.unity?.rawHash;
    const href = 'evidence/cpu-frequency-' + hash + '.html';
    const matchedCatalog = fallback.hash === hash && fallback.capture === run.captureId;
    if (!inline && (!/^[a-f0-9]{64}$/.test(hash ?? '') ||
        (run.sources.cpuFrequency?.href !== href && !matchedCatalog))) return;

    const panel = document.createElement('details');
    panel.className = 'cpu-frequency-panel';
    panel.open = true;
    const summary = document.createElement('summary');
    summary.textContent = 'CPU 频率（整段录制）';
    panel.append(summary);
    panel.addEventListener('toggle', () => {
      if (!panel.open || panel.querySelector('iframe')) return;
      const frame = document.createElement('iframe');
      frame.loading = 'lazy';
      frame.title = '本次录制的逐核 CPU 频率';
      frame.setAttribute('sandbox', 'allow-scripts');
      if (inline) frame.srcdoc = inline;
      else frame.src = href;
      panel.append(frame);
    });
    host.after(panel);
  }
  // The viewer replaces the direct children of #detail when switching recordings.
  new MutationObserver(mount).observe(detail, {childList:true});
  mount();
})();
