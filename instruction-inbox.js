import { listImageModels, modelSettingsKey, readModelConfiguration, readModelConnection, requestChat, requestImage } from './model-client.js?v=image-1';
import { readReferenceImage } from './h3-reference-image.js?v=instruction-inbox-1';
import { initialInstruction } from './instruction-inbox-seed.js';

const libraryKey = 'krea2-instruction-inbox-v1';
const migrationKey = libraryKey + '-migrated';
const libraryEndpoint = './h3-runninghub/api/instruction-library';
const imageModelKey = 'krea2-instruction-inbox-image-model-v1';
const allowedImages = new Set(['image/png', 'image/jpeg', 'image/webp']);
const uncategorized = '';
const currentView = ' ';
const defaultLibrary = {
  categories: ['人物资产'],
  entries: [{ ...initialInstruction, category: '人物资产' }],
  selectedId: initialInstruction.id,
};
const get = id => document.getElementById(id);
const editor = get('instructionEditor');
const nameField = get('instructionName');
const categoryField = get('instructionCategory');
const bodyField = get('instructionBody');
const addButton = get('newInstruction');
const addCategory = get('newCategory');
const categoryFilters = get('categoryFilters');
const categoryEditor = get('categoryEditor');
const categoryName = get('categoryName');
const instructionList = get('instructionList');
const currentPanel = get('currentInstructionPanel');
const showCurrentCategory = get('showCurrentCategory');
const editCurrent = get('editCurrentInstruction');
const deleteDialog = get('deleteDialog');
const draft = get('promptInput');
const result = get('promptResult');
const fileInput = get('referenceFiles');
const referenceList = get('referenceList');
const generateButton = get('generatePrompt');
const copyInput = get('copyInput');
const clearInput = get('clearInput');
const copyResult = get('copyResult');
const libraryStatus = get('libraryStatus');
const libraryConnection = get('libraryConnection');
const generationStatus = get('generationStatus');
const resultStatus = get('resultStatus');
const modeControls = [...document.querySelectorAll('[name="inboxMode"]')];
const imageModel = get('imageModel');
const imageModelStatus = get('imageModelStatus');
const loadImageModels = get('loadImageModels');
const imageElement = get('generatedImage');
const downloadImage = get('downloadImage');
downloadImage.before(window.ImageClipboard.copyButton(() => activeImage?.url));
const openImage = get('openImage');
let references = [];
let editingId = null;
let editingCategory = null;
let editorTrigger;
let categoryTrigger;
let pendingDelete = null;
let visibleCategory = currentView;
let busy = false;
let imageMode = false;
let imageCatalog = { address: '', models: [] };
let imageOptionsAddress = '';
let activeImage = null;
let loadingCatalog = false;
let revision = null;
let savingLibrary = false;
let syncingLibrary = false;
let migrationPending = true;

function notify(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = String(error);
}

function readBrowserLibrary() {
  const stored = localStorage.getItem(libraryKey);
  if (stored === null) return null;
  const library = JSON.parse(stored);
  if (!Array.isArray(library?.entries) ||
      !library.entries.every(entry => entry && ['id', 'name', 'body'].every(key => typeof entry[key] === 'string' && entry[key].trim()))) {
    throw new Error('Invalid instruction library');
  }
  const entries = library.entries.map(entry => ({
    ...entry,
    category: typeof entry.category === 'string' ? entry.category.trim() : uncategorized,
  }));
  const savedCategories = Array.isArray(library.categories) ? library.categories : [];
  const categories = [...new Set([...savedCategories, ...entries.map(entry => entry.category)]
    .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))];
  const selectedId = entries.some(entry => entry.id === library.selectedId) ? library.selectedId : null;
  return { categories, entries, selectedId };
}

async function requestLibrary(options = {}) {
  const response = await fetch(libraryEndpoint, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(120_000),
    ...options,
  });
  const data = await response.json().catch(() => null);
  if (response.status === 413) {
    throw new Error(data?.error || '指令库总大小超过了服务器允许的请求大小。');
  }
  if (response.status === 409) {
    const fresh = await requestLibrary();
    applyServerLibrary(fresh);
    renderLibrary();
    throw new Error('另一台设备更新了指令库，已载入最新版本。请核对后重试。');
  }
  if (!response.ok || typeof data?.revision !== 'string' || !Array.isArray(data?.library?.entries)) {
    throw new Error(data?.error || '无法连接服务器指令库，请登录站点并刷新。');
  }
  return data;
}

