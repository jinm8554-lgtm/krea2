// RunningHub H3 工作流接线。映射以用户提供的两个工作流 JSON 为准，
// 已逐节点核对（见 README「节点映射核对表」）。
//
// YZ金鱼-MiniMax H3 终极篇-文武双全 (workflowId 2110354436651560962):
//   提示词 -> Text 节点 263，字段 "text"
//            （263 → SetNode 266「提示词」→ GetNode 267 →
//             MiniMaxH3ReferenceToVideo 节点 265 的 prompt 输入；
//             265 自身的 prompt 控件只是默认值，不作为调用入口。
//             原 README 写 265 是错的，已修正。）
//   时长   -> PrimitiveFloat 节点 259「视频时长（秒）」，字段 "value"
//   画幅   -> ResolutionSelector 节点 252，字段 "aspect_ratio" / "megapixels"
//   图片   -> LoadImage 节点 51/49/50/43/19/23/199/200/201（图像1–9），字段 "image"
//   视频   -> VHS_LoadVideo 节点 27/25/26（参考视频1–3），字段 "video"
//   音频   -> LoadAudio 节点 48/14/15（参考音频1–3），字段 "audio"
//   注意：265 的 ref_video_audios 三路输入在导出 JSON 里未接线，
//         参考视频自带的音频不参与生成。
//
// MINIMAX H3 Motion Context V2 (workflowId 2102239919971270657):
//   节点 37 "easy multiTrackEditor" 的 track_data 承载全部轨道分段，
//   节点 15 "easy multitrackProject" 的 segment_count 控制分段数
//   （导出值为 -1，表示从起始段跑到末尾；调用时写实际段数）。
//   每段最长 15 秒（360 帧 @24fps），首段 continuity "shot"，
//   后续段 "context"；每段自带 user_prompt 与参考图。
//   30 秒档 = 两段 × 15 秒：前段用第一段草稿，后段用第二段草稿承接，
//   不再把同一段提示词复制到每段。

export type NodeInfo = { nodeId: string; fieldName: string; fieldValue: string };

export const YZ_WORKFLOW_ID = "2110354436651560962";
export const MC_WORKFLOW_ID = "2102239919971270657";
export const YZ_NAME = "YZ金鱼-MiniMax H3 终极篇-文武双全";
export const MC_NAME = "MINIMAX H3 Motion Context V2";
export const YZ_PAGE = "https://www.runninghub.ai/zh-cn/post/2110354436651560962";
export const MC_PAGE = "https://www.runninghub.ai/zh-cn/post/2102239919971270657";

export const ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
export type Aspect = (typeof ASPECTS)[number];

/** 各工作流实际支持的素材槽（按导出 JSON 核对）。 */
export const SLOT_LIMITS = {
  yz: { image: 9, video: 3, audio: 3 },
  mc: { image: 1, video: 0, audio: 0 },
} as const;

const YZ_ASPECT_LABEL: Record<Aspect, string> = {
  "16:9": "16:9 (Widescreen)",
  "9:16": "9:16 (Portrait Widescreen)",
  "1:1": "1:1 (Square)",
  "4:3": "4:3 (Standard)",
  "3:4": "3:4 (Portrait Standard)",
};

const MC_RESOLUTION: Partial<Record<Aspect, string>> = {
  "16:9": "1344 x 768 (16:9)",
  "9:16": "768 x 1344 (9:16)",
  "4:3": "1024 x 768 (4:3)",
  "3:4": "768 x 1024 (3:4)",
};

// 图像槽按「图像1–9」在 JSON 里的接线顺序（SetNode 指向的 LoadImage）。
const YZ_IMAGE_NODES = ["51", "49", "50", "43", "19", "23", "199", "200", "201"];
const YZ_VIDEO_NODES = ["27", "25", "26"];
const YZ_AUDIO_NODES = ["48", "14", "15"];

export type MediaSet = {
  images: string[]; // RunningHub 文件名，按槽位顺序
  videos: string[];
  audios: string[];
};

export function buildYzNodeInfo(args: {
  prompt: string;
  durationSec: number;
  aspect: Aspect;
  megapixels: string;
  media: MediaSet;
}): NodeInfo[] {
  const list: NodeInfo[] = [
    { nodeId: "263", fieldName: "text", fieldValue: args.prompt },
    { nodeId: "259", fieldName: "value", fieldValue: String(args.durationSec) },
    { nodeId: "252", fieldName: "aspect_ratio", fieldValue: YZ_ASPECT_LABEL[args.aspect] },
    { nodeId: "252", fieldName: "megapixels", fieldValue: args.megapixels },
  ];
  args.media.images.forEach((fileName, i) => {
    const nodeId = YZ_IMAGE_NODES[i];
    if (nodeId) list.push({ nodeId, fieldName: "image", fieldValue: fileName });
  });
  args.media.videos.forEach((fileName, i) => {
    const nodeId = YZ_VIDEO_NODES[i];
    if (nodeId) list.push({ nodeId, fieldName: "video", fieldValue: fileName });
  });
  args.media.audios.forEach((fileName, i) => {
    const nodeId = YZ_AUDIO_NODES[i];
    if (nodeId) list.push({ nodeId, fieldName: "audio", fieldValue: fileName });
  });
  return list;
}

