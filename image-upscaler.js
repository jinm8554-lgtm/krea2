const API_BASE = 'https://www.runninghub.ai/openapi/v2';
const APP_ID = '2128920274170359810';
const POLL_INTERVAL = 3000;
const POLL_TIMEOUT = 15 * 60 * 1000;
const POOL_DB_NAME = 'krea2-runninghub-image-pool';
const POOL_STORE_NAME = 'images';
const CONFIG_STORAGE_KEY = 'krea2-image-upscaler-configuration-v1';
const FACTORS = ['x2', 'x4'];
const INSTANCES = ['default', 'plus', 'ultra'];

const $ = id => document.getElementById(id);
const ui = {
  form: $('upscaleForm'), file: $('sourceImage'), preview: $('sourcePreview'), sourceDetail: $('sourceDetail'), clearSource: $('clearSource'),
  factors: $('factorOptions'), instance: $('instanceType'), personalQueue: $('personalQueue'), saveConfig: $('saveConfig'),
  button: $('generateButton'), message: $('formMessage'), status: $('status'), taskInfo: $('taskInfo'),
  progress: $('progress'), progressTitle: $('progressTitle'), progressDetail: $('progressDetail'), empty: $('empty'),
  resultLinks: $('resultLinks'), cloudLinks: $('cloudLinks'), results: $('results'), poolCount: $('poolCount'), poolGrid: $('poolGrid'), clearPool: $('clearPool'),
  lightbox: $('lightbox'), lightboxImage: $('lightboxImage'), lightboxName: $('lightboxName'), closeLightbox: $('closeLightbox'),
  comparison: $('comparisonModal'), comparisonName: $('comparisonName'), comparisonNote: $('comparisonNote'), closeComparison: $('closeComparison'),
  comparisonSource: $('comparisonSource'), comparisonViewport: $('comparisonViewport'), comparisonAfter: $('comparisonAfter'), comparisonBefore: $('comparisonBefore'),
  comparisonBeforeLayer: $('comparisonBeforeLayer'), comparisonBeforeLabel: $('comparisonBeforeLabel'), comparisonDivider: $('comparisonDivider'),
  comparisonZoom: $('comparisonZoom'), comparisonZoomIn: $('comparisonZoomIn'), comparisonZoomOut: $('comparisonZoomOut'), comparisonFit: $('comparisonFit'),
};
let active = false;
let previewUrl = '';
let poolUrls = [];
let comparisonGeneration = 0;
let comparisonOriginalGeneration = 0;
let comparisonUrls = [];
let comparisonPreviousFocus = null;
let comparisonPreviousOverflow = '';
const manualOriginals = new Map();
const comparisonView = { image: null, ready: false, beforeReady: false, width: 0, height: 0, scale: 1, fitScale: 1, x: 0, y: 0, split: 50, drag: null };

function apiKey() { return localStorage.getItem('runninghub_api_key') || ''; }
function headers(key) { return { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }; }
function factor() { return ui.form.querySelector('input[name="upscaleFactor"]:checked').value; }
function showMessage(text, info = false) { ui.message.textContent = text; ui.message.className = `form-message${info ? ' info' : ''}`; }
function setStatus(type, text) { ui.status.className = `status ${type}`; ui.status.textContent = text; }
function friendlyError(error) {
  if (error.name === 'TypeError' && /fetch/i.test(error.message)) return '网络请求失败，请检查连接；如已有云端结果，可使用原始文件链接下载。';
  return error.message || '图片高清化失败，请稍后重试。';
}
function updateButton() { ui.button.querySelector('span').textContent = active ? '高清化进行中…' : `开始 ${factor().slice(1)}× 高清化`; }
function setBusy(value) {
  active = value;
  [ui.file, ui.clearSource, ui.factors, ui.instance, ui.personalQueue, ui.saveConfig, ui.button].forEach(input => { input.disabled = value; });
  ui.progress.classList.toggle('hidden', !value);
  ui.empty.classList.toggle('hidden', value || ui.poolGrid.children.length > 0);
  updateButton();
}
function setProgress(title, detail) { ui.progressTitle.textContent = title; ui.progressDetail.textContent = detail; }

