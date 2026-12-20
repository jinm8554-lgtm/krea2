const API_BASE = 'https://www.runninghub.ai/openapi/v2';
const CANCEL_TASK_URL = 'https://www.runninghub.ai/task/openapi/cancel';
const WORKFLOW_ID = '2086666604021493762';
const POLL_INTERVAL = 3000;
const POLL_TIMEOUT = 10 * 60 * 1000;
const MAX_CONCURRENT_TASKS = 3;
const POOL_DB_NAME = 'krea2-runninghub-image-pool';
const POOL_STORE_NAME = 'images';
const CONFIG_STORAGE_KEY = 'krea2-minimax-remover-configuration-v1';
const MODEL_CALLER_STORAGE_KEY = 'krea2-openai-compatible-caller-v1';

const $ = (id) => document.getElementById(id);
const ui = {
  form: $('removerForm'), file: $('sourceImage'), preview: $('sourcePreview'), uploadTitle: $('uploadTitle'), uploadDetail: $('uploadDetail'), prompt: $('prompt'), lockPrompt: $('lockPrompt'), width: $('width'), height: $('height'), steps: $('steps'), cfg: $('cfg'), seed: $('seed'), instance: $('instanceType'),
  button: $('generateButton'), message: $('formMessage'), optimize: $('optimizePrompt'), status: $('status'), empty: $('empty'), progress: $('progress'), results: $('results'), progressTitle: $('progressTitle'), progressDetail: $('progressDetail'), taskQueue: $('taskQueue'), poolGrid: $('poolGrid'), poolCount: $('poolCount'), poolEmpty: $('poolEmpty'), clearPool: $('clearPool'), lightbox: $('lightbox'), lightboxImage: $('lightboxImage'), lightboxName: $('lightboxName'), closeLightbox: $('closeLightbox'), saveConfig: $('saveConfig'),
};
const taskRecords = [];
const runningTaskKeys = new Set();

