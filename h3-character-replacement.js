import { setupPromptPolish } from './h3-prompt-polish.js'

const apiBase = 'https://www.runninghub.ai/openapi/v2'
const singleReferenceWorkflow = '2109499307916288002'
const twoReferenceWorkflow = '2126537725252120577'
const runningHubKey = 'runninghub_api_key'

const el = id => document.getElementById(id)
const form = el('work-form')
const image = el('image')
const referenceCount = el('reference-count')
const variantInput = el('variant-id')
const video = el('video')
const run = el('run')
const lookup = el('lookup-id')
const lookupButton = el('lookup-button')
const imageTypes = /\.(png|jpe?g|webp)$/i
const videoTypes = /\.(mp4|mov|webm|mkv|avi)$/i
const maxFileBytes = 90 * 1024 * 1024
const workflowFrameRate = 24
const activeStatuses = new Set(['QUEUED', 'RUNNING', 'PENDING', 'CREATED', 'STARTING', 'WAITING'])
const savedTaskKey = 'motion-studio:last-task'
const referenceLoadNodes = ['215', '218', '221', '614', '615', '618']
const referenceInputs = [image]
const extraReferences = []

let taskId = ''
let tracking = false
let busy = false
let pollTimer

function message(value, error = false) {
  const notice = el('notice')
  notice.hidden = !value
  notice.dataset.error = String(error)
  notice.textContent = value
}

function setStatus(state, label, heading, description) {
  const badge = el('badge')
  const badgeStyle = state === 'failed' ? 'error' : state === 'success' ? 'success' : state === 'idle' ? 'idle' : 'working'
  badge.className = 'status ' + badgeStyle
  el('badge').querySelector('b').textContent = label
  el('screen-title').textContent = heading
  el('screen-message').textContent = description
}

function refreshButtons() {
  run.disabled = busy || tracking
  lookupButton.disabled = busy
  run.querySelector('span').textContent = tracking ? '任务执行中' : '开始生成'
}

function pauseTracking() {
  clearTimeout(pollTimer)
  tracking = false
  refreshButtons()
}

function observeTask(id) {
  taskId = String(id)
  lookup.value = taskId
  el('task-id').textContent = taskId
  el('task-data').hidden = false
  try { localStorage.setItem(savedTaskKey, taskId) } catch { /* Storage is optional. */ }
}

function clearOutput() {
  el('empty').hidden = false
  el('results').hidden = true
  el('results').replaceChildren()
  el('expiry').hidden = true
  el('usage').hidden = true
  el('diagnostics').hidden = true
  el('diagnostics').open = false
}

function diagnostics(data, secret) {
  const detail = {}
  for (const field of ['errorCode', 'failedReason', 'promptTips']) {
    if (data?.[field] && (typeof data[field] !== 'object' || Object.keys(data[field]).length)) {
      detail[field] = data[field]
    }
  }
  if (!Object.keys(detail).length) return
  const content = JSON.stringify(detail, null, 2)
  el('diagnostic-content').textContent = secret ? content.replaceAll(secret, '[已隐藏]') : content
  el('diagnostics').hidden = false
}

function updateAssetHint() {
  const inputs = [...referenceInputs.slice(0, Number(referenceCount.value)), video]
  const hints = inputs.filter(input => input.validity.customError)
  el('asset-hint').hidden = !hints.length
  el('asset-hint').textContent = hints.map(input => {
    const label = input === video ? '原视频' : '参考图 ' + (referenceInputs.indexOf(input) + 1)
    return label + '：' + input.validationMessage
  }).join(' ')
}

