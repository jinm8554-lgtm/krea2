const slotLabels = { image: '图片', video: '视频', audio: '音频' };
const vendorLabels = { image: 'Picture', video: 'Video', audio: 'Audio' };

export const assetToken = (id) => `[[asset:${id}]]`;
export const assetPattern = () => /\[\[asset:([a-f0-9-]{36})\]\]/gi;

export const modes = [
  { id: 'standard', title: '通用生成', group: '15', seconds: 15, names: ['standard', 'easy_15'], images: 7, videos: 3, audios: 3 },
  { id: 'dialogue', title: '文戏对白', group: '15', seconds: 15, names: ['dialogue_scene'], images: 9, videos: 3, audios: 3, template: true, size: [1344, 768] },
  { id: 'martial', title: '武打动作', group: '15', seconds: 15, names: ['martial_arts'], images: 9, videos: 3, audios: 3, template: true, size: [1344, 768] },
  { id: 'mood', title: '氛围短片', group: '15', seconds: 15, names: ['mood_film'], images: 9, videos: 3, audios: 3, template: true, size: [1184, 672] },
  { id: 'long', title: '连续生成', group: '30', seconds: 30, names: ['plus_30', 'dmad_30'], images: 9, videos: 3, audios: 3, split: true },
  { id: 'medium', title: '20 秒连续生成', group: 'tools', seconds: 20, names: ['plus_20', 'dmad_20'], images: 9, videos: 3, audios: 3, split: true },
  { id: 'short', title: '短镜头', group: 'tools', seconds: 8, names: ['reference'], images: 8, videos: 3, audios: 3, direct: true, size: [1344, 768] },
  { id: 'tail', title: '首尾帧', group: 'tools', seconds: 8, names: ['tail_frame'], images: 2, videos: 0, audios: 0, direct: true, size: [1344, 768] },
  { id: 'motion', title: '动作迁移', group: 'tools', seconds: 8, names: ['motion_transfer'], images: 1, videos: 1, audios: 0, source: true },
  { id: 'upscale', title: '超分 · 高精重绘', group: 'tools', names: ['upscale', 'seedvr2_upscale', 'flashvsr_upscale'], images: 0, videos: 1, audios: 0, source: true, upscale: true },
  { id: 'upscale-fast', title: '超分 · 极速保真', group: 'tools', names: ['upscale_fast'], images: 0, videos: 1, audios: 0, source: true, upscale: true },
];

export function modeSettings(id, orientation, catalog = []) {
  const mode = modes.find((item) => item.id === id);
  if (!mode) return null;
  const portrait = orientation === 'portrait';
  const recipe = !mode.template && !mode.direct && !mode.source;
  const names = mode.names.map((name) => recipe && portrait ? `${name}_portrait` : name);
  const entries = names.map((name) => catalog.find((item) => item.name === name)).filter(Boolean);
  const entry = entries.find((item) => item.available !== false) ?? entries[0];
  const size = mode.template && entry?.canvas_width && entry?.canvas_height
    ? [entry.canvas_width, entry.canvas_height] : mode.size;
  const canvas = recipe
    ? [entry?.canvas_width ?? (portrait ? (mode.split ? 672 : 768) : (mode.split ? 1184 : 1344)),
       entry?.canvas_height ?? (portrait ? (mode.split ? 1184 : 1344) : (mode.split ? 672 : 768))]
    : size && (portrait ? [...size].reverse() : size);

  return {
    ...mode, recipe, canvas, entry,
    name: entry?.name ?? names[0],
    available: catalog.length ? Boolean(entry && entry.available !== false) : true,
    images: entry?.max_images ?? mode.images,
    videos: mode.source ? 1 : entry?.max_ref_videos ?? mode.videos,
    audios: entry?.max_ref_audios ?? mode.audios,
  };
}