async function requestJson(url, options) {
  const response = await fetch(url, options);
  let data;
  try { data = await response.json(); } catch { throw new Error(`服务返回了无法解析的响应（HTTP ${response.status}）。`); }
  if (!data || !response.ok || data.errorCode || (data.code !== undefined && String(data.code) !== '0')) {
    throw new Error(data?.errorMessage || data?.message || `请求失败（HTTP ${response.status}）。`);
  }
  return data;
}
async function uploadImage(file, key) {
  const body = new FormData();
  body.append('file', file);
  const data = await requestJson(`${API_BASE}/media/upload/binary`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body });
  if (!data.data?.fileName) throw new Error('图片上传成功，但未返回可用的文件名。');
  return data.data.fileName;
}
function buildNodeInfoList(job, fileName) {
  return [
    { nodeId: '1', fieldName: 'image', fieldValue: fileName },
    { nodeId: '2', fieldName: 'upscale_factor', fieldValue: job.factor },
  ];
}
async function submitTask(job, fileName) {
  return requestJson(`${API_BASE}/run/ai-app/${APP_ID}`, {
    method: 'POST', headers: headers(job.key),
    body: JSON.stringify({ nodeInfoList: buildNodeInfoList(job, fileName), instanceType: job.instance, usePersonalQueue: job.personalQueue }),
  });
}
async function queryTask(taskId, key) {
  return requestJson(`${API_BASE}/query`, { method: 'POST', headers: headers(key), body: JSON.stringify({ taskId }) });
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function checkTaskFailure(task) {
  if (['FAILED', 'CANCELED', 'CANCELLED'].includes(String(task.status || '').toUpperCase())) {
    throw new Error(task.errorMessage || task.failedReason?.message || `任务未完成，状态：${task.status}`);
  }
}
function outputFiles(task) { return (task.results || []).filter(result => result.url); }
async function pollTask(taskId, key) {
  const started = Date.now();
  let emptySuccesses = 0;
  while (Date.now() - started < POLL_TIMEOUT) {
    await pause(POLL_INTERVAL);
    const task = await queryTask(taskId, key);
    checkTaskFailure(task);
    const status = String(task.status || '').toUpperCase();
    if (status === 'SUCCESS') {
      if (outputFiles(task).length) return task;
      if (++emptySuccesses >= 5) throw new Error('任务已完成，但未返回下载文件，请凭任务 ID 到 RunningHub 查看结果。');
      setProgress('正在整理高清结果…', '云端已完成处理，等待下载文件就绪');
    } else if (status === 'QUEUED') {
      setProgress('正在排队…', '等待 RunningHub 分配可用算力');
    } else {
      setProgress('正在高清化…', 'Kandinsky ImageSR 2.0 正在处理图片细节');
    }
  }
  throw new Error('等待超过 15 分钟，请凭任务 ID 到 RunningHub 查询；云端任务可能仍在运行。');
}

function isZip(result) { return String(result.outputType || '').toLowerCase() === 'zip' || /\.zip(?:$|\?)/i.test(result.url || ''); }
function imageExtension(result) {
  const type = String(result.outputType || '').replace(/^\./, '').toLowerCase();
  if (/^(png|jpe?g|webp|gif|avif)$/.test(type)) return type;
  return (result.url || '').match(/\.(png|jpe?g|webp|gif|avif)(?:$|\?)/i)?.[1].toLowerCase() || '';
}
function showResultLinks(outputs) {
  ui.cloudLinks.replaceChildren();
  outputs.forEach((result, index) => {
    const link = document.createElement('a');
    link.href = result.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.textContent = `下载${isZip(result) ? ' ZIP' : '高清图片'}${outputs.length > 1 ? ` ${index + 1}` : ''} ↗`;
    ui.cloudLinks.append(link);
  });
  ui.resultLinks.classList.toggle('hidden', !outputs.length);
}
async function collectResultImages(outputs, job) {
  const images = [];
  for (const [index, result] of outputs.entries()) {
    const extension = imageExtension(result);
    if (!isZip(result) && !extension) continue;
    const response = await fetch(result.url);
    if (!response.ok) throw new Error(`高清结果下载失败（HTTP ${response.status}），可使用云端原始文件链接下载。`);
    if (isZip(result)) {
      if (!window.JSZip) throw new Error('ZIP 组件加载失败，请使用云端原始文件链接下载。');
      const zip = await JSZip.loadAsync(await response.blob());
      for (const file of Object.values(zip.files)) {
        if (!file.dir && /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name)) images.push({ name: `高清-${job.factor}-${file.name.split('/').pop()}`, blob: await file.async('blob') });
      }
    } else {
      const base = job.file.name.replace(/\.[^.]+$/, '') || '图片';
      images.push({ name: `${base}-高清-${job.factor}-${index + 1}.${extension}`, blob: await response.blob() });
    }
  }
  if (!images.length) throw new Error('未识别到可预览图片，请使用云端原始文件链接下载结果。');
  return images;
}

