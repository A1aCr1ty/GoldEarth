import { invoke } from "@tauri-apps/api/core";

export const RESEARCH_CATEGORIES = [
  { id: "company", label: "个股研究" },
  { id: "industry", label: "行业研究" },
  { id: "strategy", label: "策略与宏观" },
  { id: "global", label: "海外研究" },
] as const;

export interface ResearchItem {
  id: string;
  title: string;
  url: string;
  summary: string;
  institution: string;
  region: "domestic" | "overseas";
  category: string;
  source: string;
  access: string;
  authors: string;
  publishedAt: string | null;
  rating: string | null;
  previousRating: string | null;
  targetPrice: string | null;
  stockName: string | null;
  stockCode: string | null;
  industry: string | null;
  pages: number | null;
  pdfUrl: string | null;
}

export interface ResearchSource {
  id: string;
  name: string;
  region: "domestic" | "overseas";
  url: string;
  checkedAt: string;
  fetchedAt: string | null;
  error: string | null;
  items: ResearchItem[];
}

export interface ResearchReport {
  sources: ResearchSource[];
  warning: string | null;
}

export interface ResearchCollection {
  saved: Record<string, ResearchItem>;
  read: string[];
}

export interface ResearchFilter {
  query: string;
  region: string;
  category: string;
  institution: string;
  days: number;
  view: string;
  read: string[];
}

export const RESEARCH_COLLECTION_KEY = "goldearth.research-reports.collection.v1";
export const researchReportFeed = (force = false) => invoke<ResearchReport>("research_report_feed", { force });
export const researchCategoryLabel = (id: string) => RESEARCH_CATEGORIES.find(category => category.id === id)?.label || "投资研究";
export const researchRegionLabel = (region: string) => region === "domestic" ? "国内机构" : "海外机构";

export function researchItems(report: ResearchReport | null): ResearchItem[] {
  const unique = new Map<string, ResearchItem>();
  for (const source of report?.sources || []) {
    for (const item of source.items) unique.set(item.id || item.url, item);
  }
  return [...unique.values()];
}

export function filterResearchItems(items: ResearchItem[], options: ResearchFilter, now = Date.now()): ResearchItem[] {
  const words = options.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const read = new Set(options.read);
  const unique = new Set<string>();
  return items.filter(item => {
    if (options.region !== "all" && item.region !== options.region) return false;
    if (options.category !== "all" && item.category !== options.category) return false;
    if (options.institution !== "all" && item.institution !== options.institution) return false;
    if (options.view === "unread" && read.has(item.id)) return false;
    if (options.days > 0) {
      const published = Date.parse(item.publishedAt || "");
      if (!Number.isFinite(published) || published < now - options.days * 86400000) return false;
    }
    const text = [item.title, item.summary, item.institution, item.authors, item.stockName, item.stockCode, item.industry, item.rating, researchCategoryLabel(item.category)].filter(Boolean).join(" ").toLowerCase();
    if (!words.every(word => text.includes(word)) || unique.has(item.id)) return false;
    unique.add(item.id);
    return true;
  }).sort((a, b) => (Date.parse(b.publishedAt || "") || 0) - (Date.parse(a.publishedAt || "") || 0) || a.title.localeCompare(b.title));
}

export function researchInstitutions(items: ResearchItem[]): string[] {
  return [...new Set(items.map(item => item.institution).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function latestResearchSuccess(report: ResearchReport | null): string | null {
  const timestamps = (report?.sources || []).map(source => source.fetchedAt).filter((value): value is string => !!value).sort();
  return timestamps.at(-1) || null;
}

export function isResearchToday(item: ResearchItem, now = new Date()): boolean {
  if (!item.publishedAt) return false;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return item.publishedAt.slice(0, 10) === today;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;
const validItem = (value: unknown): value is ResearchItem => {
  const item = value as ResearchItem;
  return !!item && typeof item.id === "string" && typeof item.title === "string" && typeof item.url === "string" && /^https?:\/\//.test(item.url);
};

export function readResearchCollection(storage: StorageLike | null): ResearchCollection {
  if (!storage) return { saved: {}, read: [] };
  try {
    const raw = JSON.parse(storage.getItem(RESEARCH_COLLECTION_KEY) || "null");
    const saved: Record<string, ResearchItem> = {};
    if (raw?.saved && typeof raw.saved === "object") {
      for (const [id, item] of Object.entries(raw.saved).slice(0, 500)) if (validItem(item) && id === item.id) saved[id] = item;
    }
    const read = Array.isArray(raw?.read) ? raw.read.filter((id: unknown): id is string => typeof id === "string").slice(-5000) : [];
    return { saved, read };
  } catch {
    return { saved: {}, read: [] };
  }
}

export function writeResearchCollection(storage: StorageLike | null, collection: ResearchCollection): boolean {
  if (!storage) return false;
  try {
    storage.setItem(RESEARCH_COLLECTION_KEY, JSON.stringify({ saved: collection.saved, read: collection.read.slice(-5000) }));
    return true;
  } catch {
    return false;
  }
}
