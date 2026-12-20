// H3 视频工作台（RunningHub）独立后端。
// Node.js 零依赖（只用内置模块），同源提供静态前端 + /h3-runninghub/api。
//
// 启动： node server/index.js
// 环境： PORT（默认 4173）、HOST（默认 127.0.0.1）、H3_DATA_DIR（默认./data）
// RH_MOCK=1 时 create/status/outputs 走模拟（不触网）
// 访问： http://127.0.0.1:4173/h3-runninghub/
//
// 安全：API Key 只随请求转发给 RunningHub，永不写入磁盘、数据库或日志；
// 任务记录、日志与导出内容里不含 Key。默认只监听本机；对外开放请走
// Nginx 反向代理并自行加鉴权（见 README 与 nginx.conf.example）。

import http from "node:http";
import { createReadStream, promises as fs} from "node:fs";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath} from "node:url";
import {
ASSETS_DIR,
DATA_DIR,
OUTPUTS_DIR,
DEFAULT_CONFIG,
ensureDirs,
getConfig,
setConfig,
listAssets,
listTasks,
updateAssets,
updateTasks,
} from "./store.js";
import { loadInstructions, storeInstructions, validateInstructions } from "./instructions.js";
import {
extractOutputs,
mapStatus,
mockCancel,
mockCreate,
mockOutputs,
mockStatus,
rhPost,
rhUpload,
} from "./rh.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const BASE = "/h3-runninghub";
const API = `${BASE}/api`;
const PORT = Number(process.env.H3_RUNNINGHUB_PORT || 4173);
const HOST = "127.0.0.1";
const publicOrigin = process.env.H3_RUNNINGHUB_PUBLIC_ORIGIN
  ? new URL(process.env.H3_RUNNINGHUB_PUBLIC_ORIGIN)
  : null;
if (publicOrigin && (publicOrigin.protocol !== "https:" || publicOrigin.href !== publicOrigin.origin + "/")) {
  throw new Error("H3_RUNNINGHUB_PUBLIC_ORIGIN 必须是完整的 HTTPS 站点源");
}
const MOCK = process.env.RH_MOCK === "1";
const cancellingTasks = new Set();
const submittingAssets = new Map();
const outputOperations = new Map();

function withTaskOutputs(recordId, operation) {
  const previous = outputOperations.get(recordId) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  outputOperations.set(recordId, next);
  return next.finally(() => {
    if (outputOperations.get(recordId) === next) outputOperations.delete(recordId);
  });
}

const MIME = {
".html": "text/html; charset=utf-8",
".js": "text/javascript; charset=utf-8",
".css": "text/css; charset=utf-8",
".json": "application/json; charset=utf-8",
".png": "image/png",
".jpg": "image/jpeg",
".jpeg": "image/jpeg",
".webp": "image/webp",
".gif": "image/gif",
".svg": "image/svg+xml",
".mp4": "video/mp4",
".webm": "video/webm",
".mov": "video/quicktime",
".mp3": "audio/mpeg",
".wav": "audio/wav",
".ogg": "audio/ogg",
".m4a": "audio/mp4",
".ico": "image/x-icon",
};

const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const instructionLibraryMiB = Number(process.env.H3_INSTRUCTION_LIBRARY_LIMIT_MIB ?? 64);
if (!Number.isSafeInteger(instructionLibraryMiB) || instructionLibraryMiB < 1 ||
    instructionLibraryMiB > MAX_UPLOAD_BYTES / (1024 * 1024)) {
  throw new Error("H3_INSTRUCTION_LIBRARY_LIMIT_MIB 必须是 1 至 200 的整数");
}
const instructionLibraryMaxBytes = instructionLibraryMiB * 1024 * 1024;

function sendJson(res, status, obj) {
const body = JSON.stringify(obj);
res.writeHead(status, {
"Content-Type": "application/json; charset=utf-8",
"Content-Length": Buffer.byteLength(body),
});
res.end(body);
}

function sendText(res, status, text, type = "text/plain; charset=utf-8") {
res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(text)});
res.end(text);
}

