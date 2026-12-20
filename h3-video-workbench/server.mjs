import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { compileDraft } from './lib/spec.mjs';
import { ApiError, createReelBox } from './lib/reelbox.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const data = resolve(process.env.H3_DATA_DIR || join(root, '.data'));
const mediaDir = join(data, 'assets');
const videoDir = join(data, 'videos');
const vendorBase = process.env.H3_VENDOR_BASE || 'https://rb.coolhs.com';
const publicOrigin = process.env.H3_PUBLIC_ORIGIN ? new URL(process.env.H3_PUBLIC_ORIGIN) : null;
if (publicOrigin && (publicOrigin.protocol !== 'https:' || publicOrigin.href !== `${publicOrigin.origin}/`)) {
  throw new Error('H3_PUBLIC_ORIGIN 需要填写完整的 HTTPS 站点源，例如 https://h3.example.com');
}
const host = '127.0.0.1';
const port = Number(process.env.H3_PORT || 3789);
const MB = 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const formats = {
  '.png': ['image', 'image/png'], '.jpg': ['image', 'image/jpeg'], '.jpeg': ['image', 'image/jpeg'],
  '.webp': ['image', 'image/webp'], '.gif': ['image', 'image/gif'], '.bmp': ['image', 'image/bmp'],
  '.mp4': ['video', 'video/mp4'], '.mov': ['video', 'video/quicktime'], '.webm': ['video', 'video/webm'],
  '.mp3': ['audio', 'audio/mpeg'], '.wav': ['audio', 'audio/wav'], '.m4a': ['audio', 'audio/mp4'],
  '.ogg': ['audio', 'audio/ogg'], '.flac': ['audio', 'audio/flac'],
};
const limits = { image: 20 * MB, video: 100 * MB, audio: 40 * MB };
const categories = { image: ['character', 'background'], video: ['video'], audio: ['audio'] };
const defaultCategory = (kind, name) => kind === 'image' && /背景|场景|街景|空镜|background/i.test(name)
  ? 'background' : categories[kind][0];
const publicFiles = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/site-header.css', ['../site-header.css', 'text/css; charset=utf-8']],
  ['/site-header.js', ['../site-header.js', 'text/javascript; charset=utf-8']],
  ['/image-clipboard.js', ['../image-clipboard.js', 'text/javascript; charset=utf-8']],
  ['/model-settings.css', ['../model-settings.css', 'text/css; charset=utf-8']],
  ['/runninghub-settings.js', ['../runninghub-settings.js', 'text/javascript; charset=utf-8']],
  ['/model-settings.js', ['../model-settings.js', 'text/javascript; charset=utf-8']],
  ['/model-client.js', ['../model-client.js', 'text/javascript; charset=utf-8']],
  ['/h3-workbench-polish.js', ['../h3-workbench-polish.js', 'text/javascript; charset=utf-8']],
  ['/h3-reference-image.js', ['../h3-reference-image.js', 'text/javascript; charset=utf-8']],
  ['/h3-polish-skills.js', ['../h3-polish-skills.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/spec.mjs', ['lib/spec.mjs', 'text/javascript; charset=utf-8']],
]);

