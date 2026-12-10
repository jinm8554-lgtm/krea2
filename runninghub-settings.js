(() => {
  const storageKey = 'runninghub_api_key';
  const wrap = document.querySelector('[data-runninghub-settings]');
  if (!wrap) return;
  const modelOnly = wrap.hasAttribute('data-model-only');
  wrap.innerHTML = `
    <button id="settingsButton" class="site-header-button" type="button" aria-expanded="false" aria-controls="settingsPanel">
      <span class="settings-icon" aria-hidden="true">⚙</span><span>API 设置</span>${modelOnly ? '' : '<i id="keyState">未设置</i>'}
    </button>
    <section id="settingsPanel" class="settings-panel hidden" aria-label="API 设置">
      <div class="settings-title"><strong>${modelOnly ? '通用 AI 设置' : 'RunningHub API Key'}</strong><button id="closeSettings" type="button" aria-label="关闭设置">×</button></div>
      ${modelOnly ? '' : `<label class="field api-key-field">
        <span>API Key</span>
        <div class="secret-input"><input id="apiKey" type="password" autocomplete="off" placeholder="粘贴你的 32 位 API Key" /><button id="toggleKey" type="button" aria-label="显示 API Key">显示</button></div>
        <small>仅保存在当前浏览器。</small>
      </label>
      <div class="settings-actions"><button id="clearKey" class="clear-key" type="button">清除</button><button id="saveKey" class="save-key" type="button">保存设置</button></div>
      <p id="settingsMessage" class="settings-message" aria-live="polite"></p>`}
      <div data-model-settings></div>
    </section>`;
  const button = document.getElementById('settingsButton');
  const panel = document.getElementById('settingsPanel');
  const input = document.getElementById('apiKey');
  const reveal = document.getElementById('toggleKey');
  const status = document.getElementById('keyState');
  const message = document.getElementById('settingsMessage');
  const hint = document.getElementById('openSettingsHint');

  function refresh() {
    input.value = localStorage.getItem(storageKey) || '';
    status.textContent = input.value ? '已保存' : '未设置';
    status.classList.toggle('saved', Boolean(input.value));
  }

  function notify(text, error = false) {
    message.textContent = text;
    message.classList.toggle('error', error);
  }

  function toggle(open) {
    panel.classList.toggle('hidden', !open);
    button.setAttribute('aria-expanded', String(open));
    if (open) (input || panel.querySelector('summary'))?.focus();
  }

  button.addEventListener('click', () => toggle(panel.classList.contains('hidden')));
  document.getElementById('closeSettings').addEventListener('click', () => { toggle(false); button.focus(); });
  hint?.addEventListener('click', () => toggle(true));
  reveal?.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    reveal.textContent = show ? '隐藏' : '显示';
    reveal.setAttribute('aria-label', `${reveal.textContent} API Key`);
  });
  document.getElementById('saveKey')?.addEventListener('click', () => {
    const key = input.value.trim();
    if (!key) { notify('请先填写 API Key。', true); return; }
    localStorage.setItem(storageKey, key);
    refresh();
    notify('RunningHub API Key 已保存到此浏览器。');
  });
  document.getElementById('clearKey')?.addEventListener('click', () => {
    localStorage.removeItem(storageKey);
    refresh();
    notify('本机已保存的 API Key 已清除。');
  });
  document.addEventListener('pointerdown', event => {
    if (!panel.classList.contains('hidden') && !event.target.closest('.settings-wrap')) toggle(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.classList.contains('hidden')) { toggle(false); button.focus(); }
  });
  if (!modelOnly) {
    window.addEventListener('storage', event => { if (event.key === storageKey || event.key === null) refresh(); });
    refresh();
  }
})();
