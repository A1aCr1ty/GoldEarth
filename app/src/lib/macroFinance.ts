import { invoke } from "@tauri-apps/api/core";

export type MacroSummaryStatus = "pending" | "running" | "ready" | "failed" | "";

export interface MacroVideo {
  bvid: string;
  aid: number;
  cid: number | null;
  title: string;
  description: string;
  cover: string;
  duration: string;
  publishedAt: string;
  views: number;
  comments: number;
  summaryStatus: MacroSummaryStatus;
  summary: string;
  summarySource: string;
  summaryError: string | null;
  summarizedAt: string | null;
}

export interface MacroSettings {
  autoSync: boolean;
  intervalHours: number;
  autoSummarize: boolean;
  agentId: string | null;
  summaryConcurrency: number;
}

export interface MacroLibrary {
  videos: MacroVideo[];
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastNewVideos: number;
}

export interface MacroSnapshot {
  creatorId: string;
  creatorName: string;
  creatorUrl: string;
  settings: MacroSettings;
  library: MacroLibrary;
  syncing: boolean;
  summarizing: boolean;
}

export const macroFinanceStatus = () => invoke<MacroSnapshot>("macro_finance_status");
export const macroFinanceConfigure = (settings: MacroSettings) =>
  invoke<MacroSnapshot>("macro_finance_configure", { settings });
export const macroFinanceSync = (pages = 1) =>
  invoke<MacroSnapshot>("macro_finance_sync", { pages });
export const macroFinanceSummarize = (bvid?: string, retryFailed = true) =>
  invoke<MacroSnapshot>("macro_finance_summarize", { bvid: bvid ?? null, retryFailed });

export const MACRO_TOPICS = [
  { id: "fed", label: "美联储", pattern: /美联储|联储|加息|降息|federal reserve|fed\b/i },
  { id: "debt", label: "债务与美债", pattern: /美债|国债|债务|财政|赤字|收益率/i },
  { id: "gold", label: "黄金与贵金属", pattern: /黄金|金价|白银|贵金属|金银/i },
  { id: "dollar", label: "美元与汇率", pattern: /美元|汇率|日元|欧元|去美元/i },
  { id: "ai", label: "AI 与美股", pattern: /\bAI\b|人工智能|美股|纳斯达克|英伟达|泡沫/i },
  { id: "geo", label: "地缘政治", pattern: /地缘|战争|中东|伊朗|俄乌|美国|中国|欧洲/i },
  { id: "commodity", label: "原油与大宗", pattern: /原油|油价|石油|大宗商品|天然气/i },
  { id: "china", label: "中国经济", pattern: /中国|人民币|地产|房价|内需/i },
] as const;

export function macroTopicCounts(videos: MacroVideo[]) {
  return MACRO_TOPICS.map(topic => ({
    ...topic,
    count: videos.filter(video => topic.pattern.test(`${video.title}\n${video.summary}`)).length,
  })).filter(topic => topic.count > 0).sort((a, b) => b.count - a.count);
}

export function macroExcerpt(markdown: string, limit = 150) {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[>*_`~|]/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function macroSourceLabel(source: string) {
  if (source === "subtitle") return "字幕总结";
  if (source === "bilibili_ai") return "官方 AI 内容";
  if (source === "description") return "简介总结";
  return "等待内容";
}

export function macroVideoUrl(video: Pick<MacroVideo, "bvid">) {
  return `https://www.bilibili.com/video/${video.bvid}`;
}
