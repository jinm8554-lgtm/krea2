// 同源 API 客户端：所有请求走 /h3-runninghub/api，
// API Key 只放在请求体里发给后端转发，永不进 URL、日志与本地存储之外的持久化。

const BASE = "/h3-runninghub/api";

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { error?: string }).error ||
        (data as { msg?: string }).msg ||
        `请求失败（HTTP ${res.status}）`,
    );
  }
  return data as T;
}

export type Asset = {
  id: string;
  name: string;
  originalName: string;
  category: "character" | "background" | "video" | "audio";
  kind: "image" | "video" | "audio";
  mimeType: string;
  size: number;
  storedName: string;
  rhFileName: string | null;
  rhUploadedAt: string | null;
  createdAt: string;
};

export type TaskOutput = {
  fileUrl: string;
  fileType: string;
  localFile: string | null;
  tempOnly: boolean;
};

export type TaskStatus = "created" | "running" | "success" | "failed" | "cancelled" | "unknown";

export type Task = {
  id: number;
  workflowId: string;
  workflowName: string;
  rhTaskId: string | null;
  prompt: string;
  promptParts: string[] | null;
  durationSec: number;
  aspect: string;
  megapixels: string;
  status: TaskStatus;
  outputs: TaskOutput[];
  deletedOutputFiles?: string[];
  nodeInfoList: { nodeId: string; fieldName: string; fieldValue: string }[];
  assetIds: string[];
  projectName?: string;
  shotName?: string;
  lastMessage: string;
  log: { t: string; text: string }[];
  createdAt: string;
  updatedAt: string;
};

export const api = {
  health: () => call<{ ok: boolean; mock: boolean }>(`/health`),
  getConfig: () =>
    call<{ yzWorkflowId: string; mcWorkflowId: string }>(`/config`),
  setConfig: (cfg: { yzWorkflowId: string; mcWorkflowId: string }) =>
    call<{ yzWorkflowId: string; mcWorkflowId: string }>(`/config`, cfg),
  listAssets: () => call<{ assets: Asset[] }>(`/assets`),
  uploadAsset: async (file: File, category: string) => {
    const form = new FormData();
    form.append("file", file);
    form.append("category", category);
    const res = await fetch(`${BASE}/assets`, { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `上传失败（HTTP ${res.status}）`);
    return data as { asset: Asset };
  },
  patchAsset: (id: string, patch: { name?: string; category?: string }) =>
    fetch(`${BASE}/assets/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `保存失败（HTTP ${res.status}）`);
      return data as { asset: Asset };
    }),
  deleteAsset: (id: string) =>
    fetch(`${BASE}/assets/${id}`, { method: "DELETE" }).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `删除失败（HTTP ${res.status}）`);
      return data as { ok: boolean; referencedBy: number[] };
    }),
  rhUpload: (body: { apiKey: string; assetId: string; mock?: boolean }) =>
    call<{ code: number; msg: string; fileName: string | null; raw: string; mock?: boolean }>(
      `/rh/upload`,
      body,
    ),
  rhCreate: (body: {
    apiKey: string;
    workflowId: string;
    workflowName: string;
    prompt: string;
    promptParts: string[] | null;
    durationSec: number;
    aspect: string;
    megapixels: string;
    nodeInfoList: { nodeId: string; fieldName: string; fieldValue: string }[];
    assetIds: string[];
    projectName?: string;
    shotName?: string;
    mock?: boolean;
  }) =>
    call<{
      recordId: number;
      code: number;
      msg: string;
      taskId: string | null;
      raw: string;
    }>(`/rh/create`, body),
  rhStatus: (body: { apiKey: string; taskId: string; recordId?: number; mock?: boolean }) =>
    call<{
      code: number;
      msg: string;
      rhStatus: string;
      status: TaskStatus;
      raw: string;
    }>(`/rh/status`, body),
  rhOutputs: (body: { apiKey: string; taskId: string; recordId?: number; mock?: boolean }) =>
    call<{ code: number; msg: string; outputs: TaskOutput[]; raw: string }>(
      `/rh/outputs`,
      body,
    ),
  listTasks: () => call<{ tasks: Task[] }>(`/tasks`),
  getTask: (id: number) => call<{ task: Task }>(`/tasks/${id}`),
  cancelTask: (id: number, apiKey: string) => call<{ task: Task }>(`/tasks/${id}/cancel`, { apiKey }),
  refreshTask: (id: number, body: { apiKey: string; mock?: boolean }) =>
    call<{
      status: { status: string };
      outputs: TaskOutput[];
    }>(`/tasks/${id}/refresh`, body),
};

export function assetFileUrl(asset: Asset): string {
  return `${BASE}/assets/${asset.id}/file`;
}

export function outputUrl(taskId: number, localFile: string): string {
  return `${BASE}/outputs/${taskId}/${encodeURIComponent(localFile)}`;
}