function applyServerLibrary(data) {
  revision = data.revision;
  library = data.library;
}

function readLibrary() {
  if (revision === null || syncingLibrary || savingLibrary) throw new Error('服务器指令库正在连接或保存，请稍后重试。');
  return library;
}

async function saveLibrary(next) {
  readLibrary();
  savingLibrary = true;
  try {
    applyServerLibrary(await requestLibrary({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, library: next }),
    }));
  } finally {
    savingLibrary = false;
  }
}

let library = { categories: [], entries: [], selectedId: null };

async function syncLibrary() {
  if (savingLibrary || syncingLibrary) return;
  syncingLibrary = true;
  const previousRevision = revision;
  try {
    const fresh = await requestLibrary();
    if (!editor.hidden || !categoryEditor.hidden || deleteDialog.open) return;
    applyServerLibrary(fresh);
    if (migrationPending) {
      let browserLibrary;
      try {
        if (!localStorage.getItem(migrationKey)) browserLibrary = readBrowserLibrary();
      } catch {
        notify(libraryStatus, '旧浏览器指令库无法读取，服务器指令库仍可使用。', true);
      }
      if (browserLibrary) {
        const categories = [...new Set([...library.categories, ...browserLibrary.categories])];
        const entries = [...library.entries];
        const signatures = new Set(entries.map(entry => JSON.stringify([entry.name, entry.body, entry.category])));
        const usedIds = new Set(entries.map(entry => entry.id));
        for (const entry of browserLibrary.entries) {
          if (entry.id === initialInstruction.id && entry.name === initialInstruction.name &&
              entry.body === initialInstruction.body && (!entry.category || entry.category === '人物资产')) continue;
          const signature = JSON.stringify([entry.name, entry.body, entry.category]);
          if (signatures.has(signature)) continue;
          const id = usedIds.has(entry.id) ? crypto.randomUUID() : entry.id;
          entries.push({ ...entry, id });
          usedIds.add(id);
          signatures.add(signature);
        }
        if (entries.length !== library.entries.length || categories.length !== library.categories.length) {
          applyServerLibrary(await requestLibrary({
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ revision, library: { ...library, categories, entries } }),
          }));
        }
        try {
          localStorage.setItem(migrationKey, '1');
        } catch {
          // Repeated merges are safe when browser storage is unavailable.
        }
      }
      migrationPending = false;
    }
    libraryConnection.textContent = '已连接服务器指令库';
  } catch (error) {
    libraryConnection.textContent = revision === null ? '服务器指令库暂不可用' : '暂时无法同步服务器指令库';
    notify(libraryStatus, error.message, true);
  } finally {
    syncingLibrary = false;
    if (revision !== previousRevision) renderLibrary();
  }
}

function categoryLabel(category) {
  return category || '未分类';
}

function activeInstruction() {
  return library.entries.find(entry => entry.id === library.selectedId);
}

function renderLibrary() {
  const { categories, entries, selectedId } = library;
  addButton.disabled = addCategory.disabled = revision === null;
  if (visibleCategory !== uncategorized && !categories.includes(visibleCategory)) visibleCategory = currentView;
  const filters = [currentView, ...categories, uncategorized];
  categoryFilters.replaceChildren(...filters.map(category => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.category = category;
    button.textContent = category === currentView ? '当前指令' : categoryLabel(category);
    button.setAttribute('aria-pressed', String(category === visibleCategory));
    return button;
  }));
  get('categoryActions').hidden = !categories.includes(visibleCategory);
  const current = activeInstruction();
  get('activeInstruction').textContent = current?.name ?? '未选择';
  const showCurrent = visibleCategory === currentView;
  currentPanel.hidden = !showCurrent || !current;
  const empty = get('instructionEmpty');
  instructionList.replaceChildren();
  instructionList.hidden = showCurrent;
  if (showCurrent) {
    showCurrentCategory.textContent = current ? `查看分类 · ${categoryLabel(current.category)}` : '';
    get('currentInstructionBody').textContent = current?.body ?? '';
    empty.hidden = Boolean(current);
    empty.textContent = revision === null ? '' : entries.length
      ? '请选择一个分类，再点击指令旁的「使用」。'
      : '还没有指令，点击「新建指令」添加。';
    return;
  }

  const shown = entries.filter(entry => entry.category === visibleCategory);
  for (const [position, entry] of shown.entries()) {
    const row = get('instructionRow').content.firstElementChild.cloneNode(true);
    row.dataset.id = entry.id;
    row.querySelector('strong').textContent = entry.name;
    row.querySelector('span').textContent = categoryLabel(entry.category);
    const use = row.querySelector('[data-action="use"]');
    const selected = entry.id === selectedId;
    use.textContent = selected ? '使用中' : '使用';
    use.setAttribute('aria-pressed', String(selected));
    use.setAttribute('aria-label', `${use.textContent} ${entry.name}`);
    row.querySelector('[data-action="up"]').disabled = position === 0;
    row.querySelector('[data-action="down"]').disabled = position === shown.length - 1;
    for (const [action, label] of [['up', '上移'], ['down', '下移'], ['edit', '编辑'], ['delete', '删除']]) {
      row.querySelector(`[data-action="${action}"]`).setAttribute('aria-label', `${label} ${entry.name}`);
    }
    instructionList.append(row);
  }
  empty.hidden = shown.length > 0;
  empty.textContent = '这个分类还没有指令。';
}