async function readBody(req, limit, { drainOversized = false } = {}) {
const chunks = [];
let size = 0;
let oversized = drainOversized && Number(req.headers["content-length"]) > limit;
for await (const chunk of req) {
size += chunk.length;
if (!oversized && size > limit) {
if (!drainOversized) throw new Error("请求体过大");
// Release the buffered data and finish receiving before returning HTTP 413.
chunks.length = 0;
oversized = true;
}
if (oversized) continue;
chunks.push(chunk);
}
if (oversized) throw new Error("请求体过大");
return Buffer.concat(chunks);
}

async function readJsonBody(req) {
const buf = await readBody(req, MAX_JSON_BYTES);
if (!buf.length) return {};
return JSON.parse(buf.toString("utf-8"));
}

// 最小 multipart 解析：只取 file 字段与普通文本字段。
function parseMultipart(buf, boundary) {
const sep = Buffer.from(`--${boundary}`);
const fields = {};
let file = null;
let start = buf.indexOf(sep);
while (start!== -1) {
let end = buf.indexOf(sep, start + sep.length);
if (end === -1) end = buf.length;
let part = buf.subarray(start + sep.length, end);
if (part.subarray(0, 2).toString() === "--") break;
if (part.subarray(0, 2).toString() === "\r\n") part = part.subarray(2);
if (part.subarray(-2).toString() === "\r\n") part = part.subarray(0, part.length - 2);
const headerEnd = part.indexOf("\r\n\r\n");
if (headerEnd === -1) {
start = end;
continue;
}
const headers = part.subarray(0, headerEnd).toString("utf-8");
const body = part.subarray(headerEnd + 4);
const nameMatch = headers.match(/name="([^"]+)"/);
const fileMatch = headers.match(/filename="([^"]*)"/);
const typeMatch = headers.match(/Content-Type:\s*([^\r\n]+)/i);
if (nameMatch && fileMatch && fileMatch[1]) {
file = {
fieldName: nameMatch[1],
fileName: path.basename(fileMatch[1]),
mimeType: (typeMatch?.[1] || "application/octet-stream").trim(),
data: body,
};
} else if (nameMatch) {
fields[nameMatch[1]] = body.toString("utf-8");
}
start = end;
}
return { fields, file};
}

function assetKind(mime) {
if (mime.startsWith("image/")) return "image";
if (mime.startsWith("video/")) return "video";
if (mime.startsWith("audio/")) return "audio";
return null;
}

function safeFileName(name) {
const safe = name.replace(/[^\w.\-()\[\]]/g, "_").slice(0, 120);
return !safe || safe === "." || safe === ".." ? "file" : safe;
}

function outputFileName(fileUrl, fileType, index) {
try {
const base = path.basename(new URL(fileUrl).pathname);
if (base && base.includes(".")) return safeFileName(decodeURIComponent(base));
} catch {
// 忽略
}
const ext = fileType.startsWith("image")? ".png": ".mp4";
return `output-${index + 1}${ext}`;
}

async function downloadOutputs(recordId, outputs, deletedFiles = []) {
const dir = path.join(OUTPUTS_DIR, String(recordId));
await fs.mkdir(dir, { recursive: true});
const saved = [];
for (let i = 0; i < outputs.length; i++) {
const o = outputs[i];
const name = outputFileName(o.fileUrl, o.fileType, i);
if (deletedFiles.includes(name)) continue;
const dest = path.join(dir, name);
try {
const res = await fetch(o.fileUrl);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
await fs.writeFile(dest, buf);
saved.push({...o, localFile: name, tempOnly: false});
} catch {
saved.push({...o, localFile: null, tempOnly: true});
}
}
return saved;
}

async function saveOutputResults(recordId, taskId, outputs, useMock, message) {
  return withTaskOutputs(recordId, async () => {
    const task = (await listTasks()).find(row => row.id === recordId && row.rhTaskId === taskId);
    if (!task || task.status === "cancelled") return [];
    const saved = useMock ? outputs : await downloadOutputs(recordId, outputs, task.deletedOutputFiles || []);
    const updated = await updateTasks(tasks => {
      const row = tasks.find(t => t.id === recordId && t.rhTaskId === taskId);
      if (!row || row.status === "cancelled") return;
      row.status = "success";
      row.outputs = saved;
      if (message) row.lastMessage = message;
      row.updatedAt = new Date().toISOString();
      return row;
    });
    return updated ? saved : [];
  });
}

function publicTask(t) {
return {...t};
}

