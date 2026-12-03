import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getConfig } from '../utils/config.js';
import { embeddedCapture } from '../services/embedded-capture.js';
import type { CaptureReport } from '../../shared/capture-report.js';

export async function captureReportRoutes(app: FastifyInstance) {
  const root = path.join(getConfig().dataDir, 'capture-reports');
  const validId = /^[a-f0-9]{24}$/;
  async function frequencyFile(id: string, summary: CaptureReport) {
    if (summary.id !== id || !/^[a-f0-9]{64}$/.test(summary.rawHash)) return null;
    for (const file of [path.join(root,id,'evidence','cpu-frequency-'+summary.rawHash+'.html'),
      path.join(root,'.frequency',id+'-'+summary.rawHash+'.html')]) {
      if ((await stat(file).catch(() => null))?.isFile()) return file;
    }
    return null;
  }
  app.get('/capture-reports', async () => {
    let directories;
    try {
      directories = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { items: [] };
      throw error;
    }
    const items: CaptureReport[] = await Promise.all(directories
      .filter(entry => entry.isDirectory() && validId.test(entry.name))
      .map(async entry => {
        const summary: CaptureReport = JSON.parse(await readFile(path.join(root, entry.name, 'summary.json'), 'utf8'));
        const hasCpuFrequency = !!await frequencyFile(entry.name, summary);
        return {...summary, hasCpuFrequency};
      }));
    const importTime = (r: CaptureReport) => Date.parse(r.importedAt ?? '') || 0;
    items.sort((a,b) => importTime(b) - importTime(a) || a.id.localeCompare(b.id));
    return { items };
  });

  app.patch<{Params: {id: string}; Body: {title?: string}}>('/capture-reports/:id', async (req, reply) => {
    if (!validId.test(req.params.id)) return reply.code(404).send({error:'报告不存在'});
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/u.test(title)) {
      return reply.code(400).send({error:'请输入 1 至 120 个字符的单行报告名称'});
    }
    const file = path.join(root, req.params.id, 'summary.json');
    let report: CaptureReport;
    try {
      report = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send({error:'报告不存在'});
      throw error;
    }
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify({...report, title}), {flag:'wx'});
      await rename(temp, file);
    } finally {
      await rm(temp, {force:true});
    }
    return {title};
  });

  app.get<{Params: {id: string; hash: string}}>('/capture-reports/:id/evidence/cpu-frequency-:hash.html', async (req, reply) => {
    const {id,hash} = req.params;
    const missing = () => reply.code(404).send({error:'此录制无 CPU 频率图'});
    if (!validId.test(id) || !/^[a-f0-9]{64}$/.test(hash)) return missing();
    const summary = await readFile(path.join(root,id,'summary.json'),'utf8').catch(() => null);
    if (!summary) return missing();
    const report: CaptureReport = JSON.parse(summary);
    if (report.rawHash !== hash) return missing();
    const file = await frequencyFile(id,report);
    if (!file) return missing();
    return reply.type('text/html; charset=utf-8').header('Cache-Control','no-cache')
      .header('Content-Security-Policy',"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'")
      .header('X-Content-Type-Options','nosniff').send(createReadStream(file));
  });

  app.get<{Params: { id: string; '*': string }; Querystring: { embed?: string }}>('/capture-reports/:id/*', async (req, reply) => {
    const {id, '*': file} = req.params;
    const thread = /^thread-data\/([\w-]+)$/.exec(file)?.[1];
    if (!validId.test(id) || (!thread && !/^(report\.html|cover\.jpg|(?:paths|summary)\.json|(?:timeline|marker-index)\/[\w-]+\.js|evidence\/[\w-]+\.[\w]+)$/.test(file))) {
      return reply.code(404).send({error:'报告文件不存在'});
    }
    const full = path.join(root,id,thread ? 'report.html' : file);
    const info = await stat(full).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (!info?.isFile()) return reply.code(404).send({error:'报告文件不存在'});
    if (file === 'report.html') {
      reply.header('Vary','Sec-Fetch-Dest');
      if (req.headers['sec-fetch-dest'] === 'document') return reply.redirect('/cpu/capture-reports/'+id);
    }
    if (thread || (file === 'report.html' && req.query.embed === '1')) {
      const revision = info.size + '-' + info.mtimeMs;
      const view = await embeddedCapture(full, revision);
      const slice = thread ? view.sections.get(thread) : undefined;
      if (thread && !slice) return reply.code(404).send({error:'报告中无此线程数据'});
      reply.header('Cache-Control','private, no-cache').header('X-Content-Type-Options','nosniff');
      if (!slice) return reply.type('text/html; charset=utf-8').send(view.html);
      const etag = '"' + revision + '-' + thread + '"';
      reply.header('ETag',etag);
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.type('text/plain').header('Content-Length',slice.end - slice.start + 1).send(createReadStream(full,slice));
    }
    const types: Record<string,string> = {'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8',
      '.js':'application/javascript','.jpg':'image/jpeg','.json':'application/json'};
    if (file.startsWith('evidence/')) reply.header('Content-Security-Policy','sandbox allow-scripts allow-downloads');
    if (file === 'summary.json') reply.header('Cache-Control','no-store');
    return reply.type(types[path.extname(file)] || 'application/octet-stream')
      .header('X-Content-Type-Options','nosniff').header('Content-Length',info.size).send(createReadStream(full));
  });
}