function focusCategory() {
  [...categoryFilters.children].find(button => button.dataset.category === visibleCategory)?.focus();
}

function focusInstruction(id, action) {
  const row = [...instructionList.children].find(item => item.dataset.id === id);
  const button = row?.querySelector(`[data-action="${action}"]`);
  (button && !button.disabled ? button : row?.querySelector('[data-action="use"]') ?? addButton).focus();
}

function openEditor(entry, trigger) {
  if (savingLibrary) return;
  if (!categoryEditor.hidden) {
    notify(libraryStatus, '请先保存或取消正在编辑的分类。', true);
    categoryName.focus();
    return;
  }
  editingId = entry?.id ?? null;
  editorTrigger = trigger;
  nameField.value = entry?.name ?? '';
  bodyField.value = entry?.body ?? '';
  categoryField.replaceChildren(...[uncategorized, ...library.categories].map(category => new Option(categoryLabel(category), category)));
  categoryField.value = entry?.category ?? (visibleCategory === currentView ? uncategorized : visibleCategory);
  editor.hidden = false;
  nameField.focus();
  notify(libraryStatus, '');
}

function openCategoryEditor(category, trigger) {
  if (savingLibrary) return;
  if (!editor.hidden) {
    notify(libraryStatus, '请先保存或取消正在编辑的指令。', true);
    nameField.focus();
    return;
  }
  editingCategory = category;
  categoryTrigger = trigger;
  categoryName.value = category ?? '';
  categoryEditor.hidden = false;
  categoryName.focus();
  notify(libraryStatus, '');
}

function confirmDelete(type, id, name) {
  if (savingLibrary) return;
  pendingDelete = { type, id };
  deleteDialog.returnValue = '';
  get('deleteTitle').textContent = type === 'category' ? '删除分类' : '删除指令';
  get('deleteMessage').textContent = type === 'category'
    ? `删除「${name}」后，该分类下的指令会移到「未分类」。`
    : `确定删除「${name}」？`;
  deleteDialog.showModal();
}

renderLibrary();
void syncLibrary();
window.addEventListener('focus', () => {
  if (editor.hidden && categoryEditor.hidden && !deleteDialog.open) void syncLibrary();
});
categoryFilters.addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  visibleCategory = button.dataset.category;
  renderLibrary();
  focusCategory();
});
showCurrentCategory.addEventListener('click', () => {
  const current = activeInstruction();
  if (!current) return;
  visibleCategory = current.category;
  renderLibrary();
  focusCategory();
});
editCurrent.addEventListener('click', () => {
  const current = activeInstruction();
  if (current) openEditor(current, editCurrent);
});
addButton.addEventListener('click', () => openEditor(null, addButton));
get('cancelEdit').addEventListener('click', () => {
  editor.hidden = true;
  if (editorTrigger?.isConnected) editorTrigger.focus();
  else focusInstruction(editingId, 'edit');
});
addCategory.addEventListener('click', () => openCategoryEditor(null, addCategory));
get('editCategory').addEventListener('click', event => openCategoryEditor(visibleCategory, event.currentTarget));
get('cancelCategory').addEventListener('click', () => {
  categoryEditor.hidden = true;
  if (categoryTrigger === addCategory) addCategory.focus();
  else focusCategory();
});
get('deleteCategory').addEventListener('click', () => confirmDelete('category', visibleCategory, visibleCategory));

