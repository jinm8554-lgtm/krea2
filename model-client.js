export const modelSettingsKey = 'krea2-openai-compatible-caller-v1';

export function readModelConfiguration() {
  try {
    const { endpoint, apiKey, model } = JSON.parse(localStorage.getItem(modelSettingsKey) || '{}') ?? {};
    if ([endpoint, apiKey, model].every(value => typeof value === 'string' && value.trim())) {
      return { address: endpoint.trim(), key: apiKey.trim(), model: model.trim() };
    }
  } catch {
    // An unreadable configuration can be replaced in API settings.
  }
  return null;
}

export async function requestChat({ address, key, model }, messages) {
  let url;
  try {
    url = new URL(address);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
  } catch {
    throw new Error('请检查 API 设置中的模型服务地址。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/i, '') + '/chat/completions';

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: false, messages }),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(90_000),
    });
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new Error('润色 API 请求超时。');
    throw new Error('无法连接润色 API。请检查地址，以及服务商是否允许当前网页跨域访问。');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const raw = data?.error?.message || data?.message || '';
    const detail = typeof raw === 'string' ? raw.replaceAll(key, '[已隐藏]').slice(0, 250) : '';
    throw new Error(detail || '模型服务返回错误（HTTP ' + response.status + '）。');
  }
  if (!data) throw new Error('模型服务没有返回可读取的 JSON。请检查接口地址。');
  return data;
}
