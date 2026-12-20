import { modes, modeSettings, compileDraft, assetToken, assetPattern } from './spec.mjs';
import { readModelConfiguration } from '../model-client.js';
import { polishWorkbench } from '../h3-workbench-polish.js?v=2';

const $ = (id) => document.getElementById(id);
const editors = [$('editor-0'), $('editor-1')];
const kindNames = { image: '图片', video: '视频', audio: '音频' };
const kindIcons = { image: '▧', video: '▶', audio: '♫' };
const kindUnits = { image: '张', video: '条', audio: '段' };
const categories = {
  character: { label: '人物', kind: 'image' },
  background: { label: '背景', kind: 'image' },
  video: { label: '视频', kind: 'video' },
  audio: { label: '音频', kind: 'audio' },
};
const statusNames = {
  local: '等待提交', submitting: '正在提交', pending: '排队中', running: '出片中',
  done: '出片完成', cancelled: '已取消', failed: '生成失败', rejected: '提交失败',
};
const draftKey = 'h3-workbench-draft-v1';
const pendingKey = 'h3-workbench-pending-v1';

function readStorage(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

const initialDraft = {
  mode: 'standard', orientation: 'portrait', parts: ['', ''], assetIds: [], project: '', shot: '',
  seconds: 8, steps: 20, interpolate: true, height: 720,
};
let draft = { ...initialDraft, ...readStorage(draftKey) };
if (!modes.some((mode) => mode.id === draft.mode)) draft.mode = 'standard';
let catalog = [];
let connected = false;
let assets = new Map();
let jobs = [];
let selectedJob = null;
const cancellingJobs = new Set();
let openAsset = null;
let libraryCategory = 'character';
let assetToDelete = null;
let digest = '';
let previewKey = '';
let mention = null;
let activeEditor = editors[0];
let lastRange = null;
let uploadTarget = null;
let uploadCategory = null;
let uploadInProgress = false;
let polishPending = false;
let polishUndo = null;

function node(tag, attrs = {}, children = []) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'text') element.textContent = value;
    else if (key === 'class') element.className = value;
    else if (value !== false && value != null) element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children);
  return element;
}

function button(label, handler, attrs = {}) {
  const element = node('button', { type: 'button', class: 'flat', text: label, ...attrs });
  element.addEventListener('click', handler);
  return element;
}

function saveDraft() { localStorage.setItem(draftKey, JSON.stringify(draft)); }
function chosenAssets() { return draft.assetIds.map((id) => assets.get(id)).filter(Boolean); }
function currentMode() { return modeSettings(draft.mode, draft.orientation, catalog); }
function alertUser(text = '') { $('notice').textContent = text; }
function showMessage(id, text = '') {
  const message = $(id);
  message.textContent = text;
  message.hidden = !text;
}
function mediaUrl(path) { return `.${path}`; }