function withImageStore(mode, operation) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(POOL_DB_NAME, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(POOL_STORE_NAME)) open.result.createObjectStore(POOL_STORE_NAME, { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction(POOL_STORE_NAME, mode);
        transaction.onabort = () => { db.close(); reject(transaction.error || new Error('图片池操作失败。')); };
        transaction.onerror = () => {};
        const request = operation(transaction.objectStore(POOL_STORE_NAME));
        transaction.oncomplete = () => { db.close(); resolve(request?.result); };
      } catch (error) { db.close(); reject(error); }
    };
  });
}
async function cacheImages(images, job) {
  await withImageStore('readwrite', store => {
    images.forEach(image => store.put({ id: crypto.randomUUID(), name: image.name, blob: image.blob, createdAt: Date.now(), source: 'Kandinsky ImageSR 2.0', originalBlob: job.file, originalName: job.file.name, upscaleFactor: job.factor }));
  });
}
function closeLightbox() { ui.lightbox.classList.add('hidden'); ui.lightboxImage.removeAttribute('src'); }
async function renderImagePool() {
  const cached = await withImageStore('readonly', store => store.getAll());
  const images = cached.filter(image => image.blob instanceof Blob).sort((a, b) => b.createdAt - a.createdAt);
  closeLightbox();
  if (comparisonView.image && !images.some(image => image.id === comparisonView.image.id)) closeComparison();
  poolUrls.forEach(url => URL.revokeObjectURL(url));
  poolUrls = [];
  ui.poolGrid.replaceChildren();
  ui.poolCount.textContent = `${images.length} 张图片`;
  ui.results.classList.toggle('hidden', !images.length);
  ui.empty.classList.toggle('hidden', active || images.length > 0);
  images.forEach(image => {
    const url = URL.createObjectURL(image.blob);
    poolUrls.push(url);
    const fragment = $('imageCardTemplate').content.cloneNode(true);
    const img = fragment.querySelector('img'); img.src = url; img.alt = image.name;
    fragment.querySelector('.image-name').textContent = image.name;
    const download = fragment.querySelector('.download-image'); download.href = url; download.download = image.name;
    fragment.querySelector('.card-actions').prepend(window.ImageClipboard.copyButton(image.blob));
    fragment.querySelector('.image-button').addEventListener('click', () => {
      ui.lightboxImage.src = url; ui.lightboxName.textContent = image.name; ui.lightbox.classList.remove('hidden'); ui.closeLightbox.focus();
    });
    fragment.querySelector('.compare-image').addEventListener('click', () => openComparison(image));
    fragment.querySelector('.delete-image').addEventListener('click', async () => {
      try { await withImageStore('readwrite', store => store.delete(image.id)); manualOriginals.delete(image.id); await renderImagePool(); }
      catch (error) { showMessage(friendlyError(error)); }
    });
    ui.poolGrid.append(fragment);
  });
}