instructionList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const entry = library.entries.find(item => item.id === button.closest('li').dataset.id);
  if (!entry) return;
  const { action } = button.dataset;
  if (action === 'edit') return openEditor(entry, button);
  if (action === 'delete') return confirmDelete('instruction', entry.id, entry.name);
  try {
    const stored = readLibrary();
    const entries = [...stored.entries];
    const current = entries.find(item => item.id === entry.id);
    if (!current) {
      library = stored;
      renderLibrary();
      notify(libraryStatus, '这条指令已在其他页面删除。', true);
      return;
    }
    if (action === 'use') {
      await saveLibrary({ ...stored, selectedId: entry.id });
    } else {
      const siblings = entries.filter(item => item.category === current.category);
      const index = siblings.indexOf(current);
      const adjacent = siblings[index + (action === 'up' ? -1 : 1)];
      if (!adjacent) return;
      const from = entries.indexOf(current);
      const to = entries.indexOf(adjacent);
      [entries[from], entries[to]] = [entries[to], entries[from]];
      await saveLibrary({ ...stored, entries });
    }
    renderLibrary();
    focusInstruction(entry.id, action);
    notify(libraryStatus, action === 'use' ? `已切换到「${current.name}」。` : '顺序已保存。');
  } catch (error) {
    notify(libraryStatus, error.message, true);
  }
});

deleteDialog.addEventListener('close', async () => {
  const target = pendingDelete;
  pendingDelete = null;
  if (deleteDialog.returnValue !== 'delete' || !target) return;
  try {
    const stored = readLibrary();
    if (target.type === 'category') {
      const entries = stored.entries.map(entry => entry.category === target.id ? { ...entry, category: uncategorized } : entry);
      await saveLibrary({ ...stored, entries, categories: stored.categories.filter(category => category !== target.id) });
      if (!editor.hidden) {
        [...categoryField.options].find(option => option.value === target.id)?.remove();
        if (!categoryField.value) categoryField.value = uncategorized;
      }
      if (editingCategory === target.id) categoryEditor.hidden = true;
      visibleCategory = uncategorized;
    } else {
      const entries = stored.entries.filter(entry => entry.id !== target.id);
      const selectedId = stored.selectedId === target.id ? null : stored.selectedId;
      await saveLibrary({ ...stored, entries, selectedId });
      if (editingId === target.id) editor.hidden = true;
    }
    renderLibrary();
    focusCategory();
    notify(libraryStatus, target.type === 'category' ? '分类已删除。' : '指令已删除。');
  } catch (error) {
    notify(libraryStatus, error.message, true);
  }
});

categoryEditor.addEventListener('submit', async event => {
  event.preventDefault();
  const name = categoryName.value.trim();
  if (!name || name === '未分类' || name === '全部') {
    notify(libraryStatus, '请输入分类名称。「全部」和「未分类」是系统分类。', true);
    categoryName.focus();
    return;
  }
  try {
    const stored = readLibrary();
    if (editingCategory && !stored.categories.includes(editingCategory)) {
      notify(libraryStatus, '这个分类已被删除，可以重新新建。', true);
      return;
    }
    if (stored.categories.includes(name) && name !== editingCategory) {
      notify(libraryStatus, '这个分类名称已存在。', true);
      return;
    }
    const categories = editingCategory
      ? stored.categories.map(category => category === editingCategory ? name : category)
      : [...stored.categories, name];
    const entries = stored.entries.map(entry => entry.category === editingCategory ? { ...entry, category: name } : entry);
    await saveLibrary({ ...stored, categories, entries });
    visibleCategory = name;
    categoryEditor.hidden = true;
    renderLibrary();
    focusCategory();
    notify(libraryStatus, '分类已保存。');
  } catch (error) {
    notify(libraryStatus, error.message, true);
  }
});