function watchAsset(input, pattern, fallback) {
  const frame = el(input.id + '-drop')
  const preview = el(input.id + '-preview')
  const label = el(input.id + '-name')
  let url
  function update() {
    const file = input.files[0]
    if (url) URL.revokeObjectURL(url)
    preview.removeAttribute('src')
    preview.hidden = true
    let reason = ''
    if (file && !pattern.test(file.name)) reason = '请选择受支持的文件格式。'
    if (file?.size > maxFileBytes) reason = '单个文件需小于或等于 90 MB。'
    if (file?.size === 0) reason = '文件为空，请重新选择。'
    input.setCustomValidity(reason)
    label.textContent = file ? file.name : fallback
    label.title = file?.name || ''
    updateAssetHint()
    if (!file || reason) {
      url = undefined
      return
    }
    url = URL.createObjectURL(file)
    preview.src = url
    preview.hidden = false
  }
  preview.addEventListener('error', () => { preview.hidden = true })
  input.addEventListener('change', update)
  frame.addEventListener('dragover', event => {
    event.preventDefault()
    frame.classList.add('drag')
  })
  frame.addEventListener('dragleave', () => frame.classList.remove('drag'))
  frame.addEventListener('drop', event => {
    event.preventDefault()
    frame.classList.remove('drag')
    if (!event.dataTransfer.files.length) return
    const choice = new DataTransfer()
    choice.items.add(event.dataTransfer.files[0])
    input.files = choice.files
    update()
  })
}

function value(id) {
  return el(id).value.trim()
}

function collectParameters() {
  const seed = value('seed')
  return [
    ['248', 'value', value('prompt')],
    ['286', 'start_time', value('clip-start')],
    ['286', 'force_rate', String(workflowFrameRate)],
    ['286', 'frame_load_cap', String(Math.round(el('clip-duration').valueAsNumber * workflowFrameRate))],
    ['209', 'aspect_ratio', value('aspect')],
    ['209', 'megapixels', value('draft-megapixels')],
    ['247', 'value', value('output-megapixels')],
    ['182', 'noise_seed', seed],
    ['205', 'noise_seed', seed]
  ].filter(([, , fieldValue]) => fieldValue !== '')
    .map(([nodeId, fieldName, fieldValue]) => ({ nodeId, fieldName, fieldValue }))
}

async function call(path, data, apiKey) {
  const multipart = data instanceof FormData
  const headers = { Authorization: 'Bearer ' + apiKey }
  if (!multipart) headers['Content-Type'] = 'application/json'
  let response
  try {
    response = await fetch(apiBase + path, {
      method: 'POST',
      headers,
      body: multipart ? data : JSON.stringify(data),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(multipart ? 180000 : 45000)
    })
  } catch {
    throw new Error('连接超时或网络中断，请检查网络。')
  }
  const result = await response.json().catch(() => null)
  if (!result || typeof result !== 'object') {
    throw new Error(response.status === 413 ? '文件超出服务器上传大小限制。' : '服务响应异常（HTTP ' + response.status + '）。')
  }
  const code = result.code ?? result.errorCode
  const detail = result.errorMessage || result.message || result.msg
  if (!response.ok || (!result.status && code && String(code) !== '0')) {
    const safeDetail = String(detail || '请求未成功').replaceAll(apiKey, '[已隐藏]')
    const error = new Error(safeDetail + (code ? '（' + code + '）' : ''))
    error.details = result
    throw error
  }
  return result
}

async function upload(file, apiKey) {
  const data = new FormData()
  data.append('file', file)
  const result = await call('/media/upload/binary', data, apiKey)
  if (typeof result.data?.fileName !== 'string' || !result.data.fileName) {
    throw new Error('上传响应缺少工作流所需的 fileName。')
  }
  return result.data.fileName
}

function updateUsage(usage) {
  if (!usage) return
  const entries = [
    ['运行耗时', usage.taskCostTime, ' 秒'],
    ['使用金额', usage.consumeMoney, ''],
    ['RH 币', usage.consumeCoins, ''],
    ['第三方消费', usage.thirdPartyConsumeMoney, '']
  ].filter(([, amount]) => amount != null && amount !== '')
  el('usage').textContent = entries.map(([label, amount, unit]) => label + ' ' + amount + unit).join(' · ')
  el('usage').hidden = !entries.length
}

function safeOutputUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url : null
  } catch { return null }
}

