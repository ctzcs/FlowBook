import { isMyGo, onFileDrop } from "mygo-runtime";
import {
  AIService,
  AppService,
  FlowService,
  events,
  type AIConfig,
  type AIProviderPreset,
  type AppInfo,
  type Mistake,
  type NoteBlock,
  type ParkingItem,
  type PrincipleCard,
  type Project,
  type StoreSnapshot,
  type Task,
  type TaskStatus,
  type UpdateCheckResult,
  type UpdateProgressEvent,
} from "./mygo";
import { renderInlineMarkdown, renderMarkdownBlock, toggleChecklistLine } from "./markdown";
import {
  buildMonthGrid,
  buildYearHeatmap,
  escapeHtml,
  formatDateFriendly,
  formatTimeShort,
  getMonthRange,
  getWeekRange,
  parseYMD,
  shiftDays,
  todayStr,
} from "./utils";

type ViewName = "focus" | "principles" | "review" | "about";
type ReviewScope = "day" | "week" | "month";
type CalendarRange = "month" | "year";
type ReflectionKind = "insight" | "issue";
type DragGroup = "task" | "block" | "parking" | "principle";

interface AppState {
  view: ViewName;
  selectedDate: string;
  selectedProjectId: string; // "" = 全部项目
  principlesProjectFilter: string; // "" = 全部, "__global__" = 通用, or projectId
  editingPrincipleId: string | null;
  editingPrincipleColor: string;
  confirmDeletePrincipleId: string | null;
  promoteInsightId: string | null;
  calYear: number;
  calMonth: number;
  calRange: CalendarRange;
  reviewScope: ReviewScope;
  statsRangeAll: boolean; // false = current review period, true = all history
  statsFilterTag: string;
  editingReviewNote: boolean;
  aiSummarizing: boolean;
  aiConfig: AIConfig;
  aiPresets: AIProviderPreset[];
  aiTesting: boolean;
  aiTestStatus: string;
  showApiKey: boolean;
  reflectionKind: ReflectionKind;
  selectedMistakeTag: string;
  editingTaskId: string | null;
  editingBlockId: string | null;
  editingParkingId: string | null;
  editingMistakeId: string | null;
  addingSubtaskForId: string | null;
  collapsedTaskIds: Set<string>;
  collapsedBlockIds: Set<string>;
  showCarryover: boolean;
  pinned: boolean;
  compact: boolean;
  snapshot: StoreSnapshot;
  appInfo: AppInfo | null;
  updateCheck: UpdateCheckResult | null;
  updateChecking: boolean;
  updateProgress: UpdateProgressEvent | null;
  waitModalTaskId: string | null;
  showProjectModal: boolean;
  newProjectColor: string;
  confirmDeleteProjId: string | null;
  lightboxSrc: string | null;
  dataPkgBusy: boolean;
  dataPkgStatus: string;
  confirmReplaceImport: boolean;
  toastText: string | null;
}

const PROJECT_COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#06b6d4", "#ef4444"];

const NOTE_COLORS: Array<{ id: string; label: string; swatch: string }> = [
  { id: "yellow", label: "便签黄", swatch: "#facc15" },
  { id: "paper", label: "素白", swatch: "#e2e8f0" },
  { id: "blue", label: "浅蓝", swatch: "#60a5fa" },
  { id: "green", label: "青绿", swatch: "#34d399" },
  { id: "rose", label: "浅粉", swatch: "#fb7185" },
];

function noteColorClass(color?: string): string {
  switch (color) {
    case "paper":
    case "blue":
    case "green":
    case "rose":
      return `note-${color}`;
    default:
      return "note-yellow";
  }
}

function noteColorSwatch(color?: string): string {
  return NOTE_COLORS.find((c) => c.id === color)?.swatch ?? "#facc15";
}

function nextNoteColor(color?: string): string {
  const idx = NOTE_COLORS.findIndex((c) => c.id === color);
  const next = NOTE_COLORS[(idx + 1) % NOTE_COLORS.length];
  return next?.id ?? "yellow";
}

const now = new Date();

const state: AppState = {
  view: "focus",
  selectedDate: todayStr(),
  selectedProjectId: "",
  principlesProjectFilter: "",
  editingPrincipleId: null,
  editingPrincipleColor: "yellow",
  confirmDeletePrincipleId: null,
  promoteInsightId: null,
  calYear: now.getFullYear(),
  calMonth: now.getMonth(),
  calRange: "month",
  reviewScope: "day",
  statsRangeAll: false,
  statsFilterTag: "",
  editingReviewNote: false,
  aiSummarizing: false,
  aiConfig: {
    provider: "opencode-go",
    baseUrl: "https://opencode.ai/zen/go/v1",
    apiKey: "",
    model: "deepseek-v4-pro",
  },
  aiPresets: [],
  aiTesting: false,
  aiTestStatus: "",
  showApiKey: false,
  reflectionKind: "insight",
  selectedMistakeTag: "",
  editingTaskId: null,
  editingBlockId: null,
  editingParkingId: null,
  editingMistakeId: null,
  addingSubtaskForId: null,
  collapsedTaskIds: new Set<string>(),
  collapsedBlockIds: new Set<string>(),
  showCarryover: false,
  pinned: false,
  compact: false,
  snapshot: {
    projects: [],
    tasks: [],
    blocks: [],
    parking: [],
    mistakes: [],
    rules: [],
    notes: [],
    principles: [],
    customTags: [],
    dataPath: "",
  },
  appInfo: null,
  updateCheck: null,
  updateChecking: false,
  updateProgress: null,
  waitModalTaskId: null,
  showProjectModal: false,
  newProjectColor: "#3b82f6",
  confirmDeleteProjId: null,
  lightboxSrc: null,
  dataPkgBusy: false,
  dataPkgStatus: "",
  confirmReplaceImport: false,
  toastText: null,
};

let toastTimer: number | null = null;
let dragState: { group: DragGroup; id: string } | null = null;

function showToast(msg: string) {
  state.toastText = msg;
  render();
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toastText = null;
    render();
  }, 2400);
}

function getActiveProjects(): Project[] {
  return state.snapshot.projects.filter((p) => !p.archived);
}

function getProjectById(id?: string): Project | undefined {
  if (!id) return undefined;
  return state.snapshot.projects.find((p) => p.id === id);
}

function nextProjectId(currentId?: string): string {
  const projs = getActiveProjects();
  if (projs.length === 0) return "";
  if (!currentId) return projs[0]?.id ?? "";
  const idx = projs.findIndex((p) => p.id === currentId);
  if (idx < 0 || idx === projs.length - 1) return "";
  return projs[idx + 1]?.id ?? "";
}

function renderProjectBadge(
  projectId: string | undefined,
  targetType: string,
  itemId: string,
  showUnassigned = false,
): string {
  const proj = getProjectById(projectId);
  if (proj) {
    return `<span class="proj-mini-tag" data-action="cycle-project" data-target="${targetType}" data-id="${escapeHtml(itemId)}" title="点击切换所属项目"><span class="proj-dot" style="background:${escapeHtml(proj.color)}"></span>${escapeHtml(proj.name)}</span>`;
  }
  if (showUnassigned && state.snapshot.projects.length > 0) {
    return `<span class="proj-mini-tag" data-action="cycle-project" data-target="${targetType}" data-id="${escapeHtml(itemId)}" title="点击归属到某个项目">未归类</span>`;
  }
  return "";
}

async function refreshData() {
  try {
    state.snapshot = await FlowService.getSnapshot();
    if (state.selectedMistakeTag && !state.snapshot.customTags.includes(state.selectedMistakeTag)) {
      state.selectedMistakeTag = state.snapshot.customTags[0] ?? "";
    }
    if (state.selectedProjectId && !getProjectById(state.selectedProjectId)) {
      state.selectedProjectId = "";
    }
  } catch (err) {
    showToast(`加载数据失败：${String(err)}`);
  }
  render();
}

async function init() {
  try {
    const [snapshot, info, pinned, aiCfg, aiPresets] = await Promise.all([
      FlowService.getSnapshot(),
      AppService.getInfo(),
      AppService.isAlwaysOnTop(),
      AIService.getConfig(),
      AIService.getPresets(),
    ]);
    state.snapshot = snapshot;
    state.appInfo = info;
    state.pinned = pinned;
    state.aiConfig = aiCfg;
    state.aiPresets = aiPresets;
    state.selectedMistakeTag = snapshot.customTags[0] ?? "";
  } catch (err) {
    showToast(`初始化失败：${String(err)}`);
  }

  events.updateProgress.on((ev) => {
    state.updateProgress = ev;
    render();
  });
  events.updateStateChanged.on((info) => {
    state.appInfo = info;
    render();
  });
  events.navigateView.on((target) => {
    if (target === "focus" || target === "principles" || target === "review" || target === "about") {
      state.view = target;
      render();
    }
  });
  events.principlesChanged.on(async (changedId) => {
    if (state.editingPrincipleId) {
      if (state.editingPrincipleId === changedId) return;
      try {
        state.snapshot = await FlowService.getSnapshot();
      } catch {
        // Ignore transient sync errors while editing another card.
      }
      return;
    }
    await refreshData();
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.lightboxSrc) {
        state.lightboxSrc = null;
        render();
        return;
      }
      if (state.showProjectModal || state.waitModalTaskId || state.promoteInsightId) {
        state.showProjectModal = false;
        state.confirmDeleteProjId = null;
        state.waitModalTaskId = null;
        state.promoteInsightId = null;
        render();
        return;
      }
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey) {
      if (e.key === "1") {
        e.preventDefault();
        state.view = "focus";
        render();
      } else if (e.key === "2") {
        e.preventDefault();
        state.view = "principles";
        render();
      } else if (e.key === "3") {
        e.preventDefault();
        state.view = "review";
        render();
      } else if (e.key === ",") {
        e.preventDefault();
        state.view = "about";
        render();
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        state.view = "focus";
        render();
        document.getElementById("parking-input")?.focus();
      }
    }
  });

  // Paste screenshot / image directly into Markdown blocks or active methodology card (Ctrl+V)
  window.addEventListener("paste", async (e) => {
    const principleEditor = document.getElementById("active-principle-content") as HTMLTextAreaElement | null;
    if (state.view !== "focus" && !(state.view === "principles" && principleEditor)) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    let imageFile: File | null = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it && it.type.startsWith("image/")) {
        imageFile = it.getAsFile();
        if (imageFile) break;
      }
    }
    if (!imageFile) return;

    e.preventDefault();
    try {
      const base64 = await fileToBase64(imageFile);
      const url = await FlowService.saveImageBytes(imageFile.name || "paste.png", base64);
      if (state.view === "principles" && principleEditor) {
        const md = `![image](${url})`;
        const start = principleEditor.selectionStart;
        const end = principleEditor.selectionEnd;
        const val = principleEditor.value;
        const prefix = start > 0 && val[start - 1] !== "\n" ? "\n" : "";
        principleEditor.value = val.slice(0, start) + prefix + md + val.slice(end);
        const pos = start + prefix.length + md.length;
        principleEditor.setSelectionRange(pos, pos);
        showToast("图片已插入方法论卡片");
      } else {
        await insertMarkdownImage(url, "image");
      }
    } catch (err) {
      showToast(`粘贴图片失败：${String(err)}`);
    }
  });

  // Drag & drop local image files directly onto the window
  if (isMyGo()) {
    onFileDrop(async ({ paths }) => {
      if (state.view !== "focus" || !paths || paths.length === 0) return;
      const imgRe = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
      const imagePaths = paths.filter((p) => imgRe.test(p));
      if (imagePaths.length === 0) return;
      for (const p of imagePaths) {
        try {
          const url = await FlowService.importImageFile(p);
          const name = p.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "image";
          await insertMarkdownImage(url, name);
        } catch (err) {
          showToast(`导入图片失败：${String(err)}`);
        }
      }
    });
  }

  render();
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? "");
      const comma = res.indexOf(",");
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

async function insertMarkdownImage(url: string, alt: string) {
  const md = `![${alt}](${url})`;
  const activeEditor = document.getElementById("active-block-editor") as HTMLTextAreaElement | null;
  if (activeEditor && state.editingBlockId) {
    const start = activeEditor.selectionStart;
    const end = activeEditor.selectionEnd;
    const val = activeEditor.value;
    const prefix = start > 0 && val[start - 1] !== "\n" ? "\n" : "";
    const nextVal = val.slice(0, start) + prefix + md + val.slice(end);
    activeEditor.value = nextVal;
    const pos = start + prefix.length + md.length;
    activeEditor.setSelectionRange(pos, pos);
    autoSizeTextarea(activeEditor);
    const blk = state.snapshot.blocks.find((b) => b.id === state.editingBlockId);
    if (blk) {
      await FlowService.saveBlock(blk.id, blk.date, nextVal, blk.projectId ?? "", "", blk.parentId ?? "");
      state.snapshot = await FlowService.getSnapshot();
    }
    showToast("图片已插入区块");
    return;
  }

  await FlowService.saveBlock("", state.selectedDate, md, state.selectedProjectId, "", "");
  showToast("图片已添加到 Content");
  await refreshData();
}