editor.addEventListener('submit', async event => {
  event.preventDefault();
  const name = nameField.value.trim();
  const body = bodyField.value;
  const category = categoryField.value;
  if (!name || !body.trim()) {
    notify(libraryStatus, '请填写指令名称和正文。', true);
    (!name ? nameField : bodyField).focus();
    return;
  }
  try {
    const stored = readLibrary();
    if (editingId && !stored.entries.some(entry => entry.id === editingId)) {
      notify(libraryStatus, '这条指令已被删除，可以重新新建。', true);
      return;
    }
    if (category && !stored.categories.includes(category)) {
      notify(libraryStatus, '这个分类已变更，请重新选择分类。', true);
      categoryField.replaceChildren(...[uncategorized, ...stored.categories].map(value => new Option(categoryLabel(value), value)));
      categoryField.focus();
      return;
    }
    const entry = { id: editingId ?? crypto.randomUUID(), name, body, category };
    const entries = editingId
      ? stored.entries.map(saved => saved.id === entry.id ? entry : saved)
      : [...stored.entries, entry];
    await saveLibrary({ ...stored, entries });
    if (visibleCategory !== currentView || !editingId) visibleCategory = category;
    editor.hidden = true;
    renderLibrary();
    if (visibleCategory === currentView) editCurrent.focus();
    else focusInstruction(entry.id, 'use');
    notify(libraryStatus, '指令已保存。');
  } catch (error) {
    notify(libraryStatus, error.message, true);
  }
});
window.addEventListener('storage', event => {
  if (event.key === modelSettingsKey || event.key === imageModelKey || event.key === null) refreshModels();
});


function updateButtons() {
  copyInput.disabled = !draft.value;
  clearInput.disabled = busy || (!draft.value && !references.length);
  copyResult.disabled = !result.value;
  fileInput.disabled = busy;
  generateButton.disabled = busy;
  generateButton.textContent = busy ? '正在生成…' : imageMode ? '生成图片' : '生成提示词';
  modeControls.forEach(control => { control.disabled = busy; });
  loadImageModels.disabled = busy || loadingCatalog;
  imageModel.disabled = busy || loadingCatalog || imageModel.options.length < 2;
  referenceList.querySelectorAll('button').forEach(button => { button.disabled = busy; });
}

function renderReferences() {
  referenceList.replaceChildren(...references.map(reference => {
    const row = document.createElement('li');
    const image = document.createElement('img');
    image.src = reference.url;
    image.alt = '';
    const name = document.createElement('span');
    name.textContent = reference.file.name;
    name.title = reference.file.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `移除 ${reference.file.name}`);
    remove.addEventListener('click', () => {
      URL.revokeObjectURL(reference.url);
      references = references.filter(item => item !== reference);
      renderReferences();
      fileInput.focus();
    });
    row.append(image, name, remove);
    return row;
  }));
  referenceList.hidden = !references.length;
  get('referenceSummary').textContent = references.length ? `已添加 ${references.length} 张 · Ctrl+V 继续添加` : 'PNG、JPG、WebP · 可 Ctrl+V 粘贴';
  updateButtons();
}

function appendReferences(files) {
  if (busy) {
    notify(generationStatus, '正在生成，请稍后再添加参考图。', true);
    return;
  }
  const accepted = files.filter(file => allowedImages.has(file.type));
  references.push(...accepted.map(file => ({ file, url: URL.createObjectURL(file) })));
  fileInput.value = '';
  renderReferences();
  notify(generationStatus, files.length !== accepted.length ? '部分文件未添加。请选择 PNG、JPG 或 WebP 图片。' : '', files.length !== accepted.length);
}
fileInput.addEventListener('change', () => {
  appendReferences(Array.from(fileInput.files));
});
window.ImageClipboard.listen(files => {
  if (!editor.hidden || !categoryEditor.hidden || deleteDialog.open) return false;
  appendReferences(files);
});
draft.addEventListener('input', updateButtons);
clearInput.addEventListener('click', () => {
  draft.value = '';
  for (const reference of references) URL.revokeObjectURL(reference.url);
  references = [];
  renderReferences();
  draft.focus();
  notify(generationStatus, '输入和参考图已清空。');
});

async function copyText(field, status, label) {
  try {
    await navigator.clipboard.writeText(field.value);
    notify(status, `已复制${label}。`);
  } catch {
    field.focus();
    field.select();
    const copied = document.execCommand('copy');
    notify(status, copied ? `已复制${label}。` : '已选中文本，可按 Ctrl+C 复制。', !copied);
  }
}

copyInput.addEventListener('click', () => copyText(draft, generationStatus, '输入'));
copyResult.addEventListener('click', () => copyText(result, resultStatus, '结果'));