async function api(path, { method = 'GET', body, file } = {}) {
  const response = await fetch(`./api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: file ?? (body ? JSON.stringify(body) : undefined),
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || `工作台返回 HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return result;
}

function renderConnection(error = '') {
  $('settings-open').classList.toggle('online', connected);
  $('settings-open').querySelector('span').textContent = connected ? 'ReelBox 已连接' : 'ReelBox Key';
  $('connection-error').textContent = error;
}

function chooseGroup(group) {
  if (currentMode().group === group) return;
  draft.mode = modes.find((mode) => mode.group === group).id;
  applyMode();
}

function applyMode() {
  closeMentions();
  saveDraft();
  renderControls();
  renderAssets();
  renderPreview();
  updateEditorNote();
}

function renderControls() {
  const mode = currentMode();
  for (const choice of document.querySelectorAll('[data-group]')) {
    choice.setAttribute('aria-pressed', String(choice.dataset.group === mode.group));
  }
  $('mode').replaceChildren(...modes.filter((item) => item.group === mode.group).map((item) => {
    const candidate = modeSettings(item.id, draft.orientation, catalog);
    return node('option', { value: item.id, text: `${item.title}${candidate.available ? '' : '（暂不可用）'}` });
  }));
  $('mode').value = mode.id;
  $('orientation').value = draft.orientation;
  $('orientation').hidden = Boolean(mode.source);
  $('mode-detail').textContent = mode.upscale ? '时长跟随原视频 · 最长 15 秒'
    : mode.id === 'motion' ? '固定竖屏 · 12 秒以内 720×1280'
    : `${mode.canvas.join(' × ')}${mode.split ? ` · 两段各 ${mode.seconds / 2} 秒` : ''}`;
  const chosen = mode.entry?.durations?.length ? mode.entry.durations
    : mode.direct ? [2, 3, 4, 5, 6, 7, 8] : Array.from({ length: 14 }, (_, i) => i + 2);
  $('seconds').replaceChildren(...chosen.map((value) => node('option', { value, text: `${value} 秒` })));
  $('seconds').value = chosen.includes(draft.seconds) ? draft.seconds : mode.seconds;
  $('steps').value = draft.steps;
  $('interpolate').checked = draft.interpolate;
  $('height').value = draft.height;
  $('advanced').hidden = !mode.direct && !mode.source;
  $('seconds-control').hidden = !mode.direct && mode.id !== 'motion';
  $('steps-control').hidden = $('interpolate-control').hidden = !mode.direct;
  $('height-control').hidden = !mode.upscale;
  $('writing').hidden = Boolean(mode.source);
  $('parts').classList.toggle('split', Boolean(mode.split));
  $('part-1').hidden = !mode.split;
  $('label-0').textContent = mode.split ? `第一段 · 前 ${mode.seconds / 2} 秒` : '';
  $('label-1').textContent = mode.split ? `第二段 · 后 ${mode.seconds / 2} 秒` : '';
  const canPolish = mode.group === '15' || mode.group === '30';
  $('polish-prompt').hidden = $('polish-feedback').hidden = !canPolish;
  if (canPolish) $('polish-prompt').setAttribute('aria-label', mode.split ? 'AI 润色两段提示词' : 'AI 润色');
  renderPolishControls();
}

function roleNames(mode, asset, relativeIndex, total) {
  if (mode.id === 'tail' && asset.kind === 'image') return total === 1 || relativeIndex === 1 ? '尾帧' : '首帧';
  if (mode.id === 'motion') return asset.kind === 'image' ? '角色图' : '驱动视频';
  if (mode.upscale) return '原视频';
  if (mode.id === 'dialogue' && asset.kind === 'image' && relativeIndex < 2) return relativeIndex ? '场景图' : '主角图';
  return `${kindNames[asset.kind]} ${relativeIndex + 1}`;
}

function inspectAsset(asset) {
  openAsset = asset.id;
  $('asset-dialog-title').textContent = asset.label;
  $('asset-name').value = asset.label;
  const options = Object.entries(categories).filter(([, { kind }]) => kind === asset.kind);
  $('asset-category').replaceChildren(...options.map(([value, { label }]) => node('option', { value, text: label })));
  $('asset-category').value = asset.category;
  $('asset-category').disabled = options.length === 1;
  showMessage('asset-edit-error');
  const tag = asset.kind === 'image' ? 'img' : asset.kind;
  $('asset-preview').replaceChildren(node(tag, { src: mediaUrl(asset.url), controls: tag !== 'img', preload: 'metadata', alt: asset.label }));
  if (tag === 'img') $('asset-preview').append(window.ImageClipboard.copyButton(mediaUrl(asset.url), 'outline'));
  $('asset-dialog').showModal();
}

function reorderAsset(id, delta) {
  const from = draft.assetIds.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= draft.assetIds.length) return;
  [draft.assetIds[from], draft.assetIds[to]] = [draft.assetIds[to], draft.assetIds[from]];
  saveDraft();
  renderAssets();
  updateEditorNote();
}

function renderAssets() {
  const mode = currentMode();
  const list = chosenAssets();
  const counts = { image: mode.images, video: mode.videos, audio: mode.audios };
  $('asset-hint').textContent = mode.id === 'tail' ? '两张图依次为首帧和尾帧。只用一张时，作为尾帧。'
    : mode.id === 'motion' ? '添加一张角色图和一条驱动视频。'
    : mode.upscale ? '添加一条需要放大的视频。'
    : `拖入或粘贴素材 · ${Object.entries(counts).filter(([, limit]) => limit).map(([kind, limit]) => `${kindNames[kind]}最多 ${limit} ${kindUnits[kind]}`).join(' / ')}`;

  const cards = list.map((asset, index) => {
    const siblings = list.filter((entry) => entry.kind === asset.kind);
    const thumbnail = button('', () => inspectAsset(asset), { class: 'asset-media', 'data-kind': asset.kind, 'aria-label': `预览 ${asset.label}` });
    if (asset.kind === 'image') thumbnail.append(node('img', { src: mediaUrl(asset.url), alt: '' }));
    if (asset.kind === 'video') thumbnail.append(node('video', { src: `${mediaUrl(asset.url)}#t=0.1`, muted: true, preload: 'metadata', tabindex: '-1', 'aria-hidden': 'true' }));
    if (asset.kind === 'audio') thumbnail.append(node('span', { class: 'audio-note', 'aria-hidden': 'true', text: kindIcons.audio }));
    if (asset.kind !== 'image') thumbnail.append(node('span', { class: 'placeholder', text: `▶ ${kindNames[asset.kind]}` }));
    const name = button(asset.label, () => {
      if (!mode.source) insertAsset(asset.id);
      else inspectAsset(asset);
    }, { class: 'asset-name', title: mode.source ? asset.label : `引用 ${asset.label}` });
    name.addEventListener('pointerdown', (event) => event.preventDefault());
    const controls = node('div', { class: 'asset-actions' }, [
      button('←', () => reorderAsset(asset.id, -1), { title: '前移', 'aria-label': `前移 ${asset.label}`, disabled: index === 0 }),
      button('→', () => reorderAsset(asset.id, 1), { title: '后移', 'aria-label': `后移 ${asset.label}`, disabled: index === list.length - 1 }),
      button('×', () => {
        draft.assetIds = draft.assetIds.filter((id) => id !== asset.id);
        saveDraft();
        renderAssets();
        updateEditorNote();
        if ($('library-dialog').open) renderLibrary();
      }, { title: '从镜头移除', 'aria-label': `移除 ${asset.label}` }),
    ]);
    return node('div', { class: 'asset-card' }, [thumbnail, name,
      node('span', { class: 'asset-role', text: roleNames(mode, asset, siblings.indexOf(asset), siblings.length) }), controls]);
  });

  const add = button('', () => chooseFiles(), { class: 'add-asset', disabled: uploadInProgress });
  add.append(node('span', { text: '+' }), uploadInProgress ? '正在添加…' : '添加素材');
  const rail = $('asset-rail');
  const scrollLeft = rail.querySelector('.asset-track')?.scrollLeft ?? 0;
  rail.classList.toggle('empty-rail', cards.length === 0);
  const track = node('div', { class: 'asset-track', 'aria-label': '本镜头已添加的素材' }, cards);
  rail.replaceChildren(...(cards.length ? [track, add] : [add]));
  track.scrollLeft = scrollLeft;
  for (const editor of editors) {
    for (const tag of editor.querySelectorAll('[data-asset]')) {
      tag.classList.toggle('missing', !draft.assetIds.includes(tag.dataset.asset));
      tag.textContent = `@${assets.get(tag.dataset.asset)?.label ?? '失效素材'}`;
    }
  }
  renderPolishControls();
}

