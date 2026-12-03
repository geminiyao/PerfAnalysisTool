import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { embeddedCapture } from './embedded-capture.js';

test('published reports retain exact thread byte ranges across web view revisions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cpu-perf-reader-'));
  try {
    const file = path.join(dir, 'report.html');
    const samples = ['YWJj\r\nZGU=', 'Zg=='];
    const tags = samples.map((sample, i) => `<script type="application/octet-stream" id="bin-run-x-${i}">${sample}</script>`).join('');
    const page = (reader: string) => `<!doctype html><html><head><title>缩放</title></head><body>${tags}<script>${reader}</script></body></html>`;
    for (const reader of ["el('bin-'+key).textContent.trim()", 'await window.captureThreadText(key)']) {
      const bytes = Buffer.from(page(reader));
      await writeFile(file, bytes);
      const view = await embeddedCapture(file, reader);
      assert.match(view.html, /capture-report-frame\.css[^]*<\/head>/);
      assert.match(view.html, /await window\.captureThreadText\(key\)/);
      assert.equal(view.sections.size, samples.length);
      for (const [i, sample] of samples.entries()) {
        const slice = view.sections.get('run-x-' + i)!;
        assert.equal(bytes.toString('ascii', slice.start, slice.end + 1), sample);
        assert.ok(!view.html.includes(sample));
      }
    }
    await writeFile(file, page('readUnknownFormat()'));
    const other = await embeddedCapture(file, 'unknown');
    assert.equal(other.sections.size, 0);
    assert.ok(samples.every(sample => other.html.includes(sample)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