function savedImageModel(address) {
  try {
    const saved = JSON.parse(localStorage.getItem(imageModelKey) || 'null');
    return saved?.address === address && typeof saved.model === 'string' ? saved.model : '';
  } catch {
    return '';
  }
}

function refreshModels() {
  const configuration = readModelConfiguration();
  get('modelLabel').textContent = configuration ? `使用通用 AI 模型 · ${configuration.model}` : '使用通用 AI 模型';
  const address = readModelConnection()?.address;
  imageOptionsAddress = address;
  const saved = savedImageModel(address);
  const models = imageCatalog.address === address ? imageCatalog.models : saved ? [saved] : [];
  imageModel.replaceChildren(new Option(models.length ? '选择图片模型' : '请先拉取图片模型', ''),
    ...models.map(model => new Option(model, model)));
  if (models.includes(saved)) imageModel.value = saved;
  updateButtons();
}

function openModelSettings() {
  const button = get('settingsButton');
  if (button.getAttribute('aria-expanded') !== 'true') button.click();
  document.querySelector('.model-settings').open = true;
  get('modelEndpoint').focus();
}

for (const control of modeControls) {
  control.addEventListener('change', () => {
    imageMode = control.value === 'image';
    get('imageModelSettings').hidden = get('imageResult').hidden = !imageMode;
    result.hidden = copyResult.hidden = get('modelLabel').hidden = imageMode;
    get('resultTitle').textContent = imageMode ? '图片结果' : '生成结果';
    notify(generationStatus, '');
    notify(resultStatus, '');
    refreshModels();
  });
}

loadImageModels.addEventListener('click', async () => {
  const connection = readModelConnection();
  if (!connection) {
    openModelSettings();
    notify(imageModelStatus, '请先保存模型服务地址和 API Key。', true);
    return;
  }
  loadingCatalog = true;
  updateButtons();
  notify(imageModelStatus, '正在拉取图片模型…');
  try {
    const models = await listImageModels(connection);
    const current = readModelConnection();
    if (current?.address !== connection.address || current.key !== connection.key) {
      notify(imageModelStatus, '模型连接已更改，请重新拉取。');
      return;
    }
    imageCatalog = { address: connection.address, models };
    refreshModels();
    notify(imageModelStatus, models.length ? `已拉取 ${models.length} 个图片模型。` : '这个接口未列出图片模型。');
  } catch (error) {
    notify(imageModelStatus, error.message, true);
  } finally {
    loadingCatalog = false;
    updateButtons();
  }
});

imageModel.addEventListener('change', () => {
  const connection = readModelConnection();
  if (!connection) return refreshModels();
  try {
    localStorage.setItem(imageModelKey, JSON.stringify({ address: connection.address, model: imageModel.value }));
    notify(imageModelStatus, imageModel.value ? '图片模型已保存。' : '');
  } catch {
    notify(imageModelStatus, '无法保存图片模型。', true);
  }
});

function readResult(data) {
  const content = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.filter(part => typeof part?.text === 'string').map(part => part.text).join('\n')
    : content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('模型没有返回文字。请检查所选模型后重试。');
  return text.trim();
}

function readImageResult(data) {
  for (const entry of Array.isArray(data?.data) ? data.data : []) {
    const uri = typeof entry?.url === 'string' ? entry.url : '';
    const embedded = /^data:image\/(png|jpeg|webp);base64,([\s\S]+)$/i.exec(uri);
    const base64 = entry?.b64_json || embedded?.[2];
    if (typeof base64 === 'string') {
      try {
        const bytes = Uint8Array.fromBase64
          ? Uint8Array.fromBase64(base64)
          : Uint8Array.from(atob(base64), character => character.charCodeAt(0));
        const format = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpeg'
          : bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'png'
          : bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP' ? 'webp' : '';
        if (format) {
          const blob = new Blob([bytes], { type: 'image/' + format });
          return { url: URL.createObjectURL(blob), extension: format === 'jpeg' ? 'jpg' : format, local: true };
        }
      } catch {
        // The gateway may include a usable image URL alongside invalid image data.
      }
    }
    const url = URL.parse(uri);
    if (url?.protocol === 'https:' && !url.username && !url.password) return { url: url.href, local: false };
  }
  throw new Error('图片接口没有返回可用的图片。');
}