export function compileDraft(draft, assets, catalog) {
  const errors = [];
  const warnings = [];
  const orientation = draft.orientation === 'landscape' ? 'landscape' : 'portrait';
  const mode = modeSettings(draft.mode, orientation, catalog);
  if (!mode) return { errors: ['请选择出片模式'], warnings, prompt: '' };
  if (!mode.available) errors.push('这个档位暂时不可用');

  const grouped = { image: [], video: [], audio: [] };
  for (const asset of assets) {
    const list = grouped[asset.kind];
    if (!list) continue;
    list.push(asset);
  }
  for (const [kind, limit] of Object.entries({ image: mode.images, video: mode.videos, audio: mode.audios })) {
    if (grouped[kind].length > limit) errors.push(`${mode.title}最多接收 ${limit} 个${slotLabels[kind]}`);
  }
  if (mode.id === 'tail' && !grouped.image.length) errors.push('请添加首尾帧。只上传一张时，它会作为尾帧');
  if (mode.id === 'motion' && !grouped.image.length) errors.push('请添加角色图');
  if (mode.source && !grouped.video.length) errors.push(mode.upscale ? '请添加原视频' : '请添加驱动视频');

  const tagById = new Map();
  for (const [kind, list] of Object.entries(grouped)) {
    list.forEach((asset, index) => tagById.set(asset.id, `<${vendorLabels[kind]} ${index + 1}>`));
  }
  const rawParts = mode.source ? [] : (draft.parts ?? []).slice(0, mode.split ? 2 : 1);
  if (!mode.source && (!rawParts[0]?.trim() || (mode.split && !rawParts[1]?.trim()))) {
    errors.push(mode.split ? '请分别填写两段提示词' : '请填写提示词');
  }
  const parts = rawParts.map((part) => {
    let text = part.trim().replace(assetPattern(), (_, id) => {
      if (tagById.has(id)) return tagById.get(id);
      errors.push('提示词里有已移除的素材，请重新选择');
      return '@失效素材';
    });
    text = text.replace(/[@＠](图片|视频|音频)\s*(\d+)|<(Picture|Video|Audio)\s+(\d+)>/gi, (_tag, cn, cnNumber, en, enNumber) => {
      const kind = cn ? Object.keys(slotLabels).find((key) => slotLabels[key] === cn)
        : Object.keys(vendorLabels).find((key) => vendorLabels[key].toLowerCase() === en.toLowerCase());
      const index = Number(cnNumber ?? enNumber);
      if (!grouped[kind][index - 1]) errors.push(`请给${slotLabels[kind]} ${index} 配素材`);
      return `<${vendorLabels[kind]} ${index}>`;
    });
    if (mode.split && /^\s*-{3,}\s*$/m.test(text)) errors.push('两段提示词之间的分隔线由工作台自动添加');
    return text;
  });

  if (mode.split && parts[1]) {
    const reused = [...parts[0].matchAll(/<(Picture|Video|Audio)\s+\d+>/g)]
      .map((match) => match[0]).filter((tag) => !parts[1].includes(tag));
    if (reused.length) warnings.push(`如果第二段要延续前段素材，可以补上 ${[...new Set(reused)].join('、')}`);
  }
  if (mode.id === 'dialogue' && parts[0] && !parts[0].includes('<d>')) warnings.push('中文台词可以用 <d>[Chinese] 台词</d> 标出');
  if (!mode.source && grouped.image.length && grouped.video.length && mode.id === 'short') warnings.push('如果主要想固定角色外貌，可以先只带角色图');

  const prompt = parts.join('\n---\n');
  const payload = mode.template ? { workflow_id: mode.name } : { preset: mode.name };
  if (prompt) payload.prompt = prompt;
  if (!mode.upscale) {
    const chosen = Number(draft.seconds);
    const choices = mode.entry?.durations?.length ? mode.entry.durations
      : mode.direct ? [2, 3, 4, 5, 6, 7, 8] : Array.from({ length: 14 }, (_, i) => i + 2);
    payload.seconds = (mode.direct || mode.id === 'motion') && choices.includes(chosen) ? chosen : mode.seconds;
  }
  if (mode.canvas && !mode.recipe) [payload.width, payload.height] = mode.canvas;
  if (mode.direct) {
    payload.sampler_steps = Number(draft.steps) === 8 ? 8 : 20;
    payload.interpolate = draft.interpolate !== false;
  }
  if (mode.upscale) payload.height = [480, 720, 1080].includes(Number(draft.height)) ? Number(draft.height) : 720;

  return { mode, prompt, payload, grouped, errors: [...new Set(errors)], warnings };
}
