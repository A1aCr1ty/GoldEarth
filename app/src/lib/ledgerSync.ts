import { invoke } from "@tauri-apps/api/core";
import type { Position } from "./stockAccountImport";

export interface LedgerStatus {
  connected: boolean;
  expires_at: number;
}

/** 账本账户分组里的一条账户，例如 { id, name, param, lastSyncTime } */
export interface LedgerAccountEntry {
  id: string;
  name: string;
  param: string;
  lastSyncTime?: string | null;
}
export type LedgerAccountGroups = Record<string, LedgerAccountEntry[]>;

export const ledgerSync = {
  status: () => invoke<LedgerStatus>("ledger_status"),
  connect: () => invoke<LedgerStatus>("ledger_connect"),
  disconnect: () => invoke<void>("ledger_disconnect"),
  accounts: () => invoke<LedgerAccountGroups>("ledger_accounts"),
  stockPositions: (input: { fundKey?: string; rzrqFundKey?: string; manualId?: string }) =>
    invoke<unknown>("ledger_stock_positions", {
      fundKey: input.fundKey || null,
      rzrqFundKey: input.rzrqFundKey || null,
      manualId: input.manualId || null,
    }),
};

/** 与后端一致的错误识别：服务端以 error_code 返回业务错误时按异常处理。 */
export function ledgerErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return "账本返回了无法识别的数据";
  const body = payload as Record<string, unknown>;
  if (body.error_code || body.error_msg) return String(body.error_msg || body.error_code);
  return null;
}

const num = (value: unknown): number | null => {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * 把 queryStockPosition 的 holdings 映射为账户持仓快照。
 * 可用数量账本接口不提供，保持 null（界面显示"—"，波段计划按可用量未知暂停触发）；
 * 成本、盈亏、快照价取账本原值，后续由行情刷新更新估值。
 */
export function mapLedgerPositions(payload: unknown): Position[] {
  const error = ledgerErrorMessage(payload);
  if (error) throw new Error(error);
  const holdings = (payload as { holdings?: unknown }).holdings;
  if (!Array.isArray(holdings)) return [];
  const positions: Position[] = [];
  for (const item of holdings) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const code = String(row.stockCode ?? "").trim();
    const quantity = num(row.holdQuantity);
    if (!/^\d{6}$/.test(code) || quantity == null || quantity <= 0) continue;
    positions.push({
      code,
      name: String(row.stockName ?? code),
      quantity,
      available: null,
      cost: num(row.costPrice),
      price: num(row.currentPrice),
      profit: num(row.holdProfit),
      marketValue: num(row.marketValue),
    });
  }
  return positions;
}

/** 账户汇总信息（总资产、可用资金等），用于同步后的提示语。 */
export function ledgerTotals(payload: unknown): { totalAsset: number | null; lastSyncTime?: never } {
  const body = (payload ?? {}) as Record<string, unknown>;
  return { totalAsset: num(body.totalAsset) };
}