async function renderImage(data) {
  const next = readImageResult(data);
  const preview = new Image();
  preview.referrerPolicy = 'no-referrer';
  preview.src = next.url;
  try {
    await preview.decode();
  } catch {
    if (next.local) {
      URL.revokeObjectURL(next.url);
      throw new Error('返回的图片无法解码。');
    }
  }
  if (activeImage?.local) URL.revokeObjectURL(activeImage.url);
  activeImage = next;
  imageElement.src = next.url;
  imageElement.hidden = false;
  get('imageResultEmpty').hidden = true;
  get('imageResultActions').hidden = false;
  openImage.hidden = next.local;
  if (next.local) openImage.removeAttribute('href');
  else openImage.href = next.url;
}

downloadImage.addEventListener('click', async () => {
  const image = activeImage;
  if (!image) return;
  downloadImage.disabled = true;
  let downloadUrl = image.url;
  let extension = image.extension;
  try {
    if (!image.local) {
      const response = await fetch(image.url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30_000) });
      const blob = await response.blob();
      if (!response.ok || !allowedImages.has(blob.type)) throw new Error();
      extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type.split('/')[1];
      downloadUrl = URL.createObjectURL(blob);
    }
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `generated-image.${extension}`;
    link.click();
    if (!image.local) setTimeout(() => URL.revokeObjectURL(downloadUrl), 30_000);
    notify(resultStatus, '');
  } catch {
    notify(resultStatus, '这个图片地址不支持直接下载，请点击「打开原图」后保存。', true);
  } finally {
    downloadImage.disabled = false;
  }
});

get('generationForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const instruction = activeInstruction();
  const input = draft.value.trim();
  if (!instruction || (!imageMode && !input && !references.length)) {
    notify(generationStatus, !instruction ? '请先在指令库选一条指令。' : '请填写要求或上传参考图。', true);
    return;
  }
  const configuration = imageMode ? readModelConnection() : readModelConfiguration();
  if (!configuration) {
    openModelSettings();
    notify(generationStatus, imageMode ? '请先保存模型服务地址和 API Key。' : '请先在 API 设置中保存通用模型配置。', true);
    return;
  }
  if (imageMode && (!imageModel.value || imageOptionsAddress !== configuration.address)) {
    notify(generationStatus, '请先拉取并选择图片模型。', true);
    (imageModel.disabled ? loadImageModels : imageModel).focus();
    return;
  }
  if (!imageMode && (configuration.model === 'agy-cli/gemini-3.1-flash-image' ||
      configuration.model === savedImageModel(configuration.address) ||
      (imageCatalog.address === configuration.address && imageCatalog.models.includes(configuration.model)))) {
    openModelSettings();
    notify(generationStatus, '当前通用模型是图片模型。请在 API 设置中选择文字模型，或切到「直接出图」。', true);
    return;
  }
  const model = imageMode ? imageModel.value : configuration.model;
  busy = true;
  updateButtons();
  notify(generationStatus, references.length ? '正在读取参考图…' : imageMode ? '正在生成图片…' : '正在生成提示词…');
  notify(resultStatus, '');
  try {
    const images = [];
    for (const { url, file } of references) images.push(await readReferenceImage(url, file.name));
    if (imageMode) {
      notify(generationStatus, '正在生成图片…');
      const prompt = [instruction.body, input && '补充要求\n' + input].filter(Boolean).join('\n\n');
      await renderImage(await requestImage({ ...configuration, model }, prompt, images));
    } else {
      notify(generationStatus, '正在生成提示词…');
      const system = '你负责把用户提供的要求和参考图片整理成可直接使用的文字提示词。按下方指令处理，只返回文字结果。\n\n' + instruction.body;
      const content = images.length ? [
        { type: 'text', text: input || '请按照所选指令和参考图生成提示词。' },
        ...images.map(url => ({ type: 'image_url', image_url: { url } })),
      ] : input;
      const data = await requestChat(configuration, [
        { role: 'system', content: system },
        { role: 'user', content },
      ]);
      result.value = readResult(data);
      result.scrollTop = 0;
    }
    notify(generationStatus, '生成完成。');
  } catch (error) {
    const detail = error instanceof Error ? error.message : '生成时发生错误，请重试。';
    notify(generationStatus, detail, true);
  } finally {
    busy = false;
    updateButtons();
  }
});

get('saveModelSettings').addEventListener('click', refreshModels);
refreshModels();
