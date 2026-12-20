// 轻量 JSON 存储：数据目录独立于总站与 ReelBox 版。
// 目录由环境变量 H3_DATA_DIR 指定，默认 ./data。
// 注意：这里只存任务、素材元数据与配置，永不存 API Key。

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DATA_DIR =
  process.env.H3_RUNNINGHUB_DATA_DIR || fileURLToPath(new URL("../data/", import.meta.url));
export const ASSETS_DIR = path.join(DATA_DIR, "assets");
export const OUTPUTS_DIR = path.join(DATA_DIR, "outputs");

export async function ensureDirs() {
  await fs.mkdir(ASSETS_DIR, { recursive: true });
  await fs.mkdir(OUTPUTS_DIR, { recursive: true });
}

async function readJson(file, fallback) {
  try {
    const raw = await fs.readFile(file, "utf-8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), "utf-8");
  await fs.rename(tmp, file);
}

const configFile = () => path.join(DATA_DIR, "config.json");
const assetsFile = () => path.join(DATA_DIR, "assets.json");
const tasksFile = () => path.join(DATA_DIR, "tasks.json");

export const DEFAULT_CONFIG = {
  yzWorkflowId: "2110354436651560962",
  mcWorkflowId: "2102239919971270657",
};

export async function getConfig() {
  const cfg = await readJson(configFile(), {});
  return { ...DEFAULT_CONFIG, ...cfg };
}

export async function setConfig(patch) {
  const cfg = await getConfig();
  const next = {
    yzWorkflowId: String(patch.yzWorkflowId || cfg.yzWorkflowId).trim() || cfg.yzWorkflowId,
    mcWorkflowId: String(patch.mcWorkflowId || cfg.mcWorkflowId).trim() || cfg.mcWorkflowId,
  };
  await writeJson(configFile(), next);
  return next;
}

export async function listAssets() {
  return readJson(assetsFile(), []);
}

let pendingAssetWrite = Promise.resolve();
export function updateAssets(update) {
  const operation = pendingAssetWrite.then(async () => {
    const assets = await listAssets();
    const result = await update(assets);
    if (result !== undefined) await writeJson(assetsFile(), assets);
    return result;
  });
  pendingAssetWrite = operation.catch(() => {});
  return operation;
}

export async function listTasks() {
  return readJson(tasksFile(), []);
}

let pendingTaskWrite = Promise.resolve();

export function updateTasks(update) {
  const operation = pendingTaskWrite.then(async () => {
    const tasks = await listTasks();
    const result = update(tasks);
    if (result !== undefined) await writeJson(tasksFile(), tasks);
    return result;
  });
  pendingTaskWrite = operation.catch(() => {});
  return operation;
}
