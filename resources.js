const $ = id => document.getElementById(id);
const sources = {
  reelbox: { label: 'ReelBox', endpoint: '/h3-video-workbench/api/resources', prefix: '/h3-video-workbench' },
  runninghub: { label: 'RunningHub', endpoint: '/h3-runninghub/api/resources', prefix: '' },
  browser: { label: '浏览器图片池' },
};
const categories = { character: '人物', background: '背景', image: '图片', video: '视频', audio: '音频', file: '其他文件' };
const pageSize = 24;
const records = new Map();
const errors = new Map();
const selection = new Set();
const objectUrls = new Set();
let storage = 'all';
let type = 'all';
let category = 'all';
let page = 0;
let busy = false;
let deleting = [];

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function button(text, action, className = '') {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function size(bytes) {
  if (bytes === null) return '文件缺失';
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return value.toFixed(value >= 100 ? 0 : 1) + ' ' + units[unit];
}

const totalBytes = items => items.reduce((sum, item) => sum + (item.bytes ?? 0), 0);
const all = () => [...records.values()].flat();
const keyOf = item => item.storage + ':' + item.id;
const sourceLabel = item => item.source || sources[item.storage].label;

function status(message, error = false) {
  $('status').textContent = message;
  $('status').dataset.error = String(error);
}

async function requestJson(url, method = 'GET') {
  const response = await fetch(url, {
    method, cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(30_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '服务器返回 HTTP ' + response.status + '，请检查站点连接');
  return data;
}

function imageStore(mode, operation) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('krea2-runninghub-image-pool', 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('images')) open.result.createObjectStore('images', { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('图片池正在升级，请关闭旧页面后重试'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction('images', mode);
        const request = operation(transaction.objectStore('images'));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error || new Error('图片池操作失败')); };
      } catch (error) { db.close(); reject(error); }
    };
  });
}

async function loadBrowser() {
  const images = await imageStore('readonly', store => store.getAll());
  return images.filter(image => image.blob instanceof Blob).map(image => ({
    id: image.id, storage: 'browser', type: 'generated', kind: 'image', category: 'image',
    name: image.name || '生成图片', filename: image.name || 'image.png', source: image.source || 'Krea 2',
    bytes: image.blob.size + (image.originalBlob instanceof Blob ? image.originalBlob.size : 0),
    createdAt: image.createdAt, blob: image.blob, originalBlob: image.originalBlob, originalName: image.originalName,
  }));
}

async function loadSource(id) {
  if (id === 'browser') return loadBrowser();
  const source = sources[id];
  const data = await requestJson(source.endpoint);
  if (!Array.isArray(data.resources)) throw new Error('此服务尚未更新资源接口');
  return data.resources.map(item => ({ ...item, storage: id, fileUrl: source.prefix + item.fileUrl, deleteUrl: source.prefix + item.deleteUrl }));
}

async function refresh(message = '', failed = false) {
  if (busy) return;
  busy = true;
  $('refresh').disabled = true;
  $('refresh').textContent = '读取中…';
  status('正在读取资源…');
  await Promise.all(Object.keys(sources).map(async id => {
    try {
      records.set(id, await loadSource(id));
      errors.delete(id);
    } catch (error) {
      errors.set(id, error.message || '读取失败');
      records.delete(id);
    }
  }));
  const available = new Set(all().map(keyOf));
  for (const key of selection) if (!available.has(key)) selection.delete(key);
  busy = false;
  $('refresh').disabled = false;
  $('refresh').textContent = '刷新资源';
  const warnings = [...errors].map(([id, error]) => sources[id].label + '：' + error);
  status([message, ...warnings].filter(Boolean).join('\n'), failed || warnings.length > 0);
  render();
}

