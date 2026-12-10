import { modelRequestUrl, modelSettingsKey } from './model-client.js?v=magpie-local-1';

(() => {
  const container = document.querySelector('[data-model-settings]');
  if (!container) return;

  const storageKey = modelSettingsKey;
  container.innerHTML = `
    <details class="model-settings">
      <summary>模型调用器 <span>OpenAI 兼容</span></summary>
      <div class="model-settings-fields">
        <label class="field"><span>模型服务地址</span><input id="modelEndpoint" type="url" placeholder="https://api.example.com/v1" /></label>
        <div class="field">
          <label for="modelApiKey">模型 API Key</label>
          <div class="secret-input"><input id="modelApiKey" type="password" autocomplete="off" /><button id="toggleModelKey" type="button" aria-controls="modelApiKey" aria-label="显示模型 API Key">显示</button></div>
        </div>
        <label class="field"><span>当前模型</span><select id="modelSelect"></select></label>
        <div class="settings-actions"><button id="fetchModels" class="clear-key" type="button">拉取模型</button><button id="saveModelSettings" class="save-key" type="button">保存模型配置</button></div>
        <p id="modelSettingsMessage" class="settings-message" role="status"></p>
      </div>
    </details>`;

  const get = id => container.querySelector(`#${id}`);
  const details = container.querySelector('details');
  const endpoint = get('modelEndpoint');
  const key = get('modelApiKey');
  const reveal = get('toggleModelKey');
  const select = get('modelSelect');
  const fetchButton = get('fetchModels');
  const saveButton = get('saveModelSettings');
  const message = get('modelSettingsMessage');
  const panel = container.closest('.settings-panel');
  let catalog = { endpoint: '', models: [], model: '' };
  let dirty = false;

  function notify(text, error = false) {
    message.textContent = text;
    message.classList.toggle('error', error);
  }

  function serviceAddress() {
    return endpoint.value.trim().replace(/\/+$/, '');
  }

  function updateModels() {
    const { models, model } = catalog.endpoint === serviceAddress() ? catalog : { models: [], model: '' };
    select.replaceChildren();
    if (!models.length) select.add(new Option('请先拉取模型', ''));
    for (const id of models) select.add(new Option(id, id));
    if (models.includes(model)) select.value = model;
    select.disabled = !models.length;
  }

  function restore() {
    let config;
    try { config = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}; }
    catch { config = {}; }
    endpoint.value = config.endpoint || '';
    key.value = config.apiKey || '';
    const models = Array.isArray(config.models) ? config.models.filter(id => typeof id === 'string' && id) : [];
    const model = typeof config.model === 'string' ? config.model : '';
    if (model && !models.includes(model)) models.unshift(model);
    catalog = { endpoint: serviceAddress(), models, model };
    updateModels();
    notify('');
  }

  function readConnection() {
    const address = serviceAddress();
    const apiKey = key.value.trim();
    if (!address || !apiKey) throw new Error('请先填写模型服务地址和 API Key。');
    let url;
    try { url = new URL(address); }
    catch { throw new Error('请输入有效的模型服务地址。'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error('请输入有效的 HTTP 或 HTTPS 模型服务地址。');
    }
    return { address, apiKey };
  }

  async function fetchModels() {
    try {
      const { address, apiKey } = readConnection();
      const url = modelRequestUrl(address, 'models');
      [endpoint, key, fetchButton, saveButton].forEach(control => { control.disabled = true; });
      notify('正在拉取模型…');
      const response = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` }, credentials: 'omit', redirect: 'error' });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload?.error?.message || payload?.message;
        throw new Error(typeof detail === 'string' ? detail.replaceAll(apiKey, '[已隐藏]') : `拉取模型失败（HTTP ${response.status}）。`);
      }
      const entries = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
      const models = [...new Set(entries.map(item => typeof item === 'string' ? item : item?.id)
        .filter(id => typeof id === 'string' && id))].sort((a, b) => a.localeCompare(b));
      if (!models.length) throw new Error('接口未返回可用的模型列表。');
      catalog = { endpoint: address, models, model: select.value };
      updateModels();
      dirty = true;
      notify(`已拉取 ${models.length} 个模型。选择后点击“保存模型配置”。`);
    } catch (error) {
      notify(error instanceof TypeError ? '连接模型服务失败，请检查地址、网络或跨域设置。' : error.message, true);
    } finally {
      [endpoint, key, fetchButton, saveButton].forEach(control => { control.disabled = false; });
    }
  }

  endpoint.addEventListener('input', () => {
    dirty = true;
    updateModels();
    notify('');
  });
  key.addEventListener('input', () => { dirty = true; notify(''); });
  select.addEventListener('change', () => { catalog.model = select.value; dirty = true; });
  reveal.addEventListener('click', () => {
    const show = key.type === 'password';
    key.type = show ? 'text' : 'password';
    reveal.textContent = show ? '隐藏' : '显示';
    reveal.setAttribute('aria-label', `${show ? '隐藏' : '显示'}模型 API Key`);
  });
  fetchButton.addEventListener('click', fetchModels);
  saveButton.addEventListener('click', () => {
    try {
      const { address, apiKey } = readConnection();
      const model = select.value;
      const models = catalog.endpoint === address ? catalog.models : [];
      localStorage.setItem(storageKey, JSON.stringify({ endpoint: address, apiKey, model, models }));
      catalog.model = model;
      dirty = false;
      notify(model ? '模型配置已保存。' : '服务地址和密钥已保存。拉取并选择模型后即可使用。');
    } catch (error) { notify(error.message, true); }
  });
  function openFromLink() {
    if (location.hash !== '#model-settings') return;
    if (panel.classList.contains('hidden')) document.getElementById('settingsButton').click();
    details.open = true;
    endpoint.focus();
  }

  restore();
  window.addEventListener('storage', event => {
    if (event.key === storageKey && !dirty && !fetchButton.disabled) restore();
  });
  window.addEventListener('hashchange', openFromLink);
  openFromLink();
})();