function apiKey() { return localStorage.getItem('runninghub_api_key') || ''; }
function headers(key) { return { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }; }
function node(nodeId, fieldName, fieldValue) { return { nodeId: String(nodeId), fieldName, fieldValue }; }
function imageId() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
function setStatus(type, text) { ui.status.className = `status ${type}`; ui.status.textContent = text; }
function friendlyError(error) { if (error.name === 'TypeError' && /fetch/i.test(error.message)) return '无法连接到 RunningHub，请检查网络或浏览器跨域限制。'; return error.message || '发生未知错误，请稍后重试。'; }
function readJobInput() { return { key: apiKey(), file: ui.file.files[0] || null, prompt: ui.prompt.value.trim(), lockPrompt: ui.lockPrompt.value.trim(), width: Number(ui.width.value), height: Number(ui.height.value), steps: Number(ui.steps.value), cfg: Number(ui.cfg.value), seed: ui.seed.value === '' ? null : Number(ui.seed.value), instance: ui.instance.value }; }
function saveCurrentConfiguration() {
  const configuration = { prompt: ui.prompt.value, lockPrompt: ui.lockPrompt.value, width: ui.width.value, height: ui.height.value, steps: ui.steps.value, cfg: ui.cfg.value, seed: ui.seed.value, instance: ui.instance.value };
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(configuration)); ui.message.textContent = '当前配置已保存，刷新页面后会自动恢复。'; ui.message.className = 'form-message info';
}
function restoreCurrentConfiguration() {
  try {
    const configuration = JSON.parse(localStorage.getItem(CONFIG_STORAGE_KEY) || 'null'); if (!configuration) return;
    const values = { prompt: ui.prompt, lockPrompt: ui.lockPrompt, width: ui.width, height: ui.height, steps: ui.steps, cfg: ui.cfg, seed: ui.seed, instance: ui.instance };
    Object.entries(values).forEach(([key, input]) => { if (configuration[key] !== undefined && configuration[key] !== null) input.value = configuration[key]; });
  } catch { localStorage.removeItem(CONFIG_STORAGE_KEY); }
}
function modelCallerConfiguration() { try { return JSON.parse(localStorage.getItem(MODEL_CALLER_STORAGE_KEY) || '{}'); } catch { return {}; } }
function chatCompletionsUrl(endpoint) {
  const base = endpoint.trim().replace(/\/+$/, '').replace(/\/models(?:\?.*)?$/i, '');
  if (!base) throw new Error('请先在 API 设置的“模型调用器”中保存服务地址。');
  return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
}
function fileAsDataUri(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('无法读取上传图片。')); reader.readAsDataURL(file); }); }
function completionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) return content.map((part) => part?.text || part?.content || '').join('').trim();
  return '';
}
async function optimizePrompt() {
  const file = ui.file.files[0]; const currentPrompt = ui.prompt.value.trim(); const modelConfig = modelCallerConfiguration();
  if (!file) { ui.message.textContent = '请先上传待消除图片，再优化说明。'; return; }
  if (!currentPrompt) { ui.message.textContent = '请先填写需要优化的消除说明。'; ui.prompt.focus(); return; }
  if (!modelConfig.endpoint || !modelConfig.apiKey || !modelConfig.model) { ui.message.textContent = '请在“模型设置”中填写服务地址和密钥，选择模型后保存配置。'; return; }
  ui.optimize.disabled = true; ui.optimize.textContent = '优化中…'; ui.message.textContent = '正在调用已保存模型读取图片并润色说明…'; ui.message.className = 'form-message info';
  try {
    const response = await fetch(chatCompletionsUrl(modelConfig.endpoint), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${modelConfig.apiKey}` },
      body: JSON.stringify({ model: modelConfig.model, temperature: 0.35, messages: [
        { role: 'system', content: '你是专业图像编辑提示词优化助手。根据用户上传的图片与需求，输出一条清晰、可直接用于图像编辑模型的中文指令。保留用户的消除目标，补足自然修复、背景延展、构图、光线和主体保持等必要约束。只输出优化后的提示词，不要解释、标题、Markdown 或引号。' },
        { role: 'user', content: [{ type: 'text', text: `请优化这条一键消除指令：\n${currentPrompt}` }, { type: 'image_url', image_url: { url: await fileAsDataUri(file) } }] },
      ] }),
    });
    let payload; try { payload = await response.json(); } catch { throw new Error(`模型服务返回了无法解析的数据（HTTP ${response.status}）。`); }
    if (!response.ok) throw new Error(payload.error?.message || payload.message || `模型调用失败（HTTP ${response.status}）。`);
    const optimized = completionText(payload).replace(/^```(?:text)?\s*/i, '').replace(/```$/i, '').trim();
    if (!optimized) throw new Error('模型未返回可用的优化提示词。');
    ui.prompt.value = optimized; ui.message.textContent = '提示词已由模型优化并替换。'; ui.message.className = 'form-message info';
  } catch (error) { ui.message.textContent = error.message || '提示词优化失败，请检查模型配置或跨域设置。'; ui.message.className = 'form-message'; }
  finally { ui.optimize.disabled = false; ui.optimize.textContent = '✦ 优化'; }
}
function createTaskRecord(job) { return { key: imageId(), taskId: '', apiKey: job.key, status: '正在提交', detail: '准备上传待处理图片', state: 'working', isActive: true, error: '', zipUrl: '', cancelRequested: false, cancelling: false }; }
function updateTaskRecord(record, status, detail, state = 'working') { record.status = status; record.detail = detail; record.state = state; renderTaskQueue(); updateOutputVisibility(); }

function renderTaskQueue() {
  const records = taskRecords.slice(-6).reverse(); ui.taskQueue.innerHTML = ''; ui.taskQueue.classList.toggle('hidden', records.length === 0);
  records.forEach((record) => {
    const card = document.createElement('article'); card.className = `task-card ${record.state}`;
    const marker = document.createElement('i'); marker.className = 'task-marker';
    const summary = document.createElement('div'); const title = document.createElement('strong'); title.textContent = `一键消除 · ${record.status}`;
    const detail = document.createElement('small'); detail.textContent = record.taskId ? `${record.detail} · ${record.taskId}` : record.detail; summary.append(title, detail);
    const time = document.createElement('time'); time.textContent = record.isActive ? '进行中' : '已结束'; card.append(marker, summary, time);
    if (record.isActive && record.taskId) { const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'cancel-task'; cancel.textContent = record.cancelling ? '取消中…' : '取消'; cancel.disabled = record.cancelling; cancel.addEventListener('click', () => cancelTask(record)); card.append(cancel); }
    if (record.zipUrl) { const link = document.createElement('a'); link.href = record.zipUrl; link.target = '_blank'; link.rel = 'noreferrer'; link.textContent = '下载 ZIP ↗'; card.append(link); }
    if (record.error) { const error = document.createElement('p'); error.className = 'task-error'; error.textContent = record.error; card.append(error); }
    ui.taskQueue.append(card);
  });
}
function updateOutputVisibility() {
  const hasImages = ui.poolGrid.children.length > 0; const hasRunning = runningTaskKeys.size > 0;
  ui.empty.classList.toggle('hidden', hasImages || hasRunning); ui.progress.classList.toggle('hidden', hasImages || !hasRunning); ui.results.classList.toggle('hidden', !hasImages);
  ui.button.querySelector('span').textContent = hasRunning ? `开始一键消除（${runningTaskKeys.size}/${MAX_CONCURRENT_TASKS}）` : hasImages ? '再次一键消除' : '开始一键消除';
  if (hasRunning) { setStatus('working', `${runningTaskKeys.size}/${MAX_CONCURRENT_TASKS} 个任务运行中`); ui.progressTitle.textContent = '正在清理画面…'; ui.progressDetail.textContent = '已完成的图片会持续显示在共享图片池中'; }
  else if (hasImages) setStatus('success', '图片池已就绪'); else setStatus('idle', '等待提交');
}
async function requestJson(url, options) { const response = await fetch(url, options); let data; try { data = await response.json(); } catch { throw new Error(`服务器返回了无法解析的响应（HTTP ${response.status}）。`); } if (!response.ok || data.errorCode || (typeof data.code === 'number' && data.code !== 0)) throw new Error(data.errorMessage || data.message || `请求失败（HTTP ${response.status}）`); return data; }
async function uploadReference(file, key) { const formData = new FormData(); formData.append('file', file); const response = await fetch(`${API_BASE}/media/upload/binary`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: formData }); let data; try { data = await response.json(); } catch { throw new Error(`上传服务返回异常（HTTP ${response.status}）。`); } if (!response.ok || data.code !== 0 || !data.data?.fileName) throw new Error(data.message || '图片上传失败。'); return data.data.fileName; }
function buildNodeInfoList(job, fileName) { const list = [node(71, 'image', fileName), node(78, 'text', job.prompt), node(53, 'text', job.lockPrompt), node(60, 'value', job.width), node(61, 'value', job.height), node(77, 'length', 5), node(86, 'length', 1), node(45, 'steps', job.steps), node(45, 'cfg', job.cfg)]; if (job.seed !== null) list.push(node(45, 'seed', job.seed)); return list; }
async function submitTask(job, fileName) { return requestJson(`${API_BASE}/run/workflow/${WORKFLOW_ID}`, { method: 'POST', headers: headers(job.key), body: JSON.stringify({ addMetadata: true, nodeInfoList: buildNodeInfoList(job, fileName), instanceType: job.instance, usePersonalQueue: false }) }); }
async function getTask(taskId, key) { return requestJson(`${API_BASE}/query`, { method: 'POST', headers: headers(key), body: JSON.stringify({ taskId }) }); }
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function pollTask(taskId, record) { const startedAt = Date.now(); while (Date.now() - startedAt < POLL_TIMEOUT) { await pause(POLL_INTERVAL); if (record.cancelRequested) return null; const task = await getTask(taskId, record.apiKey); const status = String(task.status || '').toUpperCase(); if (status === 'SUCCESS') return task; if (status === 'FAILED' || status === 'CANCELED' || status === 'CANCELLED') throw new Error(task.errorMessage || task.failedReason?.message || `任务状态：${status}`); updateTaskRecord(record, status === 'QUEUED' ? '正在排队…' : '正在云端处理…', status === 'QUEUED' ? '等待云端计算资源' : 'MiniMax H3 正在消除画面元素'); } throw new Error('等待结果超时，请在 RunningHub 中查询任务状态。'); }
async function cancelTask(record) { if (!record.isActive || !record.taskId || record.cancelling) return; record.cancelling = true; updateTaskRecord(record, '正在取消…', '正在向 RunningHub 发送取消指令'); try { await requestJson(CANCEL_TASK_URL, { method: 'POST', headers: headers(record.apiKey), body: JSON.stringify({ apiKey: record.apiKey, taskId: record.taskId }) }); record.cancelRequested = true; updateTaskRecord(record, '已发送取消指令', '云端任务将停止执行'); } catch (error) { record.cancelling = false; updateTaskRecord(record, '取消失败', friendlyError(error), 'working'); } }
function isImage(file) { return /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name); }
function isZip(result) { return String(result.outputType || '').toLowerCase() === 'zip' || /\.zip(?:$|\?)/i.test(result.url || ''); }
async function unpackZip(result) { const response = await fetch(result.url); if (!response.ok) throw new Error(`无法下载 ZIP 结果（HTTP ${response.status}）。`); const zip = await JSZip.loadAsync(await response.blob()); const images = []; for (const file of Object.values(zip.files)) if (!file.dir && isImage(file)) images.push({ name: file.name.split('/').pop(), blob: await file.async('blob') }); if (!images.length) throw new Error('ZIP 已下载，但未识别到可预览图片。'); return images; }
async function imageResultToCacheEntry(result) { const response = await fetch(result.url); if (!response.ok) throw new Error(`无法下载图片结果（HTTP ${response.status}）。`); return { name: `MiniMax-H3-Remove-${result.nodeId || 'result'}.${result.outputType || 'png'}`, blob: await response.blob() }; }
function openPoolDb() { return new Promise((resolve, reject) => { const request = indexedDB.open(POOL_DB_NAME, 1); request.onupgradeneeded = () => request.result.createObjectStore(POOL_STORE_NAME, { keyPath: 'id' }); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
function poolRequest(operation) { return openPoolDb().then((db) => new Promise((resolve, reject) => { const transaction = db.transaction(POOL_STORE_NAME, 'readwrite'); const request = operation(transaction.objectStore(POOL_STORE_NAME)); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); })); }
async function cacheImages(images) { for (const image of images) { if (!(image.blob instanceof Blob)) throw new Error('图片缓存数据无效，无法写入本地图片池。'); await poolRequest((store) => store.put({ id: imageId(), name: image.name, blob: image.blob, createdAt: Date.now(), source: 'MiniMax H3 一键消除' })); } }
async function getCachedImages() { const images = await poolRequest((store) => store.getAll()); return images.sort((a, b) => b.createdAt - a.createdAt); }
async function deleteCachedImage(id) { await poolRequest((store) => store.delete(id)); }
async function clearCachedImages() { await poolRequest((store) => store.clear()); }
function closeLightbox() { ui.lightbox.classList.add('hidden'); ui.lightboxImage.removeAttribute('src'); }
function openLightbox(image) { ui.lightboxImage.src = image.url; ui.lightboxImage.alt = image.name; ui.lightboxName.textContent = image.name; ui.lightbox.classList.remove('hidden'); ui.closeLightbox.focus(); }
function addImageCard(image) { const fragment = $('imageCardTemplate').content.cloneNode(true); const button = fragment.querySelector('.image-button'); const img = fragment.querySelector('img'); const download = fragment.querySelector('.download-image'); button.addEventListener('click', () => openLightbox(image)); img.src = image.url; img.alt = image.name; fragment.querySelector('.image-name').textContent = image.name; download.href = image.url; download.download = image.name; fragment.querySelector('.card-actions').prepend(window.ImageClipboard.copyButton(image.blob || image.url)); fragment.querySelector('.delete-image').addEventListener('click', async () => { await deleteCachedImage(image.id); URL.revokeObjectURL(image.url); await renderImagePool(); }); ui.poolGrid.append(fragment); }
async function renderImagePool() { const cached = await getCachedImages(); const invalid = cached.filter((image) => !(image.blob instanceof Blob)); await Promise.all(invalid.map((image) => deleteCachedImage(image.id))); const valid = cached.filter((image) => image.blob instanceof Blob); ui.poolGrid.querySelectorAll('img').forEach((image) => URL.revokeObjectURL(image.src)); ui.poolGrid.innerHTML = ''; ui.poolCount.textContent = `${valid.length} 张图片`; ui.poolEmpty.classList.toggle('hidden', valid.length > 0); valid.forEach((image) => addImageCard({ ...image, url: URL.createObjectURL(image.blob) })); updateOutputVisibility(); }
async function renderResults(task, record) { const outputs = task.results || []; if (!outputs.length) throw new Error('任务已完成，但未返回任何结果文件。'); const images = []; for (const result of outputs) { if (!result.url) continue; if (isZip(result)) { record.zipUrl = result.url; updateTaskRecord(record, '正在解压结果…', '浏览器正在读取 ZIP 中的图片'); images.push(...await unpackZip(result)); } else if (/\.(png|jpe?g|webp|gif|avif)(?:$|\?)/i.test(result.url)) images.push(await imageResultToCacheEntry(result)); } if (!images.length) throw new Error('任务已完成，但没有可预览的图片输出。'); await cacheImages(images); await renderImagePool(); updateTaskRecord(record, '消除完成', `${images.length} 张图片已加入共享图片池`, 'completed'); }

window.ImageClipboard.listen(files => {
  const images = files.filter(file => /^(image\/png|image\/jpeg|image\/webp)$/.test(file.type));
  if (!images.length) { ui.message.textContent = '请选择 PNG、JPG 或 WebP 图片。'; return; }
  window.ImageClipboard.assign(ui.file, images);
});
ui.file.addEventListener('change', () => {
  const file = ui.file.files[0]; if (!file) return;
  if (ui.preview.src) URL.revokeObjectURL(ui.preview.src);
  const objectUrl = URL.createObjectURL(file);
  ui.preview.src = objectUrl; ui.preview.classList.remove('hidden'); ui.uploadTitle.textContent = file.name;
  const dimensions = new Image();
  dimensions.onload = () => {
    ui.width.value = dimensions.naturalWidth;
    ui.height.value = dimensions.naturalHeight;
    ui.uploadDetail.textContent = `已选择 ${(file.size / 1024 / 1024).toFixed(1)} MB · ${dimensions.naturalWidth} × ${dimensions.naturalHeight}`;
    document.querySelectorAll('.size-presets button').forEach((button) => button.classList.remove('active'));
    URL.revokeObjectURL(dimensions.src);
  };
  dimensions.onerror = () => { ui.uploadDetail.textContent = `已选择 ${(file.size / 1024 / 1024).toFixed(1)} MB 图片`; URL.revokeObjectURL(dimensions.src); };
  dimensions.src = URL.createObjectURL(file);
});
ui.saveConfig.addEventListener('click', saveCurrentConfiguration);
ui.optimize.addEventListener('click', optimizePrompt);
document.querySelectorAll('.preset-prompts button').forEach((button) => button.addEventListener('click', () => { ui.prompt.value = button.dataset.prompt; ui.prompt.focus(); }));
document.querySelectorAll('.size-presets button').forEach((button) => button.addEventListener('click', () => { const [width, height] = button.dataset.size.split(','); ui.width.value = width; ui.height.value = height; document.querySelectorAll('.size-presets button').forEach((item) => item.classList.toggle('active', item === button)); }));
ui.form.addEventListener('submit', async (event) => { event.preventDefault(); ui.message.textContent = ''; const job = readJobInput(); if (!job.key) { ui.message.textContent = '请先在右上角的 API 设置中保存 RunningHub API Key。'; return; } if (!job.file) { ui.message.textContent = '请先上传待消除图片。'; return; } if (!job.prompt) { ui.message.textContent = '请先写下消除说明。'; ui.prompt.focus(); return; } if (!window.JSZip) { ui.message.textContent = 'ZIP 解压组件加载失败，请检查网络后刷新。'; return; } if (runningTaskKeys.size >= MAX_CONCURRENT_TASKS) { ui.message.textContent = `最多同时运行 ${MAX_CONCURRENT_TASKS} 个任务，请等待任一任务完成后再提交。`; return; }
  const record = createTaskRecord(job); taskRecords.push(record); runningTaskKeys.add(record.key); renderTaskQueue(); updateOutputVisibility();
  try { updateTaskRecord(record, '正在上传图片…', '正在上传待处理图片至 RunningHub'); const fileName = await uploadReference(job.file, job.key); updateTaskRecord(record, '正在提交任务…', 'RunningHub 已接收处理素材'); const task = await submitTask(job, fileName); if (!task.taskId) throw new Error(task.errorMessage || 'RunningHub 未返回 taskId。'); record.taskId = task.taskId; updateTaskRecord(record, task.status === 'QUEUED' ? '正在排队…' : '正在云端处理…', 'MiniMax H3 正在消除画面元素'); const finalTask = String(task.status).toUpperCase() === 'SUCCESS' ? task : await pollTask(task.taskId, record); if (!record.cancelRequested) await renderResults(finalTask, record); }
  catch (error) { if (!record.cancelRequested) { record.error = friendlyError(error); updateTaskRecord(record, '任务异常', record.error, 'failed'); } }
  finally { record.isActive = false; if (record.cancelRequested) updateTaskRecord(record, '任务已取消', '已停止本地轮询；取消请求已发送至云端', 'cancelled'); runningTaskKeys.delete(record.key); renderTaskQueue(); updateOutputVisibility(); }
});
ui.clearPool.addEventListener('click', async () => { await clearCachedImages(); await renderImagePool(); });
ui.closeLightbox.addEventListener('click', closeLightbox); ui.lightbox.addEventListener('click', (event) => { if (event.target === ui.lightbox) closeLightbox(); }); document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeLightbox(); });
restoreCurrentConfiguration(); renderImagePool().catch((error) => { ui.message.textContent = friendlyError(error); });