function clampComparisonView(view, viewport) {
  const width = view.width * view.scale;
  const height = view.height * view.scale;
  return {
    ...view,
    x: width <= viewport.width ? (viewport.width - width) / 2 : Math.min(0, Math.max(viewport.width - width, view.x)),
    y: height <= viewport.height ? (viewport.height - height) / 2 : Math.min(0, Math.max(viewport.height - height, view.y)),
  };
}
function zoomComparisonView(view, nextScale, point, viewport) {
  const scale = Math.min(8, Math.max(view.fitScale / 4, nextScale));
  const ratio = scale / view.scale;
  return clampComparisonView({ ...view, scale, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }, viewport);
}
function renderComparison() {
  ui.comparisonBeforeLayer.classList.toggle('hidden', !comparisonView.beforeReady);
  ui.comparisonBeforeLabel.classList.toggle('hidden', !comparisonView.beforeReady);
  ui.comparisonDivider.classList.toggle('hidden', !comparisonView.beforeReady);
  ui.comparisonBeforeLayer.style.clipPath = `inset(0 ${100 - comparisonView.split}% 0 0)`;
  ui.comparisonDivider.style.left = `${comparisonView.split}%`;
  ui.comparisonDivider.setAttribute('aria-valuenow', String(Math.round(comparisonView.split)));
  ui.comparisonDivider.setAttribute('aria-valuetext', `原图 ${Math.round(comparisonView.split)}%，高清图 ${100 - Math.round(comparisonView.split)}%`);
  [ui.comparisonBefore, ui.comparisonAfter].forEach(image => {
    image.style.width = `${comparisonView.width}px`; image.style.height = `${comparisonView.height}px`;
    image.style.transform = `translate(${comparisonView.x}px, ${comparisonView.y}px) scale(${comparisonView.scale})`;
  });
  ui.comparisonZoom.value = `${Math.round(comparisonView.scale * 100)}%`;
  ui.comparisonZoom.textContent = ui.comparisonZoom.value;
  [ui.comparisonZoomIn, ui.comparisonZoomOut, ui.comparisonFit].forEach(button => { button.disabled = !comparisonView.ready; });
}
function fitComparison() {
  if (!comparisonView.ready) return;
  const viewport = ui.comparisonViewport.getBoundingClientRect();
  if (!viewport.width || !viewport.height) return;
  comparisonView.fitScale = Math.min(1, viewport.width / comparisonView.width, viewport.height / comparisonView.height);
  comparisonView.scale = comparisonView.fitScale;
  Object.assign(comparisonView, clampComparisonView({ ...comparisonView, x: 0, y: 0 }, viewport));
  renderComparison();
}
function zoomComparison(ratio, point) {
  if (!comparisonView.ready) return;
  const viewport = ui.comparisonViewport.getBoundingClientRect();
  Object.assign(comparisonView, zoomComparisonView(comparisonView, comparisonView.scale * ratio, point || { x: viewport.width / 2, y: viewport.height / 2 }, viewport));
  renderComparison();
}
function setComparisonSplit(value) { comparisonView.split = Math.min(100, Math.max(0, value)); renderComparison(); }
async function loadComparisonImage(image, blob) {
  const url = URL.createObjectURL(blob); comparisonUrls.push(url); image.src = url;
  await image.decode();
}
function updateComparisonNote() {
  ui.comparisonNote.textContent = comparisonView.beforeReady
    ? `原图 ${ui.comparisonBefore.naturalWidth} × ${ui.comparisonBefore.naturalHeight} · 高清图 ${comparisonView.width} × ${comparisonView.height} · 两张图片同步缩放和平移`
    : '这张结果尚未保存原图，请选择对应原图进行对比。所选图片仅用于本地预览。';
}
async function setComparisonOriginal(file) {
  const generation = comparisonGeneration;
  const originalGeneration = ++comparisonOriginalGeneration;
  comparisonView.beforeReady = false; renderComparison();
  try {
    await loadComparisonImage(ui.comparisonBefore, file);
    if (generation !== comparisonGeneration || originalGeneration !== comparisonOriginalGeneration) return;
    comparisonView.beforeReady = true;
    updateComparisonNote(); renderComparison();
  } catch {
    if (generation === comparisonGeneration && originalGeneration === comparisonOriginalGeneration) {
      ui.comparisonNote.textContent = '原图无法读取，请重新选择有效的图片。';
    }
  }
}
async function openComparison(image) {
  closeLightbox();
  if (!ui.comparison.classList.contains('hidden')) closeComparison();
  const generation = ++comparisonGeneration;
  comparisonPreviousFocus = document.activeElement;
  comparisonPreviousOverflow = document.body.style.overflow;
  Object.assign(comparisonView, { image, ready: false, beforeReady: false, width: 0, height: 0, scale: 1, fitScale: 1, x: 0, y: 0, split: 50, drag: null });
  ui.comparisonSource.value = ''; ui.comparisonName.textContent = image.name; ui.comparisonNote.textContent = '正在加载对比图片…';
  ui.comparison.classList.remove('hidden'); document.body.style.overflow = 'hidden'; renderComparison(); ui.closeComparison.focus();
  try {
    await loadComparisonImage(ui.comparisonAfter, image.blob);
    if (generation !== comparisonGeneration) return;
    comparisonView.width = ui.comparisonAfter.naturalWidth; comparisonView.height = ui.comparisonAfter.naturalHeight; comparisonView.ready = true;
    fitComparison();
    const original = manualOriginals.get(image.id) || image.originalBlob;
    if (original instanceof Blob) await setComparisonOriginal(original);
    else updateComparisonNote();
  } catch {
    if (generation === comparisonGeneration) ui.comparisonNote.textContent = '高清图片无法读取，请重新打开或下载后查看。';
  }
}
function endComparisonDrag() {
  const drag = comparisonView.drag; comparisonView.drag = null; ui.comparisonViewport.classList.remove('is-panning');
  if (drag && ui.comparisonViewport.hasPointerCapture(drag.id)) ui.comparisonViewport.releasePointerCapture(drag.id);
}
function closeComparison() {
  if (ui.comparison.classList.contains('hidden')) return;
  ++comparisonGeneration; ++comparisonOriginalGeneration; endComparisonDrag();
  comparisonView.image = null; comparisonView.ready = false; comparisonView.beforeReady = false;
  ui.comparison.classList.add('hidden'); ui.comparisonBefore.removeAttribute('src'); ui.comparisonAfter.removeAttribute('src');
  comparisonUrls.forEach(url => URL.revokeObjectURL(url)); comparisonUrls = [];
  document.body.style.overflow = comparisonPreviousOverflow;
  if (comparisonPreviousFocus?.isConnected) comparisonPreviousFocus.focus();
}