function renderTotals() {
  const items = all();
  $('totalCount').textContent = items.length + ' 项';
  $('totalSize').textContent = '服务器 ' + size(totalBytes(items.filter(item => item.storage !== 'browser'))) + ' · 浏览器 ' + size(totalBytes(records.get('browser') || []));
  for (const id of Object.keys(sources)) {
    const items = records.get(id) || [];
    $(id + 'Size').textContent = errors.has(id) ? '读取失败' : size(totalBytes(items));
    $(id + 'Count').textContent = errors.has(id) ? '请检查后端或浏览器' : items.length + ' 项资源';
  }
  document.querySelectorAll('[data-storage]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.storage === storage)));
}

function visible() {
  const query = $('query').value.trim().toLowerCase();
  const result = all().filter(item =>
    (storage === 'all' || storage === item.storage) &&
    (type === 'all' || type === item.type) &&
    (category === 'all' || category === item.category || category === 'image' && item.kind === 'image') &&
    (!query || [item.name, item.filename, item.project, sourceLabel(item), categories[item.category]].some(text => String(text || '').toLowerCase().includes(query))));
  const time = item => new Date(item.createdAt || 0).getTime();
  const order = $('sort').value;
  return result.sort((a, b) => {
    if (order === 'large') return (b.bytes ?? 0) - (a.bytes ?? 0);
    if (order === 'name') return String(a.name).localeCompare(String(b.name), 'zh-CN');
    return order === 'old' ? time(a) - time(b) : time(b) - time(a);
  });
}

function renderCategories() {
  const options = type === 'generated' ? ['video', 'image', 'audio', 'file'] :
    type === 'upload' ? ['character', 'background', 'video', 'audio'] :
      ['character', 'background', 'video', 'audio', 'image', 'file'];
  $('categories').replaceChildren(...['all', ...options].map(value => {
    const node = button(value === 'all' ? '全部分类' : categories[value], () => {
      category = value;
      resetPage();
    });
    node.setAttribute('aria-pressed', String(value === category));
    return node;
  }));
}

function blobUrl(blob) {
  const url = URL.createObjectURL(blob);
  objectUrls.add(url);
  return url;
}

function mediaUrl(item) { return item.blob ? blobUrl(item.blob) : item.fileUrl; }

function download(item, original = false) {
  const blob = original ? item.originalBlob : item.blob;
  if (blob) {
    const link = el('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = original ? item.originalName || 'original.png' : item.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  const link = el('a');
  link.href = item.fileUrl + '?download=1';
  link.download = item.filename || item.name;
  link.click();
}

function showPreview(item) {
  const dialog = $('previewDialog');
  $('previewTitle').textContent = item.name;
  $('previewMeta').textContent = [sourceLabel(item), item.storage === 'browser' ? '浏览器' : '服务器', size(item.bytes)].join(' · ');
  const media = $('previewMedia');
  media.replaceChildren();
  const url = mediaUrl(item);
  if (['image', 'video', 'audio'].includes(item.kind)) {
    const node = el(item.kind === 'image' ? 'img' : item.kind);
    if (item.kind === 'image') node.alt = item.name;
    else { node.controls = true; node.preload = 'metadata'; }
    node.src = url;
    node.addEventListener('error', () => media.replaceChildren(el('p', 'empty', '无法预览，可尝试直接下载')));
    media.append(node);
  } else media.append(el('p', 'empty', '此文件类型可直接下载'));
  const actions = [button('下载文件', () => download(item), 'primary')];
  if (item.kind === 'image') actions.push(window.ImageClipboard.copyButton(item.blob || item.fileUrl));
  if (item.originalBlob instanceof Blob) actions.push(button('下载高清化原图', () => download(item, true)));
  $('previewActions').replaceChildren(...actions);
  dialog.showModal();
}

function deletable(item) { return !item.inUse && !busy; }

function renderRow(item) {
  const row = el('article', 'resource-row');
  row.dataset.key = keyOf(item);
  const checked = el('input');
  checked.type = 'checkbox';
  checked.disabled = !deletable(item);
  checked.checked = selection.has(keyOf(item));
  checked.setAttribute('aria-label', '选择 ' + item.name);
  checked.addEventListener('change', () => {
    if (checked.checked) selection.add(keyOf(item)); else selection.delete(keyOf(item));
    renderSelection();
  });
  const thumb = button('', () => showPreview(item), 'thumb');
  thumb.disabled = item.bytes === null;
  thumb.setAttribute('aria-label', '预览 ' + item.name);
  if (item.kind === 'image' && item.bytes !== null) {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.src = mediaUrl(item);
    img.addEventListener('error', () => thumb.replaceChildren(el('span', '', '图片')));
    thumb.append(img);
  } else thumb.append(el('span', '', item.bytes === null ? '缺失' : categories[item.kind] || '文件'));
  const name = el('div');
  name.append(el('div', 'resource-title', item.name),
    el('p', 'resource-sub', [item.project, item.filename !== item.name && item.filename].filter(Boolean).join(' · ')));
  const place = el('div', 'location');
  place.append(el('span', '', sourceLabel(item)), el('small', '', item.storage === 'browser' ? '浏览器 · 生成图片' : '服务器 · ' + (item.type === 'upload' ? '上传' : '生成') + (categories[item.category] || '文件')));
  const bytes = el('div', 'size');
  bytes.append(el('span', '', size(item.bytes)), el('small', '', item.createdAt ? new Date(item.createdAt).toLocaleDateString('zh-CN') : ''));
  if (item.originalBlob instanceof Blob) bytes.append(el('small', '', '含原图'));
  const actions = el('div', 'row-actions');
  const preview = button('预览', () => showPreview(item));
  const save = button('下载', () => download(item));
  const remove = button(item.inUse ? '使用中' : '删除', () => confirmDelete([item]), 'danger');
  preview.disabled = save.disabled = item.bytes === null;
  remove.disabled = !deletable(item);
  if (item.originalBlob instanceof Blob) actions.append(button('原图', () => download(item, true)));
  if (item.kind === 'image' && item.bytes !== null) actions.append(window.ImageClipboard.copyButton(item.blob || item.fileUrl));
  actions.append(preview, save, remove);
  row.append(checked, thumb, name, place, bytes, actions);
  return row;
}

function renderSelection() {
  const items = visible().slice(page * pageSize, (page + 1) * pageSize).filter(deletable);
  const selected = items.filter(item => selection.has(keyOf(item)));
  $('selectPage').disabled = !items.length || busy;
  $('selectPage').checked = items.length > 0 && selected.length === items.length;
  $('selectPage').indeterminate = selected.length > 0 && selected.length < items.length;
  $('selectionCount').textContent = '已选 ' + selection.size + ' 项';
  $('deleteSelected').disabled = !selection.size || busy;
}

function render() {
  renderTotals();
  renderCategories();
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls.clear();
  const items = visible();
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  page = Math.min(page, pages - 1);
  const current = items.slice(page * pageSize, (page + 1) * pageSize);
  $('resourceList').replaceChildren(...(current.length ? current.map(renderRow) : [el('p', 'empty', '当前分类没有资源')]));
  $('shownCount').textContent = items.length + ' 项 · ' + size(totalBytes(items));
  $('pageInfo').textContent = (page + 1) + ' / ' + pages;
  $('prev').disabled = page === 0;
  $('next').disabled = page >= pages - 1;
  renderSelection();
}

function resetPage() { selection.clear(); page = 0; render(); }

function confirmDelete(items) {
  deleting = items.filter(deletable);
  if (!deleting.length) return;
  const location = [...new Set(deleting.map(item => item.storage === 'browser' ? '当前浏览器' : sources[item.storage].label + ' 服务器'))].join('、');
  const target = deleting.length === 1 ? '「' + deleting[0].name + '」' : deleting.length + ' 项资源';
  const originalNotice = deleting.some(item => item.originalBlob instanceof Blob) ? '\n高清化结果随附的原图也将删除。' : '';
  $('deleteMessage').textContent = '永久删除' + target + '？\n位置：' + location + '\n预计清理 ' + size(totalBytes(deleting)) + '。生成历史会保留。' + originalNotice;
  $('deleteDialog').returnValue = '';
  $('deleteDialog').showModal();
}

async function deleteResources(items) {
  busy = true;
  $('refresh').disabled = true;
  status('正在删除 ' + items.length + ' 项资源…');
  render();
  const failed = [];
  let count = 0;
  for (const item of items) {
    try {
      if (item.storage === 'browser') await imageStore('readwrite', store => store.delete(item.id));
      else await requestJson(item.deleteUrl, 'DELETE');
      selection.delete(keyOf(item));
      count++;
    } catch (error) { failed.push(item.name + '：' + error.message); }
  }
  busy = false;
  await refresh(['已删除 ' + count + ' 项。', ...failed].join('\n'), failed.length > 0);
}

document.querySelectorAll('[data-storage]').forEach(node => node.addEventListener('click', () => {
  storage = node.dataset.storage;
  category = 'all';
  resetPage();
}));
document.querySelectorAll('[data-type]').forEach(node => node.addEventListener('click', () => {
  type = node.dataset.type;
  document.querySelectorAll('[data-type]').forEach(tab => tab.setAttribute('aria-pressed', String(tab === node)));
  category = 'all';
  resetPage();
}));
$('refresh').addEventListener('click', () => refresh());
$('query').addEventListener('input', resetPage);
$('sort').addEventListener('change', resetPage);
$('prev').addEventListener('click', () => { page--; render(); });
$('next').addEventListener('click', () => { page++; render(); });
$('selectPage').addEventListener('change', () => {
  visible().slice(page * pageSize, (page + 1) * pageSize).filter(deletable).forEach(item => {
    if ($('selectPage').checked) selection.add(keyOf(item)); else selection.delete(keyOf(item));
  });
  render();
});
$('deleteSelected').addEventListener('click', () => confirmDelete(all().filter(item => selection.has(keyOf(item)))));
$('deleteDialog').addEventListener('close', () => {
  const items = deleting;
  deleting = [];
  if ($('deleteDialog').returnValue === 'confirm' && items.length) void deleteResources(items);
});
$('closePreview').addEventListener('click', () => $('previewDialog').close());
$('previewDialog').addEventListener('close', () => $('previewMedia').replaceChildren());
void refresh();