await Promise.all([mkdir(mediaDir, { recursive: true }), mkdir(videoDir, { recursive: true })]);
const db = new DatabaseSync(join(data, 'workbench.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, mime TEXT NOT NULL, filename TEXT NOT NULL,
    original_name TEXT NOT NULL, label TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS asset_library (
    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('character', 'background', 'video', 'audio')),
    deleted_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS uploads (
    asset_id TEXT NOT NULL REFERENCES assets(id), card TEXT NOT NULL,
    ref TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (asset_id, card)
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, card TEXT NOT NULL, draft TEXT NOT NULL, prepared TEXT NOT NULL,
    upstream TEXT, status TEXT NOT NULL, remote_id TEXT, progress TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '', download_error TEXT NOT NULL DEFAULT '', saved INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS jobs_due ON jobs(card, next_at);
`);
const remoteIdColumn = db.prepare('PRAGMA table_info(jobs)').all().find((column) => column.name === 'remote_id');
if (remoteIdColumn.type !== 'TEXT') {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE jobs RENAME COLUMN remote_id TO previous_remote_id;
      ALTER TABLE jobs ADD COLUMN remote_id TEXT;
      UPDATE jobs SET remote_id = CAST(previous_remote_id AS TEXT) WHERE previous_remote_id IS NOT NULL;
      ALTER TABLE jobs DROP COLUMN previous_remote_id;
      COMMIT;
    `);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
if (!db.prepare('PRAGMA table_info(jobs)').all().some(column => column.name === 'output_deleted')) {
  db.exec('ALTER TABLE jobs ADD COLUMN output_deleted INTEGER NOT NULL DEFAULT 0');
}

let session = null;
const busy = new Map();
const cancelling = new Set();
const uploads = new Map();
const now = () => Date.now();
const cardFingerprint = (card) => createHash('sha256').update(card).digest('hex');
const jobById = (id) => db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
const libraryAssets = `SELECT assets.*, asset_library.category FROM assets
  LEFT JOIN asset_library ON asset_library.asset_id = assets.id WHERE asset_library.deleted_at IS NULL`;
const assetById = (id) => db.prepare(`${libraryAssets} AND assets.id = ?`).get(id);
const categoryOf = ({ kind, category, label, original_name }) => category ?? defaultCategory(kind, `${label} ${original_name}`);
const setCategory = db.prepare(`INSERT INTO asset_library (asset_id, category) VALUES (?, ?)
  ON CONFLICT (asset_id) DO UPDATE SET category = excluded.category`);
const assetView = ({ id, kind, category, mime, label, bytes, original_name }) =>
  ({ id, kind, category: categoryOf({ kind, category, label, original_name }), mime, label, bytes, original_name, url: `/api/assets/${id}` });
const jobView = (record) => ({
  id: record.id, draft: JSON.parse(record.draft), status: record.status, remoteId: record.remote_id,
  progress: record.progress, error: record.error, downloadError: record.download_error,
  saved: Boolean(record.saved) && !record.output_deleted, outputDeleted: Boolean(record.output_deleted), createdAt: record.created_at,
  videoUrl: record.saved && !record.output_deleted ? `/api/jobs/${record.id}/video` : null, connected: record.card === session?.fingerprint,
});

async function connect(card) {
  if (!/^[A-Za-z0-9-]{6,128}$/.test(card)) throw new ApiError('请输入有效的卡密格式', 400);
  const client = createReelBox(vendorBase, card);
  const presets = await client.catalog();
  session = { client, presets, fingerprint: cardFingerprint(card) };
}

const startupCard = process.env.H3_CARD?.trim();
let connectionError = '';
if (startupCard) {
  try {
    await connect(startupCard);
  } catch (error) {
    connectionError = error.status ? error.message : '暂时连不上 ReelBox，请在连接设置里重试';
  }
}

async function remoteRef(asset, active) {
  const cached = db.prepare('SELECT ref FROM uploads WHERE asset_id = ? AND card = ? AND expires_at > ?').get(asset.id, active.fingerprint, now());
  if (cached) return cached.ref;
  const key = `${active.fingerprint}/${asset.id}`;
  let pending = uploads.get(key);
  if (!pending) {
    pending = (async () => {
      const ref = await active.client.upload(asset, join(mediaDir, asset.filename));
      db.prepare(`INSERT OR REPLACE INTO uploads VALUES (?, ?, ?, ?)`)
        .run(asset.id, active.fingerprint, ref, now() + 71 * 60 * 60_000);
      return ref;
    })().finally(() => uploads.delete(key));
    uploads.set(key, pending);
  }
  return await pending;
}

async function prepareUpstream(record, active) {
  const { payload, grouped, source } = JSON.parse(record.prepared);
  for (const [kind, field] of Object.entries({ image: 'images', video: 'ref_videos', audio: 'ref_audios' })) {
    const refList = [];
    for (const id of grouped[kind]) {
      const asset = assetById(id);
      if (!asset) throw new ApiError('一个参考素材已找不到，请重新选择素材', 400);
      refList.push(await remoteRef(asset, active));
    }
    if (refList.length) payload[source && kind === 'video' ? 'video' : field] = source && kind === 'video' ? refList[0] : refList;
  }
  db.prepare('UPDATE jobs SET upstream = ?, status = ?, progress = ? WHERE id = ?')
    .run(JSON.stringify(payload), 'submitting', '正在提交', record.id);
  return payload;
}

function acceptRemote(id, job) {
  const remoteId = typeof job?.id === 'string' ? job.id
    : Number.isSafeInteger(job?.id) && job.id > 0 ? String(job.id) : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(remoteId) || !['pending', 'running', 'done', 'failed', 'cancelled'].includes(job.status)) {
    throw new ApiError('暂时无法识别 ReelBox 的任务回执，正在核对原订单', 502);
  }
  const progress = typeof job.progress === 'string' ? job.progress : '';
  const error = typeof job.error === 'string' ? job.error : '';
  db.prepare('UPDATE jobs SET status = ?, remote_id = ?, progress = ?, error = ?, attempts = 0, next_at = ? WHERE id = ?')
    .run(job.status, remoteId, progress, error, now() + (job.status === 'done' ? 0 : 5_000), id);
}

async function advance(record, active) {
  if (record.status === 'done') {
    try {
      await active.client.download(record.remote_id, join(videoDir, `${record.id}.mp4`));
      db.prepare('UPDATE jobs SET saved = 1, download_error = ?, attempts = 0 WHERE id = ?').run('', record.id);
    } catch (error) {
      const attempts = record.attempts + 1;
      const explicitRetry = attempts >= 4 || error.status === 404;
      db.prepare('UPDATE jobs SET download_error = ?, attempts = ?, next_at = ? WHERE id = ?')
        .run(error.status || !error.cause ? error.message : '成片下载中断', attempts, explicitRetry ? -1 : now() + 5_000 * attempts, record.id);
    }
    return;
  }

  try {
    if (record.remote_id) {
      acceptRemote(record.id, await active.client.job(record.remote_id));
      return;
    }
    if (record.upstream) {
      const existing = await active.client.find(record.id);
      if (existing) {
        acceptRemote(record.id, existing);
        return;
      }
    }
    const payload = record.upstream ? JSON.parse(record.upstream) : await prepareUpstream(record, active);
    if (!record.upstream && cancelling.has(record.id)) {
      db.prepare('UPDATE jobs SET status = ?, progress = ?, error = ? WHERE id = ?')
        .run('cancelled', '', '', record.id);
      return;
    }
    acceptRemote(record.id, await active.client.submit(record.id, payload));
  } catch (error) {
    const message = error.status ? error.message : '与 ReelBox 的连接中断，正在重试';
    const attempts = record.attempts + 1;
    const rejected = error.status >= 400 && error.status < 500 && ![401, 429].includes(error.status) && !record.remote_id;
    if (error.status === 401 && active === session) {
      session = null;
      connectionError = '当前卡密已失效，请重新连接原任务的卡密';
    }
    const delay = Math.min(30_000, (error.status === 429 ? 12_000 : 3_000) * attempts);
    db.prepare('UPDATE jobs SET status = ?, error = ?, attempts = ?, next_at = ? WHERE id = ?')
      .run(rejected ? 'rejected' : jobById(record.id).status, message, attempts, now() + delay, record.id);
  }
}

function tick() {
  const active = session;
  if (!active || busy.size >= 3) return;
  const due = db.prepare(`SELECT * FROM jobs WHERE card = ? AND next_at BETWEEN 0 AND ?
      AND (status IN ('local', 'submitting', 'pending', 'running') OR (status = 'done' AND saved = 0 AND output_deleted = 0))
      ORDER BY next_at, created_at LIMIT 12`).all(active.fingerprint, now());
  for (const record of due) {
    if (busy.size >= 3) break;
    if (busy.has(record.id) || cancelling.has(record.id)) continue;
    const operation = advance(record, active).catch((error) => console.error('任务调度失败', error.message))
      .finally(() => busy.delete(record.id));
    busy.set(record.id, operation);
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJSON(req) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw new ApiError('请求内容太长', 413);
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new ApiError('请求格式有误', 400);
  }
}

async function addAsset(req, url) {
  const original = (url.searchParams.get('name') ?? '').split(/[\\/]/u).pop().trim();
  const extension = extname(original).toLowerCase();
  const format = formats[extension];
  if (!format || !original || original.length > 220 || /[\u0000-\u001f]/u.test(original)) throw new ApiError('请选择支持的图片、视频或音频格式', 400);
  const [kind, mime] = format;
  const requestedCategory = url.searchParams.get('category');
  if (requestedCategory && !categories[kind].includes(requestedCategory)) throw new ApiError('文件类型与所选分类不匹配', 400);
  const category = requestedCategory || defaultCategory(kind, original);
  const limit = limits[kind];
  if (Number(req.headers['content-length']) > limit) throw new ApiError(`该素材上限是 ${limit / MB} MB`, 413);
  const id = randomUUID();
  const filename = id + extension;
  const path = join(mediaDir, filename);
  let bytes = 0;
  try {
    const file = await open(path, 'wx');
    try {
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes <= limit) await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    if (bytes > limit) throw new ApiError(`该素材上限是 ${limit / MB} MB`, 413);
    if (!bytes) throw new ApiError('文件为空', 400);
    const label = original.slice(0, -extension.length).slice(0, 80);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, kind, mime, filename, original, label, bytes, now());
      setCategory.run(id, category);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return assetView(assetById(id));
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

async function purgeAsset({ id, filename }, reportFailure = false) {
  try {
    await rm(join(mediaDir, filename), { force: true });
    db.prepare('DELETE FROM assets WHERE id = ?').run(id);
  } catch (error) {
    console.error('素材文件清理失败，服务重启后将重试', error.message);
    if (reportFailure) throw new ApiError('素材文件暂时无法删除，请稍后重试', 503);
  }
}

function deleteAsset(id) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const asset = assetById(id);
    if (!asset) {
      db.exec('COMMIT');
      return null;
    }
    const inUse = db.prepare(`
      SELECT 1 FROM jobs, json_each(jobs.draft, '$.assetIds') AS reference
      WHERE jobs.status IN ('local', 'submitting', 'pending', 'running') AND reference.value = ?
      LIMIT 1
    `).get(id);
    if (inUse) throw new ApiError('该素材正被待提交、排队或生成中的任务使用，请等任务结束后再删除', 409);
    db.prepare('DELETE FROM uploads WHERE asset_id = ?').run(id);
    setCategory.run(id, categoryOf(asset));
    db.prepare('UPDATE asset_library SET deleted_at = ? WHERE asset_id = ?').run(now(), id);
    db.exec('COMMIT');
    return asset;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

await Promise.all(db.prepare(`SELECT id, filename FROM assets
  JOIN asset_library ON asset_library.asset_id = assets.id WHERE asset_library.deleted_at IS NOT NULL`).all().map(purgeAsset));

async function fileResponse(req, res, path, type, attachment = '') {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new ApiError('文件找不到', 404);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (attachment) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(attachment)}`;
  let start = 0;
  let end = info.size - 1;
  const range = req.headers.range;
  if (range) {
    const parsed = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (parsed && (parsed[1] || parsed[2])) {
      if (parsed[1]) {
        start = Number(parsed[1]);
        end = parsed[2] ? Math.min(Number(parsed[2]), end) : end;
      } else {
        start = Math.max(0, info.size - Number(parsed[2]));
      }
    }
    if (!parsed || (!parsed[1] && !parsed[2]) || start > end) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` });
      res.end();
      return;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1);
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD' || !info.size) res.end();
  else await pipeline(createReadStream(path, { start, end }), res);
}

