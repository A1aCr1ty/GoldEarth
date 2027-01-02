import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export type AssetKind = "video" | "image" | "audio";

export interface VisualCue { modified: string; at: number; label: string; action: boolean; focusX?: number }
export interface CatalogEntry {alias:string;group:string;removed:boolean;filmed?:string;cue?:VisualCue}
export interface CloudResult {items:{folder:string;name:string;kind:"image"|"video";size:number}[];remaining:number;scanned:number}
export interface VideoConfig {
  autoBgm?: boolean;
  editStyle?: EditStyle;
  editMode: "quick" | "fine" | "director";
  naturalAudio: boolean;
  colorMatch: boolean;
  catalog?:Record<string,CatalogEntry>;
  quarkShare?: string;
  sourceDir: string;
  ffmpegPath: string;
  visionAgentId: string | null;
  mailEnabled?: boolean;
  mailAddress?: string;
  autoDaily: boolean;
  autoSelectAssets: boolean;
  ownFootageOnly?: boolean;
  autoManageAssets: boolean;
  assetPoolTarget: number;
  publishTimes: string[];
  topic: string;
  durationSeconds: number;
  musicFile?: string | null;
  bgmAssetId: string | null;
  douyinCliPath?: string;
  douyinCliArgs?: string;
  douyinBgm?: string;
}

export interface VideoAsset {
  id: string;
  path: string;
  name: string;
  kind: AssetKind;
  size: number;
  modified: string;
  duration: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  mediaAttached: boolean;
  duplicateOf?: string | null;
  source: string;
  sourceUrl: string | null;
  license: string | null;
  attribution: string | null;
}

export interface VideoClip {
  stillAt?: number | null;
  focusX?: number | null;
  assetId: string;
  startSeconds: number;
  endSeconds: number;
  caption: string;
}

export interface VideoPlan {
  editStyle?: EditStyle;
  platformBgm?: string | null;
  bgmStartSeconds?: number;
  visualReview?: string | null;
  title: string;
  description: string;
  tags: string[];
  clips: VideoClip[];
  bgmAssetId: string | null;
  bgmReason: string;
  searchQueries: string[];
}

export interface ProducedClip {
  assetId: string;
  path: string;
  kind: AssetKind;
  duration: number;
}

export interface VideoJob {
  id: string;
  mailState?: "pending" | "sending" | "sent" | "failed" | null;
  mailTo?: string | null;
  mailNote?: string | null;
  slotKey: string | null;
  createdAt: string;
  updatedAt: string;
  status: "queued" | "planning" | "h3" | "rendering" | "ready" | "failed";
  h3Sources?: Record<string, string>;
  title: string;
  description: string;
  tags: string[];
  outputPath: string | null;
  coverPath: string | null;
  projectPath: string | null;
  producedClips: ProducedClip[];
  recycledAssetIds: string[];
  error: string | null;
  plan: VideoPlan | null;
  publishStatus: "not_ready" | "ready" | "editor" | "uploading" | "review" | "publishing" | "verification" | "unknown" | "publish_failed" | "published";
  publishMessage: string | null;
  publishedAt: string | null;
}

export interface VideoSnapshot {
  mailAuthorized: boolean;

  syncStatus: string;
  config: VideoConfig;
  assets: VideoAsset[];
  jobs: VideoJob[];
  running: boolean;
  ffmpegReady: boolean;
  ffmpegVersion: string | null;
  referenceName: string;
  referenceUrl: string;
  referenceStatus: string;
}

export interface StockAsset {
  pageId: number;
  title: string;
  kind: AssetKind;
  mime: string;
  size: number;
  url: string;
  thumbnail: string;
  pageUrl: string;
  license: string;
  attribution: string;
}

export interface PublisherResult {
  uploaded: boolean;
  titleFilled: boolean;
  descriptionFilled: boolean;
  published: boolean;
  needsVerification: boolean;
  message: string;
}