const extensions = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'], video: ['mp4', 'mov', 'webm'], audio: ['mp3', 'wav', 'm4a', 'ogg', 'flac'],
};

function chooseFiles(target = null, category = null) {
  uploadTarget = target;
  uploadCategory = category;
  const mode = currentMode();
  const allow = { image: mode.images, video: mode.videos, audio: mode.audios };
  const kinds = category ? [categories[category].kind] : Object.keys(extensions).filter((kind) => allow[kind]);
  $('file-input').accept = kinds.flatMap((kind) => extensions[kind].map((ext) => `.${ext}`)).join(',');
  $('file-input').click();
}

function addExisting(asset, announce = true) {
  if (draft.assetIds.includes(asset.id)) return true;
  const limit = assetLimit(asset.kind);
  if (chosenAssets().filter((entry) => entry.kind === asset.kind).length >= limit) {
    if (announce) alertUser(`${currentMode().title}最多可选择 ${limit} 个${kindNames[asset.kind]}`);
    return false;
  }
  draft.assetIds.push(asset.id);
  saveDraft();
  return true;
}

function assetLimit(kind) {
  const mode = currentMode();
  return { image: mode.images, video: mode.videos, audio: mode.audios }[kind];
}

async function importFiles(files, target = null, category = null) {
  if (!files.length || uploadInProgress) return;
  uploadInProgress = true;
  renderAssets();
  const feedback = category ? (text) => showMessage('library-status', text) : alertUser;
  feedback('正在保存素材…');
  const failures = [];
  let inserted = false;
  try {
    for (const file of files) {
      try {
        const query = new URLSearchParams({ name: file.name });
        if (category) query.set('category', category);
        const { asset } = await api(`/assets?${query}`, { method: 'POST', file });
        assets.set(asset.id, asset);
        if (category) continue;
        const added = addExisting(asset, false);
        if (!added) failures.push(`${asset.label} 已存入素材库，当前档位的${kindNames[asset.kind]}位置已满或不支持`);
        if (added && target && !inserted) {
          insertAsset(asset.id, target);
          inserted = true;
        }
      } catch (error) {
        failures.push(`${file.name} · ${error.message}`);
      }
    }
  } finally {
    uploadInProgress = false;
    renderAssets();
    updateEditorNote();
    if ($('library-dialog').open) renderLibrary();
    feedback(failures.join('。') || (category ? '素材已存入素材库' : '素材已添加'));
  }
}

function renderLibrary() {
  const filter = $('asset-search').value.trim().toLowerCase();
  const category = categories[libraryCategory];
  for (const button of $('library-dialog').querySelectorAll('[data-category]')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === libraryCategory));
  }
  $('library-upload').textContent = `上传${category.label}素材`;
  const filteredAssets = [...assets.values()].filter((asset) => asset.category === libraryCategory && asset.label.toLowerCase().includes(filter));
  const rows = filteredAssets.map((asset) => {
    const selected = draft.assetIds.includes(asset.id);
    return node('div', { class: 'library-row' }, [
      button(`${kindIcons[asset.kind]}  ${asset.label}`, () => inspectAsset(asset)),
      node('div', { class: 'library-actions' }, [
        button(selected ? '已添加' : '添加', () => {
          if (addExisting(asset)) {
            renderAssets();
            updateEditorNote();
            renderLibrary();
          } else {
            $('library-dialog').close();
          }
        }, { class: 'outline', disabled: selected }),
        button('删除', () => {
          assetToDelete = asset.id;
          const usage = draft.assetIds.includes(asset.id) ? '该素材也会从当前镜头移除。' : '';
          $('delete-asset-description').textContent = `确定从素材库删除「${asset.label}」？${usage}`;
          showMessage('delete-asset-error');
          $('delete-asset-dialog').showModal();
        }, { class: 'outline destructive', 'aria-label': `删除 ${asset.label}` }),
      ]),
    ]);
  });
  $('library-list').replaceChildren(...(rows.length ? rows : [node('p', { class: 'microcopy', text: filter ? '没有匹配的素材' : `暂无${category.label}素材` })]));
}

