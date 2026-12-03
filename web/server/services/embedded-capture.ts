import { readFile } from 'node:fs/promises';

type Slice = { start: number; end: number };
const packedTag = '<script type="application/octet-stream" id="bin-';
const oldReader = "el('bin-'+key).textContent.trim()";

// The portable document owns the data. Keep only its small web view and byte
// offsets in memory, so an archived capture never needs a second copy on disk.
function webView(file: Buffer) {
  const sections = new Map<string, Slice>();
  const parts: string[] = [];
  let cursor = 0;
  for (let tag = file.indexOf(packedTag); tag >= 0; tag = file.indexOf(packedTag, cursor)) {
    const name = tag + packedTag.length;
    const quote = file.indexOf('">', name);
    if (quote < 0) break;
    const key = file.toString('ascii', name, quote);
    const start = quote + 2;
    const end = file.indexOf('</script>', start);
    if (end < 0 || !/^[\w-]+$/.test(key)) break;
    parts.push(file.toString('utf8', cursor, start));
    sections.set(key, { start, end: end - 1 });
    cursor = end;
  }
  parts.push(file.toString('utf8', cursor));
  let html = parts.join('');
  // Adapt the original offline reader for reports published before the web loader.
  if (html.includes(oldReader)) {
    html = html.replace(oldReader, '(await window.captureThreadText(key)).trim()')
      .replace('async function mountReportArchive(){', 'async function mountReportArchive(){ if(window.captureThreadText)return;')
      .replace("let captureTitle='';", "let captureTitle=window.frameElement?.title || '';");
  } else if (!html.includes('window.captureThreadText')) {
    html = file.toString('utf8');
    sections.clear();
  }
  html = html.replace('</head>', '<link rel="stylesheet" href="/cpu/capture-report-frame.css"><script src="/cpu/capture-report-embed.js"></script></head>');
  return { html, sections };
}

const cache = new Map<string, { revision: string; view: Promise<ReturnType<typeof webView>> }>();

export function embeddedCapture(file: string, revision: string) {
  const hit = cache.get(file);
  if (hit?.revision === revision) return hit.view;
  const view = readFile(file).then(webView);
  cache.set(file, { revision, view });
  if (cache.size > 16) cache.delete(cache.keys().next().value!);
  view.catch(() => { if (cache.get(file)?.view === view) cache.delete(file); });
  return view;
}