export const previewVideoTopic = () => invoke<[string, string]>("video_studio_preview_topic");
interface Metrics {
  cover?: number | null;
  views: number | null;
  jump: number | null;
  five: number | null;
  finish: number | null;
  seconds: number | null;
}
interface Interactions {
  comments?: number | null;
  profile?: number | null;
  followers?: number | null;
  shares: number | null;
  saves: number | null;
}
export interface DouyinSummary {
  count: number;
  metrics: Metrics;
  samples?: Partial<Record<keyof (Metrics & Interactions), number>>;
  totals?: Interactions;
}
export interface DouyinWork extends Metrics, Partial<Interactions> {
  title: string;
  time: string;
  status: string;
  likes: number | null;
  ageHours?: number | null;
}
export interface DouyinReport extends DouyinSummary {
  total: number;
  zeros: number;
  flagged: number;
  mature?: DouyinSummary;
  collectedAt?: string;
  works: DouyinWork[];
}

export function comparableWork(work: DouyinWork, matureOnly = false) {
  return work.status === "公开" && (work.views ?? 0) > 0 && (!matureOnly || (work.ageHours ?? -1) >= 24);
}

export type DouyinReading = { collectedAt: string; works: DouyinWork[] };

// Older installations stored a single manual reading. Keep it available
// when several posts reach 24 hours on consecutive days.
export function douyinReadings(saved: unknown): DouyinReading[] {
  const readings = new Map<string, DouyinReading>();
  for (const item of Array.isArray(saved) ? saved : [saved]) {
    if (typeof item?.collectedAt !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(item.collectedAt)
      || !Array.isArray(item.works) || !item.works.length
      || !item.works.every((w: DouyinWork) => w && typeof w.title === "string" && typeof w.time === "string" && comparableWork(w))) continue;
    readings.set(item.collectedAt, item);
  }
  return [...readings.values()].sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
}

// Compare exported cumulative readings for the same post. Do not subtract
// medians of two changing groups or infer an interval rate from them.
export function compareReadings(report: Pick<DouyinReport, "works" | "collectedAt">, previous: DouyinReading) {
  if (!report.collectedAt || previous.collectedAt >= report.collectedAt) return [];
  const difference = (now?: number | null, then?: number | null) =>
    now == null || then == null || !Number.isFinite(now) || !Number.isFinite(then) ? null : now - then;
  return report.works.flatMap(w => {
    if (!comparableWork(w) || !w.time || !w.title || w.title === "未命名") return [];
    const same = (other: DouyinWork) => other.time === w.time && other.title === w.title;
    const matches = previous.works.filter(same);
    if (matches.length !== 1 || report.works.filter(same).length !== 1 || !comparableWork(matches[0])) return [];
    const before = matches[0];
    return [{
      title: w.title, time: w.time, from: before.ageHours, to: w.ageHours,
      views: difference(w.views, before.views), jump: difference(w.jump, before.jump),
      five: difference(w.five, before.five), finish: difference(w.finish, before.finish),
      seconds: difference(w.seconds, before.seconds),
      cover: difference(w.cover, before.cover), comments: difference(w.comments, before.comments),
      profile: difference(w.profile, before.profile), followers: difference(w.followers, before.followers),
      shares: difference(w.shares, before.shares), saves: difference(w.saves, before.saves),
    }];
  });
}

export function reviewAdvice(w: DouyinWork, base: DouyinSummary, matureOnly: boolean) {
  if (w.status !== "公开") return "核对作品通知与权限";
  if (w.views == null) return "缺少播放数据";
  if (!w.views) return w.likes || w.seconds || w.shares || w.saves ? "有互动或时长，复查统计" : "核对可见性与审核";
  if (matureOnly && w.ageHours == null) return "发布时间待核实";
  if (matureOnly && !comparableWork(w, true)) return "满 24 小时再比较";
  const m = base.metrics;
  const enough = (key: keyof Metrics) => (base.samples?.[key] ?? base.count) >= 3;
  if (enough("jump") && w.jump != null && m.jump != null && w.jump > m.jump) return "首镜动作能否更早出现";
  if (enough("five") && w.five != null && m.five != null && w.five < m.five) return "第 2 至 5 秒是否回应标题";
  if (enough("finish") && w.finish != null && m.finish != null && w.finish < m.finish) return "中后段有无重复景别";
  if (!enough("five") || w.five == null || w.jump == null || w.finish == null) return "留存样本不足";
  return "保留结构，用新素材复测";
}

