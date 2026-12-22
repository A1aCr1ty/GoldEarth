export type MobileLayoutPreference = "auto" | "mobile" | "desktop";

export const MOBILE_LAYOUT_KEY = "goldearth.mobileLayout";
export const MOBILE_LAYOUT_EVENT = "goldearth-mobile-layout-change";

export const MOBILE_TABS = [
  { path: "/home", label: "首页", icon: "home" },
  { path: "/stocks", label: "股票", icon: "trending" },
  { path: "/notes", label: "笔记", icon: "note" },
  { path: "/explore", label: "冲浪", icon: "compass" },
] as const;

export function isIOSDevice(userAgent = "", platform = "", maxTouchPoints = 0): boolean {
  return /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) || (/Mac/i.test(platform) && maxTouchPoints > 1);
}

export interface MobileDetectInput {
  width: number;
  coarsePointer: boolean;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  search?: string;
  preference?: MobileLayoutPreference | string | null;
}

export function normalizeMobilePreference(value: unknown): MobileLayoutPreference {
  return value === "mobile" || value === "desktop" ? value : "auto";
}

export function detectMobileShell(input: MobileDetectInput): boolean {
  let queryPref = "";
  try {
    queryPref = new URLSearchParams(input.search ?? "").get("layout") ?? "";
  } catch {
    queryPref = "";
  }
  if (queryPref === "mobile") return true;
  if (queryPref === "desktop") return false;
  const pref = normalizeMobilePreference(input.preference);
  if (pref !== "auto") return pref === "mobile";
  if (isIOSDevice(input.userAgent ?? "", input.platform ?? "", input.maxTouchPoints ?? 0)) return true;
  return input.coarsePointer && input.width > 0 && input.width <= 1024;
}

export function mobileActiveTab(pathname: string): string | null {
  const clean = pathname.replace(/\/+$/, "") || "/";
  const found = MOBILE_TABS.find(tab => tab.path === clean);
  return found ? found.path : null;
}

export function mobileCanGoBack(historyIdx: unknown): boolean {
  return typeof historyIdx === "number" && Number.isFinite(historyIdx) && historyIdx > 0;
}