function getDraft(body) {
  if (!uuid.test(body.id ?? '') || !Array.isArray(body.assetIds) || body.assetIds.length > 15 ||
      !Array.isArray(body.parts) || body.parts.length > 2 || body.parts.some((text) => typeof text !== 'string' || text.length > 20_000) ||
      body.assetIds.some((id) => typeof id !== 'string' || !uuid.test(id)) || new Set(body.assetIds).size !== body.assetIds.length) {
    throw new ApiError('任务参数有误，请刷新页面后重试', 400);
  }
  const shorten = (value, fallback) => typeof value === 'string' ? value.trim().slice(0, 80) || fallback : fallback;
  return {
    id: body.id, mode: body.mode, orientation: body.orientation, parts: body.parts, assetIds: body.assetIds,
    seconds: body.seconds, steps: body.steps, interpolate: body.interpolate, height: body.height,
    project: shorten(body.project, '本地项目'), shot: shorten(body.shot, '未命名镜头'),
  };
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'");
  try {
    const localPort = server.address().port;
    const localHosts = [`${host}:${localPort}`, `localhost:${localPort}`];
    const origin = publicOrigin?.host === req.headers.host ? publicOrigin.origin
      : localHosts.includes(req.headers.host) ? `http://${req.headers.host}` : '';
    if (!origin) throw new ApiError('请通过工作台配置的地址访问', 403);
    const url = new URL(req.url, origin);
    const route = url.pathname;
    const method = req.method;
    const reading = method === 'GET' || method === 'HEAD';
    if (!reading && ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site')) {
      throw new ApiError('只接受当前工作台的操作', 403);
    }
    if (reading && publicFiles.has(route)) {
      const [file, type] = publicFiles.get(route);
      return await fileResponse(req, res, join(root, file), type);
    }
    if (method === 'GET' && route === '/api/catalog') {
      return send(res, 200, { connected: Boolean(session), presets: session?.presets ?? [], error: connectionError });
    }
    if (method === 'PUT' && route === '/api/settings') {
      const body = await readJSON(req);
      await connect(String(body.card ?? '').trim());
      connectionError = '';
      return send(res, 200, { connected: true, presets: session.presets });
    }
    if (method === 'GET' && route === '/api/assets') {
      return send(res, 200, { assets: db.prepare(`${libraryAssets} ORDER BY created_at DESC`).all().map(assetView) });
    }
    if (method === 'GET' && route === '/api/resources') {
      const assets = db.prepare(`${libraryAssets} ORDER BY created_at DESC`).all();
      const jobs = db.prepare('SELECT id, draft, created_at, status, saved, output_deleted FROM jobs').all();
      const jobsById = new Map(jobs.map(row => [row.id, row]));
      const files = await readdir(videoDir, { withFileTypes: true });
      const videos = files.filter(file => file.isFile() && file.name.endsWith('.mp4') && uuid.test(file.name.slice(0, -4)));
      const references = new Set(db.prepare(`SELECT DISTINCT reference.value AS id FROM jobs, json_each(jobs.draft, '$.assetIds') AS reference
        WHERE jobs.status IN ('local', 'submitting', 'pending', 'running')`).all().map(row => row.id));
      const resources = await Promise.all([
        ...assets.map(async row => {
          const info = await stat(join(mediaDir, row.filename)).catch(() => null);
          return {
            id: row.id, type: 'upload', kind: row.kind, category: categoryOf(row), name: row.label, filename: row.original_name,
            bytes: info?.isFile() ? info.size : null, createdAt: row.created_at, inUse: references.has(row.id),
            fileUrl: `/api/assets/${row.id}`, deleteUrl: `/api/assets/${row.id}`,
          };
        }),
        ...videos.map(async file => {
          const id = file.name.slice(0, -4);
          const row = jobsById.get(id);
          const draft = row ? JSON.parse(row.draft) : {};
          const info = await stat(join(videoDir, file.name)).catch(() => null);
          const fileUrl = `/api/resources/videos/${id}`;
          return {
            id, type: 'generated', kind: 'video', category: 'video', name: draft.shot || file.name,
            filename: draft.shot ? `${draft.shot}.mp4` : file.name, project: draft.project, bytes: info?.isFile() ? info.size : null, createdAt: row?.created_at || info?.mtime,
            inUse: busy.has(id) || cancelling.has(id) || Boolean(row && ['local', 'submitting', 'pending', 'running'].includes(row.status)),
            fileUrl, deleteUrl: fileUrl,
          };
        }),
      ]);
      return send(res, 200, { resources });
    }
    const resourceVideo = /^\/api\/resources\/videos\/([a-f0-9-]{36})$/i.exec(route);
    if (resourceVideo && uuid.test(resourceVideo[1])) {
      const id = resourceVideo[1];
      const job = jobById(id);
      const path = join(videoDir, `${id}.mp4`);
      if (reading) {
        const shot = job ? JSON.parse(job.draft).shot : id;
        return await fileResponse(req, res, path, 'video/mp4', url.searchParams.has('download') ? `${shot || id}.mp4` : '');
      }
      if (method === 'DELETE') {
        if (busy.has(id) || cancelling.has(id) || (job && ['local', 'submitting', 'pending', 'running'].includes(job.status))) {
          throw new ApiError('任务仍在使用成片，请稍后重试', 409);
        }
        cancelling.add(id);
        try {
          await rm(path, { force: true });
          if (job) db.prepare('UPDATE jobs SET saved = 0, output_deleted = 1, download_error = ?, next_at = -1 WHERE id = ?').run('', id);
          return send(res, 200, { deleted: true });
        } finally {
          cancelling.delete(id);
        }
      }
    }
    if (method === 'POST' && route === '/api/assets') return send(res, 201, { asset: await addAsset(req, url) });

    const assetRoute = /^\/api\/assets\/([a-f0-9-]{36})$/i.exec(route);
    if (assetRoute) {
      const [, id] = assetRoute;
      if (method === 'DELETE') {
        const asset = deleteAsset(id) || db.prepare('SELECT assets.id, assets.filename FROM assets JOIN asset_library ON asset_library.asset_id = assets.id WHERE assets.id = ? AND deleted_at IS NOT NULL').get(id);
        if (asset) await purgeAsset(asset, true);
        return send(res, 200, { deleted: true });
      }
      const body = method === 'PATCH' ? await readJSON(req) : null;
      const row = assetById(id);
      if (!row) throw new ApiError('素材找不到', 404);
      if (reading) return await fileResponse(req, res, join(mediaDir, row.filename), row.mime, url.searchParams.has('download') ? row.original_name : '');
      if (body) {
        const label = Object.hasOwn(body, 'label') ? String(body.label ?? '').trim().slice(0, 80) : row.label;
        const category = Object.hasOwn(body, 'category') ? body.category : categoryOf(row);
        if (!label) throw new ApiError('请输入素材名称', 400);
        if (!categories[row.kind].includes(category)) throw new ApiError('请选择与文件类型匹配的分类', 400);
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('UPDATE assets SET label = ? WHERE id = ?').run(label, row.id);
          setCategory.run(row.id, category);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return send(res, 200, { asset: assetView(assetById(row.id)) });
      }
    }

    if (method === 'GET' && route === '/api/jobs') {
      return send(res, 200, { jobs: db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 200').all().map(jobView) });
    }
    if (method === 'POST' && route === '/api/jobs') {
      const active = session;
      if (!active) throw new ApiError('请先在连接设置里填写 ReelBox 卡密', 401);
      const draft = getDraft(await readJSON(req));
      const old = jobById(draft.id);
      if (old) {
        if (old.card !== active.fingerprint || old.draft !== JSON.stringify(draft)) throw new ApiError('该任务编号已用于另一次提交', 409);
        return send(res, 200, { job: jobView(old) });
      }
      const assets = draft.assetIds.map(assetById);
      if (assets.some((asset) => !asset)) throw new ApiError('一个参考素材已找不到', 400);
      const checked = compileDraft(draft, assets, active.presets);
      if (checked.errors.length) throw new ApiError(checked.errors.join('。'), 400);
      const grouped = Object.fromEntries(Object.entries(checked.grouped).map(([kind, items]) => [kind, items.map((asset) => asset.id)]));
      const prepared = { payload: checked.payload, grouped, source: Boolean(checked.mode.source) };
      db.prepare('INSERT INTO jobs (id, card, draft, prepared, status, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(draft.id, active.fingerprint, JSON.stringify(draft), JSON.stringify(prepared), 'local', now(), now());
      send(res, 202, { job: jobView(jobById(draft.id)) });
      tick();
      return;
    }

    const jobRoute = /^\/api\/jobs\/([a-f0-9-]{36})\/(video|cancel|redownload)$/i.exec(route);
    if (jobRoute) {
      const [, id, action] = jobRoute;
      const job = jobById(id);
      if (!job) throw new ApiError('任务找不到', 404);
      if (action === 'video' && reading && job.saved && !job.output_deleted) {
        const draft = JSON.parse(job.draft);
        const attachment = url.searchParams.has('download') ? `${draft.shot}-${job.remote_id}.mp4` : '';
        return await fileResponse(req, res, join(videoDir, `${id}.mp4`), 'video/mp4', attachment);
      }
      if (action === 'cancel' && method === 'POST') {
        if (job.status === 'cancelled') return send(res, 200, { job: jobView(job) });
        if (cancelling.has(id)) throw new ApiError('取消请求正在处理', 409);
        cancelling.add(id);
        try {
          await busy.get(id);
          let current = jobById(id);
          if (current.status === 'local') {
            db.prepare('UPDATE jobs SET status = ?, progress = ?, error = ? WHERE id = ?')
              .run('cancelled', '', '', id);
          } else if (current.status !== 'cancelled') {
            if (!['submitting', 'pending', 'running'].includes(current.status)) {
              throw new ApiError('任务已结束，无法取消', 409);
            }
            const active = session;
            if (active?.fingerprint !== current.card) throw new ApiError('请先连接提交这单时使用的卡密', 401);
            if (!current.remote_id) {
              const remote = await active.client.find(id);
              if (!remote) throw new ApiError('还未拿到 ReelBox 任务编号，请稍后再试', 409);
              acceptRemote(id, remote);
              current = jobById(id);
            }
            if (['pending', 'running'].includes(current.status)) {
              acceptRemote(id, await active.client.cancel(current.remote_id));
            }
            if (jobById(id).status !== 'cancelled') {
              throw new ApiError('ReelBox 未确认取消，请查看任务状态', 409);
            }
          }
          return send(res, 200, { job: jobView(jobById(id)) });
        } finally {
          cancelling.delete(id);
        }
      }
      if (action === 'redownload' && method === 'POST') {
        if (job.status !== 'done' || job.saved || job.output_deleted || cancelling.has(id)) throw new ApiError('此任务无需重新下载', 409);
        if (session?.fingerprint !== job.card) throw new ApiError('请先连接提交这单时使用的卡密', 401);
        db.prepare('UPDATE jobs SET download_error = ?, attempts = 0, next_at = ? WHERE id = ?').run('', now(), id);
        send(res, 200, { job: jobView(jobById(id)) });
        tick();
        return;
      }
    }
    send(res, 404, { error: '找不到这个页面或操作' });
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    const message = error.status ? error.message : '操作暂时失败，请稍后重试';
    if (!error.status) console.error(error.message);
    send(res, error.status || 503, { error: message });
  }
});

server.requestTimeout = 300_000;
server.listen(port, host, () => console.log(`H3 视频工作台 http://${host}:${server.address().port}`));
setInterval(tick, 1_250).unref();