function renderResults(outputs) {
  const results = el('results')
  for (const item of Array.isArray(outputs) ? outputs : []) {
    if (!item || typeof item !== 'object') continue
    const url = safeOutputUrl(item.url)
    if (!url && item.text == null) continue
    const entry = document.createElement('div')
    entry.className = 'output'
    if (item.text != null) {
      const text = document.createElement('pre')
      text.textContent = item.text
      entry.append(text)
    }
    if (url) {
      const filename = url.pathname.split('/').pop() || 'RunningHub-output'
      const type = String(item.outputType || filename.split('.').pop()).toLowerCase().split('/').pop()
      let tag
      if (/^(mp4|webm|mov|m4v)$/.test(type)) tag = 'video'
      if (/^(png|jpe?g|webp|gif|avif)$/.test(type)) tag = 'img'
      if (/^(mp3|wav|ogg|m4a|flac)$/.test(type)) tag = 'audio'
      if (tag) {
        const media = document.createElement(tag)
        if (tag === 'img') media.alt = 'RunningHub 输出图片'
        else {
          media.controls = true
          media.preload = 'metadata'
          media.playsInline = true
        }
        media.src = url.href
        entry.append(media)
      }
      const actions = document.createElement('div')
      actions.className = 'actions'
      const open = document.createElement('a')
      open.href = url.href
      open.rel = 'noopener noreferrer'
      open.textContent = '打开原文件'
      const save = document.createElement('a')
      save.href = url.href
      save.rel = 'noopener noreferrer'
      save.download = filename
      save.textContent = '下载文件'
      save.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        if (save.dataset.busy) return
        save.dataset.busy = 'true'
        save.textContent = '准备下载'
        fetch(url.href, { signal: AbortSignal.timeout(120000) })
          .then(async response => {
            if (!response.ok) throw new Error('download')
            const blobUrl = URL.createObjectURL(await response.blob())
            const download = document.createElement('a')
            download.href = blobUrl
            download.download = filename
            download.click()
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60000)
          })
          .catch(() => message('浏览器无法直接下载此链接。请打开原文件，在播放器或浏览器菜单中保存。', true))
          .finally(() => {
            delete save.dataset.busy
            save.textContent = '下载文件'
          })
      })
      actions.append(save, open)
      entry.append(actions)
      el('expiry').hidden = false
    }
    results.append(entry)
  }
  const hasOutput = results.childElementCount > 0
  results.hidden = !hasOutput
  el('empty').hidden = hasOutput
  return hasOutput
}

function showTask(data, apiKey) {
  const status = String(data.status || '').toUpperCase()
  if (data.taskId) observeTask(data.taskId)
  updateUsage(data.usage)
  if (status === 'SUCCESS') {
    pauseTracking()
    message('')
    const hasOutput = renderResults(data.results)
    setStatus('success', '已完成', '任务已完成', hasOutput ? '' : 'RunningHub 未返回可预览的文件或文本。')
    return
  }
  if (['FAILED', 'ERROR', 'CANCELLED', 'CANCELED'].includes(status)) {
    pauseTracking()
    const error = String(data.errorMessage || 'RunningHub 返回状态 ' + status).replaceAll(apiKey, '[已隐藏]')
    const cancelled = status.startsWith('CANCEL')
    setStatus('failed', cancelled ? '已取消' : '执行失败', cancelled ? '任务已取消' : '任务未完成', '请查看下方的任务信息。')
    message(error, true)
    diagnostics(data, apiKey)
    return
  }
  if (activeStatuses.has(status) && taskId) {
    const working = status === 'RUNNING'
    setStatus(working ? 'running' : 'queued', working ? '运行中' : '排队中',
      working ? '正在生成视频' : '等待实例', '页面会自动查询进度。')
    message('')
    tracking = true
    refreshButtons()
    pollTimer = setTimeout(() => query(taskId, apiKey), 5000)
    return
  }
  pauseTracking()
  setStatus('idle', '待确认', '任务状态待确认', '可在下方按任务 ID 再次查询。')
  message('RunningHub 返回状态 ' + (status || '为空') + '。')
  diagnostics(data, apiKey)
}

async function query(id, apiKey) {
  clearTimeout(pollTimer)
  busy = true
  refreshButtons()
  try {
    const data = await call('/query', { taskId: id }, apiKey)
    showTask(data, apiKey)
  } catch (error) {
    pauseTracking()
    setStatus('failed', '查询中断', '当前无法查询', '任务可能仍在云端运行，可使用原任务 ID 重试查询。')
    message(error.message, true)
    diagnostics(error.details, apiKey)
  } finally {
    busy = false
    refreshButtons()
  }
}

