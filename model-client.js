export const modelSettingsKey = 'krea2-openai-compatible-caller-v1';

export function readModelConnection() {
  try {
    const { endpoint, apiKey, model } = JSON.parse(localStorage.getItem(modelSettingsKey) || '{}') ?? {};
    if ([endpoint, apiKey].every(value => typeof value === 'string' && value.trim())) {
      return { address: endpoint.trim(), key: apiKey.trim(), model: typeof model === 'string' ? model.trim() : '' };
    }
  } catch {
    // An unreadable configuration can be replaced in API settings.
  }
  return null;
}

export function readModelConfiguration() {
  const configuration = readModelConnection();
  return configuration?.model ? configuration : null;
}

export function modelRequestUrl(address, operation) {
  let url;
  try {
    url = new URL(address);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
  } catch {
    throw new Error('请检查 API 设置中的模型服务地址。');
  }
  const basePath = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models|images\/(?:generations|edits))$/i, '');
  url.pathname = basePath + '/' + operation;
  if (location.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(location.hostname) &&
      url.origin === 'https://magpie.bacao.fun' && basePath === '/v1' && !url.search) {
    return new URL('/api/local-magpie/' + operation, location.origin);
  }
  return url;
}

async function requestModelJson(url, key, payload, timeout) {
  const headers = { Authorization: 'Bearer ' + key, Accept: 'application/json' };
  if (payload) headers['Content-Type'] = 'application/json';
  let response;
  let data;
  try {
    response = await fetch(url, {
      method: payload ? 'POST' : 'GET',
      headers,
      body: payload ? JSON.stringify(payload) : undefined,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout),
    });
    data = await response.json().catch(error => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new Error('模型 API 请求超时。');
    throw new Error('无法连接模型 API。请检查地址，以及服务商是否允许当前网页跨域访问。');
  }
  if (!response.ok || data?.error) {
    const raw = data?.error?.message || data?.message || '';
    const detail = typeof raw === 'string' ? raw.replaceAll(key, '[已隐藏]').slice(0, 250) : '';
    throw new Error(detail || '模型服务返回错误（HTTP ' + response.status + '）。');
  }
  if (!data) throw new Error('模型服务没有返回可读取的 JSON。请检查接口地址。');
  return data;
}

export function requestChat({ address, key, model }, messages) {
  return requestModelJson(modelRequestUrl(address, 'chat/completions'), key, { model, stream: false, messages }, 90_000);
}

export async function listImageModels({ address, key }) {
  const url = modelRequestUrl(address, 'models');
  url.searchParams.set('kind', 'image');
  const data = await requestModelJson(url, key, undefined, 30_000);
  if (!Array.isArray(data.data)) throw new Error('接口没有返回图片模型列表。');
  return [...new Set(data.data.filter(item =>
    item?.kind === 'image' || (Array.isArray(item?.output_modalities) && item.output_modalities.includes('image')))
    .map(item => item.id).filter(id => typeof id === 'string' && id.trim()))].sort();
}

export function requestImage({ address, key, model }, prompt, references) {
  const operation = references.length ? 'images/edits' : 'images/generations';
  const payload = { model, prompt, n: 1, response_format: 'b64_json' };
  if (references.length) payload.images = references.map(image_url => ({ image_url }));
  return requestModelJson(modelRequestUrl(address, operation), key, payload, 300_000);
}