function makeTag(id) {
  return node('span', {
    class: `tag${draft.assetIds.includes(id) ? '' : ' missing'}`, 'data-asset': id, contenteditable: 'false',
    title: '点击素材标签可替换', text: `@${assets.get(id)?.label ?? '失效素材'}`,
  });
}

function drawEditor(editor, text) {
  const fragments = [];
  let position = 0;
  for (const match of text.matchAll(assetPattern())) {
    if (match.index > position) fragments.push(text.slice(position, match.index));
    fragments.push(makeTag(match[1]));
    position = match.index + match[0].length;
  }
  if (position < text.length) fragments.push(text.slice(position));
  editor.replaceChildren(...fragments);
  editor.classList.toggle('is-empty', !text);
}

function extractText(container) {
  if (container.childNodes.length === 1 && container.firstChild.nodeName === 'BR') return '';
  let value = '';
  for (const child of container.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) value += child.data;
    else if (child.dataset?.asset) value += assetToken(child.dataset.asset);
    else if (child.nodeName === 'BR') value += '\n';
    else {
      if (['DIV', 'P'].includes(child.nodeName) && value && !value.endsWith('\n')) value += '\n';
      value += extractText(child);
    }
  }
  return value.replace(/\u00a0/g, ' ');
}

function captureEditor() {
  draft.parts = editors.map(extractText);
  editors.forEach((editor, index) => editor.classList.toggle('is-empty', !draft.parts[index]));
  saveDraft();
  updateEditorNote();
  renderPolishControls();
}

function polishContext() {
  const mode = currentMode();
  const count = mode.group === '30' ? 2 : 1;
  return {
    group: mode.group,
    mode: mode.title,
    aspect: draft.orientation === 'landscape' ? '16:9' : '9:16',
    parts: editors.slice(0, count).map(extractText),
    assets: chosenAssets().map(asset => ({ ...asset, url: mediaUrl(asset.url) })),
  };
}

function renderPolishControls() {
  const imageCount = chosenAssets().filter(asset => asset.kind === 'image').length;
  showMessage('polish-image-note', imageCount ? `润色会发送已选的 ${imageCount} 张参考图。` : '');
  $('polish-prompt').disabled = polishPending;
  $('polish-prompt').textContent = polishPending ? '润色中…' : 'AI 润色';
  $('undo-polish').hidden = !polishUndo || polishUndo.after !== JSON.stringify(polishContext());
  $('undo-polish').disabled = polishPending;
}

function fillPolishedParts(parts) {
  closeMentions();
  lastRange = null;
  parts.forEach((text, index) => drawEditor(editors[index], text));
  captureEditor();
}

async function runPolish() {
  if (polishPending) return;
  const context = polishContext();
  const config = readModelConfiguration();
  if (!config) {
    if ($('settingsPanel').classList.contains('hidden')) $('settingsButton').click();
    const settings = document.querySelector('[data-model-settings] details');
    if (settings) settings.open = true;
    $('modelEndpoint')?.focus();
    showMessage('polish-status', '请在 API 设置的模型调用器中选择并保存模型。');
    $('polish-status').classList.add('error');
    return;
  }
  const snapshot = JSON.stringify(context);
  polishPending = true;
  renderPolishControls();
  showMessage('polish-status', `正在使用 ${context.group} 秒 Skill 润色…`);
  $('polish-status').classList.remove('error');
  try {
    const result = await polishWorkbench(config, context, { assetPattern, assetToken });
    if (snapshot !== JSON.stringify(polishContext())) {
      showMessage('polish-status', '档位、素材或提示词已修改，请重新润色当前内容。');
    } else if (result.question) {
      showMessage('polish-status', result.question);
    } else {
      fillPolishedParts(result.parts);
      polishUndo = { parts: context.parts, after: JSON.stringify(polishContext()) };
      showMessage('polish-status', result.parts.length === 2 ? '已填入两段提示词。' : '已填入润色后的提示词。');
    }
  } catch (error) {
    showMessage('polish-status', error.message);
    $('polish-status').classList.add('error');
  } finally {
    polishPending = false;
    renderPolishControls();
  }
}

function updateEditorNote() {
  const result = compileDraft(draft, chosenAssets(), catalog);
  const dangling = result.errors.find((error) => error.includes('已移除') || error.includes('配素材'));
  $('editor-note').textContent = dangling || result.warnings[0] || '输入 @ 搜索素材，点击已插入的标签可替换引用。';
  $('editor-note').classList.toggle('error', Boolean(dangling));
}

