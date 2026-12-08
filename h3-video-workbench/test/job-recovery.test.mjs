import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

test('recovers a ReelBox order with a string ID and saves its video', { timeout: 25_000 }, async (t) => {
  const requestId = '7bef5c77-2142-4540-b32a-8e475d64b2ad';
  const remoteId = 'jb0007abc';
  const video = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  let submissions = 0;
  let recovered = false;
  let storageAuthorization;
  const vendor = createServer((req, res) => {
    const send = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/api/v1/presets') {
      return send({ presets: [{ name: 'standard', family: 'recipe', available: true }] });
    }
    if (req.method === 'POST' && req.url === '/api/v1/jobs') {
      if (req.headers['idempotency-key'] !== requestId) return send({ message: 'Missing idempotency key' }, 400);
      submissions++;
      req.resume();
      // ReelBox accepted the job, but the submit response was lost.
      return send({ message: 'Temporary gateway error' }, 503);
    }
    if (req.url === `/api/v1/jobs/by-request/${requestId}` && submissions) {
      recovered = true;
      return send({ job: { id: remoteId, status: 'running' } });
    }
    if (req.url === `/api/v1/jobs/${remoteId}`) return send({ job: { id: remoteId, status: 'done' } });
    if (req.url === `/api/v1/jobs/${remoteId}/video?download=1`) {
      res.writeHead(302, { Location: '/object.mp4' });
      return res.end();
    }
    if (req.url === '/object.mp4') {
      storageAuthorization = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      return res.end(video);
    }
    return send({}, 404);
  });
  vendor.listen(0, '127.0.0.1');
  await once(vendor, 'listening');
  const dataDir = await mkdtemp(join(tmpdir(), 'h3-job-recovery-'));
  const app = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('../', import.meta.url), stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, H3_PORT: '0', H3_PUBLIC_ORIGIN: '', H3_CARD: 'TEST-ONLY', H3_DATA_DIR: dataDir,
      H3_VENDOR_BASE: `http://127.0.0.1:${vendor.address().port}` },
  });
  const exited = once(app, 'exit');
  t.after(async () => {
    app.kill();
    await exited;
    vendor.closeAllConnections();
    await new Promise((done) => vendor.close(done));
    if (dirname(dataDir) === resolve(tmpdir()) && basename(dataDir).startsWith('h3-job-recovery-')) {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  const [output] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(5_000) });
  const origin = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin);
  const queued = await fetch(`${origin}/api/jobs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: requestId, mode: 'standard', orientation: 'landscape', parts: ['A street scene'], assetIds: [] }),
  });
  assert.equal(queued.status, 202);

  let job;
  for (let attempt = 0; attempt < 65; attempt++) {
    const response = await fetch(`${origin}/api/jobs`);
    job = (await response.json()).jobs[0];
    if (job.saved) break;
    await delay(250);
  }
  assert.equal(job.status, 'done');
  assert.equal(job.remoteId, remoteId);
  assert.equal(job.saved, true);
  assert.equal(submissions, 1);
  assert.equal(recovered, true);
  assert.equal(storageAuthorization, undefined);
  assert.deepEqual(await readFile(join(dataDir, 'videos', `${requestId}.mp4`)), video);
});