export const MC_FPS = 24;
export const MC_SEGMENT_SECONDS = 15; // 每段最长 15 秒
export const MC_SEGMENT_FRAMES = MC_SEGMENT_SECONDS * MC_FPS; // 360 帧

/** 长视频分段数：按 15 秒一段向上取整。 */
export function mcSegmentCount(durationSec: number): number {
  return Math.max(1, Math.ceil(durationSec / MC_SEGMENT_SECONDS));
}

/** 每段的时间范围（秒），用于预览与分段说明。 */
export function mcSegmentRanges(durationSec: number): { start: number; end: number }[] {
  const count = mcSegmentCount(durationSec);
  return Array.from({ length: count }, (_, i) => ({
    start: i * MC_SEGMENT_SECONDS,
    end: Math.min(durationSec, (i + 1) * MC_SEGMENT_SECONDS),
  }));
}

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildMcNodeInfo(args: {
  /** 按 15 秒一段排列的提示词；第 1 段驱动 0–15 秒，第 2 段驱动 15–30 秒…… */
  prompts: string[];
  durationSec: number;
  aspect: Aspect;
  refImageFileName: string | null;
}): NodeInfo[] {
  const segCount = mcSegmentCount(args.durationSec);
  const totalFrames = Math.round(args.durationSec * MC_FPS);
  const segments = Array.from({ length: segCount }, (_, i) => {
    const start = i * MC_SEGMENT_FRAMES;
    const end = Math.min(totalFrames, start + MC_SEGMENT_FRAMES);
    // 超出草稿数的段落沿用最后一段草稿，但加承接前缀，避免重复动作。
    const raw =
      args.prompts[Math.min(i, args.prompts.length - 1)] || args.prompts[0] || "";
    const userPrompt =
      i > 0 && i >= args.prompts.length
        ? `The scene continues, ${raw}`
        : raw;
    return {
      id: uid(),
      start_frame: start,
      end_frame: end,
      color: "var(--multitrack-task-bg)",
      content: {
        media_type: "none",
        task_mode: "ref",
        continuity_mode: i === 0 ? "shot" : "context",
        ref_image_size: "max",
        images: args.refImageFileName
          ? [
              {
                id: uid(),
                source_type: "input",
                file_path: args.refImageFileName,
                file_name: args.refImageFileName,
              },
            ]
          : [],
        muted: false,
        volume_db: 0,
        user_prompt: userPrompt,
      },
    };
  });
  const trackData = {
    muted: false,
    volume_db: 0,
    task_markers: [] as unknown[],
    task_overview: false,
    tracks: [
      {
        id: uid(),
        name: "Task 0",
        type: "task",
        task_mode: "default",
        color: "var(--multitrack-task-bg)",
        muted: false,
        solo: false,
        volume_db: 0,
        locked: false,
        segments,
      },
    ],
    total_length: totalFrames,
    frame_rate: MC_FPS,
  };
  return [
    { nodeId: "37", fieldName: "track_data", fieldValue: JSON.stringify(trackData) },
    { nodeId: "37", fieldName: "resolution", fieldValue: MC_RESOLUTION[args.aspect] || "width x height (custom)" },
    { nodeId: "37", fieldName: "resolution.resize_method", fieldValue: "crop" },
    ...(args.aspect === "1:1" ? [
      { nodeId: "37", fieldName: "resolution.width", fieldValue: "1024" },
      { nodeId: "37", fieldName: "resolution.height", fieldValue: "1024" },
    ] : []),
    { nodeId: "15", fieldName: "segment_count", fieldValue: String(segCount) },
  ];
}

/**
 * 提交时把工作台的 @ 素材引用转成工作流提示词实际使用的格式：
 *   @图片N → <Picture N>，@视频N → <Video N>，@音频N → <Audio N>
 * （与 Motion Context V2 导出示例里的 <Picture 1> 写法一致。）
 */
export function convertMentions(text: string): string {
  return text
    .replace(/@图片(\d+)/g, "<Picture $1>")
    .replace(/@视频(\d+)/g, "<Video $1>")
    .replace(/@音频(\d+)/g, "<Audio $1>");
}

/** 校验草稿里的 @ 引用是否都指向当前镜头里真实存在的素材编号。 */
export function findInvalidMentions(
  text: string,
  counts: { image: number; video: number; audio: number },
): string[] {
  const bad: string[] = [];
  if (text.includes("@失效素材")) bad.push("@失效素材");
  for (const m of text.matchAll(/@图片(\d+)/g)) {
    if (Number(m[1]) < 1 || Number(m[1]) > counts.image) bad.push(m[0]);
  }
  for (const m of text.matchAll(/@视频(\d+)/g)) {
    if (Number(m[1]) < 1 || Number(m[1]) > counts.video) bad.push(m[0]);
  }
  for (const m of text.matchAll(/@音频(\d+)/g)) {
    if (Number(m[1]) < 1 || Number(m[1]) > counts.audio) bad.push(m[0]);
  }
  return [...new Set(bad)];
}
