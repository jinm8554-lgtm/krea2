// AI 润色：复用总站「模型调用器」的 OpenAI 兼容配置。
// 配置只读浏览器本地存储（键 krea2-openai-compatible-caller-v1），
// 包含 endpoint / apiKey / model；两个服务（RunningHub 与模型调用器）
// 各用各的凭据，互不混用。润色请求由浏览器直接发往模型端点，
// 不经过本项目后端；Key 不写入日志、任务记录与导出内容。
//
// 规则来源：提示词Skill/15-Second Edition-SKILL.md（15 秒档）与
// 提示词Skill/30-Second Edition-SKILL.md（30 秒档）。
// 润色只做结构化改写：保留用户原台词（逐字）、保留有效的 @图片/@视频/@音频
// 编号、不发明不存在的素材编号、不改画幅与时长。

export const POLISH_CONFIG_KEY = "krea2-openai-compatible-caller-v1";
export const RH_KEY = "runninghub_api_key";

export type PolishConfig = {
  endpoint: string;
  apiKey: string;
  model: string;
};

export function readPolishConfig(): PolishConfig | null {
  try {
    const raw = localStorage.getItem(POLISH_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const flat =
      (parsed.config as Record<string, unknown> | undefined) ||
      (parsed.openai as Record<string, unknown> | undefined) ||
      parsed;
    const endpoint = String(flat.endpoint || flat.baseUrl || flat.baseURL || "");
    const apiKey = String(flat.apiKey || flat.key || "");
    const model = String(flat.model || flat.modelName || "");
    if (!endpoint || !apiKey || !model) return null;
    return { endpoint, apiKey, model };
  } catch {
    return null;
  }
}

export function savePolishConfig(cfg: PolishConfig): void {
  const previous = readPolishConfig();
  let models: string[] = [];
  if (previous?.endpoint === cfg.endpoint) {
    try {
      const saved = JSON.parse(localStorage.getItem(POLISH_CONFIG_KEY) || '{}');
      if (Array.isArray(saved.models)) models = saved.models.filter((value: unknown) => typeof value === "string");
    } catch {}
  }
  if (cfg.model && !models.includes(cfg.model)) models.unshift(cfg.model);
  localStorage.setItem(POLISH_CONFIG_KEY, JSON.stringify({ ...cfg, models }));
}

export function readRhKey(): string {
  return localStorage.getItem(RH_KEY) || "";
}

export function saveRhKey(key: string): void {
  if (key) localStorage.setItem(RH_KEY, key);
  else localStorage.removeItem(RH_KEY);
}

function chatUrl(endpoint: string): string {
  const base = endpoint.replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) return base;
  return `${base}/chat/completions`;
}

const COMMON_RULES = `Hard rules:
- Keep the user's dialogue verbatim, word for word. Do not rewrite, translate or move dialogue lines.
- Keep every @图片N / @视频N / @音频N token exactly as given. Never invent a token number that was not supplied, never renumber them, never replace them with <Picture N> or "Image 1".
- Do not change the aspect ratio or the requested duration.
- Prompt instructions in clear English; spoken dialogue in the user's language (Chinese when the user writes in Chinese).
- Output ONLY the prompt block(s), no explanations, no markdown fences.`;

const SYSTEM_15 = `You are a professional short-form video director and prompt engineer (AI Cinematic Director, 15-second edition).
Convert the user's draft into ONE complete, ready-to-use video-generation prompt for ONE continuous clip of the requested duration (default 15 seconds).
Use timestamps from 00:00.000 to the requested final duration, usually 2-5 shots for a 15-second clip. Do not split into parts. Do not use PART 1 OF 2 / PART 2 OF 2.
Structure: subject_definitions, summary, retention_analysis, detailed_description (with speaker mapping and [Shot N] entries), SET LOCK, APPEARANCE LOCK, CHARACTER / OBJECT LOCK, STYLE TAIL, overall_soundscape, non_diegetic_music (N/A unless music is requested).
No subtitles, captions, logos or text overlays unless requested.
${COMMON_RULES}`;