// A publication can be marked by hand. Only associate a unique title and
// time match with a local edit, and never infer release from an export alone.
export function localWork(w: DouyinWork, jobs: VideoJob[]) {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(w.time)) return;
  const time = Date.parse(w.time.replace(" ", "T") + ":00+08:00");
  const matches = jobs.filter(j => {
    if (j.status !== "ready" || j.publishStatus !== "published" || needsVerification(j)
      || j.publishMessage?.includes("小红书") || !j.publishedAt || !j.title.trim()) return false;
    const title = j.title.trim();
    return (w.title === title || w.title.startsWith(title + " "))
      && Math.abs(Date.parse(j.publishedAt) - time) <= 60 * 60 * 1000;
  });
  return matches.length === 1 ? matches[0] : undefined;
}
export const douyinReport = () => invoke<DouyinReport>("video_studio_douyin_report");

export const videoStudioStatus = () => invoke<VideoSnapshot>("video_studio_status");
export const videoStudioConfigure = (config: VideoConfig) => invoke<VideoSnapshot>("video_studio_configure", { config });
export const videoStudioScan = () => invoke<VideoSnapshot>("video_studio_scan");
export const videoStudioH3 = (prompt: string, portrait: boolean, seconds: number, sourceId?: string) =>
  invoke<VideoAsset>("video_studio_h3", { prompt, portrait, seconds, sourceId });
