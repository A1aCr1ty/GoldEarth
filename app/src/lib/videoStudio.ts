import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export type AssetKind = "video" | "image" | "audio";

export interface CatalogEntry {alias:string;group:string;removed:boolean}
export interface CloudResult {items:{folder:string;name:string;kind:"image"|"video";size:number}[];remaining:number;scanned:number}
export interface VideoConfig {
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
  autoManageAssets: boolean;
  assetPoolTarget: number;
  publishTimes: string[];
  topic: string;
  durationSeconds: number;
  musicFile?: string | null;
  bgmAssetId: string | null;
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
  assetId: string;
  startSeconds: number;
  endSeconds: number;
  caption: string;
}

export interface VideoPlan {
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
  status: "queued" | "planning" | "rendering" | "ready" | "failed";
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
export const videoStudioStatus = () => invoke<VideoSnapshot>("video_studio_status");
export const videoStudioConfigure = (config: VideoConfig) => invoke<VideoSnapshot>("video_studio_configure", { config });
export const videoStudioScan = () => invoke<VideoSnapshot>("video_studio_scan");
export const videoStudioGenerate = (input: { topic?: string; assetIds: string[]; parts?: number; place?: string }) => invoke<VideoJob>("video_studio_generate", { input });
export const videoStudioRevise = (jobId: string, plan: VideoPlan) => invoke<VideoJob>("video_studio_revise", { jobId, plan });
export const videoStudioRegenerateCopy = (jobId: string) => invoke<VideoJob>("video_studio_regenerate_copy", { jobId });
export const videoStudioStockSearch = (query: string) => invoke<StockAsset[]>("video_studio_stock_search", { query });
export const videoStudioStockDownload = (pageId: number) => invoke<VideoSnapshot>("video_studio_stock_download", { pageId });
export const videoStudioDeleteRecords = (jobId: string | null) => invoke<void>("video_studio_delete_records", { jobId });
export const videoStudioReviewText = (jobId: string) => invoke<string>("video_studio_review_text", { jobId });
export const videoStudioMarkPublished = (jobId: string) => invoke<VideoJob>("video_studio_mark_published", { jobId });
export const videoStudioOpenOutput = (path: string) => invoke<void>("video_studio_open_output", { path });

export function jobStatusLabel(job: Pick<VideoJob, "status" | "publishStatus">) {
  if (job.status === "failed") return "制作失败";
  if (job.status === "planning") return "本地分析画面与音乐";
  if (job.status === "rendering") return "本地合成完整成片中";
  if (job.status === "queued") return "等待制作";
  if (job.publishStatus === "published") return "已确认发布";
  if (job.publishStatus === "uploading") return "小红书上传中";
  if (job.publishStatus === "publishing") return "发布结果核验中";
  if (job.publishStatus === "verification") return "等待小红书扫码验证";
  if (job.publishStatus === "unknown") return "发布结果待核对";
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

export const videoThumbnail = (id: string) => invoke<string>("video_studio_thumbnail", { id });

export function usageByWork(jobs: VideoJob[]) {
  const usage = new Map<string, number>();
  for (const job of jobs) {
    if (job.status !== "ready" || !job.plan) continue;
    for (const id of new Set(job.plan.clips.map(c => c.assetId))) {
      usage.set(id, (usage.get(id) ?? 0) + 1);
    }
  }
  return usage;
}

export function filterLibrary(assets: VideoAsset[], usage: Map<string,number>, selected:string[], filter:{kind:string; query:string; scope:string; sort:string}) {
  const terms=filter.query.trim().toLowerCase().split(/\s+/);
  const matches=assets.filter(a=>{
    if (filter.kind!=="all" && filter.kind!==a.kind) return false;
    if (!terms.every(term=>(a.name+" "+a.path).toLowerCase().includes(term))) return false;
    switch(filter.scope){
      case "used":return usage.has(a.id);
      case "fresh":return a.kind!=="audio" && !a.duplicateOf && !usage.has(a.id);
      case "copies":return !!a.duplicateOf;
      case "hd":return Math.min(a.width??0,a.height??0)>=1080;
      case "selected":return selected.includes(a.id);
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

export function editDuration(clips: VideoClip[]) {
  return clips.reduce((frames, c) => frames + Math.max(1, Math.round((c.endSeconds - c.startSeconds) * 30)), 0) / 30;
}