function clearSource() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = ''; ui.file.value = ''; ui.preview.removeAttribute('src'); ui.preview.classList.add('hidden');
  ui.clearSource.classList.add('hidden'); ui.sourceDetail.textContent = '可 Ctrl+V 粘贴图片，一次处理一张。';
}
function validImage(file) { return /^(image\/png|image\/jpeg|image\/webp)$/.test(file.type) || (!file.type && /\.(png|jpe?g|webp)$/i.test(file.name)); }
function readJob() {
  return { key: apiKey(), file: ui.file.files[0] || null, factor: factor(), instance: ui.instance.value, personalQueue: ui.personalQueue.checked };
}
function validateJob(job) {
  if (!job.key) throw new Error('请先在右上角的 API 设置中保存 RunningHub API Key。');
  if (!job.file) throw new Error('请先选择一张待高清化的图片。');
  if (!validImage(job.file)) throw new Error('请选择 PNG、JPG 或 WebP 图片。');
  if (!FACTORS.includes(job.factor) || !INSTANCES.includes(job.instance)) throw new Error('请选择有效的放大倍率和运行显卡。');
}
function saveConfiguration() {
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify({ factor: factor(), instance: ui.instance.value, personalQueue: ui.personalQueue.checked }));
  showMessage('当前配置已保存，刷新后会自动恢复。', true);
}
function restoreConfiguration() {
  try {
    const config = JSON.parse(localStorage.getItem(CONFIG_STORAGE_KEY) || 'null');
    if (!config) return;
    if (FACTORS.includes(config.factor)) ui.form.querySelector(`input[value="${config.factor}"]`).checked = true;
    if (INSTANCES.includes(config.instance)) ui.instance.value = config.instance;
    if (typeof config.personalQueue === 'boolean') ui.personalQueue.checked = config.personalQueue;
  } catch { /* Ignore unavailable or invalid saved configuration. */ }
}