function putSelection(editor, range) {
  editor.focus({ preventScroll: true });
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function editorRange(editor) {
  if (lastRange && editor.contains(lastRange.startContainer) && editor.contains(lastRange.endContainer)) {
    return lastRange.cloneRange();
  }
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  return range;
}

function insertAsset(id, target = mention?.target) {
  const asset = assets.get(id);
  if (!asset || !addExisting(asset)) return;
  const editor = target?.editor || (activeEditor.closest('[hidden]') ? editors[0] : activeEditor);
  const range = target?.range && editor.contains(target.range.startContainer) ? target.range : editorRange(editor);
  range.deleteContents();
  const chip = makeTag(id);
  const trailing = document.createTextNode(' ');
  const fragment = document.createDocumentFragment();
  fragment.append(chip, trailing);
  range.insertNode(fragment);
  range.setStart(trailing, 1);
  range.collapse(true);
  putSelection(editor, range);
  closeMentions();
  renderAssets();
  captureEditor();
}

function closeMentions() {
  mention = null;
  $('mentions').hidden = true;
}

function showMentions(editor, range, query = '') {
  const needle = query.toLowerCase();
  const selected = chosenAssets();
  const available = [...assets.values()].filter((asset) => !draft.assetIds.includes(asset.id)
    && selected.filter((item) => item.kind === asset.kind).length < assetLimit(asset.kind));
  const choices = [...selected, ...available]
    .filter((asset) => `${kindNames[asset.kind]} ${asset.label} ${asset.category === 'background' ? '背景' : asset.category === 'character' ? '人物' : ''}`.toLowerCase().includes(needle));
  mention = { target: { editor, range: range.cloneRange() }, items: choices, index: 0 };
  renderMentionChoices();
  const menu = $('mentions');
  const caret = range.cloneRange();
  caret.collapse(false);
  const anchor = caret.getBoundingClientRect();
  const bounds = editor.getBoundingClientRect();
  const left = anchor.x || bounds.left + 15;
  const below = (anchor.bottom || bounds.top + 38) + 5;
  menu.style.left = `${Math.max(12, Math.min(left, innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${below + menu.offsetHeight < innerHeight - 12 ? below : Math.max(12, (anchor.top || bounds.top + 38) - menu.offsetHeight - 8)}px`;
}

function renderMentionChoices() {
  const menu = $('mentions');
  const options = mention.items.map((asset, index) => {
    const thumb = node('span', { class: 'mention-icon' }, asset.kind === 'image'
      ? [node('img', { src: mediaUrl(asset.url), alt: '' })] : [kindIcons[asset.kind]]);
    const option = button('', () => insertAsset(asset.id), { class: 'mention-choice', role: 'option', 'aria-selected': String(index === mention.index) });
    option.append(thumb, node('span', { text: asset.label }), node('small', { text: kindNames[asset.kind] }));
    return option;
  });
  const add = button('', () => {
    const target = mention.target;
    closeMentions();
    chooseFiles(target);
  }, { class: 'mention-choice', role: 'option', 'aria-selected': String(mention.index === options.length) });
  add.append(node('span', { class: 'mention-icon', text: '+' }), node('span', { text: '添加新素材' }));
  menu.replaceChildren(node('div', { class: 'mention-title', text: '插入参考素材' }), ...options, add);
  menu.hidden = false;
}

function detectMention(editor) {
  const selection = getSelection();
  if (!selection?.isCollapsed || !editor.contains(selection.anchorNode) || selection.anchorNode.nodeType !== Node.TEXT_NODE) return closeMentions();
  const prefix = selection.anchorNode.data.slice(0, selection.anchorOffset);
  const match = /[@＠]([^\s@＠，。！？；、]{0,35})$/u.exec(prefix);
  if (!match) return closeMentions();
  if (/^(图片|视频|音频)\s*\d+$/.test(match[1])) return closeMentions();
  const range = selection.getRangeAt(0).cloneRange();
  range.setStart(selection.anchorNode, match.index);
  showMentions(editor, range, match[1]);
}

function pastePrompt(editor, index, text) {
  if (!text) return;
  const split = text.split(/^\s*-{3,}\s*$/m);
  if (index === 0 && currentMode().split && split.length === 2 && editors.every((part) => !extractText(part).trim())) {
    editors.forEach((part, position) => drawEditor(part, split[position].trim()));
    captureEditor();
  } else {
    document.execCommand('insertText', false, text);
  }
}

function wireEditor(editor, index) {
  const actions = editor.closest('.part');
  actions.querySelector('[data-paste-prompt]').addEventListener('click', async () => {
    const range = editorRange(editor);
    let text;
    try {
      const content = await window.ImageClipboard.read();
      if (content.images.length) {
        void importFiles(content.images);
        return;
      }
      text = content.text;
    } catch {
      putSelection(editor, range);
      alertUser('浏览器未允许读取剪贴板，请按 Ctrl+V 粘贴。');
      return;
    }
    putSelection(editor, range);
    alertUser(text ? '' : '剪贴板里没有可粘贴的文字。');
    pastePrompt(editor, index, text);
  });
  actions.querySelector('[data-clear-prompt]').addEventListener('click', () => {
    closeMentions();
    const range = document.createRange();
    range.selectNodeContents(editor);
    putSelection(editor, range);
    document.execCommand('delete');
  });
  editor.addEventListener('focus', () => { activeEditor = editor; });
  editor.addEventListener('input', (event) => {
    captureEditor();
    if (!event.isComposing) detectMention(editor);
  });
  editor.addEventListener('compositionend', () => detectMention(editor));
  editor.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-asset]');
    if (chip) {
      const range = document.createRange();
      range.selectNode(chip);
      showMentions(editor, range);
    }
  });
  editor.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (mention && ['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Escape') closeMentions();
      else if (event.key === 'Enter') $('mentions').querySelectorAll('button')[mention.index].click();
      else {
        const total = mention.items.length + 1;
        mention.index = (mention.index + (event.key === 'ArrowDown' ? 1 : -1) + total) % total;
        renderMentionChoices();
        $('mentions').querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
      }
    }
  });
  editor.addEventListener('paste', (event) => {
    event.preventDefault();
    const images = window.ImageClipboard.filesFrom(event.clipboardData);
    const files = images.length ? images : [...event.clipboardData.files];
    if (files.length) {
      void importFiles(files);
      return;
    }
    const text = event.clipboardData.getData('text/plain');
    if (text) alertUser();
    pastePrompt(editor, index, text);
  });
}