watchAsset(image, imageTypes, '选择要换进去的角色')
watchAsset(video, videoTypes, '选择要替换人物的视频')

const extraGrid = el('extra-references')
const referenceTemplate = el('reference-template')
for (let index = 2; index <= referenceLoadNodes.length; index++) {
  const card = referenceTemplate.content.firstElementChild.cloneNode(true)
  const id = 'image-' + index
  const label = card.querySelector('.file-title')
  label.htmlFor = id
  label.textContent = '参考图 ' + index
  card.querySelector('.drop').id = id + '-drop'
  const input = card.querySelector('input')
  input.id = id
  const preview = card.querySelector('img')
  preview.id = id + '-preview'
  preview.alt = '参考图 ' + index + '预览'
  card.querySelector('.file-name').id = id + '-name'
  extraGrid.append(card)
  extraReferences.push(card)
  referenceInputs.push(input)
  watchAsset(input, imageTypes, '选择第 ' + index + ' 张参考图')
}

function updateReferenceCount() {
  const count = Number(referenceCount.value)
  const usesVariant = count > 2
  extraGrid.hidden = count < 2
  extraReferences.forEach((card, index) => {
    const visible = index + 2 <= count
    const input = referenceInputs[index + 1]
    card.hidden = !visible
    input.disabled = !visible
    input.required = visible
  })
  el('variant-field').hidden = !usesVariant
  el('variant-help').hidden = !usesVariant
  el('variant-label').textContent = count + ' 张版工作流 ID'
  el('variant-template').href = './workflows/h3-character-' + count + '-references.json'
  el('workflow-label').textContent = usesVariant ? count + ' 张参考图 · 自定义工作流' : count + ' 张参考图 · 已配置'
  variantInput.disabled = !usesVariant
  variantInput.required = usesVariant
  variantInput.setCustomValidity('')
  variantInput.value = ''
  if (usesVariant) {
    try { variantInput.value = localStorage.getItem('motion-studio:h3-variant:' + count) || '' } catch { /* Optional. */ }
  }
  updateAssetHint()
}

referenceCount.addEventListener('change', updateReferenceCount)
variantInput.addEventListener('change', () => {
  if (variantInput.validity.patternMismatch || variantInput.disabled) return
  try {
    localStorage.setItem('motion-studio:h3-variant:' + referenceCount.value, variantInput.value)
  } catch { /* Optional. */ }
})
variantInput.addEventListener('input', () => variantInput.setCustomValidity(''))
updateReferenceCount()
window.ImageClipboard.listen((files, event) => {
  if (busy || tracking) return false
  const images = files.filter(file => imageTypes.test(file.name))
  if (!images.length) { message('请选择 PNG、JPG 或 WebP 图片。', true); return }
  const inputs = referenceInputs.slice(0, Number(referenceCount.value))
  const focused = inputs.find(input => input === event.target || el(input.id + '-drop').contains(event.target))
  const available = inputs.filter(input => !input.files.length)
  const targets = focused ? [focused, ...available.filter(input => input !== focused)] : available.length ? available : [inputs[0]]
  images.slice(0, targets.length).forEach((file, index) => window.ImageClipboard.assign(targets[index], [file]))
  const count = Math.min(images.length, targets.length)
  message(`已粘贴 ${count} 张参考图${images.length > count ? '，其余图片超过当前参考图数量，请先增加参考图槽位。' : '。'}`)
})

el('prompt').addEventListener('input', event => {
  event.target.setCustomValidity('')
})

function getKey() {
  const apiKey = (localStorage.getItem(runningHubKey) || '').trim()
  if (/^[A-Za-z0-9._~+\/=-]{1,256}$/.test(apiKey)) return apiKey
  message('请在右上角 API 设置中保存有效的 RunningHub API Key。', true)
  if (el('settingsPanel').classList.contains('hidden')) el('settingsButton').click()
  return ''
}

setupPromptPolish(() => ({
  images: referenceInputs.slice(0, Number(referenceCount.value)).map(input => input.files[0]),
  video: video.files[0],
  aspect: value('aspect').split(' ')[0]
}))