ui.file.addEventListener('change', () => {
  const file = ui.file.files[0];
  if (!file) { clearSource(); return; }
  if (!validImage(file)) { clearSource(); showMessage('请选择 PNG、JPG 或 WebP 图片。'); return; }
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  ui.preview.onload = () => { ui.sourceDetail.textContent = `${file.name} · ${ui.preview.naturalWidth} × ${ui.preview.naturalHeight} · ${(file.size / 1024 / 1024).toFixed(2)} MB`; };
  ui.preview.onerror = () => { clearSource(); showMessage('无法读取这张图片，请重新选择有效的 PNG、JPG 或 WebP 文件。'); };
  ui.preview.src = previewUrl; ui.preview.classList.remove('hidden'); ui.clearSource.classList.remove('hidden');
  showMessage('');
});
window.ImageClipboard.listen(files => {
  const images = files.filter(validImage);
  if (!images.length) { showMessage('请选择 PNG、JPG 或 WebP 图片。'); return; }
  window.ImageClipboard.assign(ui.comparison.classList.contains('hidden') ? ui.file : ui.comparisonSource, images);
});
ui.clearSource.addEventListener('click', clearSource);
ui.factors.addEventListener('change', updateButton);
ui.saveConfig.addEventListener('click', () => { try { saveConfiguration(); } catch { showMessage('浏览器无法保存配置，请检查本地存储权限。'); } });
ui.form.addEventListener('submit', async event => {
  event.preventDefault();
  if (active) return;
  const job = readJob();
  try { validateJob(job); } catch (error) { showMessage(error.message); return; }
  showMessage(''); setBusy(true); setStatus('working', '处理中');
  ui.taskInfo.textContent = ''; ui.taskInfo.classList.add('hidden'); showResultLinks([]);
  try {
    setProgress('正在上传原图…', '将所选图片上传至 RunningHub');
    const fileName = await uploadImage(job.file, job.key);
    setProgress('正在提交高清任务…', `已选择 ${job.factor.slice(1)}× 高清化`);
    const submitted = await submitTask(job, fileName);
    checkTaskFailure(submitted);
    if (!submitted.taskId) throw new Error('RunningHub 未返回任务 ID，请在控制台确认任务状态后再试。');
    ui.taskInfo.textContent = `任务 ID：${submitted.taskId}`; ui.taskInfo.classList.remove('hidden');
    const task = String(submitted.status).toUpperCase() === 'SUCCESS' && outputFiles(submitted).length
      ? submitted : await pollTask(submitted.taskId, job.key);
    const outputs = outputFiles(task);
    showResultLinks(outputs);
    setProgress('正在保存高清结果…', '正在下载图片并写入共享图片池');
    const images = await collectResultImages(outputs, job);
    await cacheImages(images, job);
    await renderImagePool();
    setStatus('success', '高清完成'); showMessage(`${images.length} 张高清图片已保存到共享图片池。`, true);
  } catch (error) { setStatus('error', '处理异常'); showMessage(friendlyError(error)); }
  finally { setBusy(false); }
});
ui.clearPool.addEventListener('click', async () => {
  try { closeLightbox(); closeComparison(); manualOriginals.clear(); await withImageStore('readwrite', store => store.clear()); await renderImagePool(); }
  catch (error) { showMessage(friendlyError(error)); }
});
ui.closeLightbox.addEventListener('click', closeLightbox);
ui.lightbox.addEventListener('click', event => { if (event.target === ui.lightbox) closeLightbox(); });
ui.closeComparison.addEventListener('click', closeComparison);
ui.comparison.addEventListener('click', event => { if (event.target === ui.comparison) closeComparison(); });
ui.comparisonSource.addEventListener('change', () => {
  const file = ui.comparisonSource.files[0];
  if (!file || !comparisonView.image) return;
  if (!validImage(file)) { ui.comparisonNote.textContent = '请选择 PNG、JPG 或 WebP 原图。'; return; }
  manualOriginals.set(comparisonView.image.id, file); setComparisonOriginal(file);
});
ui.comparisonZoomIn.addEventListener('click', () => zoomComparison(1.25));
ui.comparisonZoomOut.addEventListener('click', () => zoomComparison(1 / 1.25));
ui.comparisonFit.addEventListener('click', fitComparison);
ui.comparisonViewport.addEventListener('wheel', event => {
  if (!comparisonView.ready) return;
  event.preventDefault();
  const viewport = ui.comparisonViewport.getBoundingClientRect();
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1);
  zoomComparison(Math.exp(-Math.min(200, Math.max(-200, delta)) * 0.002), { x: event.clientX - viewport.left, y: event.clientY - viewport.top });
}, { passive: false });
ui.comparisonViewport.addEventListener('pointerdown', event => {
  if (!comparisonView.ready || event.button !== 0 || comparisonView.drag) return;
  event.preventDefault();
  const split = comparisonView.beforeReady && Boolean(event.target.closest('#comparisonDivider'));
  comparisonView.drag = { id: event.pointerId, mode: split ? 'split' : 'pan', clientX: event.clientX, clientY: event.clientY, x: comparisonView.x, y: comparisonView.y };
  ui.comparisonViewport.setPointerCapture(event.pointerId);
  if (split) ui.comparisonDivider.focus();
  else { ui.comparisonViewport.focus(); ui.comparisonViewport.classList.add('is-panning'); }
});
ui.comparisonViewport.addEventListener('pointermove', event => {
  const drag = comparisonView.drag;
  if (!drag || drag.id !== event.pointerId) return;
  const viewport = ui.comparisonViewport.getBoundingClientRect();
  if (drag.mode === 'split') setComparisonSplit((event.clientX - viewport.left) / viewport.width * 100);
  else {
    Object.assign(comparisonView, clampComparisonView({ ...comparisonView, x: drag.x + event.clientX - drag.clientX, y: drag.y + event.clientY - drag.clientY }, viewport));
    renderComparison();
  }
});
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => ui.comparisonViewport.addEventListener(type, endComparisonDrag));
ui.comparisonDivider.addEventListener('keydown', event => {
  const step = event.shiftKey ? 10 : 1;
  const values = { ArrowLeft: comparisonView.split - step, ArrowRight: comparisonView.split + step, Home: 0, End: 100 };
  if (event.key in values) { event.preventDefault(); event.stopPropagation(); setComparisonSplit(values[event.key]); }
});
ui.comparisonViewport.addEventListener('keydown', event => {
  if (event.target !== ui.comparisonViewport || !comparisonView.ready) return;
  const keys = ['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  if (event.key === '+' || event.key === '=') zoomComparison(1.25);
  else if (event.key === '-') zoomComparison(1 / 1.25);
  else if (event.key === '0') fitComparison();
  else {
    const dx = event.key === 'ArrowLeft' ? 30 : event.key === 'ArrowRight' ? -30 : 0;
    const dy = event.key === 'ArrowUp' ? 30 : event.key === 'ArrowDown' ? -30 : 0;
    Object.assign(comparisonView, clampComparisonView({ ...comparisonView, x: comparisonView.x + dx, y: comparisonView.y + dy }, ui.comparisonViewport.getBoundingClientRect())); renderComparison();
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { closeLightbox(); closeComparison(); }
  if (event.key === 'Tab' && !ui.comparison.classList.contains('hidden')) {
    const controls = [...ui.comparison.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')].filter(element => element.getClientRects().length);
    const first = controls[0]; const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
window.addEventListener('resize', () => { if (comparisonView.ready) fitComparison(); });
window.addEventListener('pagehide', event => { if (event.persisted) return; if (previewUrl) URL.revokeObjectURL(previewUrl); poolUrls.forEach(url => URL.revokeObjectURL(url)); comparisonUrls.forEach(url => URL.revokeObjectURL(url)); });
restoreConfiguration(); updateButton();
renderImagePool().catch(() => showMessage('图片池暂时无法读取；已有图片仍保存在当前浏览器中。'));