function status(job) {
  if (job.outputDeleted) return '成片已删除';
  if (job.saved) return '已保存';
  if (job.status === 'done') return job.downloadError ? '下载待重试' : '正在保存';
  return statusNames[job.status] ?? job.status;
}

function rowFor(job, shouldClose = false) {
  const label = job.draft.shot;
  const timestamp = new Date(job.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const item = button('', () => {
    selectedJob = job.id;
    if (shouldClose) $('history-dialog').close();
    renderPreview();
    renderHistory();
  }, { class: 'job-row', 'aria-current': String(selectedJob === job.id) });
  item.append(node('span', { text: shouldClose ? `${job.draft.project} / ${label}` : label }),
    node('span', { text: `${status(job)} · ${timestamp}` }));
  return item;
}

function renderHistory() {
  const input = $('job-search').value.trim().toLowerCase();
  const matching = jobs.filter((job) => `${job.draft.project} ${job.draft.shot}`.toLowerCase().includes(input));
  $('history-list').replaceChildren(...(matching.length ? matching.map((job) => rowFor(job, true)) : [node('p', { class: 'microcopy', text: '暂无匹配的生成记录' })]));
  $('recent').replaceChildren(...(jobs.length ? [node('h3', { text: '最近生成' }), ...jobs.slice(0, 4).map((job) => rowFor(job))] : []));
}

function renderPreview() {
  const job = jobs.find((item) => item.id === selectedJob) ?? jobs[0];
  const mode = modeSettings(job?.draft.mode ?? draft.mode, job?.draft.orientation ?? draft.orientation, catalog);
  const portrait = mode.id === 'motion' || (job?.draft.orientation ?? draft.orientation) === 'portrait';
  const frameClass = `frame${portrait ? ' portrait' : ''}`;
  const key = JSON.stringify([job?.id, job?.saved, job?.status, portrait]);
  if (key !== previewKey) {
    previewKey = key;
    const viewer = $('viewer');
    if (job?.videoUrl) {
      viewer.replaceChildren(node('div', { class: frameClass }, [node('video', { src: mediaUrl(job.videoUrl), controls: true, preload: 'metadata', playsinline: true })]));
    } else {
      const title = job ? status(job) : '等待成片';
      viewer.replaceChildren(node('div', { class: `${frameClass} empty` }, [node('div', {}, [node('strong', { text: title }),
        node('p', { class: 'microcopy', text: job ? job.draft.shot : '生成完成后在这里播放' })])]));
    }
  }
  $('video-download').hidden = !job?.videoUrl;
  if (job?.videoUrl) $('video-download').href = `${mediaUrl(job.videoUrl)}?download=1`;
  const details = $('preview-details');
  details.replaceChildren();
  if (!job) return;
  const note = job.downloadError || job.error;
  details.append(node('p', { text: `${job.draft.project} / ${job.draft.shot}${job.remoteId ? ` · #${job.remoteId}` : ''}` }));
  if (job.progress && !job.saved && !['failed', 'rejected', 'cancelled'].includes(job.status)) details.append(node('p', { text: job.progress }));
  if (note) details.append(node('p', { class: 'error', text: note }));
  if (!job.outputDeleted && !job.connected && !job.saved && !['failed', 'rejected', 'cancelled'].includes(job.status)) details.append(node('p', { text: '重新连接提交这单时的卡密，即可继续跟踪任务' }));
  const controls = [button('载入此版提示词', () => restoreJob(job))];
  if (['local', 'submitting', 'pending', 'running'].includes(job.status)) {
    const pending = cancellingJobs.has(job.id);
    controls.push(button(pending ? '正在取消…' : '取消生成', () => jobAction(job, 'cancel'), { disabled: pending }));
  }
  if (job.status === 'done' && job.downloadError) controls.push(button('重新下载', () => jobAction(job, 'redownload')));
  details.append(node('div', { class: 'job-controls' }, controls));
}

async function jobAction(job, action) {
  if (action === 'cancel') {
    if (cancellingJobs.has(job.id)) return;
    cancellingJobs.add(job.id);
    renderPreview();
  }
  try {
    const result = await api(`/jobs/${job.id}/${action}`, { method: 'POST' });
    if (action === 'cancel') {
      jobs = jobs.map((row) => row.id === job.id ? result.job : row);
      digest = '';
      renderPreview();
      renderHistory();
      alertUser('生成已取消');
    }
    await syncJobs();
  } catch (error) { alertUser(error.message); }
  finally {
    if (action === 'cancel') {
      cancellingJobs.delete(job.id);
      renderPreview();
    }
  }
}

function restoreJob(job) {
  const { id: _id, ...saved } = job.draft;
  draft = { ...initialDraft, ...saved, parts: [...saved.parts, ''].slice(0, 2), assetIds: saved.assetIds.filter((id) => assets.has(id)) };
  $('project').value = draft.project;
  $('shot').value = draft.shot;
  editors.forEach((editor, index) => drawEditor(editor, draft.parts[index] ?? ''));
  lastRange = null;
  applyMode();
  alertUser('已载入该版本，可继续编辑');
}

async function syncJobs() {
  const next = (await api('/jobs')).jobs;
  const signature = JSON.stringify(next.map((job) => [job.id, job.saved, job.remoteId, job.status, job.connected, job.progress, job.error, job.downloadError]));
  if (signature === digest) return;
  digest = signature;
  jobs = next;
  renderPreview();
  renderHistory();
}

function showPayload() {
  closeMentions();
  const result = compileDraft(draft, chosenAssets(), catalog);
  const { preset, workflow_id, seconds } = result.payload;
  $('prompt-settings').textContent = [preset ?? workflow_id, seconds ? `${seconds} 秒` : '', ...(result.mode.canvas ? [result.mode.canvas.join(' × ')] : [])].filter(Boolean).join(' · ');
  $('compiled-prompt').textContent = result.prompt || (result.mode.source ? '这个模式只发送选中的素材和设置。' : '还没有提示词');
  $('copy-prompt').disabled = !result.prompt;
  $('prompt-notes').replaceChildren(...result.errors.map((text) => node('p', { class: 'error', text })), ...result.warnings.map((text) => node('p', { text })));
  $('prompt-dialog').showModal();
}

async function generate() {
  if (!connected) {
    $('connection-dialog').showModal();
    return;
  }
  const result = compileDraft(draft, chosenAssets(), catalog);
  if (result.errors.length) { alertUser(result.errors.join('。')); return; }
  const snapshot = JSON.stringify(draft);
  const pending = readStorage(pendingKey);
  const id = pending?.snapshot === snapshot ? pending.id : crypto.randomUUID();
  localStorage.setItem(pendingKey, JSON.stringify({ id, snapshot }));
  $('generate').disabled = true;
  alertUser('正在加入任务队列…');
  try {
    const { job } = await api('/jobs', { method: 'POST', body: { ...JSON.parse(snapshot), id } });
    localStorage.removeItem(pendingKey);
    selectedJob = job.id;
    if (!jobs.some((item) => item.id === job.id)) jobs.unshift(job);
    renderPreview();
    renderHistory();
    alertUser('已加入队列，可以继续编辑下一个镜头');
    void syncJobs().catch(() => {});
  } catch (error) {
    if (error.status >= 400 && error.status < 500) localStorage.removeItem(pendingKey);
    alertUser(error.status ? error.message : '本地连接中断。再次点击生成会找回同一单。');
  } finally { $('generate').disabled = false; }
}

for (const option of document.querySelectorAll('[data-group]')) option.addEventListener('click', () => chooseGroup(option.dataset.group));
$('mode').addEventListener('change', () => { draft.mode = $('mode').value; applyMode(); });
$('orientation').addEventListener('change', () => { draft.orientation = $('orientation').value; applyMode(); });
for (const id of ['project', 'shot', 'seconds', 'steps', 'height', 'interpolate']) {
  const field = $(id);
  field.value = field.type === 'checkbox' ? 'on' : draft[id];
  field.addEventListener(['project', 'shot'].includes(id) ? 'input' : 'change', () => {
    draft[id] = field.type === 'checkbox' ? field.checked : field.nodeName === 'SELECT' ? Number(field.value) : field.value;
    saveDraft();
  });
}
editors.forEach(wireEditor);
$('polish-prompt').addEventListener('click', runPolish);
$('undo-polish').addEventListener('click', () => {
  if (polishPending || !polishUndo || polishUndo.after !== JSON.stringify(polishContext())) return;
  const { parts } = polishUndo;
  polishUndo = null;
  fillPolishedParts(parts);
  showMessage('polish-status', '已恢复润色前的提示词。');
});
document.addEventListener('selectionchange', () => {
  const selection = getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  const editor = editors.find((item) => item.contains(range.startContainer) && item.contains(range.endContainer));
  if (editor) { activeEditor = editor; lastRange = range.cloneRange(); }
});
$('mentions').addEventListener('pointerdown', (event) => event.preventDefault());
document.addEventListener('pointerdown', (event) => {
  if (mention && !$('mentions').contains(event.target) && !event.target.closest('[data-asset]')) closeMentions();
});
window.addEventListener('resize', closeMentions);
window.addEventListener('scroll', closeMentions, { passive: true });
const dropzone = $('dropzone');
window.ImageClipboard.listen(files => {
  if ($('library-dialog').open) {
    const category = categories[libraryCategory].kind === 'image' ? libraryCategory : 'character';
    void importFiles(files, null, category);
  } else {
    if (document.querySelector('dialog[open]')) return false;
    void importFiles(files);
  }
});
dropzone.addEventListener('dragover', (event) => {
  if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dropzone.classList.add('dragging'); }
});
dropzone.addEventListener('dragleave', (event) => {
  if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('dragging');
});
dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropzone.classList.remove('dragging');
  void importFiles([...event.dataTransfer.files]);
});
$('file-input').addEventListener('change', (event) => {
  const target = uploadTarget;
  const category = uploadCategory;
  uploadTarget = null;
  uploadCategory = null;
  void importFiles([...event.target.files], target, category);
  event.target.value = '';
});
$('library-open').addEventListener('click', () => { renderLibrary(); $('library-dialog').showModal(); });
$('asset-search').addEventListener('input', renderLibrary);
$('library-upload').addEventListener('click', () => chooseFiles(null, libraryCategory));
for (const control of $('library-dialog').querySelectorAll('[data-category]')) {
  control.addEventListener('click', () => {
    libraryCategory = control.dataset.category;
    showMessage('library-status');
    renderLibrary();
  });
}
$('rename-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const body = { label: $('asset-name').value, category: $('asset-category').value };
    const { asset } = await api(`/assets/${openAsset}`, { method: 'PATCH', body });
    assets.set(asset.id, asset);
    renderAssets();
    renderLibrary();
    $('asset-dialog').close();
  } catch (error) { showMessage('asset-edit-error', error.message); }
});
$('delete-asset-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = assetToDelete;
  const submit = $('delete-asset-submit');
  const dialog = $('delete-asset-dialog');
  submit.disabled = true;
  dialog.querySelector('[data-close]').disabled = true;
  showMessage('delete-asset-error');
  try {
    await api(`/assets/${id}`, { method: 'DELETE' });
    assets.delete(id);
    draft.assetIds = draft.assetIds.filter((assetId) => assetId !== id);
    saveDraft();
    renderAssets();
    updateEditorNote();
    dialog.close();
    renderLibrary();
    showMessage('library-status', '素材已删除');
  } catch (error) { showMessage('delete-asset-error', error.message); }
  finally {
    submit.disabled = false;
    dialog.querySelector('[data-close]').disabled = false;
  }
});
$('delete-asset-dialog').addEventListener('cancel', (event) => {
  if ($('delete-asset-submit').disabled) event.preventDefault();
});
$('asset-dialog').addEventListener('close', () => $('asset-preview').replaceChildren());
$('history-open').addEventListener('click', () => { renderHistory(); $('history-dialog').showModal(); });
$('job-search').addEventListener('input', renderHistory);
$('prompt-preview-open').addEventListener('click', showPayload);
$('copy-prompt').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('compiled-prompt').textContent);
  $('copy-prompt').textContent = '已复制';
  setTimeout(() => { $('copy-prompt').textContent = '复制提示词'; }, 1200);
});
$('generate').addEventListener('click', generate);
$('settings-open').addEventListener('click', () => $('connection-dialog').showModal());
$('connect-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('connect-submit').disabled = true;
  $('connection-error').textContent = '正在检查档位…';
  try {
    const result = await api('/settings', { method: 'PUT', body: { card: $('card').value.trim() } });
    connected = result.connected;
    catalog = result.presets;
    $('card').value = '';
    renderConnection();
    applyMode();
    $('connection-dialog').close();
    alertUser(`已读取 ${catalog.filter((item) => item.available !== false).length} 个可用档位`);
    void syncJobs().catch(() => {});
  } catch (error) { $('connection-error').textContent = error.message; }
  finally { $('connect-submit').disabled = false; }
});
for (const close of document.querySelectorAll('[data-close]')) close.addEventListener('click', () => close.closest('dialog').close());

renderControls();
renderAssets();
renderPreview();

try {
  const [connection, library] = await Promise.all([api('/catalog'), api('/assets')]);
  connected = connection.connected;
  catalog = connection.presets;
  assets = new Map(library.assets.map((item) => [item.id, item]));
  draft.assetIds = draft.assetIds.filter((id) => assets.has(id));
  editors.forEach((editor, index) => drawEditor(editor, draft.parts[index] ?? ''));
  renderConnection(connection.error);
  applyMode();
  await syncJobs();
} catch (error) { alertUser(error.message); }
setInterval(() => void syncJobs().catch(() => {}), 4_000);
