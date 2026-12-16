// RunningHub OpenAPI 客户端（服务端专用）。
// API Key 只随请求发给 RunningHub，永不写入磁盘或日志。
// 真实提交会产生费用：没有测试授权时不要调用 createTask；
// 验收请用 mock 模式（createTask 入参 mock=true），不触网。

const RH_BASE = "https://www.runninghub.ai";

export async function rhPost(path, body, options = {}) {
  let raw = "";
  try {
    const res = await fetch(`${RH_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...options.headers },
      body: JSON.stringify(body),
      signal: options.signal,
    });
    raw = await res.text();
    if (options.requireSuccess && !res.ok) {
      return { code: res.status, msg: `RunningHub 返回 HTTP ${res.status}`, data: null, raw: "" };
    }
  } catch (err) {
    return {
      code: -2,
      msg: `无法连接 RunningHub：${err instanceof Error ? err.message : String(err)}`,
      data: null,
      raw,
    };
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return {
        code: typeof parsed.code === "number" ? parsed.code : -1,
        msg: typeof parsed.msg === "string" ? parsed.msg : "",
        data: parsed.data ?? null,
        raw,
      };
    }
  } catch {
    // 非 JSON 响应
  }
  return { code: -1, msg: "RunningHub 返回了无法解析的响应", data: null, raw };
}

export async function rhUpload(apiKey, fileName, mimeType, bytes) {
  const form = new FormData();
  form.append("apiKey", apiKey);
  form.append("fileType", "input");
  form.append("file", new Blob([bytes], { type: mimeType }), fileName);
  let raw = "";
  try {
    const res = await fetch(`${RH_BASE}/task/openapi/upload`, {
      method: "POST",
      body: form,
    });
    raw = await res.text();
    const parsed = JSON.parse(raw);
    const code = typeof parsed?.code === "number" ? parsed.code : -1;
    const msg = typeof parsed?.msg === "string" ? parsed.msg : "";
    let fileNameOut = null;
    const d = parsed?.data;
    if (d && typeof d === "object" && typeof d.fileName === "string") fileNameOut = d.fileName;
    else if (typeof d === "string" && d) fileNameOut = d;
    return { code, msg, fileName: fileNameOut, raw };
  } catch (err) {
    return {
      code: -1,
      msg: `上传失败：${err instanceof Error ? err.message : String(err)}`,
      fileName: null,
      raw,
    };
  }
}

export function extractOutputs(data) {
  if (!Array.isArray(data)) return [];
  const out = [];
  for (const item of data) {
    if (item && typeof item === "object" && typeof item.fileUrl === "string" && item.fileUrl) {
      out.push({
        fileUrl: item.fileUrl,
        fileType: typeof item.fileType === "string" ? item.fileType : "",
      });
    }
  }
  return out;
}

export function mapStatus(rhStatus) {
  const s = String(rhStatus || "").toUpperCase();
  if (s === "SUCCESS") return "success";
  if (s === "FAILED" || s === "FAIL" || s === "ERROR") return "failed";
  if (s === "CANCEL" || s === "CANCELLED" || s === "CANCELED") return "cancelled";
  if (s === "RUNNING" || s === "QUEUED" || s === "PENDING" || s === "CREATE") return "running";
  return "unknown";
}

// ---- 模拟模式：不触网，只验证请求构造、任务落库与轮询流程 ----
// mockState 用 taskId 记忆调用次数：第一次查状态返回 RUNNING，第二次返回 SUCCESS。
const mockState = new Map();

export function mockCreate(workflowId) {
  const taskId = `mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  mockState.set(taskId, { polls: 0, workflowId });
  return {
    code: 0,
    msg: "模拟模式：未向 RunningHub 发起真实请求",
    data: { taskId, taskStatus: "RUNNING" },
    raw: JSON.stringify({ code: 0, msg: "mock", data: { taskId } }),
  };
}

export function mockStatus(taskId) {
  const st = mockState.get(taskId);
  if (!st) return { code: 806, msg: "模拟任务不存在", data: null, raw: "" };
  const status = st.cancelled ? "CANCEL" : ++st.polls >= 2 ? "SUCCESS" : "RUNNING";
  return {
    code: 0,
    msg: "模拟模式",
    data: status,
    raw: JSON.stringify({ code: 0, data: status }),
  };
}

export function mockCancel(taskId) {
  const task = mockState.get(taskId);
  if (task?.polls >= 2) return { code: 409 };
  if (task) task.cancelled = true;
  return { code: 0 };
}

export function mockOutputs(taskId) {
  if (!mockState.has(taskId)) return { code: 806, msg: "模拟任务不存在", data: null, raw: "" };
  // 模拟模式不产生真实成片：返回空结果并明确标注。
  return {
    code: 0,
    msg: "模拟模式：未产生真实成片",
    data: [],
    raw: JSON.stringify({ code: 0, msg: "mock", data: [] }),
  };
}
