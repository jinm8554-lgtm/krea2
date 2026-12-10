import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { request as requestHttps } from 'node:https';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const host = '127.0.0.1';
const port = Number(process.env.KREA_PREVIEW_PORT || 5173);
const upstreamPort = Number(process.env.H3_PORT || 3789);
const runningHubPort = Number(process.env.H3_RUNNINGHUB_PORT || 4173);
const workbench = '/h3-video-workbench';
const runningHub = '/h3-runninghub';
const magpieRoutes = new Map([
  ['/api/local-magpie/models', { method: 'GET', upstreamPath: '/v1/models' }],
  ['/api/local-magpie/chat/completions', { method: 'POST', upstreamPath: '/v1/chat/completions' }],
  ['/api/local-magpie/images/generations', { method: 'POST', upstreamPath: '/v1/images/generations', timeout: 300_000 }],
  ['/api/local-magpie/images/edits', { method: 'POST', upstreamPath: '/v1/images/edits', timeout: 300_000 }],
]);
const hosts = new Set([`${host}:${port}`, `localhost:${port}`]);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const workbenchFiles = new Map([
  [`${workbench}/`, 'h3-video-workbench/public/index.html'],
  [`${workbench}/style.css`, 'h3-video-workbench/public/style.css'],
  [`${workbench}/app.js`, 'h3-video-workbench/public/app.js'],
  [`${workbench}/spec.mjs`, 'h3-video-workbench/lib/spec.mjs'],
]);
const contentPolicy = "default-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'";

function reply(res, status, error) {
  res.writeHead(status, { 'Content-Type': types['.json'] });
  res.end(JSON.stringify({ error }));
}

function proxyWorkbench(req, res, url, destinationPort, upstreamPath) {
  const headers = { host: `${host}:${destinationPort}` };
  for (const key of ['content-type', 'content-length', 'range', 'sec-fetch-site']) {
    if (req.headers[key] !== undefined) headers[key] = req.headers[key];
  }
  if (req.headers.origin) headers.origin = `http://${headers.host}`;

  const upstream = request({
    hostname: host,
    port: destinationPort,
    method: req.method,
    path: upstreamPath + url.search,
    headers,
  }, (response) => {
    const responseHeaders = { ...response.headers };
    delete responseHeaders.connection;
    delete responseHeaders['keep-alive'];
    delete responseHeaders['transfer-encoding'];
    res.writeHead(response.statusCode, responseHeaders);
    void pipeline(response, res).catch(() => {});
  });
  upstream.on('error', () => {
    if (!res.headersSent && !res.destroyed) {
      reply(res, 502, '无法连接 H3 视频工作台服务，请检查本地后端是否已启动。');
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  req.pipe(upstream);
}

function proxyMagpie(req, res, url, origin, route) {
  function fail(status, message) {
    res.writeHead(status, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: { message } }));
  }

  const site = req.headers['sec-fetch-site'];
  if ((req.headers.origin && req.headers.origin !== origin) || (site && site !== 'same-origin')) {
    return fail(403, '请在本地预览页面中调用模型。');
  }
  const imageCatalog = route.upstreamPath === '/v1/models' && url.search === '?kind=image';
  if (req.method !== route.method || (url.search && !imageCatalog)) {
    return fail(405, '不支持此调用方式。');
  }
  const authorization = req.headers.authorization;
  if (!/^Bearer \S+$/i.test(authorization || '')) {
    return fail(401, '请在 API 设置中填写模型 API Key。');
  }
  const headers = { authorization, accept: 'application/json' };
  if (req.method === 'POST') {
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return fail(415, '模型请求需使用 JSON。');
    }
    headers['content-type'] = 'application/json';
  }

  const upstream = requestHttps({
    hostname: 'magpie.bacao.fun',
    method: req.method,
    path: route.upstreamPath + (imageCatalog ? '?kind=image' : ''),
    headers,
  }, response => {
    if (response.statusCode >= 300 && response.statusCode < 400) {
      response.resume();
      return fail(502, '模型网关返回了重定向，请检查服务地址。');
    }
    if (!/^application\/json\b/i.test(response.headers['content-type'] || '')) {
      response.resume();
      return fail(502, '模型网关未返回 JSON。');
    }
    res.writeHead(response.statusCode, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' });
    void pipeline(response, res).catch(() => {});
  });
  upstream.setTimeout(route.timeout ?? 90_000, () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent && !res.destroyed) fail(502, '本地预览无法连接 Magpie 模型网关。');
  });
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  req.pipe(upstream);
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!hosts.has(req.headers.host) || !req.url.startsWith('/') || req.url.startsWith('//')) {
    return reply(res, 403, '请通过本机预览地址访问。');
  }

  const origin = `http://${req.headers.host}`;
  const url = URL.parse(req.url, origin);
  if (!url || url.origin !== origin) return reply(res, 400, '请求地址无效。');
  const { pathname } = url;
  const magpieRoute = magpieRoutes.get(pathname);
  if (magpieRoute) return proxyMagpie(req, res, url, origin, magpieRoute);
  const isReelBox = pathname === workbench || pathname.startsWith(`${workbench}/`);
  const isRunningHub = pathname === runningHub || pathname.startsWith(`${runningHub}/`);
  if (isReelBox || isRunningHub) {
    if (isReelBox) res.setHeader('Content-Security-Policy', contentPolicy);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const prefix = isReelBox ? workbench : runningHub;
    if (pathname.startsWith(`${prefix}/api/`)) {
      const site = req.headers['sec-fetch-site'];
      if ((req.headers.origin && req.headers.origin !== origin) || site === 'cross-site' || site === 'same-site') {
        return reply(res, 403, '请在当前工作台中操作。');
      }
      return isReelBox
        ? proxyWorkbench(req, res, url, upstreamPort, pathname.slice(workbench.length))
        : proxyWorkbench(req, res, url, runningHubPort, pathname);
    }
  }
  if (!['GET', 'HEAD'].includes(req.method)) return reply(res, 405, '不支持此请求方法。');
  if (pathname === workbench || pathname === runningHub) {
    res.writeHead(308, { Location: `${pathname}/${url.search}` });
    return res.end();
  }
  if (isRunningHub) return proxyWorkbench(req, res, url, runningHubPort, pathname);

  let file = workbenchFiles.get(pathname);
  if (pathname === '/') file = 'index.html';
  if (/^\/[\w-]+\.(html|js|css)$|^\/(?:vendor\/[\w.-]+\.js|workflows\/[\w-]+\.json)$/.test(pathname)) {
    file = pathname.slice(1);
  }
  if (!file) return reply(res, 404, '页面不存在。');
  const path = join(root, file);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return reply(res, 404, '页面不存在。');
  res.writeHead(200, {
    'Content-Type': types[extname(file)],
    'Content-Length': info.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(path), res).catch(() => {});
});

server.listen(port, host, () => console.log(`八草AI创作工具箱 http://${host}:${port}/`));
