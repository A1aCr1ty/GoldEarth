/** 投资账本自动同步的本地配置与调度判断。全部只存本机 localStorage。 */

export interface LedgerLink {
  fundKey?: string;
  rzrqFundKey?: string;
  manualId?: string;
}

export interface AutoSyncConfig {
  enabled: boolean;
  /** 自动同步成功后，是否为本次同步的账户生成当日 AI 操作方案。 */
  generatePlan: boolean;
  planAgentId: string;
  planHorizon: string;
  planRiskBudget: string;
  /** 最近一次尝试自动同步的日期（YYYY-MM-DD），成功失败都记录，避免每分钟重试。 */
  lastAttempt: string;
  /** 最近一次成功的日期，用于界面展示。 */
  lastSuccess: string;
  /** 自动生成方案按天去重；失败也不每分钟重试。 */
  lastPlanAttempt: string;
  lastPlanSuccess: string;
}

const CONFIG_KEY = "goldearth.ledger-autosync.v1";
const LINK_PREFIX = "goldearth.ledger-link.v1.";

const DEFAULT_CONFIG: AutoSyncConfig = {
  enabled: false,
  generatePlan: false,
  planAgentId: "",
  planHorizon: "",
  planRiskBudget: "",
  lastAttempt: "",
  lastSuccess: "",
  lastPlanAttempt: "",
  lastPlanSuccess: "",
};

export function loadAutoSyncConfig(): AutoSyncConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch { return { ...DEFAULT_CONFIG }; }
}

export function saveAutoSyncConfig(patch: Partial<AutoSyncConfig>): AutoSyncConfig {
  const next = { ...loadAutoSyncConfig(), ...patch };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  return next;
}

export function loadLedgerLink(accountId: string): LedgerLink | null {
  try {
    const raw = localStorage.getItem(LINK_PREFIX + accountId);
    if (!raw) return null;
    const link = JSON.parse(raw) as LedgerLink;
    return link.fundKey || link.rzrqFundKey || link.manualId ? link : null;
  } catch { return null; }
}

export function saveLedgerLink(accountId: string, link: LedgerLink): void {
  localStorage.setItem(LINK_PREFIX + accountId, JSON.stringify(link));
}

export function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 是否到达当天应自动同步的时间：工作日（周一至周五，法定节假日不特殊处理）且 09:00 之后。 */
export function isAutoSyncTime(date: Date): boolean {
  const day = date.getDay();
  if (day === 0 || day === 6) return false;
  return date.getHours() >= 9;
}

/**
 * 是否应该执行本轮自动同步：
 * 开启状态、到达时间、今天尚未尝试。lastAttempt 传最近一次尝试的 dayKey。
 */
export function shouldAutoSync(date: Date, enabled: boolean, lastAttempt: string): boolean {
  if (!enabled) return false;
  if (!isAutoSyncTime(date)) return false;
  return lastAttempt !== dayKey(date);
}

/** 只在自动同步确有账户成功时触发，并按自然日限制最多一次。 */
export function shouldAutoGeneratePlan(date: Date, config: AutoSyncConfig, syncedCount: number): boolean {
  return config.generatePlan && syncedCount > 0 && config.lastPlanAttempt !== dayKey(date);
}