export type TrialStyle = "moments" | "vista";
export const videoStudioGenerate = (input: { topic?: string; assetIds: string[]; parts?: number; place?: string; trialStyle?: TrialStyle }) => invoke<VideoJob>("video_studio_generate", { input });
export const videoStudioRevise = (jobId: string, plan: VideoPlan) => invoke<VideoJob>("video_studio_revise", { jobId, plan });
export const videoStudioRegenerateCopy = (jobId: string) => invoke<VideoJob>("video_studio_regenerate_copy", { jobId });
export const videoStudioStockSearch = (query: string) => invoke<StockAsset[]>("video_studio_stock_search", { query });
export const videoStudioStockDownload = (pageId: number) => invoke<VideoSnapshot>("video_studio_stock_download", { pageId });
export const videoStudioDeleteRecords = (jobId: string | null) => invoke<void>("video_studio_delete_records", { jobId });
export const videoStudioReviewText = (jobId: string) => invoke<string>("video_studio_review_text", { jobId });
export const videoStudioMarkPublished = (jobId: string) => invoke<VideoJob>("video_studio_mark_published", { jobId });
export const videoStudioOpenOutput = (path: string) => invoke<void>("video_studio_open_output", { path });
export const videoStudioUploadDouyin = (jobId: string, bgm?: string) => invoke<VideoJob>("video_studio_upload_douyin", { jobId, bgm: bgm ?? null });
export type SongOption = { name: string; author: string };
export type SongChoices = { choices: SongOption[]; notice?: string };
export const videoStudioSongChoices = (jobId: string) => invoke<SongChoices>("video_studio_song_choices", { jobId });
export function uploadSound(config: VideoConfig, job: VideoJob, keepOnce = false, once?: SongOption) {
  const bundled = /(?:^|[\\/])video-publisher[\\/]douyin_upload_cli\.py["'\s]/i.test(config.douyinCliArgs ?? "");
  // Bundled auto suggestions must be re-ranked against the latest receipts.
  const selected = bundled && once ? [once.name, once.author].filter(Boolean).join(" ") : "";
  const keyword = keepOnce ? "原声" : selected || config.douyinBgm?.trim()
    || (!bundled && job.plan?.platformBgm?.trim()) || "";
  const keep = ["原声", "无", "保留原声", "原始音轨", "none", "off", "keep", "original"].includes(keyword.toLowerCase());
  return { keyword, keep, supported: !!config.douyinCliArgs?.includes("{bgm}"), bundled };
}

// A local render, a draft suggestion and a confirmed upload can all differ.
export function musicReceipt(job: VideoJob) {
  const message = job.publishMessage ?? "";
  if (job.status !== "ready" || job.publishStatus !== "published" || needsVerification(job)
    || !job.publishedAt || !Number.isFinite(Date.parse(job.publishedAt)) || message.includes("小红书")) return;
  const m = message.match(/BGM[：:]\s*《([^》]+)》\s*(?:[-—]\s*([^（｜；\n]*))?/);
  if (!m) return;
  const tag = message.includes("｜平台选曲已确认") ? "平台选曲已确认"
    : message.includes("｜平台选曲未确认") ? "平台选曲未确认" : "平台选曲无记录";
  return { name: m[1].trim(), author: m[2]?.trim() ?? "", tag, time: job.publishedAt, job };
}

function trackKey(name: string) {
  return name.normalize("NFKC").toLowerCase()
    .replace(/[(\[【][^)\]】]*(?:remix|live|cover|instrumental|翻唱|伴奏|版|加速|剪辑|片段)[^)\]】]*[)\]】]/gi, "")
    .replace(/[-_\s]+(?:remix|live|cover|instrumental|全曲|加速版|翻唱版|剪辑版|副歌)\s*$/i, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function recentMusic(jobs: VideoJob[]) {
  return jobs.flatMap(job => musicReceipt(job) ?? [])
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    .slice(0, 5).map((entry, i, all) => ({
      ...entry, repeated: all.slice(i + 1).some(other => !!trackKey(entry.name)
        && trackKey(entry.name) === trackKey(other.name)),
    }));
}

export function recentSongWarning(jobs: VideoJob[], keyword: string, once?: SongOption) {
  const key = trackKey(once?.name || keyword);
  if (!key) return "";
  const other = recentMusic(jobs).find(item => trackKey(item.name) === key);
  return other ? `《${other.job.title}》已用过《${other.name}》，这次指定的歌曲可能重复。\n` : "";
}
export const videoStudioDouyinLogin = () => invoke<string>("video_studio_douyin_login");
export const videoStudioDouyinAuthCheck = () => invoke<boolean>("video_studio_douyin_auth_check");
export interface PublisherEnvStatus {
  pythonPath: string;
  scriptDir: string;
  playwrightReady: boolean;
  message: string;
}
export const videoStudioPublisherSetup = () => invoke<PublisherEnvStatus>("video_studio_publisher_setup");

type JobStatus = Pick<VideoJob, "status" | "publishStatus"> & Partial<Pick<VideoJob, "publishMessage">>;
export function needsVerification(job: JobStatus) {
  return job.publishStatus === "unknown" || (job.publishStatus === "published"
    && /平台状态[：:]\s*(已提交|审核中)|已按本地状态记录为已发布/.test(job.publishMessage ?? ""));
}

export function jobStatusLabel(job: JobStatus) {
  if (job.status === "failed") return "制作失败";
  if (job.status === "planning") return "本地分析画面与音乐";
  if (job.status === "h3") return "MiniMax H3 本地生成中";
  if (job.status === "rendering") return "本地合成完整成片中";
  if (job.status === "queued") return "等待制作";
  if (needsVerification(job)) return "发布结果待核对";
  if (job.publishStatus === "published") {
    if (job.publishMessage?.includes("私密")) return "私密发布";
    if (job.publishMessage?.includes("小红书")) return "小红书已发布";
    return "已确认发布";
  }
  if (job.publishStatus === "uploading") return "视频上传中";
  if (job.publishStatus === "publishing") return "发布结果核验中";
  if (job.publishStatus === "verification") return "等待小红书扫码验证";
  if (job.publishStatus === "publish_failed") return "发布未完成";
  if (job.publishStatus === "editor") return "待填写发布文案";
  if (job.publishStatus === "review") return "成片与文案待发布";
  return "完整成片待上传";
}

export function isSameLocalDay(value: string, now = new Date()) {
  const date = new Date(value);
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  return `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function formatDuration(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return "时长待读取";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return minutes ? `${minutes}:${String(rest).padStart(2, "0")}` : `${rest} 秒`;
}

export function selectedVisualIds(ids: string[], assets: VideoAsset[]) {
  const selected = new Set(ids);
  return assets.filter(asset => selected.has(asset.id) && asset.kind !== "audio").map(asset => asset.id);
}

export function videoMediaUrl(job: Pick<VideoJob, "id"> & Partial<Pick<VideoJob, "updatedAt">>, kind: string) {
  const path = kind.split("/").map(encodeURIComponent).join("/");
  const version = job.updatedAt ? `?v=${encodeURIComponent(job.updatedAt)}` : "";
  return `${convertFileSrc(job.id, "video")}/${path}${version}`;
}

export const authorizeVideoMail = (address: string,code: string) => invoke<void>("video_studio_authorize_mail",{address,code});
export const sendVideoMail = (jobId: string) => invoke<VideoJob>("video_studio_send_mail", { jobId });
export const retryVideoMail = (jobId: string, compact = false) => invoke<VideoJob>("video_studio_retry_mail",{jobId,compact});

export const videoThumbnail = (id: string, at?: number) => invoke<string>("video_studio_thumbnail", { id, at });

export function usageByWork(jobs: VideoJob[]) {
  const usage = new Map<string, number>();
  for (const job of jobs) {
    if (job.status !== "ready" || !job.plan) continue;
    const ids = new Set(job.plan.clips.map(c => c.assetId));
    for (const clip of job.plan.clips) {
      const source = job.h3Sources?.[clip.assetId];
      if (source) ids.add(source);
    }
    for (const id of ids) {
      usage.set(id, (usage.get(id) ?? 0) + 1);
    }
  }
  return usage;
}

export function currentCue(a: VideoAsset, entry?: CatalogEntry) {
  const cue = entry?.cue;
  return a.kind === "video" && a.modified && cue?.modified === a.modified
    && Number.isFinite(cue.at) && cue.at >= 0 && cue.at < (a.duration ?? 0)
    && (cue.focusX == null || (Number.isFinite(cue.focusX) && cue.focusX >= 0 && cue.focusX <= 1))
    ? cue : undefined;
}

// FFmpeg stores the centre as a fraction of the full source. CSS object-position
// and the slider use a fraction of the extra width outside the portrait window.
export function portraitCrop(a: Pick<VideoAsset, "width" | "height">, focusX = 0.5) {
  const free = a.width && a.height ? Math.max(0, 1 - 9 * a.height / (16 * a.width)) : 0;
  const unit = (v: number) => Math.max(0, Math.min(1, v));
  return {
    adjustable: free > 0.001,
    percent: free ? 100 * unit(0.5 + (focusX - 0.5) / free) : 50,
    center: (percent: number) => 0.5 + free * (unit(percent / 100) - 0.5),
  };
}

export function filterLibrary(assets: VideoAsset[], usage: Map<string,number>, selected:string[], filter:{kind:string; query:string; scope:string; sort:string}, catalog:Record<string,CatalogEntry>={}) {
  const terms=filter.query.trim().toLowerCase().split(/\s+/);
  const matches=assets.filter(a=>{
    if (filter.kind!=="all" && filter.kind!==a.kind) return false;
    const cue = currentCue(a, catalog[a.id]);
    const text = [a.name, a.path, cue?.label].join(" ").toLowerCase();
    if (!terms.every(term=>text.includes(term))) return false;
    switch(filter.scope){
      case "used":return usage.has(a.id);
      case "fresh":return a.kind!=="audio" && !a.duplicateOf && !usage.has(a.id);
      case "copies":return !!a.duplicateOf;
      case "hd":return Math.min(a.width??0,a.height??0)>=1080;
      case "selected":return selected.includes(a.id);
      case "marked":return !!cue;
      case "action":return !!cue?.action;
      default:return true;
    }
  });
  if(filter.sort==="size") matches.sort((a,b)=>b.size-a.size);
  if(filter.sort==="duration") matches.sort((a,b)=>(b.duration??0)-(a.duration??0));
  if(filter.sort==="usage") matches.sort((a,b)=>(usage.get(a.id)??0)-(usage.get(b.id)??0));
  return matches;
}

export const quarkSync = (login:boolean,query="风景",kind="all",more=false) => invoke<CloudResult>("video_studio_quark",{login,query,kind,more});
export const editCatalog=(asset:VideoAsset,entry:CatalogEntry|null)=>invoke<VideoSnapshot>("video_studio_catalog",{id:asset.id,modified:asset.modified,entry,recycleFile:entry===null});


// Keep the original clip indices until export so repeated assets have independent previews.
export type EditDraft = VideoPlan & { removed?: number[] };

export function toggleRemovedClip(draft: EditDraft, index: number): EditDraft {
  const removed = draft.removed ?? [];
  if (!draft.clips[index]) return draft;
  if (removed.includes(index)) return { ...draft, removed: removed.filter(i => i !== index) };
  if (draft.clips.length - removed.length <= 1) return draft;
  return { ...draft, removed: [...removed, index] };
}

export function editedPlan({ removed = [], ...plan }: EditDraft): VideoPlan {
  const clips = plan.clips.filter((_, i) => !removed.includes(i));
  return removed.length ? { ...plan, clips, visualReview: null } : plan;
}

// The renderer rounds each clip to whole frames before concatenating.
export function clipTimeline(clips: VideoClip[]) {
  let cursor = 0;
  return clips.map(clip => {
    const startFrame = cursor;
    const frames = Math.max(1, Math.round((clip.endSeconds - clip.startSeconds) * 30));
    cursor += frames;
    return { clip, start: startFrame / 30, end: cursor / 30, frames };
  });
}

export function editDuration(clips: VideoClip[]) {
  const timeline = clipTimeline(clips);
  return timeline[timeline.length - 1]?.end ?? 0;
}

export const editStyles = {
  balanced: ["均衡", "按主题推荐音乐，保留原有剪辑节奏"],
  sunset: ["日落散步 · Dreamboat", "8 秒 · 优先保留一次完整运镜，缺长镜时拼接"],
  moments: ["日常切片 · Hope.bo", "13 秒 · 优先用 2 秒动作开场，随后按明暗衔接，动静交替快切"],
  vista: ["辽阔风景 · KK.Dai", "17 秒 · 用共同景物串联不同主体，中段加快，尾段舒展"],
} as const;
export type EditStyle = keyof typeof editStyles;

export function stylePreset(editStyle: EditStyle): Partial<VideoConfig> {
  if (editStyle === "balanced") return { editStyle };
  return { editStyle, durationSeconds: { sunset: 8, moments: 13, vista: 17 }[editStyle] };
}

export function suggestTrack(text: string, style: EditStyle = "balanced") {
  if (style === "sunset") return "幻听";
  if (style === "moments") return "我会翻过那座山坡";
  if (style === "vista") return /火箭|星空|流星|极光|烟花/.test(text) ? "Cry For Me" : "卡农tome";
  if (style === "balanced") {
    if (/星空|流星|极光|雪山|云海|震撼|火箭|烟花/.test(text)) style = "vista";
    else if (/日落|黄昏|晚霞|夕阳|散步|暮色/.test(text)) style = "sunset";
    else if (/雨夜|孤独|遗憾|告别/.test(text)) return "空白";
    else style = "moments";
  }
  return { sunset: "心里人梦里见", moments: "One Summer’s Day", vista: "Cry For Me" }[style];
}

export function trackMatches(file: string, song: string) {
  const normalize = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[\s’'_.-]/g, "");
  return normalize(file.replace(/\.[a-z0-9]+$/i, "")).includes(normalize(song));
}

const localScores: [RegExp, string][] = [
  [/叶尖|水滴|留白|露珠/, "At Rest"],
  [/橘光|金色|草穗|漫步/, "Easy Lemon"],
  [/帐篷|火苗|篝火|手心/, "Inspired"],
  [/青蓝|枝叶|树影|林间/, "Ambiment"],
  [/杯沿|咖啡|早餐/, "Life of Riley"],
  [/脚尖|旅行|沿途/, "Carefree"],
  [/云隙|雪山|峡谷|胜景/, "Inspired"],
  [/阴天|云|柱间|夜色/, "Dream Culture"],
];

export function localScore(title: string, description: string, files: string[]) {
  for (const text of [title, description]) {
    for (const [pattern, song] of localScores) {
      if (pattern.test(text) && files.some(file => trackMatches(file, song))) return song;
    }
  }
  return null;
}
