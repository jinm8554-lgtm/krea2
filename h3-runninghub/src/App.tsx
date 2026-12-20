import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { readReferenceImage } from "../../h3-reference-image.js";
import { api, assetFileUrl, outputUrl, type Asset, type Task } from "./api";
import { drawPrompt, promptSelection, readPrompt, selectPromptOffset } from "./prompt-editor";
import {
  ASPECTS,
  MC_NAME,
  MC_PAGE,
  MC_SEGMENT_SECONDS,
  MC_WORKFLOW_ID,
  SLOT_LIMITS,
  YZ_NAME,
  YZ_PAGE,
  YZ_WORKFLOW_ID,
  buildMcNodeInfo,
  buildYzNodeInfo,
  convertMentions,
  findInvalidMentions,
  mcSegmentCount,
  mcSegmentRanges,
  type Aspect,
} from "./rh";
import {
  POLISH_CONFIG_KEY,
  readPolishConfig,
  readRhKey,
  runPolish,
  savePolishConfig,
  saveRhKey,
  type PolishConfig,
} from "./polish";
import "./styles.css";

type Category = "character" | "background" | "video" | "audio";
type MediaKind = "image" | "video" | "audio";
type MentionRange = { part: number; start: number; end: number; query: string; index: number };

const CATEGORY_LABEL: Record<Category, string> = {
  character: "人物",
  background: "背景",
  video: "视频",
  audio: "音频",
};
const KIND_LABEL: Record<MediaKind, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
};

type LogEntry = { t: string; text: string };
type ActiveTask = {
  recordId: number;
  taskId: string;
  workflowName: string;
  phase: "polling" | "success" | "failed" | "cancelled";
  statusText: string;
  outputs: { fileUrl: string; fileType: string; localFile: string | null; tempOnly: boolean }[];
  log: LogEntry[];
  mock?: boolean;
};