function rankTags(list: Mistake[]): Array<{ tag: string; count: number; issueCount: number; insightCount: number }> {
  const map = new Map<string, { count: number; issueCount: number; insightCount: number }>();
  for (const m of list) {
    const cur = map.get(m.tag) ?? { count: 0, issueCount: 0, insightCount: 0 };
    cur.count++;
    if (m.kind === "insight") cur.insightCount++;
    else cur.issueCount++;
    map.set(m.tag, cur);
  }
  return Array.from(map.entries())
    .map(([tag, v]) => ({ tag, ...v }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

function getNoteContent(key: string): string {
  return state.snapshot.notes.find((n) => n.key === key)?.content ?? "";
}

function renderBrandLogoSVG(size: number, idSuffix: string): string {
  const bgId = `fb-bg-${idSuffix}`;
  const dotId = `fb-dot-${idSuffix}`;
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <linearGradient id="${bgId}" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#0f172a" />
          <stop offset="55%" stop-color="#1d4ed8" />
          <stop offset="100%" stop-color="#06b6d4" />
        </linearGradient>
        <linearGradient id="${dotId}" x1="27" y1="40" x2="27" y2="49" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#fef08a" />
          <stop offset="100%" stop-color="#f59e0b" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#${bgId})" stroke="rgba(255,255,255,0.18)" stroke-width="1.2" />
      <rect x="15.5" y="27.5" width="4.4" height="20" rx="2.2" fill="rgba(219,239,255,0.48)" />
      <rect x="15.5" y="15.5" width="33" height="7.6" rx="3.8" fill="#ffffff" />
      <rect x="23" y="28.5" width="25.5" height="7.6" rx="3.8" fill="rgba(238,247,255,0.9)" />
      <circle cx="27.2" cy="44.4" r="4.2" fill="url(#${dotId})" />
      <rect x="34.2" y="41.1" width="11.4" height="6.6" rx="3.3" fill="rgba(216,242,255,0.65)" />
    </svg>
  `;
}

function renderTitlebar(): string {
  const ver = state.appInfo?.version ? `v${state.appInfo.version}` : "v0.3.0";
  const hasUpdate = Boolean(state.appInfo?.availableVersion);

  return `
    <header class="titlebar">
      <div class="brand">
        <span class="brand-svg">${renderBrandLogoSVG(22, "nav")}</span>
        <span class="brand-name">FlowBook</span>
        <span class="ver-pill">${escapeHtml(ver)}</span>
      </div>
      <nav class="nav-tabs">
        <button class="nav-tab ${state.view === "focus" ? "active" : ""}" data-nav="focus">今日</button>
        <button class="nav-tab ${state.view === "principles" ? "active" : ""}" data-nav="principles">方法论</button>
        <button class="nav-tab ${state.view === "review" ? "active" : ""}" data-nav="review">日历与总结</button>
      </nav>
      <div class="title-actions">
        <button class="icon-btn" data-action="minimize-to-float" title="缩成桌面悬浮图标">
          ◉ 悬浮
        </button>
        <button class="icon-btn ${state.pinned ? "active" : ""}" data-action="toggle-pin" title="${state.pinned ? "已置顶固定（迷你模式下切走不自动收起）" : "置顶固定（未置顶时，迷你模式点击外部自动缩成悬浮图标）"}">
          ${state.pinned ? "📌 已置顶" : "📌 置顶"}
        </button>
        <button class="icon-btn ${state.compact ? "active" : ""}" data-action="toggle-compact" title="切换迷你模式">
          ${state.compact ? "⤢ 展开" : "⤡ 迷你"}
        </button>
        <button class="icon-btn ${state.view === "about" ? "active" : ""}" data-nav="about" title="AI 设置、关于与软件更新 (Ctrl+,)">
          ⚙ 设置${hasUpdate ? ` <span class="update-dot"></span>` : ""}
        </button>
      </div>
    </header>
  `;
}

function renderProjectOptions(selectedId: string): string {
  return [
    `<option value="" ${selectedId === "" ? "selected" : ""}>未归类</option>`,
    ...getActiveProjects().map(
      (p) => `<option value="${escapeHtml(p.id)}" ${selectedId === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`,
    ),
  ].join("");
}

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && sel.toString().trim().length > 0);
}

function clearInlineEdits() {
  state.editingTaskId = null;
  state.editingBlockId = null;
  state.editingParkingId = null;
  state.editingMistakeId = null;
}

function renderGoalTree(
  tasks: Task[],
  childrenByParent: Map<string, Task[]>,
  depth = 0,
): string {
  return tasks
    .map((t, idx) => {
      const isDone = t.status === "done";
      const isFocus = t.status === "focus";
      const isWaiting = t.status === "waiting";
      const isEditing = state.editingTaskId === t.id;
      const kids = childrenByParent.get(t.id) ?? [];
      const hasKids = kids.length > 0;
      const isCollapsed = state.collapsedTaskIds.has(t.id);
      const kidsDone = kids.filter((k) => k.status === "done").length;
      const prevSibling = idx > 0 ? tasks[idx - 1] : undefined;
      const showProj = depth === 0 && state.selectedProjectId === "";
      const addingChildHere = state.addingSubtaskForId === t.id;

      return `
        <div class="goal-node">
          <div class="goal-row status-${t.status} draggable-item" draggable="false" data-drag-group="task" data-drag-id="${t.id}" data-parent-id="${escapeHtml(t.parentId ?? "")}">
            <span class="drag-handle" title="按住拖动排序">⋮⋮</span>
            ${
              hasKids
                ? `<button type="button" class="collapse-btn" data-action="toggle-collapse-task" data-id="${t.id}" title="${isCollapsed ? "展开子任务" : "折叠子任务"}">${isCollapsed ? "▸" : "▾"}</button>`
                : `<span class="collapse-spacer"></span>`
            }
            <button
              class="goal-check ${isDone ? "checked" : ""}"
              data-action="toggle-done"
              data-id="${t.id}"
              title="${isDone ? "取消完成" : "标记完成"}"
            >${isDone ? "✓" : ""}</button>
            <div class="goal-content">
              ${
                isEditing
                  ? `<input id="active-task-editor" class="inline-edit-input" type="text" data-task-id="${t.id}" value="${escapeHtml(t.title)}" autocomplete="off" />`
                  : `<div class="goal-title-line">
                      <span class="goal-title editable-text" data-action="edit-task" data-id="${t.id}" title="点击修改">${renderInlineMarkdown(t.title)}</span>
                      ${hasKids ? `<span class="sub-progress">${kidsDone}/${kids.length}</span>` : ""}
                      ${showProj ? renderProjectBadge(t.projectId, "task", t.id, state.selectedProjectId === "") : ""}
                    </div>`
              }
              ${
                t.anchor
                  ? `<div class="goal-anchor">⏳ ${escapeHtml(t.anchor)}</div>`
                  : isWaiting
                    ? `<div class="goal-anchor">⏳ 等待外部结果中…</div>`
                    : ""
              }
            </div>
            <div class="goal-actions">
              <button class="btn btn-xs btn-ghost" data-action="open-add-subtask" data-id="${t.id}" title="添加子任务">+子</button>
              ${
                prevSibling && depth < 3
                  ? `<button class="btn btn-xs btn-ghost" data-action="indent-task" data-id="${t.id}" data-parent="${prevSibling.id}" title="缩进为上一项的子任务">↳</button>`
                  : ""
              }
              ${
                t.parentId
                  ? `<button class="btn btn-xs btn-ghost" data-action="outdent-task" data-id="${t.id}" title="提升到上一层级">↰</button>`
                  : ""
              }
              ${
                !isDone && !isFocus
                  ? `<button class="btn btn-xs btn-ghost" data-action="set-status" data-id="${t.id}" data-status="focus">聚焦</button>`
                  : ""
              }
              ${
                !isDone
                  ? `<button class="btn btn-xs btn-ghost" data-action="open-wait" data-id="${t.id}">${isWaiting ? "改锚点" : "挂起"}</button>`
                  : ""
              }
              <button class="btn btn-xs btn-ghost btn-danger" data-action="delete-task" data-id="${t.id}" title="删除">×</button>
            </div>
          </div>

          ${
            (!isCollapsed && hasKids) || addingChildHere
              ? `<div class="goal-children">
                  ${!isCollapsed && hasKids ? renderGoalTree(kids, childrenByParent, depth + 1) : ""}
                  ${
                    addingChildHere
                      ? `<form id="add-subtask-form" class="subtask-add-form" data-parent-id="${t.id}">
                          <input id="subtask-title-input" class="line-input" type="text" placeholder="+ 输入子任务，回车连续添加，Esc 结束…" autocomplete="off" />
                          <button type="submit" class="btn btn-xs btn-primary">添加</button>
                          <button type="button" class="btn btn-xs btn-ghost" data-action="close-add-subtask">取消</button>
                        </form>`
                      : ""
                  }
                </div>`
              : ""
          }
        </div>
      `;
    })
    .join("");
}

function renderNoteBlockTree(
  blocks: NoteBlock[],
  childrenByParent: Map<string, NoteBlock[]>,
  depth = 0,
): string {
  const showProj = depth === 0 && state.selectedProjectId === "";
  return blocks
    .map((b, idx) => {
      const isEditing = state.editingBlockId === b.id;
      const kids = childrenByParent.get(b.id) ?? [];
      const hasKids = kids.length > 0;
      const isCollapsed = state.collapsedBlockIds.has(b.id);
      const prevSibling = idx > 0 ? blocks[idx - 1] : undefined;
      const projBadge = showProj ? renderProjectBadge(b.projectId, "block", b.id, true) : "";

      return `
        <div class="block-node">
          <div class="md-block draggable-item ${isEditing ? "is-editing" : ""}" draggable="false" data-drag-group="block" data-drag-id="${b.id}" data-parent-id="${escapeHtml(b.parentId ?? "")}">
            <div class="block-gutter">
              <button type="button" class="block-plus" data-action="insert-block-after" data-id="${b.id}" title="在下方插入同级区块">+</button>
              <span class="drag-handle" title="按住拖动排序">⋮⋮</span>
              ${
                hasKids
                  ? `<button type="button" class="collapse-btn" data-action="toggle-collapse-block" data-id="${b.id}" title="${isCollapsed ? "展开子区块" : "折叠子区块"}">${isCollapsed ? "▸" : "▾"}</button>`
                  : `<span class="collapse-spacer"></span>`
              }
            </div>
            <div class="block-main">
              ${
                isEditing
                  ? `<textarea
                      id="active-block-editor"
                      class="block-editor"
                      data-block-id="${b.id}"
                      placeholder="输入 Markdown（# 标题、- [ ] 待办、> 引用、\`\`\`代码），Enter 新建下一块，Tab 缩进成子块…"
                    >${escapeHtml(b.content)}</textarea>`
                  : `<div class="block-render editable-text" data-action="edit-block" data-id="${b.id}">${renderMarkdownBlock(b.content, b.id)}</div>`
              }
            </div>
            <div class="block-meta ${showProj && b.projectId ? "has-proj" : ""}">
              ${projBadge}
              <div class="block-actions">
                <button type="button" class="btn btn-xs btn-ghost" data-action="add-child-block" data-id="${b.id}" title="添加嵌套子区块">+子</button>
                ${
                  prevSibling && depth < 4
                    ? `<button type="button" class="btn btn-xs btn-ghost" data-action="indent-block" data-id="${b.id}" data-parent="${prevSibling.id}" title="缩进为上一区块的子区块 (Tab)">↳</button>`
                    : ""
                }
                ${
                  b.parentId
                    ? `<button type="button" class="btn btn-xs btn-ghost" data-action="outdent-block" data-id="${b.id}" title="提升到上一层级 (Shift+Tab)">↰</button>`
                    : ""
                }
                <button type="button" class="btn btn-xs btn-ghost btn-danger" data-action="delete-block" data-id="${b.id}" title="删除区块">×</button>
              </div>
            </div>
          </div>
          ${
            !isCollapsed && hasKids
              ? `<div class="block-children">${renderNoteBlockTree(kids, childrenByParent, depth + 1)}</div>`
              : ""
          }
        </div>
      `;
    })
    .join("");
}

function renderParkingRow(p: ParkingItem): string {
  const isEditing = state.editingParkingId === p.id;
  const showProj = state.selectedProjectId === "";
  return `
    <div class="park-row draggable-item" draggable="false" data-drag-group="parking" data-drag-id="${p.id}">
      <span class="drag-handle" title="按住拖动排序">⋮⋮</span>
      <div class="park-main">
        ${
          isEditing
            ? `<input id="active-parking-editor" class="inline-edit-input" type="text" data-parking-id="${p.id}" value="${escapeHtml(p.content)}" autocomplete="off" />`
            : `<span class="park-text editable-text" data-action="edit-parking" data-id="${p.id}" title="点击修改">${renderInlineMarkdown(p.content)}</span>
               ${showProj ? renderProjectBadge(p.projectId, "parking", p.id, true) : ""}`
        }
      </div>
      <div class="park-actions">
        <button class="btn btn-xs btn-ghost" data-action="promote-parking" data-id="${p.id}" data-main="true" title="转入今日主线">→主线</button>
        <button class="btn btn-xs btn-ghost btn-danger" data-action="delete-parking" data-id="${p.id}" title="删除">×</button>
      </div>
    </div>
  `;
}

function renderFocusView(): string {
  const day = state.selectedDate;
  const projId = state.selectedProjectId;
  const activeProj = getProjectById(projId);

  const dayTasks = state.snapshot.tasks
    .filter((t) => t.date === day && (!projId || t.projectId === projId))
    .sort((a, b) => a.order - b.order);

  const dayTaskIds = new Set(dayTasks.map((t) => t.id));
  const childrenByParent = new Map<string, Task[]>();
  const rootTasks: Task[] = [];
  for (const t of dayTasks) {
    if (t.parentId && dayTaskIds.has(t.parentId)) {
      const list = childrenByParent.get(t.parentId) ?? [];
      list.push(t);
      childrenByParent.set(t.parentId, list);
    } else {
      rootTasks.push(t);
    }
  }

  const dayBlocks = state.snapshot.blocks
    .filter((b) => b.date === day && (!projId || b.projectId === projId))
    .sort((a, b) => a.order - b.order);

  const dayBlockIds = new Set(dayBlocks.map((b) => b.id));
  const blocksByParent = new Map<string, NoteBlock[]>();
  const rootBlocks: NoteBlock[] = [];
  for (const b of dayBlocks) {
    if (b.parentId && dayBlockIds.has(b.parentId)) {
      const list = blocksByParent.get(b.parentId) ?? [];
      list.push(b);
      blocksByParent.set(b.parentId, list);
    } else {
      rootBlocks.push(b);
    }
  }

  const activeParking = state.snapshot.parking
    .filter((p) => !p.archived && (!projId || p.projectId === projId))
    .sort((a, b) => a.order - b.order);

  const dayReflections = state.snapshot.mistakes.filter(
    (m) => m.date === day && (!projId || m.projectId === projId),
  );

  const prevUnfinished = projId
    ? state.snapshot.tasks
        .filter((t) => t.projectId === projId && !t.parentId && t.date < day && t.status !== "done" && t.status !== "dropped")
        .sort((a, b) => b.date.localeCompare(a.date))
    : [];

  const doneCount = dayTasks.filter((t) => t.status === "done").length;
  const customTags = state.snapshot.customTags;
  const activeProjects = getActiveProjects();
  const archivedCount = state.snapshot.projects.length - activeProjects.length;

  return `
    <div class="notebook-page">
      <div class="notebook-topbar">
        <div class="date-nav">
          <button class="btn btn-xs" data-action="shift-day" data-delta="-1">←</button>
          <span class="date-label">${escapeHtml(formatDateFriendly(day))}</span>
          <button class="btn btn-xs" data-action="shift-day" data-delta="1">→</button>
          ${day !== todayStr() ? `<button class="btn btn-xs btn-ghost" data-action="goto-today">今天</button>` : ""}
        </div>

        <div class="project-bar">
          <span class="proj-pill ${projId === "" ? "active" : ""}" data-action="select-project" data-id="">全部项目</span>
          ${activeProjects
            .map(
              (p) => `
            <span class="proj-pill ${projId === p.id ? "active" : ""}" data-action="select-project" data-id="${p.id}">
              <span class="proj-dot" style="background:${escapeHtml(p.color)}"></span>
              <span>${escapeHtml(p.name)}</span>
            </span>
          `,
            )
            .join("")}
          ${
            activeProj && activeProj.archived
              ? `<span class="proj-pill active" data-action="select-project" data-id="${activeProj.id}">
                   <span class="proj-dot" style="background:${escapeHtml(activeProj.color)}"></span>
                   <span>${escapeHtml(activeProj.name)} (已归档)</span>
                 </span>`
              : ""
          }
          <button type="button" class="btn btn-xs btn-ghost" data-action="open-project-modal" title="新建、查看已归档项目或管理项目">
            项目管理${archivedCount > 0 ? ` · ${archivedCount}归档` : ""}
          </button>
        </div>

        <div class="muted day-summary-count">
          主线 ${doneCount}/${dayTasks.length} · 沉淀 ${dayReflections.length}
        </div>
      </div>

      <div class="notebook-grid">
        <!-- 左侧：费曼笔记纸（主线目标 + Notion 式可拖动 Markdown 区块） -->
        <section class="notebook-sheet">
          <div class="sheet-header">
            <h2 class="sheet-title">
              主线目标
              ${activeProj ? `<span class="proj-mini-tag"><span class="proj-dot" style="background:${escapeHtml(activeProj.color)}"></span>${escapeHtml(activeProj.name)}</span>` : ""}
            </h2>
          </div>

          <div class="sheet-body">
            <form id="add-task-form" class="line-form">
              <input
                id="task-title-input"
                class="line-input"
                type="text"
                placeholder="+ 写下今天的主线目标，回车添加…"
                autocomplete="off"
              />
              ${
                projId === "" && state.snapshot.projects.length > 0
                  ? `<select id="task-proj-select" class="inline-proj-select" title="选择归属项目">${renderProjectOptions("")}</select>`
                  : ""
              }
            </form>

            ${
              rootTasks.length > 0
                ? `<div class="goal-list">${renderGoalTree(rootTasks, childrenByParent, 0)}</div>`
                : `<div class="empty-hint">${activeProj ? `「${escapeHtml(activeProj.name)}」今天还没有主线目标。` : "今天还没有主线目标，回车写下最关键的 1~3 件事。"}</div>`
            }

            ${
              prevUnfinished.length > 0
                ? `
              <div class="carryover-box">
                <div class="carryover-head">
                  <span class="muted">↪ 「${escapeHtml(activeProj?.name ?? "")}」还有 ${prevUnfinished.length} 条往日未完成进度</span>
                  <button class="btn btn-xs btn-ghost" data-action="toggle-carryover">${state.showCarryover ? "收起" : "查看 / 延续到今天"}</button>
                </div>
                ${
                  state.showCarryover
                    ? prevUnfinished
                        .slice(0, 6)
                        .map(
                          (pt) => `
                      <div class="carryover-row">
                        <span><span class="muted" style="margin-right:6px;">${escapeHtml(pt.date)}</span>${escapeHtml(pt.title)}</span>
                        <button class="btn btn-xs" data-action="carry-task-today" data-id="${pt.id}">延续到今天</button>
                      </div>
                    `,
                        )
                        .join("")
                    : ""
                }
              </div>
            `
                : ""
            }

            <div class="feynman-divider">
              <span class="feynman-label">Content</span>
              <div class="form-row" style="gap:4px;">
                <button class="btn btn-xs btn-ghost" data-action="pick-image" title="插入本地图片（也支持直接 Ctrl+V 粘贴截图或拖入图片）">🖼</button>
                <button class="btn btn-xs btn-ghost" data-action="add-empty-block" title="新建区块">+</button>
              </div>
            </div>

            <div class="block-list">
              ${renderNoteBlockTree(rootBlocks, blocksByParent, 0)}
            </div>

            <form id="quick-block-form" class="new-block-form">
              <input
                id="quick-block-input"
                class="line-input"
                type="text"
                placeholder="+ 输入 Markdown 回车新建区块（# 标题、- [ ] 待办、> 引用、\`\`\`代码）…"
                autocomplete="off"
              />
            </form>
          </div>
        </section>

        <!-- 右侧：想法暂存箱 + 思考与复盘 -->
        <div class="right-col">
          <section class="right-panel parking-panel">
            <div class="panel-header">
              <h2 class="sheet-title">想法暂存箱</h2>
              <span class="muted">Ctrl+K · 按项目归类</span>
            </div>
            <div class="panel-body">
              <form id="add-parking-form" class="line-form">
                <input
                  id="parking-input"
                  class="line-input"
                  type="text"
                  placeholder="+ 突发想法先放这里，不打断主线…"
                  autocomplete="off"
                />
                ${
                  projId === "" && state.snapshot.projects.length > 0
                    ? `<select id="parking-proj-select" class="inline-proj-select" title="归属项目">${renderProjectOptions("")}</select>`
                    : ""
                }
              </form>
              ${
                activeParking.length === 0
                  ? `<div class="empty-hint">${activeProj ? `「${escapeHtml(activeProj.name)}」暂无暂存想法` : "暂无暂存想法"}</div>`
                  : `<div class="stack" style="gap:5px;">${activeParking.map(renderParkingRow).join("")}</div>`
              }
            </div>
          </section>

          <section class="right-panel mistake-panel">
            <div class="panel-header">
              <h2 class="sheet-title">思考与复盘</h2>
              <div class="kind-switch">
                <button type="button" class="kind-btn ${state.reflectionKind === "insight" ? "active-insight" : ""}" data-action="set-reflection-kind" data-kind="insight">💡 思考</button>
                <button type="button" class="kind-btn ${state.reflectionKind === "issue" ? "active-issue" : ""}" data-action="set-reflection-kind" data-kind="issue">⚡ 纠偏</button>
              </div>
            </div>
            <div class="panel-body">
              <div class="custom-tags-area">
                ${customTags
                  .map(
                    (tag) => `
                  <span class="custom-tag-chip ${state.selectedMistakeTag === tag ? "selected" : ""}" data-action="pick-mistake-tag" data-tag="${escapeHtml(tag)}">
                    <span>#${escapeHtml(tag)}</span>
                    <button type="button" class="tag-remove" data-action="delete-custom-tag" data-tag="${escapeHtml(tag)}" title="移除标签">×</button>
                  </span>
                `,
                  )
                  .join("")}
                <form id="add-custom-tag-form" class="tag-add-inline">
                  <input
                    id="new-custom-tag-input"
                    class="tag-add-input"
                    type="text"
                    placeholder="+ 添加标签"
                    autocomplete="off"
                  />
                </form>
              </div>

              <form id="quick-mistake-form" class="stack" style="gap:7px;">
                <input
                  id="mistake-summary-input"
                  class="line-input"
                  type="text"
                  placeholder="${state.reflectionKind === "insight" ? "记下有价值的思考、设计洞察或结论（回车保存，汇入每日总结）…" : "记下刚踩的坑、跑偏或走弯路的地方（回车保存）…"}"
                  autocomplete="off"
                />
                <div class="form-row" style="justify-content:space-between;">
                  <span class="muted">${state.selectedMistakeTag ? `#${escapeHtml(state.selectedMistakeTag)}` : "可选自定义标签"}</span>
                  <button class="btn btn-xs btn-primary" type="submit">${state.reflectionKind === "insight" ? "记录思考" : "记录纠偏"}</button>
                </div>
              </form>

              ${
                dayReflections.length > 0
                  ? `
                <div class="mistake-mini-list">
                  ${dayReflections
                    .map((m) => {
                      const mp = getProjectById(m.projectId);
                      const isInsight = m.kind === "insight";
                      const isEditing = state.editingMistakeId === m.id;
                      return `
                    <div class="mistake-mini-row">
                      <div style="flex:1; min-width:0;">
                        ${
                          isEditing
                            ? `<input id="active-mistake-editor" class="inline-edit-input" type="text" data-mistake-id="${m.id}" value="${escapeHtml(m.summary)}" autocomplete="off" />`
                            : `<span class="badge ${isInsight ? "badge-insight" : "badge-dropped"}" style="margin-right:4px;">${isInsight ? "思考" : "纠偏"}</span>
                               ${m.tag && m.tag !== "未分类" ? `<span class="badge badge-tag" style="margin-right:4px;">#${escapeHtml(m.tag)}</span>` : ""}
                               ${projId === "" && mp ? `<span class="proj-mini-tag" style="margin-right:4px;"><span class="proj-dot" style="background:${escapeHtml(mp.color)}"></span>${escapeHtml(mp.name)}</span>` : ""}
                               <span class="editable-text" data-action="edit-mistake" data-id="${m.id}" title="点击修改">${renderInlineMarkdown(m.summary)}</span>`
                        }
                      </div>
                      ${
                        isInsight
                          ? `<button class="btn btn-xs btn-ghost insight-promote-btn" data-action="open-promote-insight" data-id="${m.id}" title="沉淀到方法论卡片">→方法论</button>`
                          : ""
                      }
                      <button class="btn btn-xs btn-ghost btn-danger" data-action="delete-mistake" data-id="${m.id}">×</button>
                    </div>
                  `;
                    })
                    .join("")}
                </div>
              `
                  : `<div class="empty-hint">记录今天的思考沉淀或纠偏，会自动进入日/周/月总结</div>`
              }
            </div>
          </section>
        </div>
      </div>
    </div>
  `;
}

function activityLevel(score: number): number {
  if (score <= 0) return 0;
  if (score <= 2) return 1;
  if (score <= 5) return 2;
  if (score <= 9) return 3;
  return 4;
}

function renderPrinciplesView(): string {
  const filter = state.principlesProjectFilter;
  const activeProjects = getActiveProjects();
  const allCards = [...(state.snapshot.principles ?? [])].sort((a, b) => a.order - b.order);

  const visibleCards = allCards.filter((c) => {
    if (filter === "") return true;
    if (filter === "__global__") return !c.projectId;
    return c.projectId === filter;
  });

  const renderCard = (card: PrincipleCard) => {
    const isEditing = state.editingPrincipleId === card.id;
    const activeColor = isEditing ? state.editingPrincipleColor : card.color;
    const proj = getProjectById(card.projectId);
    const confirmingDel = state.confirmDeletePrincipleId === card.id;

    if (isEditing) {
      return `
        <article class="principle-card ${noteColorClass(activeColor)}">
          <form id="principle-edit-form" class="principle-editor-form" data-id="${card.id}">
            <input
              id="active-principle-title"
              class="principle-title-input"
              type="text"
              value="${escapeHtml(card.title)}"
              placeholder="卡片标题（如：五步法、遇到问题时…）"
              autocomplete="off"
            />
            <div class="principle-editor-meta">
              <div class="note-color-dots">
                ${NOTE_COLORS.map(
                  (nc) => `
                  <button
                    type="button"
                    class="note-color-dot ${activeColor === nc.id ? "selected" : ""}"
                    style="background:${nc.swatch}"
                    data-action="pick-principle-color"
                    data-color="${nc.id}"
                    title="${escapeHtml(nc.label)}"
                  ></button>
                `,
                ).join("")}
              </div>
              <select id="active-principle-project" class="inline-proj-select" title="所属项目">
                <option value="" ${!card.projectId ? "selected" : ""}>通用（全部项目）</option>
                ${activeProjects
                  .map(
                    (p) =>
                      `<option value="${escapeHtml(p.id)}" ${card.projectId === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`,
                  )
                  .join("")}
              </select>
            </div>
            <textarea
              id="active-principle-content"
              class="principle-content-input"
              placeholder="输入高密度方法论、检查清单或心法…&#10;支持 Markdown：# 标题、- 列表、- [ ] 待办、**加粗**、==高亮==、Tab 缩进"
            >${escapeHtml(card.content)}</textarea>
            <div class="principle-editor-foot">
              <span class="muted" style="font-size:11.5px;">支持 ==高亮== · Tab 缩进 · Ctrl+Enter 保存</span>
              <div class="form-row" style="gap:6px;">
                <button type="button" class="btn btn-xs btn-ghost" data-action="cancel-edit-principle">取消</button>
                <button type="submit" class="btn btn-xs btn-primary">保存</button>
              </div>
            </div>
          </form>
        </article>
      `;
    }

    return `
      <article class="principle-card ${noteColorClass(card.color)} draggable-item" draggable="false" data-drag-group="principle" data-drag-id="${card.id}">
        <div class="principle-card-head">
          <div class="principle-head-left">
            <span class="drag-handle" title="按住拖动调整卡片顺序">⋮⋮</span>
            <h3 class="principle-title" title="${escapeHtml(card.title)}">${escapeHtml(card.title || "未命名卡片")}</h3>
            ${
              proj
                ? `<span class="proj-mini-tag"><span class="proj-dot" style="background:${escapeHtml(proj.color)}"></span>${escapeHtml(proj.name)}</span>`
                : ""
            }
          </div>
          <div class="principle-head-actions">
            <button type="button" class="principle-icon-btn" data-action="pop-principle" data-id="${card.id}" title="贴到桌面（弹出独立置顶便签窗口）">📌 贴桌面</button>
            <button type="button" class="principle-icon-btn" data-action="edit-principle" data-id="${card.id}" title="编辑卡片">编辑</button>
            ${
              confirmingDel
                ? `<button type="button" class="principle-icon-btn danger" data-action="confirm-delete-principle" data-id="${card.id}">确认删?</button>
                   <button type="button" class="principle-icon-btn" data-action="cancel-delete-principle">取消</button>`
                : `<button type="button" class="principle-icon-btn danger" data-action="ask-delete-principle" data-id="${card.id}" title="删除卡片">×</button>`
            }
          </div>
        </div>
        <div class="principle-card-body" data-action="edit-principle" data-id="${card.id}" title="点击编辑（拖选文本可直接复制）">
          ${renderMarkdownBlock(card.content, `principle:${card.id}`)}
        </div>
      </article>
    `;
  };

  return `
    <div class="principles-page">
      <div class="principles-topbar">
        <div class="project-bar">
          <span class="proj-pill ${filter === "" ? "active" : ""}" data-action="filter-principles" data-id="">全部 (${allCards.length})</span>
          <span class="proj-pill ${filter === "__global__" ? "active" : ""}" data-action="filter-principles" data-id="__global__">通用</span>
          ${activeProjects
            .map(
              (p) => `
            <span class="proj-pill ${filter === p.id ? "active" : ""}" data-action="filter-principles" data-id="${p.id}">
              <span class="proj-dot" style="background:${escapeHtml(p.color)}"></span>
              <span>${escapeHtml(p.name)}</span>
            </span>
          `,
            )
            .join("")}
        </div>
        <div class="form-row" style="gap:8px;">
          <span class="muted" style="font-size:12px;">支持 ==高亮== · 点 📌 可作为置顶便签贴在桌面</span>
          <button type="button" class="btn btn-xs btn-primary" data-action="add-principle">+ 新建卡片</button>
        </div>
      </div>

      <div class="principles-scroll">
        ${
          visibleCards.length === 0
            ? `
          <div class="principle-empty-state">
            <div style="font-size:14px; color:var(--text); font-weight:500;">还没有方法论卡片</div>
            <div>把高频复用的心法、问题排查清单或设计原则写在这里，需要时直接「📌 贴桌面」置顶对照。</div>
            <button type="button" class="btn btn-primary" data-action="add-principle">+ 创建第一张方法论卡片</button>
          </div>
        `
            : `<div class="principles-grid">${visibleCards.map(renderCard).join("")}</div>`
        }
      </div>
    </div>
  `;
}

function renderPromoteInsightModal(): string {
  if (!state.promoteInsightId) return "";
  const item = state.snapshot.mistakes.find((m) => m.id === state.promoteInsightId);
  if (!item) return "";
  const cards = [...(state.snapshot.principles ?? [])].sort((a, b) => a.order - b.order);

  return `
    <div class="modal-backdrop" data-action="close-promote-modal">
      <div class="modal-card" data-stop-prop="true">
        <div class="card-header" style="margin-bottom:0;">
          <h3 class="card-title">沉淀到方法论</h3>
          <button type="button" class="btn btn-xs btn-ghost" data-action="close-promote-modal">×</button>
        </div>
        <div class="promote-quote">${escapeHtml(item.summary)}</div>

        ${
          cards.length > 0
            ? `
          <div class="task-section-label" style="margin:2px 0;">追加到已有卡片</div>
          <div class="promote-card-list">
            ${cards
              .map(
                (c) => `
              <button type="button" class="promote-card-option ${noteColorClass(c.color)}" data-action="append-insight-to-principle" data-id="${c.id}">
                <span style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(c.title || "未命名卡片")}</span>
                <span class="muted" style="font-size:11.5px; flex-shrink:0;">+ 追加</span>
              </button>
            `,
              )
              .join("")}
          </div>
        `
            : ""
        }

        <div class="task-section-label" style="margin:4px 0 2px;">或新建方法论卡片</div>
        <form id="promote-new-principle-form" class="form-row" style="gap:6px;">
          <input id="promote-new-title-input" type="text" placeholder="输入新卡片标题…" autocomplete="off" />
          <button type="submit" class="btn btn-primary">新建并收入</button>
        </form>
      </div>
    </div>
  `;
}

function renderReviewView(): string {
  const today = todayStr();

  const tasksByDate = new Map<string, { total: number; done: number }>();
  for (const t of state.snapshot.tasks) {
    const entry = tasksByDate.get(t.date) ?? { total: 0, done: 0 };
    entry.total++;
    if (t.status === "done") entry.done++;
    tasksByDate.set(t.date, entry);
  }
  const blocksByDate = new Map<string, number>();
  for (const b of state.snapshot.blocks) {
    if (b.content.trim()) {
      blocksByDate.set(b.date, (blocksByDate.get(b.date) ?? 0) + 1);
    }
  }
  const refByDate = new Map<string, { insights: number; issues: number }>();
  for (const m of state.snapshot.mistakes) {
    const cur = refByDate.get(m.date) ?? { insights: 0, issues: 0 };
    if (m.kind === "insight") cur.insights++;
    else cur.issues++;
    refByDate.set(m.date, cur);
  }

  const getDayHeat = (date: string) => {
    const ts = tasksByDate.get(date);
    const blks = blocksByDate.get(date) ?? 0;
    const rf = refByDate.get(date);
    const score = (ts ? ts.done * 2 + (ts.total - ts.done) : 0) + blks + (rf ? rf.insights + rf.issues : 0);
    const level = activityLevel(score);
    const parts: string[] = [];
    if (ts) parts.push(`主线 ${ts.done}/${ts.total}`);
    if (blks > 0) parts.push(`笔记 ${blks} 块`);
    if (rf && rf.insights > 0) parts.push(`思考 ${rf.insights}`);
    if (rf && rf.issues > 0) parts.push(`纠偏 ${rf.issues}`);
    const tip = parts.length > 0 ? `${date} · ${parts.join(" · ")}` : `${date} · 暂无记录`;
    return { ts, blks, rf, score, level, tip };
  };

  let heatmapBody = "";
  let activeDaysCount = 0;
  let totalDoneInCal = 0;

  if (state.calRange === "month") {
    const cells = buildMonthGrid(state.calYear, state.calMonth);
    for (const c of cells) {
      if (!c.inMonth) continue;
      const h = getDayHeat(c.date);
      if (h.score > 0) activeDaysCount++;
      if (h.ts) totalDoneInCal += h.ts.done;
    }
    heatmapBody = `
      <div class="cal-grid">
        ${["一", "二", "三", "四", "五", "六", "日"].map((d) => `<div class="cal-dow">${d}</div>`).join("")}
        ${cells
          .map((c) => {
            const h = getDayHeat(c.date);
            const cls = [
              "cal-cell",
              `hm-lv-${h.level}`,
              c.inMonth ? "" : "other-month",
              c.date === today ? "is-today" : "",
              c.date === state.selectedDate ? "is-selected" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return `
              <div class="${cls}" data-action="select-cal-day" data-date="${c.date}" title="${escapeHtml(h.tip)}">
                <div class="cal-day-num">${c.day}</div>
                <div class="cal-dots">
                  ${h.ts ? `<span class="dot-done">${h.ts.done}/${h.ts.total}</span>` : `<span></span>`}
                  <span>
                    ${h.rf && h.rf.insights > 0 ? `<span class="dot-insight">${h.rf.insights}思</span>` : ""}
                    ${h.rf && h.rf.issues > 0 ? `<span class="dot-err" style="margin-left:2px;">${h.rf.issues}纠</span>` : ""}
                  </span>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  } else {
    const yearData = buildYearHeatmap(state.calYear);
    const colCount = yearData.weeks.length;
    const monthByCol = new Map<number, string>();
    for (const ml of yearData.monthLabels) {
      monthByCol.set(ml.col, ml.label);
    }
    for (const week of yearData.weeks) {
      for (const c of week) {
        if (!c.inYear) continue;
        const h = getDayHeat(c.date);
        if (h.score > 0) activeDaysCount++;
        if (h.ts) totalDoneInCal += h.ts.done;
      }
    }
    heatmapBody = `
      <div class="hm-year-scroll">
        <div class="hm-year-layout">
          <div class="hm-months-row" style="grid-template-columns: repeat(${colCount}, 14px);">
            ${yearData.weeks
              .map((_, colIdx) => `<span>${monthByCol.get(colIdx) ?? ""}</span>`)
              .join("")}
          </div>
          <div class="hm-body-row">
            <div class="hm-dow-col">
              <span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span>
            </div>
            <div class="hm-weeks-grid">
              ${yearData.weeks
                .map(
                  (week) => `
                <div class="hm-week-col">
                  ${week
                    .map((c) => {
                      const h = getDayHeat(c.date);
                      const cls = [
                        "hm-sq",
                        c.inYear ? `hm-lv-${h.level}` : "hm-out",
                        c.date === today ? "is-today" : "",
                        c.date === state.selectedDate ? "is-selected" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      return `<button type="button" class="${cls}" data-action="select-cal-day" data-date="${c.date}" title="${escapeHtml(h.tip)}"></button>`;
                    })
                    .join("")}
                </div>
              `,
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const range =
    state.reviewScope === "day"
      ? {
          start: state.selectedDate,
          end: state.selectedDate,
          label: state.selectedDate,
          key: `day-summary:${state.selectedDate}`,
        }
      : state.reviewScope === "week"
        ? getWeekRange(state.selectedDate)
        : getMonthRange(state.calYear, state.calMonth);

  const scopeLabel =
    state.reviewScope === "day" ? "日总结" : state.reviewScope === "week" ? "周总结" : "月总结";

  const periodTasks = state.snapshot.tasks.filter((t) => t.date >= range.start && t.date <= range.end);
  const periodMainDone = periodTasks.filter((t) => t.status === "done").length;
  const periodReflections = state.snapshot.mistakes.filter(
    (m) => m.date >= range.start && m.date <= range.end,
  );
  const periodInsights = periodReflections.filter((m) => m.kind === "insight");
  const periodIssues = periodReflections.filter((m) => m.kind !== "insight");
  const noteVal = getNoteContent(range.key);

  // Per-project progress in this period
  const projProgress = new Map<string, { name: string; color: string; done: number; total: number }>();
  for (const t of periodTasks) {
    const p = getProjectById(t.projectId);
    const key = p ? p.id : "__none__";
    const entry = projProgress.get(key) ?? {
      name: p ? p.name : "未归类",
      color: p ? p.color : "#94a3b8",
      done: 0,
      total: 0,
    };
    entry.total++;
    if (t.status === "done") entry.done++;
    projProgress.set(key, entry);
  }
  const projStats = Array.from(projProgress.values()).sort((a, b) => b.total - a.total);

  // Secondary stats panel (current period or all-time history)
  const statsPool = state.statsRangeAll ? state.snapshot.mistakes : periodReflections;
  const rankedTags = rankTags(statsPool);
  const maxTagCount = rankedTags[0]?.count || 1;
  const filteredPool = state.statsFilterTag
    ? statsPool.filter((m) => m.tag === state.statsFilterTag)
    : statsPool;

  const selectedDayTasks = state.snapshot.tasks.filter((t) => t.date === state.selectedDate);
  const selectedDayRefs = state.snapshot.mistakes.filter((m) => m.date === state.selectedDate);

  return `
    <div class="scroll-area">
      <div class="two-col">
        <div class="stack">
          <section class="card">
            <div class="card-header">
              <div class="form-row" style="gap:6px;">
                <button class="btn btn-xs" data-action="shift-cal" data-delta="-1">←</button>
                <h2 class="card-title">${state.calRange === "year" ? `${state.calYear}年` : `${state.calYear}年${state.calMonth + 1}月`}</h2>
                <button class="btn btn-xs" data-action="shift-cal" data-delta="1">→</button>
              </div>
              <div class="form-row" style="gap:6px;">
                <div class="kind-switch">
                  <button type="button" class="kind-btn ${state.calRange === "month" ? "active-insight" : ""}" data-action="set-cal-range" data-range="month">月</button>
                  <button type="button" class="kind-btn ${state.calRange === "year" ? "active-insight" : ""}" data-action="set-cal-range" data-range="year">年</button>
                </div>
                <button class="btn btn-xs" data-action="goto-today">今天</button>
              </div>
            </div>

            ${heatmapBody}

            <div class="hm-footer">
              <span>${state.calRange === "year" ? `${state.calYear}年` : "本月"}活跃 ${activeDaysCount} 天 · 完成 ${totalDoneInCal} 项</span>
              <span class="hm-legend">
                <span>少</span>
                <span class="hm-sq"></span>
                <span class="hm-sq hm-lv-1"></span>
                <span class="hm-sq hm-lv-2"></span>
                <span class="hm-sq hm-lv-3"></span>
                <span class="hm-sq hm-lv-4"></span>
                <span>多</span>
              </span>
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <h2 class="card-title">${escapeHtml(state.selectedDate)} 当日记录</h2>
              <button class="btn btn-xs" data-action="open-day-in-focus" data-date="${state.selectedDate}">打开当日笔记</button>
            </div>
            ${
              selectedDayTasks.length === 0 && selectedDayRefs.length === 0
                ? `<div class="empty-hint">这一天暂无记录</div>`
                : `
              <div class="stack" style="gap:5px;">
                ${selectedDayTasks
                  .map((t) => {
                    const tp = getProjectById(t.projectId);
                    return `<div style="font-size:12.5px;">${t.status === "done" ? "✅" : t.status === "waiting" ? "⏳" : "▫️"} ${tp ? `[${escapeHtml(tp.name)}] ` : ""}${escapeHtml(t.title)}</div>`;
                  })
                  .join("")}
                ${selectedDayRefs
                  .map((m) => {
                    const isInsight = m.kind === "insight";
                    return `<div style="font-size:12.5px; color:${isInsight ? "var(--accent)" : "var(--red)"};">${isInsight ? "💡" : "⚡"} ${m.tag && m.tag !== "未分类" ? `#${escapeHtml(m.tag)} ` : ""}${escapeHtml(m.summary)}</div>`;
                  })
                  .join("")}
              </div>
            `
            }
          </section>
        </div>

        <div class="stack">
          <section class="card">
            <div class="card-header">
              <div class="form-row" style="gap:6px;">
                <button class="btn btn-xs ${state.reviewScope === "day" ? "btn-primary" : ""}" data-action="set-review-scope" data-scope="day">日总结</button>
                <button class="btn btn-xs ${state.reviewScope === "week" ? "btn-primary" : ""}" data-action="set-review-scope" data-scope="week">周总结</button>
                <button class="btn btn-xs ${state.reviewScope === "month" ? "btn-primary" : ""}" data-action="set-review-scope" data-scope="month">月总结</button>
                <span class="muted">${escapeHtml(range.label)}</span>
              </div>
              <div class="form-row" style="gap:6px;">
                <button
                  class="btn btn-xs btn-primary"
                  data-action="ai-summarize"
                  data-scope="${escapeHtml(scopeLabel)}"
                  data-title="${escapeHtml(`${scopeLabel} ${range.label}`)}"
                  data-start="${range.start}"
                  data-end="${range.end}"
                  data-key="${escapeHtml(range.key)}"
                  ${state.aiSummarizing ? "disabled" : ""}
                >
                  ${state.aiSummarizing ? "AI 总结中…" : "✨ AI 总结"}
                </button>
                <button class="btn btn-xs btn-ghost" data-action="export-review" data-title="${escapeHtml(`${scopeLabel} ${range.label}`)}" data-start="${range.start}" data-end="${range.end}" data-key="${escapeHtml(range.key)}" title="复制原始复盘数据">
                  复制 MD
                </button>
              </div>
            </div>

            <div class="kpi-grid">
              <div class="kpi-box">
                <div class="kpi-val">${periodMainDone}/${periodTasks.length}</div>
                <div class="kpi-label">主线完成</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-val" style="color:var(--accent);">${periodInsights.length}</div>
                <div class="kpi-label">思考沉淀</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-val" style="color:${periodIssues.length > 0 ? "var(--red)" : "var(--green)"};">${periodIssues.length}</div>
                <div class="kpi-label">纠偏次数</div>
              </div>
            </div>

            <div class="form-row" style="justify-content:space-between; margin:10px 0 6px;">
              <span class="task-section-label" style="margin:0;">${escapeHtml(scopeLabel)}</span>
              ${
                noteVal && !state.editingReviewNote
                  ? `<button class="btn btn-xs btn-ghost" data-action="toggle-edit-review-note">编辑</button>`
                  : state.editingReviewNote
                    ? `<button class="btn btn-xs btn-ghost" data-action="toggle-edit-review-note">预览 Markdown</button>`
                    : ""
              }
            </div>
            ${
              noteVal && !state.editingReviewNote
                ? `<div class="review-md-preview">${renderMarkdownBlock(noteVal, "review-preview")}</div>`
                : `
              <form id="save-note-form" class="stack" style="gap:8px;" data-key="${escapeHtml(range.key)}">
                <textarea id="review-note-input" placeholder="点击右上角「AI 总结」自动汇总思考与进展，或手动输入 Markdown 总结…">${escapeHtml(noteVal)}</textarea>
                <div class="form-row" style="justify-content:flex-end;">
                  <button class="btn btn-primary" type="submit">保存总结</button>
                </div>
              </form>
            `
            }

            ${
              projStats.length > 0
                ? `
              <div class="stats-details">
                <div class="task-section-label" style="margin-top:0;">各项目推进</div>
                <div class="stack" style="gap:5px;">
                  ${projStats
                    .map(
                      (ps) => `
                    <div class="form-row" style="justify-content:space-between; font-size:12.5px;">
                      <span class="form-row" style="gap:6px;"><span class="proj-dot" style="background:${escapeHtml(ps.color)}"></span>${escapeHtml(ps.name)}</span>
                      <span class="muted">完成 ${ps.done}/${ps.total}</span>
                    </div>
                  `,
                    )
                    .join("")}
                </div>
              </div>
            `
                : ""
            }
          </section>

          <!-- 次要统计区：标签频次统计与历史思考/纠偏检索 -->
          <section class="card">
            <div class="card-header">
              <h2 class="card-title">模式统计</h2>
              <div class="form-row" style="gap:4px;">
                <button class="btn btn-xs ${!state.statsRangeAll ? "btn-primary" : ""}" data-action="set-stats-range" data-all="false">当前周期</button>
                <button class="btn btn-xs ${state.statsRangeAll ? "btn-primary" : ""}" data-action="set-stats-range" data-all="true">全部历史</button>
              </div>
            </div>

            ${
              rankedTags.length === 0
                ? `<div class="empty-hint">暂无标签统计数据</div>`
                : `
              <div class="bar-list">
                ${rankedTags
                  .slice(0, 8)
                  .map(
                    (r) => `
                  <div class="bar-row" data-action="filter-stats-tag" data-tag="${escapeHtml(r.tag)}">
                    <div class="bar-meta">
                      <span><strong>#${escapeHtml(r.tag)}</strong>${state.statsFilterTag === r.tag ? " (已筛选)" : ""}</span>
                      <span class="muted">${r.insightCount > 0 ? `${r.insightCount}思 ` : ""}${r.issueCount > 0 ? `${r.issueCount}纠` : ""}</span>
                    </div>
                    <div class="bar-track">
                      <div class="bar-fill" style="width:${Math.max(8, Math.round((r.count / maxTagCount) * 100))}%; background:${r.issueCount >= r.insightCount ? "var(--red)" : "var(--accent)"};"></div>
                    </div>
                  </div>
                `,
                  )
                  .join("")}
              </div>
            `
            }

            ${
              state.statsFilterTag
                ? `
              <div class="stats-details">
                <div class="form-row" style="justify-content:space-between; margin-bottom:6px;">
                  <span class="muted">#${escapeHtml(state.statsFilterTag)} 记录明细 (${filteredPool.length})</span>
                  <button class="btn btn-xs btn-ghost" data-action="filter-stats-tag" data-tag="">清除筛选</button>
                </div>
                <div class="stack" style="gap:6px;">
                  ${filteredPool
                    .slice(0, 15)
                    .map((m) => {
                      const isInsight = m.kind === "insight";
                      return `
                    <div class="mistake-mini-row">
                      <div>
                        <span class="badge ${isInsight ? "badge-insight" : "badge-dropped"}" style="margin-right:4px;">${isInsight ? "思考" : "纠偏"}</span>
                        <span class="muted" style="margin-right:4px;">${escapeHtml(m.date)}</span>
                        <span>${renderInlineMarkdown(m.summary)}</span>
                      </div>
                      ${
                        isInsight
                          ? `<button class="btn btn-xs btn-ghost insight-promote-btn" data-action="open-promote-insight" data-id="${m.id}" title="沉淀到方法论卡片">→方法论</button>`
                          : ""
                      }
                      <button class="btn btn-xs btn-ghost btn-danger" data-action="delete-mistake" data-id="${m.id}">×</button>
                    </div>
                  `;
                    })
                    .join("")}
                </div>
              </div>
            `
                : ""
            }
          </section>
        </div>
      </div>
    </div>
  `;
}

function formatHeadersText(headers?: Record<string, string>): string {
  if (!headers) return "";
  return Object.entries(headers)
    .filter(([k]) => k.trim() !== "")
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function parseHeadersText(raw: string): { headers: Record<string, string>; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { headers: {} };

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (k.trim()) out[k.trim()] = String(v ?? "").trim();
        }
        return { headers: out };
      }
      return { headers: {}, error: "JSON 格式必须是键值对对象，例如 {\"User-Agent\": \"opencode\"}" };
    } catch {
      return { headers: {}, error: "自定义请求头 JSON 格式无效" };
    }
  }

  const out: Record<string, string> = {};
  const lines = trimmed.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    if (!line || line.startsWith("#")) continue;
    const sep = line.indexOf(":");
    if (sep <= 0) {
      return { headers: {}, error: `第 ${i + 1} 行格式有误，请使用「Header-Name: Value」格式` };
    }
    const k = line.slice(0, sep).trim();
    const v = line.slice(sep + 1).trim();
    if (k) out[k] = v;
  }
  return { headers: out };
}

function renderAboutView(): string {
  const info = state.appInfo;
  const ver = info?.version ?? "0.3.0";
  const check = state.updateCheck;
  const prog = state.updateProgress;
  const cfg = state.aiConfig;
  const activePreset = state.aiPresets.find((p) => p.id === cfg.provider);

  return `
    <div class="scroll-area">
      <div class="about-wrap">
        <section class="card" id="ai-settings-card">
          <div class="card-header">
            <h2 class="card-title">AI 总结设置</h2>
            <span class="muted">用于日总结 / 周总结 / 月总结的一键 AI 总结，密钥仅存本地</span>
          </div>

          <form id="ai-config-form" class="stack" style="gap:10px;">
            <div class="preset-pills">
              ${state.aiPresets
                .map(
                  (p) =>
                    `<button type="button" class="preset-pill ${cfg.provider === p.id ? "active" : ""}" data-action="pick-ai-preset" data-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`,
                )
                .join("")}
            </div>
            ${activePreset?.hint ? `<div class="muted">${escapeHtml(activePreset.hint)}</div>` : ""}

            <div class="field-group">
              <label class="field-label" for="ai-base-url">API Base URL（OpenAI 兼容地址）</label>
              <input id="ai-base-url" type="text" value="${escapeHtml(cfg.baseUrl)}" placeholder="例如 https://opencode.ai/zen/go/v1 或 https://api.deepseek.com/v1" autocomplete="off" />
            </div>

            <div class="field-group">
              <label class="field-label" for="ai-api-key">API Key</label>
              <div class="form-row">
                <input id="ai-api-key" type="${state.showApiKey ? "text" : "password"}" value="${escapeHtml(cfg.apiKey)}" placeholder="填入对应平台的 API Key（本地 Ollama 可留空）" autocomplete="off" />
                <button type="button" class="btn" data-action="toggle-show-key">${state.showApiKey ? "隐藏" : "显示"}</button>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label" for="ai-model">Model（模型名称）</label>
              <input id="ai-model" type="text" value="${escapeHtml(cfg.model)}" placeholder="例如 deepseek-v4-pro / deepseek-chat / kimi-k3 / glm-5.3" autocomplete="off" />
            </div>

            <div class="field-group">
              <label class="field-label" for="ai-headers">自定义请求头（可选，每行一条 Key: Value，也支持直接粘贴 JSON）</label>
              <textarea id="ai-headers" style="min-height:64px; font-family:ui-monospace, Consolas, monospace; font-size:12px;" placeholder="例如：&#10;User-Agent: opencode/1.0&#10;X-Custom-Header: your-value">${escapeHtml(formatHeadersText(cfg.headers))}</textarea>
            </div>

            ${state.aiTestStatus ? `<div class="muted">${escapeHtml(state.aiTestStatus)}</div>` : ""}

            <div class="form-row" style="justify-content:flex-end;">
              <button type="button" class="btn" data-action="test-ai-config" ${state.aiTesting ? "disabled" : ""}>
                ${state.aiTesting ? "测试中…" : "测试连接"}
              </button>
              <button type="submit" class="btn btn-primary">保存 AI 设置</button>
            </div>
          </form>
        </section>

        <section class="card" id="data-package-card">
          <div class="card-header">
            <h2 class="card-title">数据包导入与导出</h2>
            <span class="muted">打包全部笔记、任务、项目、复盘与本地图片（不含 AI 密钥）</span>
          </div>

          <div class="stack" style="gap:10px;">
            <div class="muted" style="line-height:1.6;">
              导出为标准 <code>.zip</code> 数据包，可直接跨设备迁移或定期备份；导入支持 <code>.zip</code> 数据包及 <code>flowbook-data.json</code>，每次导入前都会自动在本地 <code>backups/</code> 目录生成一份安全备份。
            </div>

            <div class="form-row-wrap">
              <button type="button" class="btn btn-primary" data-action="export-data-package" ${state.dataPkgBusy ? "disabled" : ""}>
                ${state.dataPkgBusy ? "处理中…" : "导出数据包 (.zip)"}
              </button>
              <button type="button" class="btn" data-action="import-data-merge" ${state.dataPkgBusy ? "disabled" : ""} title="保留当前本地记录，仅合并新增或更新时间更新的数据和图片">
                合并导入
              </button>
              ${
                state.confirmReplaceImport
                  ? `<button type="button" class="btn btn-danger" style="border-color:var(--red);" data-action="confirm-import-replace" ${state.dataPkgBusy ? "disabled" : ""}>确认覆盖恢复?</button>
                     <button type="button" class="btn btn-ghost" data-action="cancel-import-replace">取消</button>`
                  : `<button type="button" class="btn btn-danger" data-action="ask-import-replace" ${state.dataPkgBusy ? "disabled" : ""} title="用备份包完整替换当前数据（替换前自动备份当前数据）">覆盖恢复</button>`
              }
              <button type="button" class="btn btn-ghost" data-action="open-data-folder">打开数据目录</button>
            </div>

            ${
              state.dataPkgStatus
                ? `<div class="update-status-box">${escapeHtml(state.dataPkgStatus)}</div>`
                : ""
            }
          </div>
        </section>

        <section class="card">
          <div class="about-hero">
            <div class="about-hero-left">
              <div class="app-logo-svg">${renderBrandLogoSVG(52, "about")}</div>
              <div>
                <div class="form-row" style="gap:8px;">
                  <h2 style="margin:0; font-size:18px;">FlowBook</h2>
                  <span class="badge badge-main">v${escapeHtml(ver)}</span>
                  <span class="badge badge-tag">${info?.buildMode === "production" ? "正式版" : "开发构建"}</span>
                </div>
                <div class="muted" style="margin-top:3px;">
                  费曼式 Markdown 区块笔记 · 多项目推进 · 思考沉淀与复盘
                </div>
              </div>
            </div>
            <button class="btn" data-action="open-data-folder">打开本地数据目录</button>
          </div>

          <div class="task-section-label" style="margin-top:14px;">版本与环境</div>
          <div class="info-table">
            <div class="info-key">当前版本</div>
            <div class="info-val">v${escapeHtml(ver)}</div>
            <div class="info-key">运行平台</div>
            <div class="info-val">${escapeHtml(info ? `${info.os} / ${info.arch}` : "-")}</div>
            <div class="info-key">Go 运行时</div>
            <div class="info-val">${escapeHtml(info?.goVersion ?? "-")}</div>
            <div class="info-key">打包状态</div>
            <div class="info-val">${info?.isPackaged ? "已打包独立应用" : "本地运行 / 开发态"}</div>
            <div class="info-key">本地数据文件</div>
            <div class="info-val">${escapeHtml(info?.dataPath || state.snapshot.dataPath || "-")}</div>
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <h2 class="card-title">软件更新</h2>
            <span class="muted">上次检查：${escapeHtml(formatTimeShort(info?.lastCheck ?? ""))}</span>
          </div>

          <div class="stack" style="gap:10px;">
            <div class="update-status-box ${check?.status ?? ""}">
              ${
                check
                  ? `<strong>${escapeHtml(check.message)}</strong>${check.notes ? `<div class="muted" style="margin-top:6px; white-space:pre-wrap;">${escapeHtml(check.notes)}</div>` : ""}`
                  : escapeHtml(info?.updateHint ?? "正在读取更新配置…")
              }
              ${
                prog
                  ? `
                <div style="margin-top:8px;">
                  <div class="muted">${escapeHtml(prog.message || prog.status)}</div>
                  ${
                    prog.status === "downloading"
                      ? `<div class="progress-bar"><div class="progress-bar-fill" style="width:${Math.min(100, Math.round(prog.percent))}%"></div></div>`
                      : ""
                  }
                </div>
              `
                  : ""
              }
            </div>

            <div class="form-row-wrap">
              <button class="btn btn-primary" data-action="check-updates" ${state.updateChecking ? "disabled" : ""}>
                ${state.updateChecking ? "正在检查…" : "检查更新"}
              </button>
              <button class="btn" data-action="open-updater-window">打开系统更新弹窗</button>
              ${
                check?.status === "available" && prog?.status !== "installed"
                  ? `<button class="btn btn-green" data-action="install-update">下载并安装 v${escapeHtml(check.version ?? "")}</button>`
                  : ""
              }
              ${
                prog?.status === "installed"
                  ? `<button class="btn btn-primary" data-action="relaunch-app">立即重启生效</button>`
                  : ""
              }
            </div>

            <div class="form-row-wrap" style="padding-top:4px; border-top:1px solid var(--border);">
              <label class="checkbox-label">
                <input id="pref-auto-check" type="checkbox" ${info?.autoChecks ? "checked" : ""} />
                自动在后台检查更新
              </label>
              <label class="checkbox-label">
                <input id="pref-auto-download" type="checkbox" ${info?.autoDownloads ? "checked" : ""} />
                发现新版本后自动下载安装
              </label>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <h2 class="card-title">更新日志 (CHANGELOG)</h2>
          </div>
          <pre class="changelog-box">${escapeHtml(info?.changelog || "暂无更新日志")}</pre>
        </section>
      </div>
    </div>
  `;
}

function renderProjectModal(): string {
  if (!state.showProjectModal) return "";
  const active = state.snapshot.projects.filter((p) => !p.archived);
  const archived = state.snapshot.projects.filter((p) => p.archived);

  const renderRow = (p: Project, isArchived: boolean) => {
    const confirming = state.confirmDeleteProjId === p.id;
    return `
      <div class="proj-mgr-row">
        <div class="proj-mgr-left">
          <span class="proj-dot" style="background:${escapeHtml(p.color)}"></span>
          <span style="font-weight:500;">${escapeHtml(p.name)}</span>
        </div>
        <div class="form-row" style="gap:4px;">
          ${
            isArchived
              ? `<button type="button" class="btn btn-xs btn-ghost" data-action="view-archived-project" data-id="${p.id}" title="临时切到该项目查看记录">查看</button>`
              : ""
          }
          <button type="button" class="btn btn-xs" data-action="toggle-archive-project" data-id="${p.id}" data-archived="${isArchived ? "false" : "true"}">
            ${isArchived ? "恢复到顶部" : "归档隐藏"}
          </button>
          ${
            confirming
              ? `<button type="button" class="btn btn-xs btn-danger" style="border-color:var(--red);" data-action="confirm-delete-project" data-id="${p.id}">确认删除?</button>
                 <button type="button" class="btn btn-xs btn-ghost" data-action="cancel-delete-project">取消</button>`
              : `<button type="button" class="btn btn-xs btn-ghost btn-danger" data-action="ask-delete-project" data-id="${p.id}">删除</button>`
          }
        </div>
      </div>
    `;
  };

  return `
    <div class="modal-backdrop" data-action="close-project-modal">
      <div class="modal-card proj-modal-card" data-stop-prop="true">
        <div class="card-header" style="margin-bottom:0;">
          <h3 class="card-title">项目管理</h3>
          <button type="button" class="btn btn-xs btn-ghost" data-action="close-project-modal">×</button>
        </div>
        <div class="muted">顶部只展示「当前活跃」的项目；阶段性搁置的项目可归档隐藏，历史数据完整保留。</div>

        <form id="add-project-form" class="stack" style="gap:8px; padding:10px; border-radius:8px; background:var(--bg); border:1px solid var(--border-soft);">
          <div class="form-row">
            <input id="new-project-input" type="text" placeholder="输入新项目名称（如新游戏代号）…" autocomplete="off" autofocus />
            <button type="submit" class="btn btn-primary">创建</button>
          </div>
          <div class="form-row" style="justify-content:space-between;">
            <span class="muted">颜色标识</span>
            <div class="color-swatches">
              ${PROJECT_COLORS.map(
                (c) =>
                  `<button type="button" class="color-swatch ${state.newProjectColor === c ? "selected" : ""}" style="background:${c}" data-action="pick-project-color" data-color="${c}"></button>`,
              ).join("")}
            </div>
          </div>
        </form>

        <div class="task-section-label" style="margin-bottom:2px;">当前活跃（显示在顶部，${active.length}）</div>
        <div class="proj-mgr-list">
          ${active.length > 0 ? active.map((p) => renderRow(p, false)).join("") : `<div class="empty-hint">暂无活跃项目</div>`}
        </div>

        ${
          archived.length > 0
            ? `
          <div class="task-section-label" style="margin-bottom:2px;">已归档（不占顶部空间，${archived.length}）</div>
          <div class="proj-mgr-list">
            ${archived.map((p) => renderRow(p, true)).join("")}
          </div>
        `
            : ""
        }
      </div>
    </div>
  `;
}

function renderWaitModal(): string {
  if (!state.waitModalTaskId) return "";
  const task = state.snapshot.tasks.find((t) => t.id === state.waitModalTaskId);
  if (!task) return "";
  return `
    <div class="modal-backdrop" data-action="close-wait-modal">
      <div class="modal-card" data-stop-prop="true">
        <div class="card-header" style="margin-bottom:0;">
          <h3 class="card-title">挂起等待 · 写一句恢复锚点</h3>
          <button class="btn btn-xs btn-ghost" data-action="close-wait-modal">×</button>
        </div>
        <div class="muted">${escapeHtml(task.title)}</div>
        <form id="wait-anchor-form" class="stack" style="gap:10px;" data-id="${task.id}">
          <input id="wait-anchor-input" type="text" value="${escapeHtml(task.anchor)}" placeholder="例如：等 AI 给方案 → 回来核对边界情况" autocomplete="off" autofocus />
          <div class="form-row" style="justify-content:flex-end;">
            <button type="button" class="btn" data-action="close-wait-modal">取消</button>
            <button type="submit" class="btn btn-primary">确认挂起</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function autoSizeTextarea(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${Math.max(28, el.scrollHeight)}px`;
}

function reorderIdList(ids: string[], fromId: string, toId: string, insertAfter: boolean): string[] {
  const filtered = ids.filter((x) => x !== fromId);
  const idx = filtered.indexOf(toId);
  if (idx < 0) return ids;
  filtered.splice(insertAfter ? idx + 1 : idx, 0, fromId);
  return filtered;
}

function renderLightbox(): string {
  if (!state.lightboxSrc) return "";
  return `
    <div class="lightbox-backdrop" data-action="close-lightbox" title="点击或按 Esc 关闭">
      <img class="lightbox-img" src="${escapeHtml(state.lightboxSrc)}" alt="preview" />
    </div>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  let body = "";
  if (state.view === "focus") body = renderFocusView();
  else if (state.view === "principles") body = renderPrinciplesView();
  else if (state.view === "review") body = renderReviewView();
  else body = renderAboutView();

  root.innerHTML = `
    <div class="shell ${state.compact ? "compact" : ""}">
      ${renderTitlebar()}
      <main class="content">${body}</main>
      ${renderWaitModal()}
      ${renderProjectModal()}
      ${renderPromoteInsightModal()}
      ${renderLightbox()}
      ${state.toastText ? `<div class="toast">${escapeHtml(state.toastText)}</div>` : ""}
    </div>
  `;

  bindHandlers();

  const activeEditor = document.getElementById("active-block-editor") as HTMLTextAreaElement | null;
  if (activeEditor) {
    autoSizeTextarea(activeEditor);
    activeEditor.focus();
    const len = activeEditor.value.length;
    activeEditor.setSelectionRange(len, len);
  }
  const activePrincipleContent = document.getElementById("active-principle-content") as HTMLTextAreaElement | null;
  if (activePrincipleContent) {
    const titleEl = document.getElementById("active-principle-title") as HTMLInputElement | null;
    if (titleEl && (titleEl.value === "" || titleEl.value === "新方法论")) {
      titleEl.focus();
      titleEl.select();
    } else {
      activePrincipleContent.focus();
      const len = activePrincipleContent.value.length;
      activePrincipleContent.setSelectionRange(len, len);
    }
  }
  const activeInline = (document.getElementById("active-task-editor") ||
    document.getElementById("active-parking-editor") ||
    document.getElementById("active-mistake-editor") ||
    document.getElementById("subtask-title-input")) as HTMLInputElement | null;
  if (activeInline) {
    activeInline.focus();
    const len = activeInline.value.length;
    activeInline.setSelectionRange(len, len);
  }
}

function bindHandlers() {
  const root = document.getElementById("app");
  if (!root) return;

  root.querySelectorAll<HTMLAnchorElement>("[data-external-url]").forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const url = a.dataset.externalUrl;
      if (url) AppService.openExternal(url);
    };
  });

  root.querySelectorAll<HTMLElement>("[data-nav]").forEach((el) => {
    el.onclick = () => {
      state.view = el.dataset.nav as ViewName;
      state.editingBlockId = null;
      render();
    };
  });

  // Drag & Drop ONLY when grabbed via .drag-handle so text selection & Ctrl+C copy always work cleanly.
  root.querySelectorAll<HTMLElement>(".draggable-item").forEach((el) => {
    const group = el.dataset.dragGroup as DragGroup | undefined;
    const id = el.dataset.dragId ?? "";
    if (!group || !id) return;

    const handle = el.querySelector<HTMLElement>(".drag-handle");
    if (handle) {
      handle.onmousedown = () => {
        el.setAttribute("draggable", "true");
      };
      handle.onmouseup = () => {
        el.setAttribute("draggable", "false");
      };
    }

    el.ondragstart = (e) => {
      if (el.getAttribute("draggable") !== "true") {
        e.preventDefault();
        return;
      }
      dragState = { group, id };
      el.classList.add("is-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", id);
      }
    };

    el.ondragend = () => {
      dragState = null;
      el.setAttribute("draggable", "false");
      el.classList.remove("is-dragging");
      root.querySelectorAll(".drop-before, .drop-after").forEach((n) => {
        n.classList.remove("drop-before", "drop-after");
      });
    };

    el.ondragover = (e) => {
      if (!dragState || dragState.group !== group || dragState.id === id) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      el.classList.toggle("drop-before", !after);
      el.classList.toggle("drop-after", after);
    };

    el.ondragleave = () => {
      el.classList.remove("drop-before", "drop-after");
    };

    el.ondrop = async (e) => {
      if (!dragState || dragState.group !== group || dragState.id === id) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      const fromId = dragState.id;
      dragState = null;

      try {
        if (group === "task") {
          const fromTask = state.snapshot.tasks.find((t) => t.id === fromId);
          const toTask = state.snapshot.tasks.find((t) => t.id === id);
          if (!fromTask || !toTask) return;
          const targetParent = toTask.parentId ?? "";
          if ((fromTask.parentId ?? "") !== targetParent) {
            await FlowService.setTaskParent(fromId, targetParent);
            state.snapshot = await FlowService.getSnapshot();
          }
          const siblingIds = state.snapshot.tasks
            .filter((t) => t.date === state.selectedDate && (t.parentId ?? "") === targetParent)
            .sort((a, b) => a.order - b.order)
            .map((t) => t.id);
          await FlowService.reorderTasks(reorderIdList(siblingIds, fromId, id, after));
          await refreshData();
        } else if (group === "block") {
          const fromBlk = state.snapshot.blocks.find((b) => b.id === fromId);
          const toBlk = state.snapshot.blocks.find((b) => b.id === id);
          if (!fromBlk || !toBlk) return;
          const targetParent = toBlk.parentId ?? "";
          if ((fromBlk.parentId ?? "") !== targetParent) {
            await FlowService.setBlockParent(fromId, targetParent);
            state.snapshot = await FlowService.getSnapshot();
          }
          const siblingIds = state.snapshot.blocks
            .filter((b) => b.date === state.selectedDate && (b.parentId ?? "") === targetParent)
            .sort((a, b) => a.order - b.order)
            .map((b) => b.id);
          await FlowService.reorderBlocks(reorderIdList(siblingIds, fromId, id, after));
          await refreshData();
        } else if (group === "parking") {
          const activeIds = state.snapshot.parking
            .filter((p) => !p.archived)
            .sort((a, b) => a.order - b.order)
            .map((p) => p.id);
          await FlowService.reorderParking(reorderIdList(activeIds, fromId, id, after));
          await refreshData();
        } else if (group === "principle") {
          const cardIds = [...(state.snapshot.principles ?? [])]
            .sort((a, b) => a.order - b.order)
            .map((c) => c.id);
          await FlowService.reorderPrinciples(reorderIdList(cardIds, fromId, id, after));
          await refreshData();
        }
      } catch (err) {
        showToast(`排序失败：${String(err)}`);
      }
    };
  });

  // Inline editors for Task, Parking, and Reflection entries
  const taskEditor = root.querySelector<HTMLInputElement>("#active-task-editor");
  if (taskEditor) {
    const taskId = taskEditor.dataset.taskId ?? "";
    let done = false;
    const saveTaskEdit = async () => {
      if (done) return;
      done = true;
      const task = state.snapshot.tasks.find((t) => t.id === taskId);
      const nextTitle = taskEditor.value.trim();
      state.editingTaskId = null;
      if (task && nextTitle && nextTitle !== task.title) {
        try {
          await FlowService.updateTask(task.id, nextTitle, task.isMain, task.status, task.anchor, task.projectId ?? "");
          await refreshData();
          return;
        } catch (err) {
          showToast(`修改失败：${String(err)}`);
        }
      }
      render();
    };
    taskEditor.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        saveTaskEdit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        done = true;
        state.editingTaskId = null;
        render();
      }
    };
    taskEditor.onblur = () => {
      window.setTimeout(saveTaskEdit, 80);
    };
  }

  const parkingEditor = root.querySelector<HTMLInputElement>("#active-parking-editor");
  if (parkingEditor) {
    const parkId = parkingEditor.dataset.parkingId ?? "";
    let done = false;
    const saveParkEdit = async () => {
      if (done) return;
      done = true;
      const item = state.snapshot.parking.find((p) => p.id === parkId);
      const nextText = parkingEditor.value.trim();
      state.editingParkingId = null;
      if (item && nextText && nextText !== item.content) {
        try {
          await FlowService.updateParking(item.id, nextText, item.projectId ?? "");
          await refreshData();
          return;
        } catch (err) {
          showToast(`修改失败：${String(err)}`);
        }
      }
      render();
    };
    parkingEditor.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        saveParkEdit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        done = true;
        state.editingParkingId = null;
        render();
      }
    };
    parkingEditor.onblur = () => {
      window.setTimeout(saveParkEdit, 80);
    };
  }

  const mistakeEditor = root.querySelector<HTMLInputElement>("#active-mistake-editor");
  if (mistakeEditor) {
    const mId = mistakeEditor.dataset.mistakeId ?? "";
    let done = false;
    const saveMistakeEdit = async () => {
      if (done) return;
      done = true;
      const item = state.snapshot.mistakes.find((m) => m.id === mId);
      const nextText = mistakeEditor.value.trim();
      state.editingMistakeId = null;
      if (item && nextText && nextText !== item.summary) {
        try {
          await FlowService.updateMistake(item.id, item.kind ?? "issue", nextText, item.tag, item.projectId ?? "");
          await refreshData();
          return;
        } catch (err) {
          showToast(`修改失败：${String(err)}`);
        }
      }
      render();
    };
    mistakeEditor.onkeydown = (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        saveMistakeEdit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        done = true;
        state.editingMistakeId = null;
        render();
      }
    };
    mistakeEditor.onblur = () => {
      window.setTimeout(saveMistakeEdit, 80);
    };
  }

  // Active Markdown Block Editor
  const activeEditor = root.querySelector<HTMLTextAreaElement>("#active-block-editor");
  if (activeEditor) {
    const blockId = activeEditor.dataset.blockId ?? "";
    let committing = false;

    const commitBlock = async (closeAfter: boolean) => {
      if (committing) return;
      committing = true;
      const blk = state.snapshot.blocks.find((b) => b.id === blockId);
      if (!blk) return;
      try {
        await FlowService.saveBlock(blk.id, blk.date, activeEditor.value, blk.projectId ?? "", "", blk.parentId ?? "");
        if (closeAfter && state.editingBlockId === blockId) {
          state.editingBlockId = null;
        }
        await refreshData();
      } catch (err) {
        showToast(`保存区块失败：${String(err)}`);
      }
    };

    activeEditor.oninput = () => autoSizeTextarea(activeEditor);

    activeEditor.onkeydown = async (e) => {
      if (e.isComposing) return;

      // Notion-style Tab / Shift+Tab:
      // For single-line blocks (or caret at very start), nest/outdent the whole block!
      // For multi-line blocks, indent/outdent text lines by 2 spaces.
      if (e.key === "Tab") {
        e.preventDefault();
        const val = activeEditor.value;
        const start = activeEditor.selectionStart;
        const end = activeEditor.selectionEnd;
        const isSingleLineOrStart = !val.includes("\n") || start === 0;

        if (isSingleLineOrStart) {
          const blk = state.snapshot.blocks.find((b) => b.id === blockId);
          if (!blk || committing) return;
          if (e.shiftKey) {
            if (!blk.parentId) return;
            committing = true;
            const parent = state.snapshot.blocks.find((b) => b.id === blk.parentId);
            try {
              await FlowService.saveBlock(blk.id, blk.date, val, blk.projectId ?? "", "", blk.parentId ?? "");
              await FlowService.setBlockParent(blk.id, parent?.parentId ?? "");
              state.editingBlockId = blk.id;
              await refreshData();
            } catch (err) {
              showToast(`调整层级失败：${String(err)}`);
            }
            return;
          } else {
            const siblings = state.snapshot.blocks
              .filter(
                (b) =>
                  b.date === state.selectedDate &&
                  (b.parentId ?? "") === (blk.parentId ?? "") &&
                  (!state.selectedProjectId || b.projectId === state.selectedProjectId),
              )
              .sort((a, b) => a.order - b.order);
            const idx = siblings.findIndex((b) => b.id === blk.id);
            const prevSib = idx > 0 ? siblings[idx - 1] : undefined;
            if (!prevSib) return;
            committing = true;
            try {
              await FlowService.saveBlock(blk.id, blk.date, val, blk.projectId ?? "", "", blk.parentId ?? "");
              state.collapsedBlockIds.delete(prevSib.id);
              await FlowService.setBlockParent(blk.id, prevSib.id);
              state.editingBlockId = blk.id;
              await refreshData();
            } catch (err) {
              showToast(`缩进失败：${String(err)}`);
            }
            return;
          }
        }

        if (e.shiftKey) {
          const lineStart = val.lastIndexOf("\n", start - 1) + 1;
          if (val.slice(lineStart, lineStart + 2) === "  ") {
            activeEditor.value = val.slice(0, lineStart) + val.slice(lineStart + 2);
            activeEditor.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2));
            autoSizeTextarea(activeEditor);
          }
        } else {
          activeEditor.value = val.slice(0, start) + "  " + val.slice(end);
          activeEditor.setSelectionRange(start + 2, start + 2);
          autoSizeTextarea(activeEditor);
        }
        return;
      }

      const val = activeEditor.value;
      const insideFence = (val.match(/^```/gm)?.length ?? 0) % 2 === 1;

      if (e.key === "Escape") {
        e.preventDefault();
        await commitBlock(true);
        return;
      }

      if (e.key === "Enter" && !e.shiftKey && !insideFence) {
        e.preventDefault();
        if (committing) return;
        committing = true;
        const blk = state.snapshot.blocks.find((b) => b.id === blockId);
        if (!blk) return;
        try {
          await FlowService.saveBlock(blk.id, blk.date, activeEditor.value, blk.projectId ?? "", "", blk.parentId ?? "");
          const created = await FlowService.saveBlock(
            "",
            blk.date,
            "",
            blk.projectId ?? state.selectedProjectId,
            blk.id,
            blk.parentId ?? "",
          );
          state.editingBlockId = created.id;
          await refreshData();
        } catch (err) {
          showToast(`新建区块失败：${String(err)}`);
        }
        return;
      }

      if (e.key === "Backspace" && activeEditor.value === "") {
        e.preventDefault();
        if (committing) return;
        committing = true;
        const blk = state.snapshot.blocks.find((b) => b.id === blockId);
        // If this is an empty nested child block, outdent it first (Notion feel); else delete it.
        if (blk && blk.parentId) {
          const parent = state.snapshot.blocks.find((b) => b.id === blk.parentId);
          try {
            await FlowService.setBlockParent(blk.id, parent?.parentId ?? "");
            state.editingBlockId = blk.id;
            await refreshData();
          } catch (err) {
            showToast(`退级失败：${String(err)}`);
          }
          return;
        }
        const dayBlocks = state.snapshot.blocks
          .filter((b) => b.date === state.selectedDate && (!state.selectedProjectId || b.projectId === state.selectedProjectId))
          .sort((a, b) => a.order - b.order);
        const idx = dayBlocks.findIndex((b) => b.id === blockId);
        const prevId = idx > 0 ? dayBlocks[idx - 1]?.id ?? null : null;
        try {
          await FlowService.deleteBlock(blockId);
          state.editingBlockId = prevId;
          await refreshData();
        } catch (err) {
          showToast(`删除区块失败：${String(err)}`);
        }
      }
    };

    activeEditor.onblur = () => {
      window.setTimeout(() => {
        if (state.editingBlockId === blockId) {
          commitBlock(true);
        }
      }, 120);
    };
  }

  // Click actions
  root.querySelectorAll<HTMLElement>("[data-action]").forEach((el) => {
    el.onclick = async (e) => {
      const action = el.dataset.action;
      if (
        action === "delete-custom-tag" ||
        action === "delete-project" ||
        action === "toggle-md-check" ||
        action === "cycle-project" ||
        action === "preview-image"
      ) {
        e.stopPropagation();
      }
      if (el.classList.contains("modal-backdrop") && e.target !== el) {
        return;
      }
      const id = el.dataset.id ?? "";

      try {
        if (action === "minimize-to-float") {
          await AppService.minimizeToFloat();
          return;
        }
        if (action === "toggle-pin") {
          state.pinned = await AppService.setAlwaysOnTop(!state.pinned);
          showToast(state.pinned ? "窗口已置顶" : "已取消窗口置顶");
          return;
        }
        if (action === "toggle-compact") {
          state.compact = await AppService.setCompactMode(!state.compact);
          if (state.compact) state.view = "focus";
          render();
          return;
        }
        if (action === "select-project") {
          state.selectedProjectId = id;
          state.editingBlockId = null;
          state.showCarryover = false;
          render();
          return;
        }
        if (action === "open-project-modal") {
          state.showProjectModal = true;
          state.confirmDeleteProjId = null;
          render();
          document.getElementById("new-project-input")?.focus();
          return;
        }
        if (action === "close-project-modal") {
          state.showProjectModal = false;
          state.confirmDeleteProjId = null;
          render();
          return;
        }
        if (action === "pick-project-color") {
          state.newProjectColor = el.dataset.color || "#3b82f6";
          render();
          return;
        }
        if (action === "view-archived-project") {
          state.selectedProjectId = id;
          state.showProjectModal = false;
          state.confirmDeleteProjId = null;
          state.view = "focus";
          render();
          return;
        }
        if (action === "toggle-archive-project") {
          const archived = el.dataset.archived === "true";
          const proj = getProjectById(id);
          await FlowService.setProjectArchived(id, archived);
          if (archived && state.selectedProjectId === id) {
            state.selectedProjectId = "";
          }
          showToast(
            archived
              ? `「${proj?.name ?? "项目"}」已移至下方「已归档」列表，随时可在项目管理中查看或恢复`
              : `「${proj?.name ?? "项目"}」已恢复到顶部项目栏`,
          );
          await refreshData();
          return;
        }
        if (action === "ask-delete-project") {
          state.confirmDeleteProjId = id;
          render();
          return;
        }
        if (action === "cancel-delete-project") {
          state.confirmDeleteProjId = null;
          render();
          return;
        }
        if (action === "confirm-delete-project") {
          if (!id) return;
          await FlowService.deleteProject(id);
          if (state.selectedProjectId === id) state.selectedProjectId = "";
          state.confirmDeleteProjId = null;
          showToast("已删除项目（关联任务与笔记已保留为未归类）");
          await refreshData();
          return;
        }
        if (action === "cycle-project") {
          const target = el.dataset.target;
          if (target === "task") {
            const task = state.snapshot.tasks.find((t) => t.id === id);
            if (!task) return;
            await FlowService.updateTask(
              task.id,
              task.title,
              task.isMain,
              task.status,
              task.anchor,
              nextProjectId(task.projectId),
            );
            await refreshData();
          } else if (target === "block") {
            const blk = state.snapshot.blocks.find((b) => b.id === id);
            if (!blk) return;
            await FlowService.saveBlock(blk.id, blk.date, blk.content, nextProjectId(blk.projectId), "", blk.parentId ?? "");
            await refreshData();
          } else if (target === "parking") {
            const pk = state.snapshot.parking.find((p) => p.id === id);
            if (!pk) return;
            await FlowService.updateParkingProject(pk.id, nextProjectId(pk.projectId));
            await refreshData();
          }
          return;
        }
        if (action === "shift-day") {
          const delta = Number(el.dataset.delta || "0");
          state.selectedDate = shiftDays(state.selectedDate, delta);
          const d = parseYMD(state.selectedDate);
          state.calYear = d.getFullYear();
          state.calMonth = d.getMonth();
          state.editingBlockId = null;
          render();
          return;
        }
        if (action === "goto-today") {
          state.selectedDate = todayStr();
          const d = new Date();
          state.calYear = d.getFullYear();
          state.calMonth = d.getMonth();
          state.editingBlockId = null;
          state.editingReviewNote = false;
          render();
          return;
        }
        if (action === "toggle-done") {
          const task = state.snapshot.tasks.find((t) => t.id === id);
          if (!task) return;
          const nextStatus: TaskStatus = task.status === "done" ? "todo" : "done";
          await FlowService.updateTask(task.id, task.title, task.isMain, nextStatus, task.anchor, task.projectId ?? "");
          await refreshData();
          return;
        }
        if (action === "set-status") {
          const task = state.snapshot.tasks.find((t) => t.id === id);
          if (!task) return;
          const nextStatus = el.dataset.status as TaskStatus;
          await FlowService.updateTask(task.id, task.title, task.isMain, nextStatus, task.anchor, task.projectId ?? "");
          await refreshData();
          return;
        }
        if (action === "delete-task") {
          await FlowService.deleteTask(id);
          await refreshData();
          return;
        }
        if (action === "open-wait") {
          state.waitModalTaskId = id;
          render();
          document.getElementById("wait-anchor-input")?.focus();
          return;
        }
        if (action === "close-wait-modal") {
          state.waitModalTaskId = null;
          render();
          return;
        }
        if (action === "toggle-carryover") {
          state.showCarryover = !state.showCarryover;
          render();
          return;
        }
        if (action === "toggle-collapse-task") {
          if (state.collapsedTaskIds.has(id)) state.collapsedTaskIds.delete(id);
          else state.collapsedTaskIds.add(id);
          render();
          return;
        }
        if (action === "open-add-subtask") {
          clearInlineEdits();
          state.collapsedTaskIds.delete(id);
          state.addingSubtaskForId = id;
          render();
          return;
        }
        if (action === "close-add-subtask") {
          state.addingSubtaskForId = null;
          render();
          return;
        }
        if (action === "indent-task") {
          const newParent = el.dataset.parent ?? "";
          if (!newParent) return;
          state.collapsedTaskIds.delete(newParent);
          await FlowService.setTaskParent(id, newParent);
          await refreshData();
          return;
        }
        if (action === "outdent-task") {
          const task = state.snapshot.tasks.find((t) => t.id === id);
          if (!task || !task.parentId) return;
          const parent = state.snapshot.tasks.find((t) => t.id === task.parentId);
          await FlowService.setTaskParent(id, parent?.parentId ?? "");
          await refreshData();
          return;
        }
        if (action === "carry-task-today") {
          const prev = state.snapshot.tasks.find((t) => t.id === id);
          if (!prev) return;
          const newRoot = await FlowService.addTask(
            state.selectedDate,
            prev.title,
            true,
            "todo",
            prev.anchor,
            prev.projectId ?? state.selectedProjectId,
            "",
          );
          // Carry unfinished direct sub-tasks along with parent
          const prevKids = state.snapshot.tasks
            .filter((t) => t.parentId === prev.id && t.status !== "done" && t.status !== "dropped")
            .sort((a, b) => a.order - b.order);
          for (const k of prevKids) {
            await FlowService.addTask(
              state.selectedDate,
              k.title,
              false,
              "todo",
              k.anchor,
              k.projectId ?? prev.projectId ?? state.selectedProjectId,
              newRoot.id,
            );
            await FlowService.updateTask(k.id, k.title, k.isMain, "dropped", k.anchor, k.projectId ?? "");
          }
          await FlowService.updateTask(prev.id, prev.title, prev.isMain, "dropped", prev.anchor, prev.projectId ?? "");
          showToast("已延续到今日主线");
          await refreshData();
          return;
        }
        if (action === "edit-task") {
          if (hasActiveTextSelection()) return;
          clearInlineEdits();
          state.editingTaskId = id;
          render();
          return;
        }
        if (action === "edit-parking") {
          if (hasActiveTextSelection()) return;
          clearInlineEdits();
          state.editingParkingId = id;
          render();
          return;
        }
        if (action === "edit-mistake") {
          if (hasActiveTextSelection()) return;
          clearInlineEdits();
          state.editingMistakeId = id;
          render();
          return;
        }
        if (action === "edit-block") {
          if (hasActiveTextSelection()) return;
          const prevEl = document.getElementById("active-block-editor") as HTMLTextAreaElement | null;
          if (prevEl && prevEl.dataset.blockId && prevEl.dataset.blockId !== id) {
            const prevBlk = state.snapshot.blocks.find((b) => b.id === prevEl.dataset.blockId);
            if (prevBlk && prevBlk.content !== prevEl.value) {
              await FlowService.saveBlock(prevBlk.id, prevBlk.date, prevEl.value, prevBlk.projectId ?? "", "", prevBlk.parentId ?? "");
              state.snapshot = await FlowService.getSnapshot();
            }
          }
          clearInlineEdits();
          state.editingBlockId = id;
          render();
          return;
        }
        if (action === "toggle-collapse-block") {
          if (state.collapsedBlockIds.has(id)) state.collapsedBlockIds.delete(id);
          else state.collapsedBlockIds.add(id);
          render();
          return;
        }
        if (action === "insert-block-after") {
          const blk = state.snapshot.blocks.find((b) => b.id === id);
          const created = await FlowService.saveBlock(
            "",
            state.selectedDate,
            "",
            blk?.projectId ?? state.selectedProjectId,
            id,
            blk?.parentId ?? "",
          );
          clearInlineEdits();
          state.editingBlockId = created.id;
          await refreshData();
          return;
        }
        if (action === "add-child-block") {
          const blk = state.snapshot.blocks.find((b) => b.id === id);
          state.collapsedBlockIds.delete(id);
          const created = await FlowService.saveBlock(
            "",
            state.selectedDate,
            "",
            blk?.projectId ?? state.selectedProjectId,
            "",
            id,
          );
          clearInlineEdits();
          state.editingBlockId = created.id;
          await refreshData();
          return;
        }
        if (action === "indent-block") {
          const newParent = el.dataset.parent ?? "";
          if (!newParent) return;
          state.collapsedBlockIds.delete(newParent);
          await FlowService.setBlockParent(id, newParent);
          await refreshData();
          return;
        }
        if (action === "outdent-block") {
          const blk = state.snapshot.blocks.find((b) => b.id === id);
          if (!blk || !blk.parentId) return;
          const parent = state.snapshot.blocks.find((b) => b.id === blk.parentId);
          await FlowService.setBlockParent(id, parent?.parentId ?? "");
          await refreshData();
          return;
        }
        if (action === "preview-image") {
          const src = el.dataset.src ?? "";
          if (src) {
            state.lightboxSrc = src;
            render();
          }
          return;
        }
        if (action === "close-lightbox") {
          state.lightboxSrc = null;
          render();
          return;
        }
        if (action === "pick-image") {
          const url = await FlowService.pickImage();
          if (url) {
            await insertMarkdownImage(url, "image");
          }
          return;
        }
        if (action === "add-empty-block") {
          const created = await FlowService.saveBlock("", state.selectedDate, "", state.selectedProjectId, "", "");
          clearInlineEdits();
          state.editingBlockId = created.id;
          await refreshData();
          return;
        }
        if (action === "delete-block") {
          if (state.editingBlockId === id) state.editingBlockId = null;
          await FlowService.deleteBlock(id);
          await refreshData();
          return;
        }
        if (action === "toggle-md-check") {
          const bId = el.dataset.blockId ?? "";
          const lineIdx = Number(el.dataset.line ?? "-1");
          if (lineIdx < 0) return;
          if (bId.startsWith("principle:")) {
            const cardId = bId.slice("principle:".length);
            const card = (state.snapshot.principles ?? []).find((c) => c.id === cardId);
            if (!card) return;
            const nextContent = toggleChecklistLine(card.content, lineIdx);
            await FlowService.savePrinciple(card.id, card.title, nextContent, card.color, card.projectId ?? "");
            await refreshData();
            return;
          }
          const blk = state.snapshot.blocks.find((b) => b.id === bId);
          if (!blk) return;
          const nextContent = toggleChecklistLine(blk.content, lineIdx);
          await FlowService.saveBlock(blk.id, blk.date, nextContent, blk.projectId ?? "", "", blk.parentId ?? "");
          await refreshData();
          return;
        }
        if (action === "filter-principles") {
          state.principlesProjectFilter = id;
          state.editingPrincipleId = null;
          state.confirmDeletePrincipleId = null;
          render();
          return;
        }
        if (action === "add-principle") {
          const projId =
            state.principlesProjectFilter && state.principlesProjectFilter !== "__global__"
              ? state.principlesProjectFilter
              : "";
          const created = await FlowService.savePrinciple("", "新方法论", "", "yellow", projId);
          state.editingPrincipleId = created.id;
          state.editingPrincipleColor = created.color || "yellow";
          state.confirmDeletePrincipleId = null;
          await refreshData();
          return;
        }
        if (action === "edit-principle") {
          if (hasActiveTextSelection()) return;
          const card = (state.snapshot.principles ?? []).find((c) => c.id === id);
          if (!card) return;
          state.editingPrincipleId = card.id;
          state.editingPrincipleColor = card.color || "yellow";
          state.confirmDeletePrincipleId = null;
          render();
          return;
        }
        if (action === "cancel-edit-principle") {
          state.editingPrincipleId = null;
          render();
          return;
        }
        if (action === "pick-principle-color") {
          const color = el.dataset.color || "yellow";
          state.editingPrincipleColor = color;
          const cardEl = el.closest(".principle-card");
          if (cardEl) {
            cardEl.classList.remove("note-yellow", "note-paper", "note-blue", "note-green", "note-rose");
            cardEl.classList.add(noteColorClass(color));
            cardEl.querySelectorAll(".note-color-dot").forEach((dot) => {
              dot.classList.toggle("selected", (dot as HTMLElement).dataset.color === color);
            });
          }
          return;
        }
        if (action === "pop-principle") {
          if (!id) return;
          await AppService.openPrincipleWindow(id);
          return;
        }
        if (action === "ask-delete-principle") {
          state.confirmDeletePrincipleId = id;
          render();
          return;
        }
        if (action === "cancel-delete-principle") {
          state.confirmDeletePrincipleId = null;
          render();
          return;
        }
        if (action === "confirm-delete-principle") {
          if (!id) return;
          if (state.editingPrincipleId === id) state.editingPrincipleId = null;
          state.confirmDeletePrincipleId = null;
          await FlowService.deletePrinciple(id);
          showToast("已删除方法论卡片");
          await refreshData();
          return;
        }
        if (action === "open-promote-insight") {
          state.promoteInsightId = id;
          render();
          return;
        }
        if (action === "close-promote-modal") {
          state.promoteInsightId = null;
          render();
          return;
        }
        if (action === "append-insight-to-principle") {
          const insight = state.snapshot.mistakes.find((m) => m.id === state.promoteInsightId);
          if (!insight || !id) return;
          const updated = await FlowService.appendToPrinciple(id, insight.summary);
          state.promoteInsightId = null;
          showToast(`已沉淀到「${updated.title}」`);
          await refreshData();
          return;
        }
        if (action === "promote-parking") {
          const isMain = el.dataset.main === "true";
          await FlowService.promoteParking(id, state.selectedDate, isMain);
          showToast("已转入今日主线");
          await refreshData();
          return;
        }
        if (action === "delete-parking") {
          await FlowService.deleteParking(id);
          await refreshData();
          return;
        }
        if (action === "set-reflection-kind") {
          state.reflectionKind = (el.dataset.kind as ReflectionKind) || "insight";
          render();
          document.getElementById("mistake-summary-input")?.focus();
          return;
        }
        if (action === "pick-mistake-tag") {
          const tag = el.dataset.tag ?? "";
          state.selectedMistakeTag = state.selectedMistakeTag === tag ? "" : tag;
          render();
          return;
        }
        if (action === "delete-custom-tag") {
          const tag = el.dataset.tag ?? "";
          if (!tag) return;
          await FlowService.deleteCustomTag(tag);
          if (state.selectedMistakeTag === tag) state.selectedMistakeTag = "";
          await refreshData();
          return;
        }
        if (action === "delete-mistake") {
          await FlowService.deleteMistake(id);
          await refreshData();
          return;
        }
        if (action === "set-cal-range") {
          state.calRange = (el.dataset.range as CalendarRange) || "month";
          render();
          return;
        }
        if (action === "shift-cal") {
          const delta = Number(el.dataset.delta || "0");
          if (state.calRange === "year") {
            state.calYear += delta;
          } else {
            const d = new Date(state.calYear, state.calMonth + delta, 1);
            state.calYear = d.getFullYear();
            state.calMonth = d.getMonth();
          }
          render();
          return;
        }
        if (action === "select-cal-day") {
          const date = el.dataset.date;
          if (!date) return;
          state.selectedDate = date;
          const d = parseYMD(date);
          state.calYear = d.getFullYear();
          state.calMonth = d.getMonth();
          state.editingReviewNote = false;
          render();
          return;
        }
        if (action === "open-day-in-focus") {
          const date = el.dataset.date;
          if (date) state.selectedDate = date;
          state.view = "focus";
          render();
          return;
        }
        if (action === "set-review-scope") {
          state.reviewScope = (el.dataset.scope as ReviewScope) || "day";
          state.editingReviewNote = false;
          render();
          return;
        }
        if (action === "set-stats-range") {
          state.statsRangeAll = el.dataset.all === "true";
          state.statsFilterTag = "";
          render();
          return;
        }
        if (action === "filter-stats-tag") {
          const tag = el.dataset.tag ?? "";
          state.statsFilterTag = state.statsFilterTag === tag ? "" : tag;
          render();
          return;
        }
        if (action === "toggle-edit-review-note") {
          state.editingReviewNote = !state.editingReviewNote;
          render();
          return;
        }
        if (action === "ai-summarize") {
          state.aiSummarizing = true;
          render();
          try {
            await AIService.generateReviewSummary(
              el.dataset.scope || "总结",
              el.dataset.title || "复盘",
              el.dataset.start || state.selectedDate,
              el.dataset.end || state.selectedDate,
              el.dataset.key || "",
            );
            state.aiSummarizing = false;
            state.editingReviewNote = false;
            showToast("AI 总结已生成并保存");
            await refreshData();
          } catch (err) {
            state.aiSummarizing = false;
            const msg = String(err);
            if (msg.includes("NO_API_KEY")) {
              state.view = "about";
              showToast("请先在 AI 设置中填写 API Key");
              document.getElementById("ai-api-key")?.focus();
            } else {
              showToast(msg.replace(/^Error:\s*/, ""));
            }
          }
          return;
        }
        if (action === "export-review") {
          const md = await FlowService.exportReviewMarkdown(
            el.dataset.title || "复盘",
            el.dataset.start || state.selectedDate,
            el.dataset.end || state.selectedDate,
            el.dataset.key || "",
          );
          try {
            await AppService.copyText(md);
          } catch {
            await navigator.clipboard.writeText(md);
          }
          showToast("复盘 Markdown 已复制到剪贴板");
          return;
        }
        if (action === "pick-ai-preset") {
          const preset = state.aiPresets.find((p) => p.id === id);
          if (!preset) return;
          const keyEl = root.querySelector<HTMLInputElement>("#ai-api-key");
          const headersEl = root.querySelector<HTMLTextAreaElement>("#ai-headers");
          const parsedHeaders = headersEl ? parseHeadersText(headersEl.value).headers : state.aiConfig.headers;
          state.aiConfig = {
            provider: preset.id,
            baseUrl: preset.baseUrl || state.aiConfig.baseUrl,
            apiKey: keyEl ? keyEl.value : state.aiConfig.apiKey,
            model: preset.defaultModel || state.aiConfig.model,
            headers: parsedHeaders,
          };
          state.aiTestStatus = "";
          render();
          return;
        }
        if (action === "toggle-show-key") {
          const baseEl = root.querySelector<HTMLInputElement>("#ai-base-url");
          const keyEl = root.querySelector<HTMLInputElement>("#ai-api-key");
          const modelEl = root.querySelector<HTMLInputElement>("#ai-model");
          const headersEl = root.querySelector<HTMLTextAreaElement>("#ai-headers");
          if (baseEl) state.aiConfig.baseUrl = baseEl.value;
          if (keyEl) state.aiConfig.apiKey = keyEl.value;
          if (modelEl) state.aiConfig.model = modelEl.value;
          if (headersEl) {
            const p = parseHeadersText(headersEl.value);
            if (!p.error) state.aiConfig.headers = p.headers;
          }
          state.showApiKey = !state.showApiKey;
          render();
          return;
        }
        if (action === "test-ai-config") {
          const baseEl = root.querySelector<HTMLInputElement>("#ai-base-url");
          const keyEl = root.querySelector<HTMLInputElement>("#ai-api-key");
          const modelEl = root.querySelector<HTMLInputElement>("#ai-model");
          const headersEl = root.querySelector<HTMLTextAreaElement>("#ai-headers");
          const parsed = parseHeadersText(headersEl?.value ?? "");
          if (parsed.error) {
            state.aiTestStatus = parsed.error;
            render();
            return;
          }
          const cfg: AIConfig = {
            provider: state.aiConfig.provider,
            baseUrl: baseEl?.value.trim() ?? state.aiConfig.baseUrl,
            apiKey: keyEl?.value.trim() ?? state.aiConfig.apiKey,
            model: modelEl?.value.trim() ?? state.aiConfig.model,
            headers: parsed.headers,
          };
          state.aiConfig = cfg;
          state.aiTesting = true;
          state.aiTestStatus = "正在测试连接…";
          render();
          try {
            const reply = await AIService.testConnection(cfg);
            state.aiTesting = false;
            state.aiTestStatus = `连接成功：${reply}`;
            render();
          } catch (err) {
            state.aiTesting = false;
            state.aiTestStatus = `连接失败：${String(err).replace(/^Error:\s*/, "")}`;
            render();
          }
          return;
        }
        if (action === "open-data-folder") {
          await FlowService.openDataFolder();
          return;
        }
        if (action === "export-data-package") {
          state.dataPkgBusy = true;
          state.confirmReplaceImport = false;
          render();
          try {
            const res = await FlowService.exportDataPackage();
            state.dataPkgBusy = false;
            if (res.canceled) {
              render();
              return;
            }
            const fileName = res.path.split(/[\\/]/).pop() || res.path;
            state.dataPkgStatus = `已导出 ${fileName}（${res.projects} 个项目 · ${res.tasks} 条任务 · ${res.blocks} 个区块 · ${res.mistakes} 条复盘 · ${res.notes} 篇总结 · ${res.principles} 张方法论卡片 · ${res.images} 张图片）`;
            showToast("数据包导出成功");
          } catch (err) {
            state.dataPkgBusy = false;
            state.dataPkgStatus = `导出失败：${String(err).replace(/^Error:\s*/, "")}`;
            showToast("数据包导出失败");
          }
          return;
        }
        if (action === "import-data-merge") {
          state.dataPkgBusy = true;
          state.confirmReplaceImport = false;
          render();
          try {
            const res = await FlowService.importDataPackage("merge");
            state.dataPkgBusy = false;
            if (res.canceled) {
              render();
              return;
            }
            const fileName = res.path.split(/[\\/]/).pop() || res.path;
            state.dataPkgStatus = `已合并导入 ${fileName}（包内含 ${res.projects} 个项目 · ${res.tasks} 条任务 · ${res.blocks} 个区块 · 新增 ${res.images} 张图片；导入前已自动备份到 backups/）`;
            showToast("合并导入完成");
            await refreshData();
          } catch (err) {
            state.dataPkgBusy = false;
            state.dataPkgStatus = `导入失败：${String(err).replace(/^Error:\s*/, "")}`;
            showToast("数据包导入失败");
          }
          return;
        }
        if (action === "ask-import-replace") {
          state.confirmReplaceImport = true;
          render();
          return;
        }
        if (action === "cancel-import-replace") {
          state.confirmReplaceImport = false;
          render();
          return;
        }
        if (action === "confirm-import-replace") {
          state.dataPkgBusy = true;
          state.confirmReplaceImport = false;
          render();
          try {
            const res = await FlowService.importDataPackage("replace");
            state.dataPkgBusy = false;
            if (res.canceled) {
              render();
              return;
            }
            const fileName = res.path.split(/[\\/]/).pop() || res.path;
            state.selectedProjectId = "";
            state.editingBlockId = null;
            state.dataPkgStatus = `已覆盖恢复 ${fileName}（${res.projects} 个项目 · ${res.tasks} 条任务 · ${res.blocks} 个区块 · ${res.images} 张图片；原数据已自动备份到 backups/）`;
            showToast("覆盖恢复完成");
            await refreshData();
          } catch (err) {
            state.dataPkgBusy = false;
            state.dataPkgStatus = `恢复失败：${String(err).replace(/^Error:\s*/, "")}`;
            showToast("覆盖恢复失败");
          }
          return;
        }
        if (action === "check-updates") {
          state.updateChecking = true;
          render();
          state.updateCheck = await AppService.checkUpdates();
          state.appInfo = await AppService.getInfo();
          state.updateChecking = false;
          render();
          return;
        }
        if (action === "open-updater-window") {
          await AppService.openUpdaterWindow();
          return;
        }
        if (action === "install-update") {
          await AppService.installUpdate();
          return;
        }
        if (action === "relaunch-app") {
          await AppService.relaunch();
          return;
        }
      } catch (err) {
        state.updateChecking = false;
        showToast(`操作失败：${String(err)}`);
      }
    };
  });

  // Add project (inside Project Manager modal)
  const addProjectForm = root.querySelector<HTMLFormElement>("#add-project-form");
  if (addProjectForm) {
    addProjectForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector<HTMLInputElement>("#new-project-input");
      const name = input?.value.trim() ?? "";
      if (!name) return;
      try {
        const proj = await FlowService.addProject(name, state.newProjectColor);
        state.selectedProjectId = proj.id;
        state.newProjectColor = PROJECT_COLORS[(state.snapshot.projects.length + 1) % PROJECT_COLORS.length] ?? "#3b82f6";
        showToast(`已创建项目「${proj.name}」`);
        await refreshData();
      } catch (err) {
        showToast(`创建项目失败：${String(err)}`);
      }
    };
  }

  // Add main-line goal
  const addTaskForm = root.querySelector<HTMLFormElement>("#add-task-form");
  if (addTaskForm) {
    addTaskForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector<HTMLInputElement>("#task-title-input");
      const projSelect = root.querySelector<HTMLSelectElement>("#task-proj-select");
      const title = input?.value.trim() ?? "";
      if (!title) return;
      const projectId = state.selectedProjectId || (projSelect?.value ?? "");
      try {
        const hasFocus = state.snapshot.tasks.some(
          (t) => t.date === state.selectedDate && t.status === "focus",
        );
        await FlowService.addTask(
          state.selectedDate,
          title,
          true,
          hasFocus ? "todo" : "focus",
          "",
          projectId,
          "",
        );
        await refreshData();
        document.getElementById("task-title-input")?.focus();
      } catch (err) {
        showToast(`添加失败：${String(err)}`);
      }
    };
  }

  // Add nested sub-task (Enter keeps input open for quick batch entry, Esc closes)
  const addSubtaskForm = root.querySelector<HTMLFormElement>("#add-subtask-form");
  if (addSubtaskForm) {
    const subInput = root.querySelector<HTMLInputElement>("#subtask-title-input");
    if (subInput) {
      subInput.onkeydown = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          state.addingSubtaskForId = null;
          render();
        }
      };
    }
    addSubtaskForm.onsubmit = async (e) => {
      e.preventDefault();
      const parentId = addSubtaskForm.dataset.parentId ?? "";
      const title = subInput?.value.trim() ?? "";
      if (!parentId || !title) return;
      try {
        await FlowService.addTask(state.selectedDate, title, false, "todo", "", state.selectedProjectId, parentId);
        await refreshData();
      } catch (err) {
        showToast(`添加子任务失败：${String(err)}`);
      }
    };
  }

  // Quick-add Markdown block at bottom
  const quickBlockForm = root.querySelector<HTMLFormElement>("#quick-block-form");
  if (quickBlockForm) {
    quickBlockForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector<HTMLInputElement>("#quick-block-input");
      const text = input?.value ?? "";
      if (!text.trim()) return;
      try {
        await FlowService.saveBlock("", state.selectedDate, text, state.selectedProjectId, "", "");
        await refreshData();
        document.getElementById("quick-block-input")?.focus();
      } catch (err) {
        showToast(`添加区块失败：${String(err)}`);
      }
    };
  }

  // Parking lot add
  const addParkingForm = root.querySelector<HTMLFormElement>("#add-parking-form");
  if (addParkingForm) {
    addParkingForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector<HTMLInputElement>("#parking-input");
      const projSelect = root.querySelector<HTMLSelectElement>("#parking-proj-select");
      const text = input?.value.trim() ?? "";
      if (!text) return;
      const projectId = state.selectedProjectId || (projSelect?.value ?? "");
      try {
        await FlowService.addParking(text, projectId);
        await refreshData();
        document.getElementById("parking-input")?.focus();
      } catch (err) {
        showToast(`暂存失败：${String(err)}`);
      }
    };
  }

  // Add custom tag
  const addTagForm = root.querySelector<HTMLFormElement>("#add-custom-tag-form");
  if (addTagForm) {
    addTagForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector<HTMLInputElement>("#new-custom-tag-input");
      const raw = input?.value.trim().replace(/^#/, "") ?? "";
      if (!raw) return;
      try {
        await FlowService.addCustomTag(raw);
        state.selectedMistakeTag = raw;
        await refreshData();
        document.getElementById("mistake-summary-input")?.focus();
      } catch (err) {
        showToast(`添加标签失败：${String(err)}`);
      }
    };
  }

  // Quick reflection log (insight or issue)
  const quickMistakeForm = root.querySelector<HTMLFormElement>("#quick-mistake-form");
  if (quickMistakeForm) {
    quickMistakeForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = root.querySelector<HTMLInputElement>("#mistake-summary-input");
      const summary = input?.value.trim() ?? "";
      if (!summary) return;
      const tag = state.selectedMistakeTag || "未分类";
      try {
        await FlowService.addMistake(
          state.selectedDate,
          state.reflectionKind,
          summary,
          tag,
          "",
          "",
          state.selectedProjectId,
        );
        showToast(state.reflectionKind === "insight" ? "已记录思考" : "已记录纠偏");
        await refreshData();
        document.getElementById("mistake-summary-input")?.focus();
      } catch (err) {
        showToast(`记录失败：${String(err)}`);
      }
    };
  }

  // Save AI config
  const aiConfigForm = root.querySelector<HTMLFormElement>("#ai-config-form");
  if (aiConfigForm) {
    aiConfigForm.onsubmit = async (e) => {
      e.preventDefault();
      const baseEl = root.querySelector<HTMLInputElement>("#ai-base-url");
      const keyEl = root.querySelector<HTMLInputElement>("#ai-api-key");
      const modelEl = root.querySelector<HTMLInputElement>("#ai-model");
      const headersEl = root.querySelector<HTMLTextAreaElement>("#ai-headers");
      const parsed = parseHeadersText(headersEl?.value ?? "");
      if (parsed.error) {
        showToast(parsed.error);
        return;
      }
      try {
        state.aiConfig = await AIService.saveConfig({
          provider: state.aiConfig.provider,
          baseUrl: baseEl?.value.trim() ?? "",
          apiKey: keyEl?.value.trim() ?? "",
          model: modelEl?.value.trim() ?? "",
          headers: parsed.headers,
        });
        state.aiTestStatus = "";
        showToast("AI 设置已保存");
      } catch (err) {
        showToast(`保存失败：${String(err)}`);
      }
    };
  }

  // Principle card inline editor form
  const principleEditForm = root.querySelector<HTMLFormElement>("#principle-edit-form");
  if (principleEditForm) {
    const cardId = principleEditForm.dataset.id ?? "";
    const titleEl = root.querySelector<HTMLInputElement>("#active-principle-title");
    const contentEl = root.querySelector<HTMLTextAreaElement>("#active-principle-content");
    const projEl = root.querySelector<HTMLSelectElement>("#active-principle-project");

    const submitPrinciple = async () => {
      const title = titleEl?.value.trim() || "未命名卡片";
      const content = contentEl?.value ?? "";
      const projectId = projEl?.value ?? "";
      try {
        state.editingPrincipleId = null;
        await FlowService.savePrinciple(cardId, title, content, state.editingPrincipleColor, projectId);
        showToast("方法论卡片已保存");
        await refreshData();
      } catch (err) {
        showToast(`保存卡片失败：${String(err)}`);
      }
    };

    principleEditForm.onsubmit = async (e) => {
      e.preventDefault();
      await submitPrinciple();
    };

    if (contentEl) {
      contentEl.onkeydown = (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submitPrinciple();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          state.editingPrincipleId = null;
          render();
          return;
        }
        if (e.key === "Tab") {
          e.preventDefault();
          const val = contentEl.value;
          const start = contentEl.selectionStart;
          const end = contentEl.selectionEnd;
          if (e.shiftKey) {
            const lineStart = val.lastIndexOf("\n", start - 1) + 1;
            if (val.slice(lineStart, lineStart + 2) === "  ") {
              contentEl.value = val.slice(0, lineStart) + val.slice(lineStart + 2);
              contentEl.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2));
            }
          } else {
            contentEl.value = val.slice(0, start) + "  " + val.slice(end);
            contentEl.setSelectionRange(start + 2, start + 2);
          }
        }
      };
    }

    if (titleEl) {
      titleEl.onkeydown = (e) => {
        if (e.isComposing) return;
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          submitPrinciple();
        } else if (e.key === "Escape") {
          e.preventDefault();
          state.editingPrincipleId = null;
          render();
        }
      };
    }
  }

  // Promote insight -> create new methodology card
  const promoteNewForm = root.querySelector<HTMLFormElement>("#promote-new-principle-form");
  if (promoteNewForm) {
    promoteNewForm.onsubmit = async (e) => {
      e.preventDefault();
      const insight = state.snapshot.mistakes.find((m) => m.id === state.promoteInsightId);
      const titleInput = root.querySelector<HTMLInputElement>("#promote-new-title-input");
      const title = titleInput?.value.trim() ?? "";
      if (!insight || !title) return;
      try {
        const created = await FlowService.savePrinciple(
          "",
          title,
          `- ${insight.summary}`,
          "yellow",
          insight.projectId ?? "",
        );
        state.promoteInsightId = null;
        showToast(`已新建方法论「${created.title}」`);
        await refreshData();
      } catch (err) {
        showToast(`新建卡片失败：${String(err)}`);
      }
    };
  }

  // Save review note
  const saveNoteForm = root.querySelector<HTMLFormElement>("#save-note-form");
  if (saveNoteForm) {
    saveNoteForm.onsubmit = async (e) => {
      e.preventDefault();
      const key = saveNoteForm.dataset.key ?? "";
      const content = root.querySelector<HTMLTextAreaElement>("#review-note-input")?.value ?? "";
      if (!key) return;
      try {
        await FlowService.saveNote(key, content);
        state.editingReviewNote = false;
        showToast("总结已保存");
        await refreshData();
      } catch (err) {
        showToast(`保存失败：${String(err)}`);
      }
    };
  }

  // Wait anchor modal
  const waitForm = root.querySelector<HTMLFormElement>("#wait-anchor-form");
  if (waitForm) {
    waitForm.onsubmit = async (e) => {
      e.preventDefault();
      const id = waitForm.dataset.id ?? "";
      const task = state.snapshot.tasks.find((t) => t.id === id);
      if (!task) return;
      const anchor = root.querySelector<HTMLInputElement>("#wait-anchor-input")?.value.trim() ?? "";
      try {
        await FlowService.updateTask(task.id, task.title, task.isMain, "waiting", anchor, task.projectId ?? "");
        state.waitModalTaskId = null;
        showToast("已挂起并保存恢复锚点");
        await refreshData();
      } catch (err) {
        showToast(`更新失败：${String(err)}`);
      }
    };
  }

  const autoCheckEl = root.querySelector<HTMLInputElement>("#pref-auto-check");
  const autoDlEl = root.querySelector<HTMLInputElement>("#pref-auto-download");
  const onPrefChange = async () => {
    try {
      state.appInfo = await AppService.setUpdatePreferences(
        Boolean(autoCheckEl?.checked),
        Boolean(autoDlEl?.checked),
      );
      showToast("更新偏好已保存");
    } catch (err) {
      showToast(`保存失败：${String(err)}`);
    }
  };
  if (autoCheckEl) autoCheckEl.onchange = onPrefChange;
  if (autoDlEl) autoDlEl.onchange = onPrefChange;
}

async function initOrbMode() {
  document.documentElement.classList.add("orb-mode");
  document.body.classList.add("orb-mode");

  const root = document.getElementById("app");
  if (!root) return;

  let badgeCount = 0;
  let hasWaiting = false;
  let tooltip = "FlowBook（点击展开，按住拖动）";

  const loadOrbStatus = async () => {
    try {
      const snap = await FlowService.getSnapshot();
      const today = todayStr();
      const todayTasks = snap.tasks.filter((t) => t.date === today && t.status !== "done" && t.status !== "dropped");
      const focusTask = todayTasks.find((t) => t.status === "focus");
      const waitingTasks = todayTasks.filter((t) => t.status === "waiting");
      badgeCount = todayTasks.length;
      hasWaiting = waitingTasks.length > 0;
      if (focusTask) {
        tooltip = `FlowBook · 聚焦：${focusTask.title}（点击展开，按住拖动）`;
      } else if (waitingTasks[0]) {
        tooltip = `FlowBook · 等待：${waitingTasks[0].title}（点击展开，按住拖动）`;
      } else {
        tooltip = `FlowBook · 今日待办 ${badgeCount} 项（点击展开，按住拖动）`;
      }
      renderOrb();
    } catch {
      // Keep default orb appearance if snapshot fails.
    }
  };

  let dragging = false;
  let rafId = 0;

  const renderOrb = () => {
    const existingBtn = root.querySelector<HTMLDivElement>(".orb-btn");
    if (existingBtn) {
      existingBtn.title = tooltip;
      const existingBadge = existingBtn.querySelector<HTMLSpanElement>(".orb-badge");
      if (badgeCount > 0) {
        if (existingBadge) {
          existingBadge.textContent = String(badgeCount > 99 ? "99+" : badgeCount);
          existingBadge.classList.toggle("has-waiting", hasWaiting);
        } else {
          const span = document.createElement("span");
          span.className = `orb-badge ${hasWaiting ? "has-waiting" : ""}`;
          span.textContent = String(badgeCount > 99 ? "99+" : badgeCount);
          existingBtn.appendChild(span);
        }
      } else if (existingBadge) {
        existingBadge.remove();
      }
      return;
    }

    root.innerHTML = `
      <div class="orb-wrap">
        <div class="orb-btn" id="flowbook-orb" title="${escapeHtml(tooltip)}">
          ${renderBrandLogoSVG(54, "orb")}
          ${badgeCount > 0 ? `<span class="orb-badge ${hasWaiting ? "has-waiting" : ""}">${badgeCount > 99 ? "99+" : badgeCount}</span>` : ""}
        </div>
      </div>
    `;

    const btn = document.getElementById("flowbook-orb");
    if (!btn) return;

    btn.onmouseenter = () => {
      loadOrbStatus();
    };

    btn.onpointerdown = async (e) => {
      if (e.button !== 0) return;
      dragging = true;
      btn.setPointerCapture(e.pointerId);
      await AppService.beginFloatDrag();
    };

    btn.onpointermove = () => {
      if (!dragging || rafId) return;
      rafId = window.requestAnimationFrame(async () => {
        rafId = 0;
        if (!dragging) return;
        const moved = await AppService.updateFloatDrag();
        if (moved) btn.classList.add("dragging");
      });
    };

    const finishPointer = async (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      btn.classList.remove("dragging");
      if (btn.hasPointerCapture(e.pointerId)) {
        btn.releasePointerCapture(e.pointerId);
      }
      const moved = await AppService.endFloatDrag();
      if (!moved) {
        await AppService.restoreFromFloat();
      }
    };

    btn.onpointerup = finishPointer;
    btn.onpointercancel = finishPointer;
  };

  renderOrb();
  await loadOrbStatus();
  window.addEventListener("focus", loadOrbStatus);
}

async function initCardMode(cardId: string) {
  document.documentElement.classList.add("card-mode");
  document.body.classList.add("card-mode");

  const root = document.getElementById("app");
  if (!root) return;

  let card: PrincipleCard | null = null;
  let editing = false;
  let pinned = true;
  let lightboxSrc: string | null = null;
  let saveTimer: number | null = null;
  let saveStatus = "";

  const loadCard = async () => {
    try {
      const snap = await FlowService.getSnapshot();
      card = (snap.principles ?? []).find((c) => c.id === cardId) ?? null;
    } catch {
      card = null;
    }
    renderSticky();
  };

  try {
    pinned = await AppService.isAlwaysOnTop();
  } catch {
    pinned = true;
  }

  const persistDraft = async (titleVal: string, contentVal: string) => {
    if (!card) return;
    const nextTitle = titleVal.trim() || "未命名卡片";
    try {
      card = await FlowService.savePrinciple(card.id, nextTitle, contentVal, card.color, card.projectId ?? "");
      saveStatus = "已自动保存";
      const st = root.querySelector<HTMLElement>("#sticky-save-status");
      if (st) st.textContent = saveStatus;
    } catch {
      saveStatus = "保存失败";
      const st = root.querySelector<HTMLElement>("#sticky-save-status");
      if (st) st.textContent = saveStatus;
    }
  };

  const scheduleAutoSave = (titleVal: string, contentVal: string) => {
    saveStatus = "保存中…";
    const st = root.querySelector<HTMLElement>("#sticky-save-status");
    if (st) st.textContent = saveStatus;
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      persistDraft(titleVal, contentVal);
    }, 450);
  };

  const finishEdit = async () => {
    if (!editing) return;
    const titleEl = root.querySelector<HTMLInputElement>("#sticky-title-input");
    const areaEl = root.querySelector<HTMLTextAreaElement>("#sticky-textarea");
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (card && titleEl && areaEl) {
      await persistDraft(titleEl.value, areaEl.value);
    }
    editing = false;
    renderSticky();
  };

  const renderSticky = () => {
    if (!card) {
      root.innerHTML = `
        <div class="sticky-win note-yellow">
          <div class="sticky-topbar">
            <span class="sticky-title">卡片已删除</span>
            <div class="sticky-actions">
              <button type="button" class="sticky-btn" id="sticky-close-btn" title="关闭窗口">×</button>
            </div>
          </div>
          <div class="sticky-body">
            <div class="muted">该卡片不存在或已被删除。</div>
          </div>
        </div>
      `;
      const closeBtn = document.getElementById("sticky-close-btn");
      if (closeBtn) closeBtn.onclick = () => AppService.closeCurrentWindow();
      return;
    }

    const colorCls = noteColorClass(card.color);
    const swatch = noteColorSwatch(card.color);

    root.innerHTML = `
      <div class="sticky-win ${colorCls}">
        <div class="sticky-topbar">
          <span class="sticky-title" title="${escapeHtml(card.title)}">${escapeHtml(card.title || "未命名卡片")}</span>
          <div class="sticky-actions">
            <button type="button" class="sticky-color-btn" id="sticky-color-btn" style="background:${swatch}" title="切换便签颜色"></button>
            <button type="button" class="sticky-btn ${pinned ? "active" : ""}" id="sticky-pin-btn" title="${pinned ? "已置顶（点击取消置顶）" : "置顶显示"}">📌</button>
            <button type="button" class="sticky-btn ${editing ? "active" : ""}" id="sticky-edit-btn">${editing ? "完成" : "编辑"}</button>
            <button type="button" class="sticky-btn" id="sticky-close-btn" title="关闭便签（数据保留在方法论页）">×</button>
          </div>
        </div>
        ${
          editing
            ? `
          <div class="sticky-edit-wrap">
            <input id="sticky-title-input" class="sticky-title-input" type="text" value="${escapeHtml(card.title)}" placeholder="卡片标题…" autocomplete="off" />
            <textarea id="sticky-textarea" class="sticky-textarea" placeholder="支持 Markdown：# 标题、- 列表、- [ ] 待办、**加粗**、==高亮==…">${escapeHtml(card.content)}</textarea>
            <div class="sticky-foot">
              <span>Tab 缩进 · ==高亮== · Esc 完成</span>
              <span id="sticky-save-status">${escapeHtml(saveStatus || "自动保存")}</span>
            </div>
          </div>
        `
            : `
          <div class="sticky-body" id="sticky-preview-body" title="双击编辑 · 拖选可直接复制">
            ${renderMarkdownBlock(card.content, `principle:${card.id}`)}
          </div>
        `
        }
      </div>
      ${
        lightboxSrc
          ? `<div class="lightbox-backdrop" id="sticky-lightbox" title="点击或按 Esc 关闭"><img class="lightbox-img" src="${escapeHtml(lightboxSrc)}" alt="preview" /></div>`
          : ""
      }
    `;

    const colorBtn = document.getElementById("sticky-color-btn");
    if (colorBtn) {
      colorBtn.onclick = async () => {
        if (!card) return;
        const nextColor = nextNoteColor(card.color);
        const titleEl = root.querySelector<HTMLInputElement>("#sticky-title-input");
        const areaEl = root.querySelector<HTMLTextAreaElement>("#sticky-textarea");
        const t = editing && titleEl ? titleEl.value.trim() || "未命名卡片" : card.title;
        const c = editing && areaEl ? areaEl.value : card.content;
        try {
          card = await FlowService.savePrinciple(card.id, t, c, nextColor, card.projectId ?? "");
          renderSticky();
        } catch {
          // ignore
        }
      };
    }

    const pinBtn = document.getElementById("sticky-pin-btn");
    if (pinBtn) {
      pinBtn.onclick = async () => {
        try {
          pinned = await AppService.setAlwaysOnTop(!pinned);
          renderSticky();
        } catch {
          // ignore
        }
      };
    }

    const editBtn = document.getElementById("sticky-edit-btn");
    if (editBtn) {
      editBtn.onclick = async () => {
        if (editing) {
          await finishEdit();
        } else {
          editing = true;
          saveStatus = "自动保存";
          renderSticky();
        }
      };
    }

    const closeBtn = document.getElementById("sticky-close-btn");
    if (closeBtn) {
      closeBtn.onclick = async () => {
        if (editing) await finishEdit();
        await AppService.closeCurrentWindow();
      };
    }

    const lb = document.getElementById("sticky-lightbox");
    if (lb) {
      lb.onclick = () => {
        lightboxSrc = null;
        renderSticky();
      };
    }

    if (editing) {
      const titleEl = root.querySelector<HTMLInputElement>("#sticky-title-input");
      const areaEl = root.querySelector<HTMLTextAreaElement>("#sticky-textarea");
      if (areaEl) {
        areaEl.focus();
        const len = areaEl.value.length;
        areaEl.setSelectionRange(len, len);
        areaEl.oninput = () => scheduleAutoSave(titleEl?.value ?? card?.title ?? "", areaEl.value);
        areaEl.onkeydown = (e) => {
          if (e.isComposing) return;
          if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            finishEdit();
            return;
          }
          if (e.key === "Tab") {
            e.preventDefault();
            const val = areaEl.value;
            const start = areaEl.selectionStart;
            const end = areaEl.selectionEnd;
            if (e.shiftKey) {
              const lineStart = val.lastIndexOf("\n", start - 1) + 1;
              if (val.slice(lineStart, lineStart + 2) === "  ") {
                areaEl.value = val.slice(0, lineStart) + val.slice(lineStart + 2);
                areaEl.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2));
              }
            } else {
              areaEl.value = val.slice(0, start) + "  " + val.slice(end);
              areaEl.setSelectionRange(start + 2, start + 2);
            }
            scheduleAutoSave(titleEl?.value ?? card?.title ?? "", areaEl.value);
          }
        };
      }
      if (titleEl) {
        titleEl.oninput = () => scheduleAutoSave(titleEl.value, areaEl?.value ?? card?.content ?? "");
        titleEl.onkeydown = (e) => {
          if (e.isComposing) return;
          if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
            e.preventDefault();
            finishEdit();
          }
        };
      }
    } else {
      const previewBody = document.getElementById("sticky-preview-body");
      if (previewBody) {
        previewBody.ondblclick = () => {
          if (hasActiveTextSelection()) return;
          editing = true;
          saveStatus = "自动保存";
          renderSticky();
        };
        previewBody.querySelectorAll<HTMLAnchorElement>("[data-external-url]").forEach((a) => {
          a.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const url = a.dataset.externalUrl;
            if (url) AppService.openExternal(url);
          };
        });
        previewBody.querySelectorAll<HTMLElement>("[data-action='toggle-md-check']").forEach((el) => {
          el.onclick = async (e) => {
            e.stopPropagation();
            if (!card) return;
            const lineIdx = Number(el.dataset.line ?? "-1");
            if (lineIdx < 0) return;
            const nextContent = toggleChecklistLine(card.content, lineIdx);
            card = await FlowService.savePrinciple(card.id, card.title, nextContent, card.color, card.projectId ?? "");
            renderSticky();
          };
        });
        previewBody.querySelectorAll<HTMLElement>("[data-action='preview-image']").forEach((el) => {
          el.onclick = (e) => {
            e.stopPropagation();
            const src = el.dataset.src ?? "";
            if (src) {
              lightboxSrc = src;
              renderSticky();
            }
          };
        });
      }
    }
  };

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && lightboxSrc) {
      lightboxSrc = null;
      renderSticky();
    }
  });

  window.addEventListener("paste", async (e) => {
    if (!editing) return;
    const areaEl = root.querySelector<HTMLTextAreaElement>("#sticky-textarea");
    const titleEl = root.querySelector<HTMLInputElement>("#sticky-title-input");
    if (!areaEl) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    let imageFile: File | null = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it && it.type.startsWith("image/")) {
        imageFile = it.getAsFile();
        if (imageFile) break;
      }
    }
    if (!imageFile) return;
    e.preventDefault();
    try {
      const base64 = await fileToBase64(imageFile);
      const url = await FlowService.saveImageBytes(imageFile.name || "paste.png", base64);
      const md = `![image](${url})`;
      const start = areaEl.selectionStart;
      const end = areaEl.selectionEnd;
      const val = areaEl.value;
      const prefix = start > 0 && val[start - 1] !== "\n" ? "\n" : "";
      areaEl.value = val.slice(0, start) + prefix + md + val.slice(end);
      const pos = start + prefix.length + md.length;
      areaEl.setSelectionRange(pos, pos);
      scheduleAutoSave(titleEl?.value ?? card?.title ?? "", areaEl.value);
    } catch {
      // ignore
    }
  });

  events.principlesChanged.on((changedId) => {
    if (changedId && changedId !== cardId) return;
    if (!editing) {
      loadCard();
    }
  });

  await loadCard();
}

const urlParams = new URLSearchParams(window.location.search);
const windowMode = urlParams.get("mode");
if (windowMode === "orb") {
  initOrbMode();
} else if (windowMode === "card") {
  initCardMode(urlParams.get("id") ?? "");
} else {
  init();
}