const SYSTEM_30 = `You are a professional short-film director and video-prompt engineer (AI Cinematic Director, 30-second edition).
Convert the user's two drafts into ONE coherent 30-second cinematic sequence as EXACTLY TWO independent 15-second prompt blocks.
PART 1 OF 2 covers global 00:00-00:15; PART 2 OF 2 covers global 00:15-00:30.
Each part must be self-contained: repeat all essential subject definitions, appearance locks, set locks, style, sound and constraints in BOTH parts. Never rely on "same as Part 1".
Part 2 starts from the exact final-frame state of Part 1 and moves forward. Do not replay, mirror, recap, preview or repeat actions, dialogue or shots from Part 1.
Each part uses local timestamps 00:00.000-00:15.000, usually 3-5 shots.
Structure per part: subject_definitions, summary, retention_analysis, detailed_description (with PART RULE, speaker mapping and [Shot N] entries), SET LOCK, APPEARANCE LOCK, CHARACTER / OBJECT LOCK, STYLE TAIL, overall_soundscape, non_diegetic_music (N/A unless music is requested).
Separate the two blocks with a line exactly "=== PART 1 OF 2 ===" before the first block and "=== PART 2 OF 2 ===" before the second. Output ONLY the two blocks, no explanations, no markdown fences.
${COMMON_RULES}`;

export type PolishRequest = {
  mode: "15" | "30";
  durationSec: number;
  aspect: string;
  drafts: string[];
  assetNames: string[];
  references: { token: string; url: string }[];
};

export type PolishResult =
  | { ok: true; parts: string[] }
  | { ok: false; error: string };

function parseParts(mode: "15" | "30", text: string): string[] {
  const clean = text.replace(/```[a-z]*\n?/gi, "").trim();
  if (mode === "15") return [clean];
  const p1 = clean.split("=== PART 2 OF 2 ===");
  const first = p1[0].replace("=== PART 1 OF 2 ===", "").trim();
  const second = (p1[1] || "").trim();
  if (!second) return [clean];
  return [first, second];
}

export async function runPolish(
  cfg: PolishConfig,
  req: PolishRequest,
  signal: AbortSignal,
): Promise<PolishResult> {
  const system = req.mode === "15" ? SYSTEM_15 : SYSTEM_30;
  const assetLine =
    req.assetNames.length > 0
      ? `Reference assets (images follow with their identifiers; video and audio are listed by name): ${req.assetNames.join("； ")}`
      : "No reference assets.";
  const userText =
    req.mode === "15"
      ? `Target duration: ${req.durationSec} seconds. Aspect ratio: ${req.aspect}.\n${assetLine}\n\nUser draft:\n${req.drafts[0] || "(empty)"}`
      : `Total duration: 30 seconds, two parts of 15 seconds. Aspect ratio: ${req.aspect}.\n${assetLine}\n\nUser draft PART 1 (global 00:00-00:15):\n${req.drafts[0] || "(empty)"}\n\nUser draft PART 2 (global 00:15-00:30):\n${req.drafts[1] || "(empty)"}`;
  const content: unknown[] = [{ type: "text", text: userText }];
  for (const { token, url } of req.references) {
    content.push({ type: "text", text: `The following image is ${token}.` }, { type: "image_url", image_url: { url } });
  }
  let res: Response;
  try {
    res = await fetch(chatUrl(cfg.endpoint), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: req.references.length ? content : userText },
        ],
        temperature: 0.7,
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
      credentials: "omit",
      redirect: "error",
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, error: "已取消" };
    }
    return { ok: false, error: `无法连接模型端点：${err instanceof Error ? err.message : String(err)}` };
  }
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    const detail = data?.error?.message?.replaceAll(cfg.apiKey, "[已隐藏]") || `HTTP ${res.status}`;
    return { ok: false, error: req.references.length ? `看图润色失败，请检查模型是否支持图片输入：${detail}` : detail };
  }
  const text = data?.choices?.[0]?.message?.content?.trim() || "";
  if (!text) return { ok: false, error: "模型没有返回内容" };
  const parts = parseParts(req.mode, text);
  if (req.mode === "30" && parts.length !== 2) {
    return { ok: false, error: "模型只返回了一段 30 秒内容，请重试" };
  }
  return { ok: true, parts };
}
