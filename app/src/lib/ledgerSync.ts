import { invoke } from "@tauri-apps/api/core";
import type { AccountTransaction, Position } from "./stockAccountImport";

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
  stockTransactions: (input: { fundKey?: string; rzrqFundKey?: string; manualId?: string }) =>
    invoke<unknown>("ledger_stock_transactions", {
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
  const parsed = Number(typeof value === "string" ? value.replace(/,/g, "").trim() : value);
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

const field = (row: Record<string, unknown>, names: string[]): unknown => {
  for (const name of names) {
    if (row[name] != null && row[name] !== "") return row[name];
  }
  return null;
};

function transactionDate(value: unknown): string {
  const text = String(value ?? "").trim();
  const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(text);
  if (!match) throw new Error(`账本流水日期无效：${text || "空"}`);
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new Error(`账本流水日期无效：${date}`);
  return date;
}

/**
 * 把 queryMoneyHistory 的资金流水映射为买卖记录。发生金额在接口中恒为正数，
 * 这里按方向恢复现金流符号；指纹与 Excel 流水一致，可跨两种导入方式去重。
 */
export function mapLedgerTransactions(payload: unknown): AccountTransaction[] {
  const error = ledgerErrorMessage(payload);
  if (error) throw new Error(error);
  const list = (payload as { list?: unknown }).list;
  if (!Array.isArray(list)) return [];
  const occurrences = new Map<string, number>();
  const result: AccountTransaction[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const kind = String(field(row, ["opName", "op_name", "businessName"]) ?? "").trim();
    const side: AccountTransaction["side"] = /^(?:证券|股票)?买入$/.test(kind) ? "buy" : /^(?:证券|股票)?卖出$/.test(kind) ? "sell" : "other";
    if (side === "other") continue;
    const code = String(field(row, ["stockCode", "code"]) ?? "").trim();
    const quantity = num(field(row, ["entryCount", "entry_count", "transCount"]));
    const price = num(field(row, ["entryPrice", "entry_price", "price"]));
    if (!/^\d{6}$/.test(code) || quantity == null || quantity <= 0 || price == null || price < 0) {
      throw new Error(`账本流水缺少有效的成交代码、数量或价格：${kind} ${code}`);
    }
    const money = num(field(row, ["entryMoney", "entry_money", "transAmount"]));
    const record = {
      date: transactionDate(field(row, ["entryDate", "entry_date", "date"])),
      time: String(field(row, ["entryTime", "entry_time", "time"]) ?? "").trim(),
      code,
      name: String(field(row, ["stockName", "name"]) ?? "").trim(),
      kind,
      side,
      quantity,
      price,
      amount: quantity * price,
      cashAmount: money == null ? null : side === "sell" ? Math.abs(money) : -Math.abs(money),
      fee: num(field(row, ["feeTotal", "fee_total", "fee"])),
    };
    const key = JSON.stringify(record);
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    result.push({ id: `${key}#${occurrence}`, ...record });
  }
  return result.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
}

/** 账户汇总信息（总资产、可用资金等），用于同步后的提示语。 */
export function ledgerTotals(payload: unknown): { totalAsset: number | null; lastSyncTime?: never } {
  const body = (payload ?? {}) as Record<string, unknown>;
  return { totalAsset: num(body.totalAsset) };
}
