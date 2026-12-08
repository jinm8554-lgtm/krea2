import { openAsBlob } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { rm, rename } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createReelBox(base, card) {
  const url = (route) => new URL(`/api/v1${route}`, base);
  const authorization = { Authorization: `Bearer ${card}` };

  async function request(route, options = {}) {
    const response = await fetch(url(route), {
      ...options,
      headers: { ...authorization, ...options.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(options.body instanceof FormData ? 180_000 : 30_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = Array.isArray(body.detail) ? body.detail.map((error) => error.msg).join('；') : '';
      throw new ApiError(body.message || detail || `ReelBox 返回 HTTP ${response.status}`, response.status, body.error);
    }
    return body;
  }

  return {
    async catalog() {
      const result = await request('/presets');
      if (!Array.isArray(result.presets) || !result.presets.length) throw new Error('ReelBox 没有返回档位目录');
      return result.presets;
    },
    async upload(asset, path) {
      const form = new FormData();
      const field = asset.kind === 'image' ? 'files' : 'file';
      const route = asset.kind === 'image' ? '/uploads' : `/uploads/${asset.kind}`;
      form.append(field, await openAsBlob(path, { type: asset.mime }), asset.original_name);
      const result = await request(route, { method: 'POST', body: form });
      const ref = result.items?.[0]?.ref ?? result.item?.ref;
      if (typeof ref !== 'string' || !ref) throw new Error('素材上传后没有返回编号');
      return ref;
    },
    async submit(id, payload) {
      const result = await request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
        body: JSON.stringify(payload),
      });
      return result.job;
    },
    async find(id) {
      try {
        return (await request(`/jobs/by-request/${encodeURIComponent(id)}`)).job;
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },
    async job(id) {
      return (await request(`/jobs/${encodeURIComponent(id)}`)).job;
    },
    async cancel(id) {
      return (await request(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' })).job;
    },
    async download(id, destination) {
      const source = url(`/jobs/${encodeURIComponent(id)}/video?download=1`);
      const signal = AbortSignal.timeout(300_000);
      let response = await fetch(source, { headers: authorization, redirect: 'manual', signal });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error('ReelBox 没有返回下载地址');
        const target = new URL(location, source);
        if (target.protocol !== 'https:' && !(source.protocol === 'http:' && target.origin === source.origin)) {
          throw new Error('ReelBox 返回了不受支持的下载地址');
        }
        response = await fetch(target, { signal });
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new ApiError(response.status === 404 ? '成片尚不可下载或已过保留期' : `下载返回 HTTP ${response.status}`, response.status);
      }
      const type = (response.headers.get('content-type') ?? '').split(';')[0];
      if (!response.body || !['video/mp4', 'application/octet-stream', ''].includes(type)) {
        await response.body?.cancel();
        throw new Error('下载响应不是 MP4 视频');
      }
      const temporary = `${destination}.partial`;
      try {
        await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
        await rename(temporary, destination);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    },
  };
}