async function serveFile(req, res, filePath, type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream", attachment = "") {
  const info = await fs.stat(filePath).catch(() => null);
  if (!info?.isFile()) return false;
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" };
  if (attachment) headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(attachment)}`;
  let start = 0;
  let end = info.size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    if (start > end) {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${info.size}` });
      res.end();
      return true;
    }
    headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
  }
  res.writeHead(headers["Content-Range"] ? 206 : 200, { ...headers, "Content-Length": Math.max(0, end - start + 1) });
  if (req.method === "HEAD" || info.size === 0) res.end();
  else await pipeline(createReadStream(filePath, { start, end }), res).catch(() => {});
  return true;
}

const server = http.createServer(async (req, res) => {
res.setHeader("X-Content-Type-Options", "nosniff");
res.setHeader("Referrer-Policy", "no-referrer");
res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; img-src 'self' https: blob: data:; media-src 'self' https: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'");
try {
const port = server.address().port;
const localHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
const origin = publicOrigin?.host === req.headers.host ? publicOrigin.origin
  : localHosts.includes(req.headers.host) ? `http://${req.headers.host}` : "";
const url = origin && URL.parse(req.url || "/", origin);
const fetchSite = req.headers["sec-fetch-site"];
if (!url || url.origin !== origin || (url.pathname.startsWith(`${API}/`)
  && ((req.headers.origin && req.headers.origin !== origin) || ["same-site", "cross-site"].includes(fetchSite)))) {
  sendJson(res, 403, { error: "请通过当前工作台访问" });
  return;
}
const pathname = url.pathname;

// 根路径跳转到挂载子路径
if (pathname === "/") {
res.writeHead(302, { Location: `${BASE}/`});
res.end();
return;
}

// ---- API ----
if (pathname === `${API}/instruction-library`) {
  res.setHeader("Cache-Control", "no-store");
  if (publicOrigin) {
    const relativeData = path.relative(path.join(ROOT, ".."), path.resolve(DATA_DIR));
    if (!relativeData || (relativeData !== ".." && !relativeData.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeData))) {
      sendJson(res, 503, { error: "请将服务器指令库的数据目录配置在站点目录之外" });
      return;
    }
  }
  if (req.method === "GET") {
    sendJson(res, 200, await loadInstructions());
    return;
  }
  if (req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    sendJson(res, 405, { error: "不支持此请求方法" });
    return;
  }
  if (req.headers.origin !== origin || req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    sendJson(res, 403, { error: "请在当前站点提交 JSON 请求" });
    return;
  }
  let data;
  try {
    const body = await readBody(req, instructionLibraryMaxBytes, { drainOversized: true });
    data = JSON.parse(body.toString("utf8"));
  } catch (error) {
    if (error.message === "请求体过大") {
      sendJson(res, 413, { error: `指令库总大小超过服务器上限（${instructionLibraryMiB} MiB）` });
    }
    else sendJson(res, 400, { error: "指令库请求格式有误" });
    return;
  }
  const library = validateInstructions(data?.library);
  if (!library || typeof data?.revision !== "string") {
    sendJson(res, 400, { error: "指令库格式有误" });
    return;
  }
  const saved = await storeInstructions(data.revision, library);
  if (!saved) {
    sendJson(res, 409, { error: "指令库已在其他设备更新" });
    return;
  }
  sendJson(res, 200, saved);
  return;
}

if (pathname === `${API}/health` && req.method === "GET") {
sendJson(res, 200, { ok: true, service: "h3-runninghub", mock: MOCK});
return;
}

if (pathname === `${API}/config` && req.method === "GET") {
sendJson(res, 200, await getConfig());
return;
}
if (pathname === `${API}/config` && req.method === "POST") {
const body = await readJsonBody(req);
sendJson(res, 200, await setConfig(body));
return;
}

if (pathname === `${API}/assets` && req.method === "GET") {
sendJson(res, 200, { assets: await listAssets()});
return;
}

if (pathname === `${API}/resources` && req.method === "GET") {
  const [assets, tasks] = await Promise.all([listAssets(), listTasks()]);
  const inUse = new Set([...submittingAssets.keys(), ...tasks.filter(task => ["created", "running", "unknown"].includes(task.status)).flatMap(task => task.assetIds || [])]);
  const uploads = await Promise.all(assets.map(async asset => {
    const info = await fs.stat(path.join(ASSETS_DIR, asset.storedName)).catch(() => null);
    return {
      id: asset.id, type: "upload", kind: asset.kind, category: asset.category, name: asset.name,
      filename: asset.originalName, bytes: info?.isFile() ? info.size : null, createdAt: asset.createdAt,
      inUse: inUse.has(asset.id), fileUrl: `${API}/assets/${asset.id}/file`, deleteUrl: `${API}/assets/${asset.id}`,
    };
  }));
  const taskById = new Map(tasks.map(task => [String(task.id), task]));
  const folders = await fs.readdir(OUTPUTS_DIR, { withFileTypes: true });
  const generated = (await Promise.all(folders.filter(folder => folder.isDirectory() && /^\d+$/.test(folder.name)).map(async folder => {
    const task = taskById.get(folder.name);
    const files = await fs.readdir(path.join(OUTPUTS_DIR, folder.name), { withFileTypes: true });
    return Promise.all(files.filter(file => file.isFile() && !file.name.endsWith(".part")).map(async file => {
      const info = await fs.stat(path.join(OUTPUTS_DIR, folder.name, file.name)).catch(() => null);
      if (!info?.isFile()) return null;
      const mime = MIME[path.extname(file.name).toLowerCase()] || "";
      const kind = assetKind(mime) || "file";
      const fileUrl = `${API}/outputs/${folder.name}/${encodeURIComponent(file.name)}`;
      return {
        id: `${folder.name}/${file.name}`, type: "generated", kind, category: kind, name: task?.shotName || file.name,
        filename: file.name, project: task?.projectName || "", bytes: info.size, createdAt: task?.createdAt || info.mtime,
        inUse: outputOperations.has(Number(folder.name)) || ["created", "running", "unknown"].includes(task?.status), fileUrl, deleteUrl: fileUrl,
      };
    }));
  }))).flat().filter(Boolean);
  return sendJson(res, 200, { resources: [...uploads, ...generated] });
}

if (pathname === `${API}/assets` && req.method === "POST") {
const ctype = req.headers["content-type"] || "";
const m = ctype.match(/boundary=(?:"([^"]+)"|([^;]+))/);
if (!m) {
sendJson(res, 400, { error: "需要 multipart/form-data 上传"});
return;
}
const buf = await readBody(req, MAX_UPLOAD_BYTES);
const { fields, file} = parseMultipart(buf, (m[1] || m[2]).trim());
if (!file) {
sendJson(res, 400, { error: "未收到文件"});
return;
}
const kind = assetKind(file.mimeType);
if (!kind) {
sendJson(res, 400, { error: `不支持的文件类型：${file.mimeType}`});
return;
}
const category =
kind === "image"
? fields.category === "background"
? "background"
: "character"
: kind;
const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const ext = path.extname(file.fileName) || (kind === "image"? ".png": kind === "video"? ".mp4": ".mp3");
const storedName = `${id}${ext.toLowerCase()}`;
await fs.writeFile(path.join(ASSETS_DIR, storedName), file.data);
const asset = {
id,
name: (fields.name || file.fileName).trim() || file.fileName,
originalName: file.fileName,
category,
kind,
mimeType: file.mimeType,
size: file.data.length,
storedName,
rhFileName: null,
rhUploadedAt: null,
createdAt: new Date().toISOString(),
};
await updateAssets(assets => assets.push(asset));
sendJson(res, 200, { asset});
return;
}

const assetFileMatch = pathname.match(/^\/h3-runninghub\/api\/assets\/([^/]+)\/file$/);
if (assetFileMatch && ["GET", "HEAD"].includes(req.method)) {
const assets = await listAssets();
const asset = assets.find((a) => a.id === assetFileMatch[1]);
if (!asset) {
sendJson(res, 404, { error: "素材不存在"});
return;
}
const safeType = MIME[path.extname(asset.storedName).toLowerCase()];
const ok = await serveFile(req, res, path.join(ASSETS_DIR, asset.storedName),
  /^(image|audio|video)\//.test(safeType ?? "") && safeType !== "image/svg+xml" ? safeType : "application/octet-stream",
  url.searchParams.has("download") ? asset.originalName : "");
if (!ok) sendJson(res, 404, { error: "素材文件缺失"});
return;
}

const assetIdMatch = pathname.match(/^\/h3-runninghub\/api\/assets\/([^/]+)$/);
if (assetIdMatch && (req.method === "PATCH" || req.method === "DELETE")) {
const id = assetIdMatch[1];
const body = req.method === "PATCH" ? await readJsonBody(req) : null;
await updateAssets(async assets => {
const idx = assets.findIndex((a) => a.id === id);
if (idx === -1) {
sendJson(res, 404, { error: "素材不存在"});
return;
}
if (req.method === "PATCH") {
const asset = assets[idx];
if (typeof body.name === "string" && body.name.trim()) asset.name = body.name.trim().slice(0, 80);
if (asset.kind === "image" && (body.category === "character" || body.category === "background")) {
asset.category = body.category;
}
return { asset };
}
// DELETE：保护进行中任务引用的素材
const tasks = await listTasks();
const inUse = tasks.filter(
(t) => (t.assetIds || []).includes(id) && ["created", "running", "unknown"].includes(t.status),
);
if (inUse.length > 0 || submittingAssets.has(id)) {
sendJson(res, 409, {
error: "该素材正被进行中的任务引用，无法永久删除",
taskIds: inUse.map((t) => t.id),
});
return;
}
const referencedBy = tasks.filter((t) => (t.assetIds || []).includes(id)).map((t) => t.id);
const removed = assets[idx];
try {
await fs.unlink(path.join(ASSETS_DIR, removed.storedName));
} catch (error) {
if (error.code !== "ENOENT") {
  return sendJson(res, 503, { error: "素材文件暂时无法删除，请稍后重试" });
}
}
assets.splice(idx, 1);
return { ok: true, referencedBy };
}).then(result => {
  if (result) sendJson(res, 200, result);
});
return;
}

if (pathname === `${API}/rh/upload` && req.method === "POST") {
const body = await readJsonBody(req);
const apiKey = String(body.apiKey || "").trim();
if (apiKey.length < 8 && !MOCK && body.mock !== true) {
sendJson(res, 400, { code: -1, msg: "请先填写 RunningHub API Key", fileName: null});
return;
}
const assets = await listAssets();
const asset = assets.find((a) => a.id === body.assetId);
if (!asset) {
sendJson(res, 404, { code: -1, msg: "素材不存在", fileName: null});
return;
}
if (body.mock || MOCK) {
sendJson(res, 200, {
code: 0,
msg: "模拟模式：未上传，返回本地文件名占位",
mock: true,
fileName: asset.originalName,
raw: "",
});
return;
}
const bytes = await fs.readFile(path.join(ASSETS_DIR, asset.storedName));
const env = await rhUpload(apiKey, asset.originalName, asset.mimeType, bytes);
if (env.code === 0 && env.fileName) {
await updateAssets(current => {
  const row = current.find(item => item.id === asset.id);
  if (!row) return;
  row.rhFileName = env.fileName;
  row.rhUploadedAt = new Date().toISOString();
  return row;
});
}
sendJson(res, 200, { code: env.code, msg: env.msg, fileName: env.fileName, raw: (env.raw || "").slice(0, 4000)});
return;
}

if (pathname === `${API}/rh/create` && req.method === "POST") {
const body = await readJsonBody(req);
const apiKey = String(body.apiKey || "").trim();
const useMock = body.mock === true || MOCK;
if (!useMock && apiKey.length < 8) {
sendJson(res, 400, { code: -1, msg: "请先填写 RunningHub API Key", taskId: null, recordId: null});
return;
}
const nodeInfoList = Array.isArray(body.nodeInfoList)? body.nodeInfoList: [];
if (!body.workflowId || nodeInfoList.length === 0 ||!String(body.prompt || "").trim()) {
sendJson(res, 400, { code: -1, msg: "workflowId、提示词与 nodeInfoList 不能为空", taskId: null, recordId: null});
return;
}
const assetIds = [...new Set(Array.isArray(body.assetIds) ? body.assetIds : [])];
for (const id of assetIds) submittingAssets.set(id, (submittingAssets.get(id) || 0) + 1);
try {
let available = false;
await updateAssets(assets => {
  available = assetIds.every(id => assets.some(asset => asset.id === id));
});
if (!available) {
  return sendJson(res, 400, { code: -1, msg: "一个参考素材已被删除，请重新选择", taskId: null, recordId: null });
}
const env = useMock
? mockCreate(String(body.workflowId))
: await rhPost("/task/openapi/create", {
apiKey,
workflowId: String(body.workflowId),
nodeInfoList,
});
let taskId = null;
if (env.data && typeof env.data === "object") {
const d = env.data;
if (typeof d.taskId === "string" && d.taskId) taskId = d.taskId;
else if (typeof d.taskId === "number") taskId = String(d.taskId);
}
const ok = env.code === 0 && taskId!= null;
const id = await updateTasks((tasks) => {
const id = tasks.reduce((max, task) => Math.max(max, task.id || 0), 0) + 1;
const now = new Date().toISOString();
const row = {
id,
workflowId: String(body.workflowId),
workflowName: String(body.workflowName || ""),
rhTaskId: taskId,
prompt: String(body.prompt),
promptParts: Array.isArray(body.promptParts)? body.promptParts: null,
durationSec: Number(body.durationSec) || 0,
aspect: String(body.aspect || ""),
megapixels: String(body.megapixels || ""),
status: ok? "created": "failed",
outputs: [],
nodeInfoList,
assetIds,
projectName: String(body.projectName || "").trim().slice(0, 80),
shotName: String(body.shotName || "").trim().slice(0, 80),
lastMessage: `code ${env.code}: ${env.msg}`,
log: [
{ t: now, text: `POST /task/openapi/create → workflowId ${body.workflowId}（${body.workflowName || ""}）${useMock? "": ""}`},
{ t: now, text: `RunningHub 回应 code ${env.code}: ${env.msg || "—"}`},
...(taskId? [{ t: now, text: `任务已创建，taskId ${taskId}`}]: []),
],
createdAt: now,
updatedAt: now,
};
tasks.push(row);
return id;
});
sendJson(res, 200, { recordId: id, code: env.code, msg: env.msg, taskId, raw: (env.raw || "").slice(0, 4000)});
} finally {
  for (const id of assetIds) {
    const count = submittingAssets.get(id) - 1;
    if (count) submittingAssets.set(id, count);
    else submittingAssets.delete(id);
  }
}
return;
}

async function queryStatus(apiKey, taskId, recordId, useMock) {
const cancelled = { code: 0, msg: "任务已取消", rhStatus: "CANCEL", status: "cancelled", raw: "" };
const findRecord = (tasks) => tasks.find((row) => row.id === recordId && row.rhTaskId === taskId);
if (recordId != null && findRecord(await listTasks())?.status === "cancelled") return cancelled;
const env = useMock? mockStatus(taskId): await rhPost("/task/openapi/status", { apiKey, taskId});
const rhStatus = typeof env.data === "string"? env.data: "";
const status = env.code === 0? mapStatus(rhStatus): "unknown";
if (recordId!= null) {
const saved = await updateTasks((tasks) => {
const row = findRecord(tasks);
if (!row || row.status === "cancelled") return;
if (status !== "unknown") row.status = status;
row.lastMessage = `code ${env.code}: ${env.msg}${rhStatus? ` · ${rhStatus}`: ""}`;
row.updatedAt = new Date().toISOString();
row.log = [...(row.log || []), { t: row.updatedAt, text: `状态查询 code ${env.code}: ${env.msg || "—"}${rhStatus? ` · ${rhStatus}`: ""}`}].slice(-50);
return row;
});
if (!saved && findRecord(await listTasks())?.status === "cancelled") return cancelled;
}
return { code: env.code, msg: env.msg, rhStatus, status, raw: (env.raw || "").slice(0, 4000)};
}

if (pathname === `${API}/rh/status` && req.method === "POST") {
const body = await readJsonBody(req);
const useMock = body.mock === true || MOCK || String(body.taskId || "").startsWith("mock-");
const apiKey = String(body.apiKey || "").trim();
if (!useMock && apiKey.length < 8) {
sendJson(res, 400, { code: -1, msg: "请先填写 RunningHub API Key", rhStatus: "", status: "unknown"});
return;
}
sendJson(res, 200, await queryStatus(apiKey, String(body.taskId), body.recordId?? null, useMock));
return;
}

if (pathname === `${API}/rh/outputs` && req.method === "POST") {
const body = await readJsonBody(req);
const useMock = body.mock === true || MOCK || String(body.taskId || "").startsWith("mock-");
const apiKey = String(body.apiKey || "").trim();
if (!useMock && apiKey.length < 8) {
sendJson(res, 400, { code: -1, msg: "请先填写 RunningHub API Key", outputs: []});
return;
}
const env = useMock? mockOutputs(String(body.taskId)): await rhPost("/task/openapi/outputs", { apiKey, taskId: String(body.taskId)});
let outputs = env.code === 0? extractOutputs(env.data): [];
if (body.recordId!= null && outputs.length > 0 &&!useMock) {
outputs = await saveOutputResults(Number(body.recordId), String(body.taskId), outputs, useMock, `code ${env.code}: ${env.msg}`);
}
sendJson(res, 200, { code: env.code, msg: env.msg, outputs, raw: (env.raw || "").slice(0, 4000)});
return;
}

if (pathname === `${API}/tasks` && req.method === "GET") {
const tasks = await listTasks();
sendJson(res, 200, { tasks: [...tasks].reverse()});
return;
}

const taskMatch = pathname.match(/^\/h3-runninghub\/api\/tasks\/(\d+)$/);
if (taskMatch && req.method === "GET") {
const tasks = await listTasks();
const row = tasks.find((t) => t.id === Number(taskMatch[1]));
if (!row) {
sendJson(res, 404, { error: "任务不存在"});
return;
}
sendJson(res, 200, { task: publicTask(row)});
return;
}

const cancelMatch = pathname.match(/^\/h3-runninghub\/api\/tasks\/(\d+)\/cancel$/);
if (cancelMatch && req.method === "POST") {
  const recordId = Number(cancelMatch[1]);
  const body = await readJsonBody(req);
  if (cancellingTasks.has(recordId)) {
    return sendJson(res, 409, { error: "取消请求正在处理" });
  }
  cancellingTasks.add(recordId);
  try {
    const row = (await listTasks()).find((task) => task.id === recordId);
    if (!row?.rhTaskId) return sendJson(res, 404, { error: "任务不存在或尚无 RunningHub 任务编号" });
    if (row.status === "cancelled") return sendJson(res, 200, { task: publicTask(row) });
    if (["success", "failed"].includes(row.status)) return sendJson(res, 409, { error: "任务已结束，无法取消" });

    const apiKey = String(body.apiKey || "").trim();
    const isMock = row.rhTaskId.startsWith("mock-");
    if (!isMock && MOCK) return sendJson(res, 409, { error: "模拟模式无法取消真实任务" });
    if (!isMock && apiKey.length < 8) return sendJson(res, 400, { error: "请填写提交任务时使用的 RunningHub API Key" });
    const result = isMock ? mockCancel(row.rhTaskId) : await rhPost("/task/openapi/cancel", {
      apiKey, taskId: row.rhTaskId,
    }, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(20_000),
      requireSuccess: true,
    });
    if (result.code !== 0) {
      const error = result.code === -2
        ? "未收到 RunningHub 的取消回执，请刷新任务状态后重试"
        : `RunningHub 未确认取消（代码 ${result.code}），请刷新任务状态`;
      return sendJson(res, 409, { error });
    }
    const task = await updateTasks((tasks) => {
      const current = tasks.find((item) => item.id === recordId);
      current.status = "cancelled";
      current.updatedAt = new Date().toISOString();
      current.lastMessage = isMock ? "模拟任务已取消" : "RunningHub 已确认取消";
      current.log = [...(current.log || []), { t: current.updatedAt, text: current.lastMessage }].slice(-50);
      return current;
    });
    return sendJson(res, 200, { task: publicTask(task) });
  } finally {
    cancellingTasks.delete(recordId);
  }
}

const refreshMatch = pathname.match(/^\/h3-runninghub\/api\/tasks\/(\d+)\/refresh$/);
if (refreshMatch && req.method === "POST") {
const body = await readJsonBody(req);
const recordId = Number(refreshMatch[1]);
const tasks = await listTasks();
const row = tasks.find((t) => t.id === recordId);
if (!row ||!row.rhTaskId) {
sendJson(res, 404, { error: "任务不存在或没有 RunningHub taskId"});
return;
}
const useMock = body.mock === true || MOCK || row.rhTaskId.startsWith("mock-");
const apiKey = String(body.apiKey || "").trim();
if (!useMock && apiKey.length < 8) {
sendJson(res, 400, { error: "请先填写 RunningHub API Key"});
return;
}
const st = await queryStatus(apiKey, row.rhTaskId, recordId, useMock);
let outputs = row.outputs || [];
if (st.status === "success") {
const env = useMock? mockOutputs(row.rhTaskId): await rhPost("/task/openapi/outputs", { apiKey, taskId: row.rhTaskId});
if (env.code === 0) {
outputs = extractOutputs(env.data);
outputs = await saveOutputResults(recordId, row.rhTaskId, outputs, useMock);
}
}
sendJson(res, 200, { status: st, outputs});
return;
}

const outputMatch = pathname.match(/^\/h3-runninghub\/api\/outputs\/(\d+)\/([^/]+)$/);
if (outputMatch && ["GET", "HEAD", "DELETE"].includes(req.method)) {
let file;
try { file = decodeURIComponent(outputMatch[2]); } catch { return sendJson(res, 400, { error: "文件名无效" }); }
if (!file || file === "." || file === ".." || /[\/\\\x00]/.test(file) || path.basename(file) !== file) {
  return sendJson(res, 400, { error: "文件名无效" });
}
const recordId = Number(outputMatch[1]);
const filePath = path.join(OUTPUTS_DIR, outputMatch[1], file);
if (req.method === "DELETE") {
  return await withTaskOutputs(recordId, async () => {
    const task = (await listTasks()).find(t => t.id === recordId);
    if (task && ["created", "running", "unknown"].includes(task.status)) {
      return sendJson(res, 409, { error: "生成仍在进行，请等任务结束后再删除成片" });
    }
    try { await fs.unlink(filePath); } catch (error) {
      if (error.code !== "ENOENT") return sendJson(res, 503, { error: "成片文件暂时无法删除，请稍后重试" });
    }
    await updateTasks(tasks => {
      const row = tasks.find(t => t.id === recordId);
      if (!row) return;
      row.deletedOutputFiles = [...new Set([...(row.deletedOutputFiles || []), file])];
      row.outputs = (row.outputs || []).filter((output, index) => (output.localFile || outputFileName(output.fileUrl, output.fileType, index)) !== file);
      return row;
    });
    return sendJson(res, 200, { deleted: true });
  });
}
const type = MIME[path.extname(file).toLowerCase()];
const ok = await serveFile(req, res, filePath,
  /^(image|audio|video)\//.test(type ?? "") && type !== "image/svg+xml" ? type : "application/octet-stream",
  url.searchParams.has("download") ? file : "");
if (!ok) sendJson(res, 404, { error: "成片文件不存在（可能只保存了临时链接）"});
return;
}

// ---- 静态前端（子路径 /h3-runninghub/） ----
if (req.method === "GET" || req.method === "HEAD") {
  if (pathname === BASE) {
    res.writeHead(308, { Location: `${BASE}/${url.search}` });
    return res.end();
  }
  if (pathname === "/site-header.js") {
    if (await serveFile(req, res, path.join(ROOT, "..", "site-header.js"))) return;
  }
  if (pathname === "/image-clipboard.js") {
    if (await serveFile(req, res, path.join(ROOT, "..", "image-clipboard.js"))) return;
  }
  if (pathname === `${BASE}/`) {
    if (!await serveFile(req, res, path.join(DIST, "index.html"))) sendText(res, 503, "前端尚未构建：请先运行 npm run build");
    return;
  }
  if (/^\/h3-runninghub\/assets\/[\w-]+\.(css|js)$/.test(pathname)) {
    if (await serveFile(req, res, path.join(DIST, "assets", path.basename(pathname)))) return;
  }
}

sendJson(res, 404, { error: "Not found"});
} catch (err) {
console.error(err);
if (!res.headersSent) sendJson(res, 500, { error: err instanceof Error? err.message: String(err)});
}
});

await ensureDirs();
server.listen(PORT, HOST, () => {
console.log(`H3 视频工作台（RunningHub）已启动：http://${HOST}:${server.address().port}${BASE}/`);
console.log(`数据目录：${DATA_DIR}${MOCK? "（模拟模式 RH_MOCK=1）": ""}`);
});