function nowTime(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

const taskStatusText: Record<Task["status"], string> = {
  created: "等待处理",
  running: "运行中",
  success: "生成完成",
  failed: "生成失败",
  cancelled: "已取消",
  unknown: "状态未知",
};

function canCancel(row: Task): boolean {
  return Boolean(row.rhTaskId) && ["created", "running", "unknown"].includes(row.status);
}

const DRAFT_KEY = "h3-runninghub-drafts-v1";

export function App() {
  const [rhKey, setRhKey] = useState(() => readRhKey());
  const [showKey, setShowKey] = useState(false);
  const [polishCfg, setPolishCfg] = useState<PolishConfig | null>(() => readPolishConfig());
  const [yzWorkflowId, setYzWorkflowId] = useState(YZ_WORKFLOW_ID);
  const [mcWorkflowId, setMcWorkflowId] = useState(MC_WORKFLOW_ID);

  const [assets, setAssets] = useState<Asset[]>([]);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [pastingImages, setPastingImages] = useState(false);
  const imagePastePending = useRef(false);
  const [shot, setShot] = useState<string[]>([]);
  const [projectName, setProjectName] = useState("");
  const [shotName, setShotName] = useState("");
  const [libTab, setLibTab] = useState<Category>("character");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [libSearch, setLibSearch] = useState("");

  const [duration, setDuration] = useState(15);
  const [aspect, setAspect] = useState<Aspect>("16:9");
  const [megapixels, setMegapixels] = useState("1");
  const [drafts, setDrafts] = useState<string[]>(["", ""]);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [mockMode, setMockMode] = useState(false);

  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [active, setActive] = useState<ActiveTask | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [taskSearch, setTaskSearch] = useState("");
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const cancelRequest = useRef<number | null>(null);
  const [cancelError, setCancelError] = useState<{ id: number; message: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitStep, setSubmitStep] = useState("");

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
  const [copyImageStatus, setCopyImageStatus] = useState("");
  useEffect(() => setCopyImageStatus(""), [previewAsset?.id]);
  const [renameAsset, setRenameAsset] = useState<Asset | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameCategory, setRenameCategory] = useState<Category>("character");
  const [deleteAsset, setDeleteAsset] = useState<Asset | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [polishStatus, setPolishStatus] = useState<string | null>(null);
  const [polishError, setPolishError] = useState<string | null>(null);
  const [polishBusy, setPolishBusy] = useState(false);
  const [undoStack, setUndoStack] = useState<string[][]>([]);
  const polishSeq = useRef(0);
  const polishAbort = useRef<AbortController | null>(null);

  const [mention, setMention] = useState<MentionRange | null>(null);
  const mentionMenu = useRef<HTMLDivElement | null>(null);
  const libraryMention = useRef<MentionRange | null>(null);
  const editorRefs = useRef<(HTMLDivElement | null)[]>([]);
  const composition = useRef(false);

  const mode: "single" | "double" | "long" =
    duration <= 15 ? "single" : duration === 30 ? "double" : "long";
  const route: "yz" | "mc" = duration <= 15 ? "yz" : "mc";
  const workflowId = route === "yz" ? yzWorkflowId : mcWorkflowId;
  const workflowName = route === "yz" ? YZ_NAME : MC_NAME;
  const segCount = useMemo(() => mcSegmentCount(duration), [duration]);
  const segRanges = useMemo(() => mcSegmentRanges(duration), [duration]);

  // ---- 派生：镜头素材与编号 ----
  const shotAssets = useMemo(
    () => shot.map((id) => assets.find((a) => a.id === id)).filter((a): a is Asset => !!a),
    [shot, assets],
  );
  const shotCounts = useMemo(() => {
    const c = { image: 0, video: 0, audio: 0 };
    for (const a of shotAssets) c[a.kind] += 1;
    return c;
  }, [shotAssets]);
  const mentionAssets = mention ? [...shotAssets.filter(asset => SLOT_LIMITS[route][asset.kind] > 0), ...assets.filter((asset) => !shot.includes(asset.id)
    && shotCounts[asset.kind] < SLOT_LIMITS[route][asset.kind])]
    .filter((asset) => `${tokenFor(asset) || ""} ${KIND_LABEL[asset.kind]} ${CATEGORY_LABEL[asset.category]} ${asset.name}`.toLowerCase().includes(mention.query.toLowerCase()))
    : [];
  const mentionCount = mentionAssets.length + 1;
  const mentionIndex = Math.min(mention?.index ?? 0, mentionCount - 1);

  function tokenFor(asset: Asset): string | null {
    let n = 0;
    for (const a of shotAssets) {
      if (a.kind === asset.kind) {
        n += 1;
        if (a.id === asset.id) {
          return asset.kind === "image" ? `@图片${n}` : asset.kind === "video" ? `@视频${n}` : `@音频${n}`;
        }
      }
    }
    return null;
  }

  const referenceLabels = new Map(shotAssets.map(asset => [tokenFor(asset)!, `@${asset.name}`]));
  useLayoutEffect(() => {
    if (composition.current) return;
    editorRefs.current.forEach((editor, index) => {
      if (editor) drawPrompt(editor, drafts[index] || "", referenceLabels);
    });
  });

  useLayoutEffect(() => {
    if (!mention || !mentionMenu.current) return;
    const editor = editorRefs.current[mention.part];
    const menu = mentionMenu.current;
    if (!editor) return;
    function position() {
      const bounds = editor!.getBoundingClientRect();
      const selection = window.getSelection();
      const caret = selection?.rangeCount && editor!.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
      caret?.collapse(false);
      const anchor = caret?.getBoundingClientRect();
      const x = anchor?.x || bounds.left + 15;
      const below = (anchor?.bottom || bounds.top + 35) + 5;
      menu.style.left = Math.max(12, Math.min(x, window.innerWidth - menu.offsetWidth - 12)) + "px";
      menu.style.top = (below + menu.offsetHeight < window.innerHeight - 12
        ? below : Math.max(12, (anchor?.top || bounds.top + 35) - menu.offsetHeight - 8)) + "px";
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [mention, mentionAssets.length]);

  function mappingRows() {
    return shotAssets.map((a) => {
      const token = tokenFor(a) || "—";
      const slot =
        route === "yz"
          ? a.kind === "image"
            ? `图像${shotAssets.filter((x) => x.kind === "image").indexOf(a) + 1}（节点 ${["51", "49", "50", "43", "19", "23", "199", "200", "201"][shotAssets.filter((x) => x.kind === "image").indexOf(a)]})`
            : a.kind === "video"
              ? `参考视频${shotAssets.filter((x) => x.kind === "video").indexOf(a) + 1}`
              : `参考音频${shotAssets.filter((x) => x.kind === "audio").indexOf(a) + 1}`
          : a.kind === "image"
            ? "Motion Context 参考图（每段共用）"
            : "Motion Context 不接此类型";
      return { asset: a, token, slot, rh: a.rhFileName };
    });
  }

  // ---- 加载：配置 / 素材 / 任务 ----
  useEffect(() => {
    api
      .getConfig()
      .then((c) => {
        setYzWorkflowId(c.yzWorkflowId);
        setMcWorkflowId(c.mcWorkflowId);
      })
      .catch(() => {});
    api.health().then(({ mock }) => setMockMode(mock)).catch(() => {});
    api
      .listAssets()
      .then((r) => setAssets(r.assets))
      .catch((e) => setAssetsError(e instanceof Error ? e.message : String(e)));
    api
      .listTasks()
      .then((r) => setTasks(r.tasks))
      .catch((e) => setTasksError(e instanceof Error ? e.message : String(e)));
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null") as {
        duration: number;
        aspect: Aspect;
        megapixels?: string;
        projectName?: string;
        shotName?: string;
        drafts: string[];
        shot: string[];
      } | null;
      if (saved) {
        setDuration(saved.duration || 15);
        if (saved.aspect) setAspect(saved.aspect);
        if (saved.megapixels) setMegapixels(saved.megapixels);
        setProjectName(saved.projectName || "");
        setShotName(saved.shotName || "");
        if (Array.isArray(saved.drafts)) setDrafts([saved.drafts[0] || "", saved.drafts[1] || ""]);
        if (Array.isArray(saved.shot)) setShot(saved.shot);
        setDraftSavedAt("已恢复上次草稿");
      }
    } catch {
      // 忽略损坏的草稿
    }
  }, []);

  function saveDraft() {
    try {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ duration, aspect, megapixels, drafts, shot, projectName, shotName }),
      );
      setDraftSavedAt("草稿已自动保存");
    } catch {
      setDraftSavedAt("草稿保存失败：浏览器存储空间不足");
    }
  }

  // 自动保存草稿（防抖）
  useEffect(() => {
    const t = setTimeout(saveDraft, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, duration, aspect, megapixels, shot, projectName, shotName]);

  async function reloadAssets() {
    const r = await api.listAssets();
    setAssets(r.assets);
  }

  async function reloadTasks() {
    const r = await api.listTasks();
    setTasks(r.tasks);
  }

  // ---- @ 引用与镜头顺序 ----
  function rewriteTokens(oldShot: string[], newShot: string[]) {
    const oldTokens = new Map<string, string>();
    const newTokens = new Map<string, string>();
    for (const kind of ["image", "video", "audio"] as const) {
      oldShot.filter(id => assets.some(a => a.id === id && a.kind === kind))
        .forEach((id, i) => oldTokens.set(`@${KIND_LABEL[kind]}${i + 1}`, id));
      newShot.filter(id => assets.some(a => a.id === id && a.kind === kind))
        .forEach((id, i) => newTokens.set(id, `@${KIND_LABEL[kind]}${i + 1}`));
    }
    const apply = (text: string) => text.replace(/@(图片|视频|音频)\d+/g, token => {
      const id = oldTokens.get(token);
      if (!id) return token;
      return newTokens.get(id) || "@失效素材";
    });
    setDrafts((prev) => prev.map(apply));
  }

  function setShotOrder(next: string[]) {
    rewriteTokens(shot, next);
    setShot(next);
  }

  function moveShot(id: string, dir: -1 | 1) {
    const idx = shot.indexOf(id);
    const next = [...shot];
    const j = idx + dir;
    if (idx < 0 || j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    setShotOrder(next);
  }

  function removeFromShot(id: string) {
    setShotOrder(shot.filter((x) => x !== id));
    setNotice("已从镜头移除（素材仍在素材库里）。草稿中指向它的 @ 引用会显示为无效，请检查。");
  }

  function addToShot(asset: Asset) {
    if (shot.includes(asset.id)) {
      setNotice("该素材已在镜头里。");
      return true;
    }
    const limits = SLOT_LIMITS[route];
    const kindCount = shotAssets.filter((a) => a.kind === asset.kind).length;
    if (kindCount >= limits[asset.kind]) {
      setFormError(
        route === "mc" && asset.kind !== "image"
          ? `连续生成仅支持 1 张参考图，无法添加${KIND_LABEL[asset.kind]}素材。`
          : `「${workflowName}」${KIND_LABEL[asset.kind]}素材最多 ${limits[asset.kind]} 个，已满。`,
      );
      return false;
    }
    setFormError(null);
    setShot((prev) => [...prev, asset.id]);
    return true;
  }

  function insertMention(partIdx: number, asset: Asset, target?: MentionRange) {
    let token = tokenFor(asset);
    if (!token) {
      if (!addToShot(asset)) return;
      token = `@${KIND_LABEL[asset.kind]}${shotCounts[asset.kind] + 1}`;
    }
    const el = editorRefs.current[partIdx];
    const cur = el ? readPrompt(el) : drafts[partIdx] || "";
    const range = target || (mention?.part === partIdx ? mention : el ? promptSelection(el) : { start: cur.length, end: cur.length });
    const next = `${cur.slice(0, range.start)}${token} ${cur.slice(range.end)}`;
    setDrafts((prev) => prev.map((d, i) => (i === partIdx ? next : d)));
    setMention(null);
    setTimeout(() => {
      if (!el) return;
      el.focus();
      selectPromptOffset(el, range.start + token.length + 1);
    }, 0);
  }

  function detectMention(part: number, value: string, end: number) {
    const match = /[@＠]([^\s@＠，。！？；、]{0,35})$/u.exec(value.slice(0, end));
    if (!match || /^(图片|视频|音频)\d+$/.test(match[1])) return setMention(null);
    setMention({ part, start: match.index, end, query: match[1], index: 0 });
  }

  function openMentionLibrary() {
    if (!mention) return;
    libraryMention.current = mention;
    setMention(null);
    setLibTab("character");
    setLibSearch("");
    setLibraryOpen(true);
  }

  function closeLibrary() {
    libraryMention.current = null;
    setLibraryOpen(false);
  }

  function chooseLibraryAsset(asset: Asset) {
    const target = libraryMention.current;
    if (!target) {
      if (!addToShot(asset)) closeLibrary();
      return;
    }
    if (!SLOT_LIMITS[route][asset.kind] || (!shot.includes(asset.id) && shotCounts[asset.kind] >= SLOT_LIMITS[route][asset.kind])) {
      setAssetsError("当前档位的这类素材已满，或不支持此类型。");
      return;
    }
    insertMention(target.part, asset, target);
    closeLibrary();
  }

  async function pasteInto(partIdx: number) {
    try {
      const { images, text } = await window.ImageClipboard.read();
      if (images.length) {
        await pasteImages(images);
        return;
      }
      if (!text) {
        setNotice("剪贴板是空的。");
        return;
      }
      const editor = editorRefs.current[partIdx];
      if (!editor) return;
      editor.focus();
      document.execCommand("insertText", false, text);
    } catch {
      setFormError("浏览器不允许读取剪贴板，请直接在编辑框里粘贴（Ctrl+V）。");
    }
  }

  async function pasteImages(files: File[], library = false) {
    if (imagePastePending.current || submitting) return;
    imagePastePending.current = true;
    setPastingImages(true);
    setFormError(null);
    setAssetsError(null);
    setNotice("正在上传剪贴板图片…");
    let added = 0;
    let saved = 0;
    const failures: string[] = [];
    const remaining = Math.max(0, SLOT_LIMITS[route].image - shotCounts.image);
    try {
      for (const file of files) {
        try {
          const category = library && libTab === "background" ? "background" : "character";
          const { asset } = await api.uploadAsset(file, category);
          saved++;
          setAssets(prev => [...prev, asset]);
          if (!library && added < remaining) {
            setShot(prev => prev.includes(asset.id) ? prev : [...prev, asset.id]);
            added++;
          }
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }
      if (library) {
        if (libTab !== "background") setLibTab("character");
        setAssetsError(failures.length ? failures.join("；") : null);
      }
      const message = library ? `已上传 ${saved} 张图片到素材库`
        : `已添加 ${added} 张参考图${saved > added ? `，其余 ${saved - added} 张已存入素材库（当前档位图片槽已满）` : ""}`;
      setNotice(message);
      if (!library && failures.length) setFormError(failures.join("；"));
    } finally {
      imagePastePending.current = false;
      setPastingImages(false);
    }
  }

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || (event.target instanceof Element && event.target.closest(".site-header, .api-settings-dialog"))) return;
      const files = window.ImageClipboard.filesFrom(event.clipboardData);
      if (!files.length || (document.querySelector("dialog[open]") && !libraryOpen)) return;
      event.preventDefault();
      void pasteImages(files, libraryOpen);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [libraryOpen, libTab, route, shotCounts.image, submitting]);

  // ---- 素材库操作 ----
  async function handleUpload(category: Category, files: FileList | null) {
    if (!files || files.length === 0) return;
    setAssetsError(null);
    for (const file of Array.from(files)) {
      try {
        const { asset } = await api.uploadAsset(file, category);
        setAssets((prev) => [...prev, asset]);
      } catch (err) {
        setAssetsError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  async function confirmDeleteAsset() {
    if (!deleteAsset) return;
    setDeleteError(null);
    try {
      const res = await api.deleteAsset(deleteAsset.id);
      setAssets((prev) => prev.filter((a) => a.id !== deleteAsset.id));
      setShotOrder(shot.filter((id) => id !== deleteAsset.id));
      setNotice(
        res.referencedBy.length > 0
          ? `已永久删除「${deleteAsset.name}」。注意：它曾被任务 ${res.referencedBy.join("、")} 引用，那些历史记录里的素材名将不再可预览。`
          : `已永久删除「${deleteAsset.name}」。`,
      );
      setDeleteAsset(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveRename() {
    if (!renameAsset) return;
    try {
      const { asset } = await api.patchAsset(renameAsset.id, {
        name: renameName,
        category: renameCategory,
      });
      setAssets((prev) => prev.map((a) => (a.id === asset.id ? asset : a)));
      setRenameAsset(null);
      setNotice(`已保存「${asset.name}」。`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  }

  const filteredAssets = useMemo(() => {
    const q = libSearch.trim().toLowerCase();
    return assets.filter((a) => {
      if (a.category !== libTab) return false;
      if (q && !a.name.toLowerCase().includes(q) && !a.originalName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [assets, libTab, libSearch]);

  // ---- AI 润色 ----
  function polishSnapshot() {
    return JSON.stringify({ mode, drafts, shot, aspect, duration, assets: shotAssets.map(({ id, name, category }) => ({ id, name, category })) });
  }
  const latestPolishSnapshot = useRef("");
  latestPolishSnapshot.current = polishSnapshot();

  async function handlePolish() {
    if (polishBusy) return;
    if (invalidMentions.length) return setPolishError("请先修正草稿里的失效素材引用。");
    setPolishError(null);
    setPolishStatus(null);
    const cfg = readPolishConfig();
    if (!cfg) {
      setPolishError("还没配置模型调用器：请点右上角「API 设置」，在「模型调用器」里填 endpoint、API Key 和模型（与总站共用同一份浏览器配置）。");
      setSettingsOpen(true);
      return;
    }
    const snap = polishSnapshot();
    const seq = ++polishSeq.current;
    polishAbort.current?.abort();
    const controller = new AbortController();
    polishAbort.current = controller;
    setPolishBusy(true);
    setPolishStatus(mode === "double" ? "正在润色前后两段…" : "正在润色…");
    try {
      const references = [];
      for (const asset of shotAssets.filter(a => a.kind === "image")) {
        references.push({ token: tokenFor(asset)!, url: await readReferenceImage(assetFileUrl(asset), asset.name) });
      }
      if (latestPolishSnapshot.current !== snap) return setPolishStatus("镜头内容已变化，请重新润色。");
      const assetNames = shotAssets.map((a) => `${tokenFor(a) || a.name}：${a.name}`);
      const res = await runPolish(
        cfg,
        {
          mode: mode === "double" ? "30" : "15",
          durationSec: mode === "double" ? 30 : duration,
          aspect,
          drafts: mode === "double" ? [drafts[0] || "", drafts[1] || ""] : [drafts[0] || ""],
          assetNames,
          references,
        },
        controller.signal,
      );
      // 晚到的结果不可覆盖新内容：档位、素材或草稿变了就丢弃。
      if (seq !== polishSeq.current || latestPolishSnapshot.current !== snap) {
        setPolishStatus("润色已完成，但你期间改了档位、素材或草稿，本次结果已丢弃，未覆盖。");
        return;
      }
      if (!res.ok) {
        setPolishError(res.error);
        return;
      }
      setUndoStack((prev) => [...prev.slice(-4), drafts]);
      setDrafts((prev) => [res.parts[0], res.parts[1] ?? prev[1]]);
      setPolishStatus(mode === "double" ? "已回填前后两段（各 15 秒），原台词与素材编号已保留。点「撤销润色」可恢复。" : `已按 ${duration} 秒回填一段，原台词与素材编号已保留。点「撤销润色」可恢复。`);
    } catch (err) {
      setPolishError(err instanceof Error ? err.message : String(err));
    } finally {
      setPolishBusy(false);
      if (seq === polishSeq.current) setPolishStatus((s) => s);
    }
  }

  function undoPolish() {
    setUndoStack((prev) => {
      const last = prev[prev.length - 1];
      if (!last) return prev;
      setDrafts(last);
      setPolishStatus("已撤销回上一次润色前的内容。");
      return prev.slice(0, -1);
    });
  }

// ---- 提交生成 ----
const invalidMentions = useMemo(() => {
const all = drafts.slice(0, mode === "double" ? 2 : 1).flatMap((d) => findInvalidMentions(d, shotCounts));
return [...new Set(all)];
}, [drafts, mode, shotCounts]);

const compiledPrompts = useMemo(() => {
if (mode === "double") return [convertMentions(drafts[0] || ""), convertMentions(drafts[1] || "")];
return [convertMentions(drafts[0] || "")];
}, [drafts, mode]);

async function ensureRhRefs(): Promise<{ images: string[]; videos: string[]; audios: string[]}> {
const need = { images: [] as Asset[], videos: [] as Asset[], audios: [] as Asset[]};
if (route === "yz") {
need.images = shotAssets.filter((a) => a.kind === "image").slice(0, SLOT_LIMITS.yz.image);
need.videos = shotAssets.filter((a) => a.kind === "video").slice(0, SLOT_LIMITS.yz.video);
need.audios = shotAssets.filter((a) => a.kind === "audio").slice(0, SLOT_LIMITS.yz.audio);
} else {
const first = shotAssets.find((a) => a.kind === "image");
if (first) need.images = [first];
}
const out = { images: [] as string[], videos: [] as string[], audios: [] as string[]};
const all: [Asset, "images" | "videos" | "audios"][] = [
...need.images.map((a): [Asset, "images" | "videos" | "audios"] => [a, "images"]),
...need.videos.map((a): [Asset, "images" | "videos" | "audios"] => [a, "videos"]),
...need.audios.map((a): [Asset, "images" | "videos" | "audios"] => [a, "audios"]),
];
for (const [asset, key] of all) {
setSubmitStep(`正在上传「${asset.name}」到 RunningHub…`);
const res = await api.rhUpload({ apiKey: rhKey.trim(), assetId: asset.id, mock: mockMode});
if (res.code!== 0 ||!res.fileName) {
throw new Error(`「${asset.name}」上传失败（code ${res.code}：${res.msg || "未知错误"}）`);
}
out[key].push(res.fileName);
if (!mockMode && !res.mock) setAssets((prev) =>
prev.map((a) =>
a.id === asset.id
? {...a, rhFileName: res.fileName, rhUploadedAt: new Date().toISOString()}
: a,
),
);
}
return out;
}

async function handleCreate() {
  if (submitting || imagePastePending.current) return;
setFormError(null);
setNotice(null);
if (!mockMode && rhKey.trim().length < 8) {
setFormError("请先在右上角「API 设置」填写 RunningHub API Key。");
return;
}
if (compiledPrompts.some((p) =>!p.trim())) {
setFormError(mode === "double"? "前后两段草稿都要填写内容。": "请先填写提示词草稿。");
return;
}
if (invalidMentions.length > 0) {
setFormError(`草稿里有无效的素材引用：${invalidMentions.join("、")}。请先把它删掉，或把对应素材加回镜头。`);
return;
}
if (shotAssets.some((asset) => shotCounts[asset.kind] > SLOT_LIMITS[route][asset.kind])) {
setFormError("当前档位的参考素材超限，请移除多余素材再生成。");
return;
}
if (!workflowId.trim()) {
setFormError("当前工作流 ID 为空，请检查服务端工作流配置。");
return;
}
setSubmitting(true);
try {
const media = await ensureRhRefs();
const finalNodeInfo =
route === "yz"
? buildYzNodeInfo({
prompt: compiledPrompts[0],
durationSec: duration,
aspect,
megapixels,
media,
})
: buildMcNodeInfo({
prompts: compiledPrompts,
durationSec: duration,
aspect,
refImageFileName: media.images[0] || null,
});
setSubmitStep("正在向 RunningHub 创建任务…");
const res = await api.rhCreate({
apiKey: mockMode? "mock": rhKey.trim(),
workflowId: workflowId.trim(),
workflowName,
prompt: compiledPrompts.join("\n\n"),
promptParts: mode === "double"? compiledPrompts: null,
durationSec: duration,
aspect,
megapixels,
nodeInfoList: finalNodeInfo,
assetIds: shotAssets.map((a) => a.id),
projectName,
shotName,
mock: mockMode,
});
const log: LogEntry[] = [
{ t: nowTime(), text: `POST /task/openapi/create → workflowId ${workflowId.trim()}（${workflowName}）${mockMode? "": ""}`},
{ t: nowTime(), text: `RunningHub 回应 code ${res.code}: ${res.msg || "—"}`},
];
if (res.taskId) {
log.push({ t: nowTime(), text: `任务已创建，taskId ${res.taskId}，开始轮询状态…`});
setActive({
recordId: res.recordId,
taskId: res.taskId,
mock: mockMode || res.taskId.startsWith("mock-"),
workflowName,
phase: "polling",
statusText: "已提交，等待 RunningHub 处理",
outputs: [],
log,
});
} else {
log.push({ t: nowTime(), text: "没有拿到 taskId，请检查 API Key 和工作流 ID。"});
setActive({
recordId: res.recordId,
taskId: "",
workflowName,
phase: "failed",
statusText: `创建失败（code ${res.code}: ${res.msg}）`,
outputs: [],
log,
});
}
void reloadTasks().catch((err) => setTasksError(err instanceof Error ? err.message : String(err)));
} catch (err) {
setFormError(err instanceof Error? err.message: String(err));
} finally {
setSubmitting(false);
setSubmitStep("");
}
}

// ---- 轮询当前任务 ----
const pollBusy = useRef(false);
const activeRef = useRef<ActiveTask | null>(null);
activeRef.current = active;

useEffect(() => {
if (!active || active.phase!== "polling" ||!active.taskId) return;
let cancelled = false;
const tick = async () => {
if (pollBusy.current || cancelled || cancelRequest.current === active.recordId) return;
pollBusy.current = true;
try {
const cur = activeRef.current;
if (!cur || cur.phase!== "polling") return;
const taskIsMock = cur.mock ?? cur.taskId.startsWith("mock-");
const st = await api.rhStatus({
apiKey: taskIsMock ? "" : readRhKey().trim(),
taskId: cur.taskId,
recordId: cur.recordId,
mock: taskIsMock,
});
if (cancelled || cancelRequest.current === cur.recordId) return;
const line = `状态查询 code ${st.code}: ${st.msg || "—"}${st.rhStatus? ` · ${st.rhStatus}`: ""}`;
if (st.status === "failed" || st.status === "cancelled") {
const phase = st.status;
setActive((prev) =>
prev?.recordId === cur.recordId && prev.phase === "polling"
  ? {...prev, phase, statusText: phase === "cancelled" ? "已取消" : `任务失败（${st.rhStatus || st.msg}）`, log: [...prev.log, { t: nowTime(), text: line}]}
  : prev,
);
await reloadTasks();
return;
}
if (st.status === "success") {
const out = await api.rhOutputs({
apiKey: taskIsMock ? "" : readRhKey().trim(),
taskId: cur.taskId,
recordId: cur.recordId,
mock: taskIsMock,
});
if (cancelled || cancelRequest.current === cur.recordId) return;
setActive((prev) =>
prev?.recordId === cur.recordId && prev.phase === "polling"
? {
...prev,
phase: "success",
statusText:
out.outputs.length > 0? "生成完成": taskIsMock ? "模拟完成（模拟模式不产生真实成片）": "任务成功，但 RunningHub 暂未返回文件",
outputs: out.outputs,
log: [
...prev.log,
{ t: nowTime(), text: line},
{ t: nowTime(), text: `结果查询 code ${out.code}: ${out.msg || "—"}，共 ${out.outputs.length} 个文件`},
],
}
: prev,
);
await reloadTasks();
return;
}
setActive((prev) =>
prev?.recordId === cur.recordId && prev.phase === "polling"
? {
...prev,
statusText: st.rhStatus? `RunningHub 状态：${st.rhStatus}`: "等待 RunningHub 状态…",
log: [...prev.log.slice(-29), { t: nowTime(), text: line}],
}
: prev,
);
} catch (err) {
if (!cancelled) {
setActive((prev) =>
prev?.recordId === active.recordId && prev.phase === "polling"
? {...prev, log: [...prev.log.slice(-29), { t: nowTime(), text: `状态查询出错：${err instanceof Error? err.message: String(err)}`}]}
: prev,
);
}
} finally {
pollBusy.current = false;
}
};
const immediate = setTimeout(tick, 1200);
const interval = setInterval(tick, 5000);
return () => {
cancelled = true;
clearTimeout(immediate);
clearInterval(interval);
};
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [active?.taskId, active?.phase]);

async function cancelTask(id: number, taskId: string) {
  if (cancelRequest.current !== null) return;
  const key = taskId.startsWith("mock-") ? "" : readRhKey().trim();
  if (!taskId.startsWith("mock-") && key.length < 8) {
    setCancelError({ id, message: "请在 API 设置中填写提交任务时使用的 RunningHub API Key。" });
    return;
  }
  cancelRequest.current = id;
  setCancellingId(id);
  setCancelError(null);
  try {
    const { task } = await api.cancelTask(id, key);
    setTasks((previous) => previous.map((row) => row.id === id ? task : row));
    setActive((previous) => previous?.recordId === id ? {
      ...previous, phase: "cancelled", statusText: "已取消", outputs: task.outputs, log: task.log,
    } : previous);
  } catch (error) {
    setCancelError({ id, message: error instanceof Error ? error.message : String(error) });
  } finally {
    cancelRequest.current = null;
    setCancellingId(null);
  }
}

async function refreshHistoryTask(row: Task) {
const taskIsMock = Boolean(row.rhTaskId?.startsWith("mock-"));
if (!row.rhTaskId) return;
if (!taskIsMock && rhKey.trim().length < 8) {
setTasksError("先在右上角「API 设置」里填好 RunningHub API Key，才能刷新这条任务。");
return;
}
setRefreshingId(row.id);
try {
await api.refreshTask(row.id, { apiKey: taskIsMock ? "" : rhKey.trim(), mock: taskIsMock});
await reloadTasks();
} catch (err) {
setTasksError(err instanceof Error? err.message: String(err));
} finally {
setRefreshingId(null);
}
}

function restoreTask(row: Task) {
const back = (p: string) =>
p.replace(/<Picture (\d+)>/g, "@图片$1").replace(/<Video (\d+)>/g, "@视频$1").replace(/<Audio (\d+)>/g, "@音频$1");
const parts = row.promptParts && row.promptParts.length > 0? row.promptParts: [row.prompt];
setDuration(row.durationSec);
setAspect((row.aspect as Aspect) || "16:9");
setDrafts([back(parts[0] || ""), back(parts[1] || "")]);
setMegapixels(row.megapixels || "1");
setShot(row.assetIds ?? []);
setProjectName(row.projectName || "");
setShotName(row.shotName || "");
setHistoryOpen(false);
const missing = (row.assetIds ?? []).some((id) => !assets.some((asset) => asset.id === id));
setNotice(`已从任务 #${row.id} 恢复提示词与参数（${row.durationSec} 秒 · ${row.aspect}）。${missing ? "有原素材已删除，请检查草稿中的素材编号。" : ""}`);
window.scrollTo({ top: 0, behavior: "smooth"});
}

function selectHistoryTask(row: Task) {
  setActive({
    recordId: row.id,
    taskId: row.rhTaskId || "",
    workflowName: row.workflowName,
    phase: canCancel(row) ? "polling" : row.status === "success" || row.status === "cancelled" ? row.status : "failed",
    statusText: canCancel(row) ? row.lastMessage : row.status === "success" && row.deletedOutputFiles?.length && !row.outputs.length ? "成片已删除" : taskStatusText[row.status],
    outputs: row.outputs,
    log: row.log || [],
  });
  setHistoryOpen(false);
}

const filteredTasks = useMemo(() => {
const q = taskSearch.trim().toLowerCase();
if (!q) return tasks;
return tasks.filter(
(t) =>
t.prompt.toLowerCase().includes(q) ||
[t.projectName, t.shotName].some((name) => name?.toLowerCase().includes(q)) ||
t.workflowName.toLowerCase().includes(q) ||
(t.rhTaskId || "").toLowerCase().includes(q),
);
}, [tasks, taskSearch]);

const selectedTask = active
? tasks.find((t) => t.id === active.recordId) || null
: null;

  const latestOutput = tasks.find((task) => task.status === "success" && task.outputs.length > 0);
  const previewOutputs = active?.outputs ?? latestOutput?.outputs ?? [];
  const previewTaskId = active?.recordId ?? latestOutput?.id;
  const previewAspect = active ? selectedTask?.aspect ?? aspect : latestOutput?.aspect ?? aspect;

  return (
    <div>
      {createPortal(<>
        <button type="button" className="site-header-button" aria-haspopup="dialog" onClick={() => setHistoryOpen(true)}>生成记录</button>
        <button type="button" className="site-header-button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
          <span className="settings-icon" aria-hidden="true">⚙</span> API 设置
          <span id="keyState" className={rhKey.trim() ? "saved" : ""}>{rhKey.trim() ? "已保存" : "未设置"}</span>
        </button>
      </>,
        document.getElementById("rh-workbench-actions")!,
      )}

      <main className="workspace">
        <section className="composer" aria-label="编辑">
          <div className="section-heading">
            <h1>新建镜头</h1>
            <div className="shot-fields">
              <input aria-label="项目名" placeholder="项目名" maxLength={80} value={projectName} onChange={(e) => setProjectName(e.target.value)} />
              <span aria-hidden="true">/</span>
              <input aria-label="镜头名" placeholder="镜头名" maxLength={80} value={shotName} onChange={(e) => setShotName(e.target.value)} />
            </div>
          </div>

          <div className="controls">
            <div className="segmented" role="group" aria-label="镜头时长">
              <button type="button" aria-pressed={mode === "single"} onClick={() => setDuration(15)}>15 秒</button>
              <button type="button" aria-pressed={mode === "double"} onClick={() => setDuration(30)}>30 秒</button>
              <button type="button" aria-pressed={mode === "long"} onClick={() => setDuration(45)}>长视频</button>
            </div>
            <select aria-label="生成模式" value={route} onChange={(e) => setDuration(e.target.value === "yz" ? 15 : 30)}>
              <option value="yz">文武双全</option>
              <option value="mc">连续生成</option>
            </select>
            <select
              value={aspect}
              onChange={(e) => setAspect(e.target.value as Aspect)}
              aria-label="画幅"
            >
              {ASPECTS.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
          </div>
          <div className="mode-meta">
            <span>{aspect} · {mode === "double" ? "两段各 15 秒" : `${duration} 秒`}</span>
            {mode !== "double" && <label className="duration-control">时长
              <input type="number" min={mode === "single" ? 1 : 16} max={mode === "single" ? 15 : 600}
                value={duration} aria-label="时长秒数"
                onChange={(e) => setDuration(Math.max(mode === "single" ? 1 : 16, Math.min(mode === "single" ? 15 : 600, Math.trunc(Number(e.target.value)) || 1)))} />
              秒</label>}
          </div>
          {route === "yz" && (
            <div className="advanced" style={{ marginTop: 8 }}>
              <label>
                分辨率
                <select value={megapixels} onChange={(e) => setMegapixels(e.target.value)} style={{ marginLeft: 6 }}>
                  <option value="0.4">0.4 MP（快速）</option>
                  <option value="1">1 MP（标准）</option>
                  <option value="2">2 MP（更高清，更慢）</option>
                </select>
              </label>
            </div>
          )}

          <section className="materials" aria-labelledby="materials-title">
            <div className="section-heading">
              <h2 id="materials-title">参考素材</h2>
              <button type="button" className="flat" aria-haspopup="dialog" onClick={() => setLibraryOpen(true)}>从素材库选择</button>
            </div>
            <div className={`asset-rail ${shotAssets.length ? "" : "empty-rail"}`}>
              {shotAssets.length > 0 && (
                <div className="asset-track" aria-label="本镜头已添加的素材">
                  {shotAssets.map((asset, index) => (
                    <div className="asset-card" key={asset.id}>
                      <button type="button" className="asset-media" data-kind={asset.kind}
                        onClick={() => setPreviewAsset(asset)} aria-label={`预览 ${asset.name}`}>
                        {asset.kind === "image" ? <img src={assetFileUrl(asset)} alt="" />
                          : asset.kind === "video" ? <video src={assetFileUrl(asset) + "#t=0.1"} muted preload="metadata" />
                          : <span className="audio-note" aria-hidden="true">♫</span>}
                      </button>
                      <button type="button" className="asset-name" onClick={() => setPreviewAsset(asset)} title={asset.name}>{asset.name}</button>
                      <span className="asset-role">{tokenFor(asset)?.slice(1)}</span>
                      <div className="asset-actions">
                        <button type="button" disabled={index === 0} onClick={() => moveShot(asset.id, -1)} aria-label={`前移 ${asset.name}`}>←</button>
                        <button type="button" disabled={index === shotAssets.length - 1} onClick={() => moveShot(asset.id, 1)} aria-label={`后移 ${asset.name}`}>→</button>
                        <button type="button" onClick={() => removeFromShot(asset.id)} aria-label={`从镜头移除 ${asset.name}`}>×</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" className="add-asset" onClick={() => setLibraryOpen(true)}><span aria-hidden="true">+</span>添加素材</button>
            </div>
            <p className="microcopy">{pastingImages ? "正在添加剪贴板图片…" : "支持 Ctrl+V 粘贴图片 · " + (route === "mc" ? "连续生成可使用 1 张参考图。" : "图片最多 9 张 / 视频最多 3 段 / 音频最多 3 段")}</p>
          </section>

          {/* 提示词编辑 */}
          <div className="writing">
            <div className="section-heading">
              <h2>提示词</h2>
              <button type="button" className="flat" onClick={() => setPreviewOpen(true)}>预览发送内容</button>
            </div>
            <div className={`parts${mode === "double" ? " split" : ""}`}>
              {Array.from({ length: mode === "double" ? 2 : 1 }, (_, index) => drafts[index] || "").map((draft, idx) => (
                <div key={idx}>
                  <div className="part-head">
                    <span className="part-label">
                      {mode === "double" ? (idx === 0 ? "第一段 · 前 15 秒" : "第二段 · 后 15 秒") : ""}
                    </span>
                    <span className="editor-actions">
                      {idx === 0 && mode !== "long" && <button
                        type="button"
                        className="flat"
                        id="polish-prompt"
                        onClick={() => void handlePolish()}
                        disabled={polishBusy}
                        aria-label={mode === "double" ? "AI 润色两段提示词" : "AI 润色"}
                      >
                        {polishBusy ? "润色中…" : "AI 润色"}
                      </button>}
                      <button type="button" className="flat" onClick={() => void pasteInto(idx)}>粘贴</button>
                      <button type="button" className="flat" onClick={() => setDrafts((prev) => prev.map((d, i) => (i === idx ? "" : d)))}>清空</button>
                    </span>
                  </div>
                  <div style={{ position: "relative" }}>
                    <div
                      ref={(el) => {
                        editorRefs.current[idx] = el;
                      }}
                      className={`editor${draft ? "" : " is-empty"}`}
                      contentEditable
                      suppressContentEditableWarning
                      role="textbox"
                      aria-multiline="true"
                      spellCheck={false}
                      aria-controls={mention?.part === idx ? `rh-mentions-${idx}` : undefined}
                      onBlur={() => setMention(null)}
                      onClick={(e) => {
                        const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-reference]");
                        if (!chip) return;
                        const range = document.createRange();
                        range.selectNode(chip);
                        const selection = window.getSelection();
                        selection?.removeAllRanges();
                        selection?.addRange(range);
                        const offsets = promptSelection(e.currentTarget);
                        setMention({ part: idx, ...offsets, query: "", index: 0 });
                      }}
                      onInput={(e) => {
                        const value = readPrompt(e.currentTarget);
                        setDrafts(prev => prev.map((draft, i) => i === idx ? value : draft));
                        if (!composition.current) detectMention(idx, value, promptSelection(e.currentTarget).end);
                      }}
                      onCompositionStart={() => { composition.current = true; }}
                      onCompositionEnd={(e) => {
                        composition.current = false;
                        const value = readPrompt(e.currentTarget);
                        setDrafts(prev => prev.map((draft, i) => i === idx ? value : draft));
                        detectMention(idx, value, promptSelection(e.currentTarget).end);
                      }}
                      onPaste={(e) => {
                        e.preventDefault();
                        const files = window.ImageClipboard.filesFrom(e.clipboardData);
                        if (files.length) {
                          void pasteImages(files);
                          return;
                        }
                        document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
                      }}
                      onCopy={(e) => {
                        const { start, end } = promptSelection(e.currentTarget);
                        if (start === end) return;
                        e.preventDefault();
                        e.clipboardData.setData("text/plain", readPrompt(e.currentTarget).slice(start, end));
                      }}
                      onCut={(e) => {
                        const { start, end } = promptSelection(e.currentTarget);
                        if (start === end) return;
                        e.preventDefault();
                        e.clipboardData.setData("text/plain", readPrompt(e.currentTarget).slice(start, end));
                        document.execCommand("delete");
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || mention?.part !== idx) return;
                        if (e.key === "Escape") { e.preventDefault(); setMention(null); }
                        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                          e.preventDefault();
                          const next = (mentionIndex + (e.key === "ArrowDown" ? 1 : -1) + mentionCount) % mentionCount;
                          setMention({ ...mention, index: next });
                          document.getElementById(`rh-mention-${idx}-${next}`)?.scrollIntoView({ block: "nearest" });
                        }
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (mentionAssets[mentionIndex]) insertMention(idx, mentionAssets[mentionIndex]);
                          else openMentionLibrary();
                        }
                      }}
                      data-placeholder={
                        mode === "double" && idx === 1
                          ? "第二段：从第一段结尾的状态继续往前演，不要重复第一段的动作和台词。输入 @ 可插入镜头素材…"
                          : "写下画面、动作、镜头与台词…输入 @ 可插入镜头素材，例如 @图片1。"
                      }
                      aria-label={mode === "double" ? `提示词第 ${idx + 1} 段` : "提示词"}
                    />
                    {mention?.part === idx && createPortal(
                      <div ref={mentionMenu} className="mentions" id={`rh-mentions-${idx}`} role="listbox" aria-label="插入参考素材"
                        onPointerDown={(e) => e.preventDefault()}>
                        <div className="mention-title">插入参考素材</div>
                        {mentionAssets.length === 0 && <div className="mention-title">没有匹配的可用素材。</div>}
                        {mentionAssets.map((a, index) => (
                          <button
                            key={a.id}
                            type="button"
                            className="mention-choice"
                            id={`rh-mention-${idx}-${index}`}
                            role="option"
                            aria-selected={index === mentionIndex}
                            onClick={() => insertMention(idx, a)}
                          >
                            <span className="mention-icon">{a.kind === "image" ? <img src={assetFileUrl(a)} alt="" /> : a.kind === "video" ? "▶" : "♪"}</span>
                            <span>{tokenFor(a) ? `${tokenFor(a)} · ` : ""}{a.name}</span>
                            <small>{CATEGORY_LABEL[a.category]}</small>
                          </button>
                        ))}
                        <button type="button" className="mention-choice" id={`rh-mention-${idx}-${mentionAssets.length}`}
                          role="option" aria-selected={mentionIndex === mentionAssets.length} onClick={openMentionLibrary}>
                          <span className="mention-icon">+</span><span>从素材库选择或上传</span>
                        </button>
                      </div>,
                      document.body,
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="polish-feedback">
              {shotCounts.image > 0 && mode !== "long" && <p className="microcopy">润色会发送已选的 {shotCounts.image} 张参考图。</p>}
              {undoStack.length > 0 && (
                <button type="button" className="flat" id="undo-polish" onClick={undoPolish}>撤销润色</button>
              )}
              {mode === "long" && <span className="microcopy">AI 润色只支持 15 秒档与 30 秒档；当前 {duration} 秒请用 30 秒档或自行编辑。</span>}
            </div>
            {polishStatus && <p className="microcopy" role="status">{polishStatus}</p>}
            {polishError && <p className="error" id="polish-status" role="alert">{polishError}</p>}
            {invalidMentions.length > 0 && (
              <p className="error" role="alert">无效引用：{invalidMentions.join("、")}（对应素材不在镜头里，提交前请处理）。</p>
            )}
            {draftSavedAt && <p className="microcopy">{draftSavedAt}</p>}
          </div>

          {/* 发起调用 */}
          <div className="actions">
            <button
              type="button"
              className="primary"
              onClick={() => void handleCreate()}
              disabled={submitting || pastingImages}
            >
              <span aria-hidden="true">▶</span> {submitting ? (submitStep || "正在发送…") : "生成视频"}
            </button>
            <span className="cost">
              {mockMode ? "模拟测试" : "按 RunningHub 工作流计费"}
            </span>
            {formError && <p role="alert" className="error" id="notice">{formError}</p>}
            {notice && <p id="notice" role="status">{notice}</p>}
          </div>

        </section>

        {/* 右侧：预览与任务记录 */}
        <aside className="preview" aria-label="预览与记录">
          <div className="section-heading">
            <h2>成片预览</h2>
            {previewOutputs.length === 1 && <a className="flat"
              href={previewOutputs[0].localFile && previewTaskId ? outputUrl(previewTaskId, previewOutputs[0].localFile) : previewOutputs[0].fileUrl}
              download>下载成片</a>}
          </div>
          <div className="viewer">
            <div className={`frame ${previewAspect === "9:16" || previewAspect === "3:4" ? "portrait" : ""} ${previewOutputs.length === 0 ? "empty" : ""}`}>
              {previewOutputs.length === 0 ? (
                <div>
                  <strong>{active?.statusText || "等待成片"}</strong>
                  <p className="microcopy">生成完成后在这里播放</p>
                </div>
              ) : (
                previewOutputs.map((o, i) =>
                  o.fileType.startsWith("image") ? (
                    <img key={i} src={o.localFile && previewTaskId ? outputUrl(previewTaskId, o.localFile) : o.fileUrl} alt={`成片 ${i + 1}`} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                  ) : (
                    <video
                      key={i}
                      src={o.localFile && previewTaskId ? outputUrl(previewTaskId, o.localFile) : o.fileUrl}
                      controls
                      playsInline
                    />
                  ),
                )
              )}
            </div>
          </div>
          <div className="preview-details">
            {active && (
              <>
                <p>{active.workflowName}</p>
                {active.taskId && <p className="error" style={{ color: "var(--muted)" }}>taskId {active.taskId}</p>}
                {active.phase === "polling" && <p>{cancellingId === active.recordId ? "正在等待取消回执…" : "每 5 秒自动查询一次状态，生成通常需要几分钟。"}</p>}
                {cancelError?.id === active.recordId && <p className="error" role="status">{cancelError.message}</p>}
              </>
            )}
            {previewOutputs.length > 0 && previewOutputs.some((o) => o.tempOnly) && (
              <p className="error">提示：有成片只保存了临时链接（未下载到本地），链接可能过期；成功后请尽快下载。</p>
            )}
            {previewOutputs.length > 0 && previewOutputs.every((o) => !o.tempOnly) && (
              <p>成片已保存到本项目数据目录，刷新后仍可播放与下载。</p>
            )}
            <div className="job-controls">
              {active?.phase === "polling" && active.taskId && (
                <button type="button" className="outline" disabled={cancellingId !== null}
                  onClick={() => void cancelTask(active.recordId, active.taskId)}>
                  {cancellingId === active.recordId ? "正在取消…" : "取消生成"}
                </button>
              )}
              {previewOutputs.length > 1 && previewOutputs.map((o, i) => (
                <a
                  key={i}
                  className="outline"
                  href={o.localFile && previewTaskId ? outputUrl(previewTaskId, o.localFile) : o.fileUrl}
                  download
                  target="_blank"
                  rel="noreferrer"
                >
                  下载成片 {previewOutputs.length > 1 ? i + 1 : ""}
                </a>
              ))}
            </div>
          </div>

          {tasks.length > 0 && (
            <div className="recent">
              <h3>最近生成</h3>
              {tasks.slice(0, 4).map((row) => <button key={row.id} type="button" className="job-row"
                aria-current={active?.recordId === row.id} onClick={() => selectHistoryTask(row)}>
                <span>{row.shotName || row.prompt.slice(0, 45)}</span>
                <span>{taskStatusText[row.status]}</span>
              </button>)}
            </div>
          )}
        </aside>
      </main>
      {historyOpen && (
          <WorkbenchDialog title="生成记录" className="large-dialog" onClose={() => setHistoryOpen(false)}>
            <div className="section-heading">
              <h2>生成记录</h2>
              <button type="button" className="flat close" aria-label="关闭" onClick={() => setHistoryOpen(false)}>×</button>
            </div>
            <input
              id="job-search"
              type="search"
              value={taskSearch}
              onChange={(e) => setTaskSearch(e.target.value)}
              placeholder="搜索提示词 / 工作流 / taskId…"
              aria-label="搜索调用记录"
            />
            {tasksError && <p className="error">{tasksError}</p>}
            {filteredTasks.length === 0 && <p className="microcopy" style={{ marginTop: 8 }}>还没有调用记录。</p>}
            <div className="history-list">
              {filteredTasks.map((row) => (
                <div key={row.id} style={{ borderBottom: "1px solid var(--line)", padding: "10px 0" }}>
                  <button
                    type="button"
                    className="job-row"
                    aria-current={active?.recordId === row.id}
                    onClick={() => selectHistoryTask(row)}
                  >
                    <span>{row.projectName || "本地项目"} / {row.shotName || "未命名镜头"} · {row.durationSec}s</span>
                    <span>
                      <span className={`status-dot ${row.status}`} />
                      {taskStatusText[row.status]}
                    </span>
                  </button>
                  <p className="microcopy" style={{ marginTop: 4 }}>{row.prompt.slice(0, 120)}{row.prompt.length > 120 ? "…" : ""}</p>
                  <p className="microcopy">
                    {new Date(row.createdAt).toLocaleString("zh-CN", { hour12: false })}
                    {row.rhTaskId ? ` · taskId ${row.rhTaskId}` : ""}
                  </p>
                  {row.lastMessage && <p className="microcopy">RunningHub：{row.lastMessage}</p>}
                  <div className="job-controls">
                    <button type="button" className="flat" onClick={() => restoreTask(row)}>恢复提示词与参数</button>
                    {canCancel(row) && (
                      <button type="button" className="flat" disabled={cancellingId !== null}
                        onClick={() => void cancelTask(row.id, row.rhTaskId!)}>
                        {cancellingId === row.id ? "正在取消…" : "取消生成"}
                      </button>
                    )}
                    {row.rhTaskId && row.status !== "success" && row.status !== "cancelled" && (
                      <button
                        type="button"
                        className="flat"
                        disabled={refreshingId === row.id}
                        onClick={() => void refreshHistoryTask(row)}
                      >
                        {refreshingId === row.id ? "刷新中…" : "刷新状态"}
                      </button>
                    )}
                    {row.outputs.map((o, i) => (
                      <a
                        key={i}
                        className="flat"
                        href={o.localFile ? outputUrl(row.id, o.localFile) : o.fileUrl}
                        download
                        target="_blank"
                        rel="noreferrer"
                      >
                        下载{o.tempOnly ? "（临时链接）" : ""}
                      </a>
                    ))}
                  </div>
                  {cancelError?.id === row.id && <p className="error" role="status">{cancelError.message}</p>}
                </div>
              ))}
            </div>
          </WorkbenchDialog>
      )}

      {libraryOpen && (
        <WorkbenchDialog title="素材库" className="large-dialog" onClose={closeLibrary}>
          <div className="section-heading">
            <h2>素材库</h2>
            <button type="button" className="flat close" aria-label="关闭" onClick={closeLibrary}>×</button>
          </div>
          <div className="library-categories" role="group" aria-label="素材分类">
            {(Object.keys(CATEGORY_LABEL) as Category[]).map((category) => (
              <button key={category} type="button" aria-pressed={libTab === category}
                onClick={() => { setLibTab(category); setAssetsError(null); }}>
                {CATEGORY_LABEL[category]}
              </button>
            ))}
          </div>
          <div className="library-tools">
            <input type="search" value={libSearch} onChange={(e) => setLibSearch(e.target.value)}
              placeholder="按名称搜索" aria-label="搜索当前分类" />
            <button type="button" className="outline" onClick={() => document.getElementById("rh-library-upload")?.click()}>
              上传{CATEGORY_LABEL[libTab]}素材
            </button>
            <input type="file" id="rh-library-upload" hidden multiple
              accept={libTab === "video" ? "video/*" : libTab === "audio" ? "audio/*" : "image/*"}
              onChange={(e) => { void handleUpload(libTab, e.target.files); e.target.value = ""; }} />
          </div>
          {assetsError && <p className="error" role="alert">{assetsError}</p>}
          <div className="library-list">
            {filteredAssets.length === 0 && <p className="microcopy">{libSearch ? "没有匹配的素材" : `暂无${CATEGORY_LABEL[libTab]}素材`}</p>}
            {filteredAssets.map((asset) => (
              <div className="library-row" key={asset.id}>
                <button type="button" className="flat" onClick={() => setPreviewAsset(asset)}>
                  {asset.kind === "image" ? "▧" : asset.kind === "video" ? "▶" : "♫"} {asset.name}
                </button>
                <div className="library-actions">
                  <button type="button" className="outline" disabled={!libraryMention.current && shot.includes(asset.id)}
                    onClick={() => chooseLibraryAsset(asset)}>
                    {libraryMention.current ? "插入引用" : shot.includes(asset.id) ? "已添加" : "添加"}
                  </button>
                  <button type="button" className="outline"
                    onClick={() => { setRenameAsset(asset); setRenameName(asset.name); setRenameCategory(asset.category); }}>编辑</button>
                  <button type="button" className="outline destructive" aria-label={`删除 ${asset.name}`}
                    onClick={() => { setDeleteAsset(asset); setDeleteError(null); }}>删除</button>
                </div>
              </div>
            ))}
          </div>
        </WorkbenchDialog>
      )}

      {/* API 设置对话框 */}
      {settingsOpen && (
        <SettingsDialog
          rhKey={rhKey}
          onRhKey={(k) => {
            setRhKey(k);
            saveRhKey(k);
          }}
          polishCfg={polishCfg}
          onPolishCfg={(c) => {
            setPolishCfg(c);
            savePolishConfig(c);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* 发送内容预览 */}
      {previewOpen && (
        <WorkbenchDialog className="large-dialog" title="发送内容预览" onClose={() => setPreviewOpen(false)}>
          <div className="section-heading">
            <h2>发送内容预览</h2>
            <button type="button" className="flat close" onClick={() => setPreviewOpen(false)} aria-label="关闭">×</button>
          </div>
          <p className="microcopy">
            {route === "yz"
              ? `将调用「${YZ_NAME}」（workflowId ${workflowId}），单段 ${duration} 秒。`
              : `将调用「${MC_NAME}」（workflowId ${workflowId}），${segCount} 段 × 15 秒串联，总计 ${duration} 秒。`}
            @ 引用在提交时转成 &lt;Picture N&gt; / &lt;Video N&gt; / &lt;Audio N&gt;。
          </p>
          {compiledPrompts.map((p, i) => (
            <div key={i} style={{ marginTop: 12 }}>
              <p className="part-label">{mode === "double" ? (i === 0 ? "第一段 · 00:00–00:15" : "第二段 · 00:15–00:30") : "最终提示词"}</p>
              <div id="compiled-prompt">{p || "（空）"}</div>
            </div>
          ))}
          {route === "mc" && (
            <div className="prompt-notes" style={{ marginTop: 12 }}>
              <strong>分段时间</strong>
              {segRanges.map((r, i) => (
                <span key={i}>
                  第 {i + 1} 段 {r.start}–{r.end} 秒（{i === 0 ? "shot" : "context"}）：{i === 0 ? "第一段草稿" : mode === "double" ? "第二段草稿" : "沿用草稿（加承接前缀）"}
                </span>
              ))}
            </div>
          )}
          <table className="mapping-table" style={{ marginTop: 12 }}>
            <thead>
              <tr><th>引用</th><th>素材</th><th>提交时映射</th><th>RunningHub 文件</th></tr>
            </thead>
            <tbody>
              {mappingRows().length === 0 && (
                <tr><td colSpan={4}>镜头里没有素材，本次为纯文生视频。</td></tr>
              )}
              {mappingRows().map((r) => (
                <tr key={r.asset.id}>
                  <td>{r.token}</td>
                  <td>{r.asset.name}</td>
                  <td>{r.slot}</td>
                  <td>{r.rh || "提交时上传"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="dialog-actions">
            <button type="button" className="outline" onClick={() => setPreviewOpen(false)}>关闭</button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setPreviewOpen(false);
                void handleCreate();
              }}
              disabled={submitting}
            >
              确认并发出调用
            </button>
          </div>
        </WorkbenchDialog>
      )}

      {/* 素材预览 */}
      {previewAsset && (
        <WorkbenchDialog title="素材预览" onClose={() => setPreviewAsset(null)}>
          <div className="section-heading">
            <h2>{previewAsset.name}</h2>
            <button type="button" className="flat close" onClick={() => setPreviewAsset(null)} aria-label="关闭">×</button>
          </div>
          <div id="asset-preview">
            {previewAsset.kind === "image" && <img src={assetFileUrl(previewAsset)} alt={previewAsset.name} />}
            {previewAsset.kind === "video" && <video src={assetFileUrl(previewAsset)} controls playsInline />}
            {previewAsset.kind === "audio" && <audio src={assetFileUrl(previewAsset)} controls />}
          </div>
          <p className="microcopy" style={{ marginTop: 10 }}>
            {CATEGORY_LABEL[previewAsset.category]} · {previewAsset.originalName} · {(previewAsset.size / 1024).toFixed(0)} KB
            {previewAsset.rhFileName ? ` · RunningHub 文件：${previewAsset.rhFileName}` : " · 未上传到 RunningHub"}
          </p>
          <div className="dialog-actions">
            {previewAsset.kind === "image" && <button type="button" className="outline" onClick={() => {
              void window.ImageClipboard.copy(assetFileUrl(previewAsset)).then(
                () => setCopyImageStatus("已复制"), () => setCopyImageStatus("复制失败"),
              );
            }}>{copyImageStatus || "复制图片"}</button>}
            <button type="button" className="outline" onClick={() => { addToShot(previewAsset); setPreviewAsset(null); }}>添加到镜头</button>
            <button type="button" className="outline" onClick={() => setPreviewAsset(null)}>关闭</button>
          </div>
        </WorkbenchDialog>
      )}

      {/* 改名 / 改类 */}
      {renameAsset && (
        <WorkbenchDialog title="改名" onClose={() => setRenameAsset(null)}>
          <div className="section-heading">
            <h2>改名</h2>
            <button type="button" className="flat close" onClick={() => setRenameAsset(null)} aria-label="关闭">×</button>
          </div>
          <div className="field">
            <label>
              名称
              <input type="text" value={renameName} onChange={(e) => setRenameName(e.target.value)} style={{ width: "100%" }} />
            </label>
          </div>
          {renameAsset.kind === "image" && (
            <div className="field">
              <label>
                分类（仅图片可改类）
                <select value={renameCategory} onChange={(e) => setRenameCategory(e.target.value as Category)} style={{ width: "100%" }}>
                  <option value="character">人物</option>
                  <option value="background">背景</option>
                </select>
              </label>
            </div>
          )}
          <p className="microcopy">改名不影响已引用它的草稿 @ 编号（编号按镜头顺序算）。</p>
          <div className="dialog-actions">
            <button type="button" className="outline" onClick={() => setRenameAsset(null)}>取消</button>
            <button type="button" className="primary" onClick={() => void saveRename()}>保存</button>
          </div>
        </WorkbenchDialog>
      )}

      {/* 永久删除二次确认 */}
      {deleteAsset && (
        <WorkbenchDialog title="删除确认" onClose={() => setDeleteAsset(null)}>
          <div className="section-heading">
            <h2>永久删除素材？</h2>
            <button type="button" className="flat close" onClick={() => setDeleteAsset(null)} aria-label="关闭">×</button>
          </div>
          <p style={{ fontSize: 14, lineHeight: 1.6 }}>
            将永久删除「{deleteAsset.name}」（本地原文件与 RunningHub 文件引用一并清除）。
            这与「从镜头移除」不同：移除只影响当前镜头，文件还留在素材库。
          </p>
          <p className="microcopy">进行中任务引用的素材会被保护，无法删除；已完成任务的历史记录仍保留提示词，但素材预览将失效。</p>
          {deleteError && <p className="error" id="delete-asset-error">{deleteError}</p>}
          <div className="delete-asset-actions">
            <button type="button" className="outline" autoFocus onClick={() => setDeleteAsset(null)}>取消</button>
            <button type="button" className="outline destructive" onClick={() => void confirmDeleteAsset()}>确认永久删除</button>
          </div>
        </WorkbenchDialog>
      )}
    </div>
  );
}

function WorkbenchDialog({ title, className = "", onClose, children }: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`workbench-dialog ${className}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

function SettingsDialog(props: {
  rhKey: string;
  onRhKey: (k: string) => void;
  polishCfg: PolishConfig | null;
  onPolishCfg: (c: PolishConfig) => void;
  onClose: () => void;
}) {
  const [rh, setRh] = useState(props.rhKey);
  const [showRh, setShowRh] = useState(false);
  const [endpoint, setEndpoint] = useState(props.polishCfg?.endpoint || "");
  const [modelKey, setModelKey] = useState(props.polishCfg?.apiKey || "");
  const [showModelKey, setShowModelKey] = useState(false);
  const [model, setModel] = useState(props.polishCfg?.model || "");
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <WorkbenchDialog className="api-settings-dialog" title="API 设置" onClose={props.onClose}>
      <div className="section-heading">
        <h2>API 设置</h2>
        <button type="button" className="flat close" onClick={props.onClose} aria-label="关闭">×</button>
      </div>
      <p className="microcopy">
        两个服务各用各的凭据：RunningHub 生成用 <code>runninghub_api_key</code>；
        AI 润色复用总站模型调用器的 OpenAI 兼容配置（浏览器存储键 <code>{POLISH_CONFIG_KEY}</code>）。
        Key 只存在你的浏览器里，不会随任务记录、日志或导出发送到别处。
      </p>
      <div className="field">
        <label>
          RunningHub API Key
          <span className="secret-input" style={{ display: "flex", marginTop: 6 }}>
            <input
              type={showRh ? "text" : "password"}
              value={rh}
              onChange={(e) => setRh(e.target.value)}
              placeholder="粘贴 RunningHub API Key"
              autoComplete="off"
              style={{ flex: 1 }}
            />
            <button type="button" onClick={() => setShowRh((s) => !s)}>{showRh ? "隐藏" : "显示"}</button>
          </span>
        </label>
        <small>与总站「API 设置」共用同一份浏览器配置；生成请求只用它向 RunningHub 鉴权。</small>
      </div>
      <div className="field">
        <label>
          模型调用器 endpoint（OpenAI 兼容）
          <input type="text" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="例如 https://api.example.com/v1" style={{ width: "100%", marginTop: 6 }} />
        </label>
      </div>
      <div className="field">
        <label>
          模型调用器 API Key
          <span className="secret-input" style={{ display: "flex", marginTop: 6 }}>
            <input
              type={showModelKey ? "text" : "password"}
              value={modelKey}
              onChange={(e) => setModelKey(e.target.value)}
              placeholder="模型调用器的 Key（与 RunningHub 的 Key 不同）"
              autoComplete="off"
              style={{ flex: 1 }}
            />
            <button type="button" onClick={() => setShowModelKey((s) => !s)}>{showModelKey ? "隐藏" : "显示"}</button>
          </span>
        </label>
      </div>
      <div className="field">
        <label>
          模型
          <input type="text" value={model} onChange={(e) => setModel(e.target.value)} placeholder="例如 gpt-4o-mini" style={{ width: "100%", marginTop: 6 }} />
        </label>
      </div>
      {msg && <p className="settings-message" role="status">{msg}</p>}
      <div className="dialog-actions">
        <button type="button" className="outline" onClick={props.onClose}>取消</button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            props.onRhKey(rh.trim());
            if (endpoint.trim() && modelKey.trim() && model.trim()) {
              props.onPolishCfg({ endpoint: endpoint.trim(), apiKey: modelKey.trim(), model: model.trim() });
            }
            setMsg("已保存到浏览器本地存储。");
          }}
        >
          保存
        </button>
      </div>
    </WorkbenchDialog>
  );
}
