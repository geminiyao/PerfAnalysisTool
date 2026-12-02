import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getConfig } from '../utils/config.js';
import type { CaptureReport } from '../../shared/capture-report.js';

export async function captureReportRoutes(app: FastifyInstance) {
  const root = path.join(getConfig().dataDir, 'capture-reports');
  const validId = /^[a-f0-9]{24}$/;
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
      .map(async entry => JSON.parse(await readFile(path.join(root, entry.name, 'summary.json'), 'utf8'))));
    items.sort((a,b) => b.date.localeCompare(a.date) || a.variant.localeCompare(b.variant) || a.title.localeCompare(b.title,'zh-CN'));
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

  app.get<{Params: { id: string; '*': string }}>('/capture-reports/:id/*', async (req, reply) => {
    const {id, '*': file} = req.params;
    if (!validId.test(id) || !/^(report\.html|cover\.jpg|(?:paths|summary)\.json|(?:timeline|marker-index)\/[\w-]+\.js|evidence\/[\w-]+\.[\w]+)$/.test(file)) {
      return reply.code(404).send({error:'报告文件不存在'});
    }
    const full = path.join(root,id,file);
    const info = await stat(full).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (!info?.isFile()) return reply.code(404).send({error:'报告文件不存在'});
    const types: Record<string,string> = {'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8',
      '.js':'application/javascript','.jpg':'image/jpeg','.json':'application/json'};
    if (file.startsWith('evidence/')) reply.header('Content-Security-Policy','sandbox allow-scripts allow-downloads');
    if (file === 'summary.json') reply.header('Cache-Control','no-store');
    return reply.type(types[path.extname(file)] || 'application/octet-stream')
      .header('X-Content-Type-Options','nosniff').header('Content-Length',info.size).send(createReadStream(full));
  });
}