el('seed').addEventListener('input', event => {
  const seed = event.target.value.trim()
  event.target.setCustomValidity(seed && (!/^\d+$/.test(seed) || BigInt(seed) > 18446744073709551615n)
    ? '请输入有效的无符号 64 位整数。' : '')
})


form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || tracking) return
  const selectedReferenceCount = Number(referenceCount.value)
  const variantId = value('variant-id')
  if (!form.reportValidity()) return
  if (selectedReferenceCount > 2 && [singleReferenceWorkflow, twoReferenceWorkflow].includes(variantId)) {
    variantInput.setCustomValidity('请填写多图副本的工作流 ID。')
    variantInput.reportValidity()
    return
  }
  if (!value('prompt')) {
    el('prompt').setCustomValidity('请输入替换提示词。')
    el('prompt').reportValidity()
    return
  }
  const preview = el('video-preview')
  if (preview.readyState > 0 && Number.isFinite(preview.duration)
      && el('clip-start').valueAsNumber >= preview.duration) {
    message('起点须早于原视频结束时间。', true)
    el('clip-start').focus()
    return
  }
  const apiKey = getKey()
  if (!apiKey) return
  const references = referenceInputs.slice(0, selectedReferenceCount).map(input => input.files[0])
  const videoFile = video.files[0]
  const body = {
    addMetadata: el('metadata').checked,
    instanceType: value('instance'),
    usePersonalQueue: String(el('queue').checked),
    nodeInfoList: collectParameters()
  }
  const workflowId = references.length === 1 ? singleReferenceWorkflow : references.length === 2 ? twoReferenceWorkflow : variantId
  busy = true
  refreshButtons()
  clearOutput()
  taskId = ''
  el('task-data').hidden = true
  let stage = '参考图上传'
  try {
    message('')
    for (const [index, file] of references.entries()) {
      stage = '参考图 ' + (index + 1) + ' 上传'
      setStatus('uploading', '上传中', '正在上传参考图 ' + (index + 1) + ' / ' + references.length, '素材将上传到 RunningHub。')
      const imagePath = await upload(file, apiKey)
      body.nodeInfoList.push({ nodeId: referenceLoadNodes[index], fieldName: 'image', fieldValue: imagePath })
    }
    stage = '原视频上传'
    setStatus('uploading', '上传中', '正在上传原视频', '素材将上传到 RunningHub。')
    const videoPath = await upload(videoFile, apiKey)
    body.nodeInfoList.push({ nodeId: '286', fieldName: 'video', fieldValue: videoPath })
    stage = '任务提交'
    setStatus('submitting', '提交中', '正在提交任务', '等待 RunningHub 返回任务 ID。')
    const data = await call('/run/workflow/' + workflowId, body, apiKey)
    if (!data.taskId && !['FAILED', 'ERROR'].includes(data.status)) {
      throw new Error('提交响应缺少任务 ID，请到 RunningHub 核对任务记录。')
    }
    showTask(data, apiKey)
  } catch (error) {
    const submitting = stage === '任务提交'
    setStatus('failed', '请求异常', stage + '失败',
      submitting ? '请先在 RunningHub 核对任务记录，再决定是否重新提交。' : '请查看下方的错误信息。')
    message(error.message, true)
    diagnostics(error.details, apiKey)
  } finally {
    busy = false
    refreshButtons()
  }
})

el('lookup-form').addEventListener('submit', event => {
  event.preventDefault()
  if (busy) return
  const apiKey = getKey()
  if (!apiKey) return
  pauseTracking()
  clearOutput()
  const id = lookup.value.trim()
  observeTask(id)
  setStatus('running', '查询中', '正在查询任务', '请稍候。')
  message('')
  void query(id, apiKey)
})

el('copy').addEventListener('click', async event => {
  const button = event.currentTarget
  try {
    await navigator.clipboard.writeText(taskId)
    button.textContent = '已复制'
    setTimeout(() => { button.textContent = '复制' }, 1500)
  } catch { message('可选中任务 ID 后手动复制。') }
})

try {
  const saved = localStorage.getItem(savedTaskKey)
  if (/^[0-9]{1,32}$/.test(saved || '')) lookup.value = saved
} catch { /* Storage is optional. */ }
