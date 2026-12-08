import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

test('classifies an existing library, moves images and protects active job references', { timeout: 15_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'h3-asset-library-'));
  const database = join(dataDir, 'workbench.sqlite');
  const legacyId = '34a2ae5e-13ec-4661-b9b8-a1b5c6c3afad';
  const db = new DatabaseSync(database);
  db.exec(`
    CREATE TABLE assets (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, mime TEXT NOT NULL, filename TEXT NOT NULL,
      original_name TEXT NOT NULL, label TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  db.prepare('INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    legacyId, 'image', 'image/png', `${legacyId}.png`, '香港街景.png', '香港街景', 4, 1,
  );

  const app = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('../', import.meta.url), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, H3_PORT: '0', H3_PUBLIC_ORIGIN: '', H3_CARD: '', H3_DATA_DIR: dataDir },
  });
  const exited = once(app, 'exit');
  t.after(async () => {
    app.kill();
    await exited;
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const [output] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(5_000) });
  const origin = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin);
  const get = (path, options) => fetch(origin + path, options);
  const patch = (id, body) => get(`/api/assets/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const upload = (name, category) => get(`/api/assets?${new URLSearchParams({ name, category })}`, {
    method: 'POST', body: Buffer.from('test file'),
  });
  const { assets } = await (await get('/api/assets')).json();
  assert.equal(assets[0].category, 'background');
  assert.equal((await patch(legacyId, { category: 'video' })).status, 400);
  const { asset: renamed } = await (await patch(legacyId, { category: 'character', label: '角色图' })).json();
  assert.equal(renamed.category, 'character');
  assert.equal(renamed.label, '角色图');

  assert.equal((await upload('片段.mp4', 'audio')).status, 400);
  for (const [name, category] of [['人物.png', 'character'], ['原声.mp3', 'audio'], ['短片.mp4', 'video']]) {
    const response = await upload(name, category);
    assert.equal(response.status, 201);
    assert.equal((await response.json()).asset.category, category);
  }
  const { asset } = await (await upload('夜景.png', 'background')).json();
  const file = join(dataDir, 'assets', `${asset.id}.png`);
  assert.equal(await readFile(file, 'utf8'), 'test file');

  db.prepare('INSERT INTO jobs (id, card, draft, prepared, status, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('test-job', 'test', JSON.stringify({ assetIds: [asset.id] }), '{}', 'running', 1, 1);
  assert.equal((await get(asset.url, { method: 'DELETE' })).status, 409);
  assert.equal((await get(asset.url)).status, 200);

  db.prepare("UPDATE jobs SET status = 'done', saved = 1 WHERE id = 'test-job'").run();
  db.prepare('INSERT INTO uploads VALUES (?, ?, ?, ?)').run(asset.id, 'test', 'cached-ref', 1);
  assert.equal((await get(asset.url, { method: 'DELETE' })).status, 200);
  assert.equal((await get(asset.url, { method: 'DELETE' })).status, 200);
  assert.equal((await get(asset.url)).status, 404);
  const list = await (await get('/api/assets')).json();
  assert.equal(list.assets.some(({ id }) => id === asset.id), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM uploads WHERE asset_id = ?').get(asset.id).total, 0);
  assert.equal((await (await get('/api/jobs')).json()).jobs[0].saved, true);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});
