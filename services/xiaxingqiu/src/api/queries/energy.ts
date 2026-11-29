import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiGet } from '../client';
import { EP } from '../endpoints';
import { pick, pickNum } from '../normalize';
import type { Raw } from '../types';

/**
 * 能量走势（App 的 EnergyPerformanceMiniCard / EnergyCurveScreen）。
 *
 * App 中的实现方式：
 *  - 接口 API_ENDPOINTS.user.energyKline(id) → /api/v1/users/{id}/energy/kline，参数 { range }
 *  - ENERGY_RANGE_OPTIONS = 24h/7d/30d/all，默认 30d（迷你卡片用 7d）
 *  - normalizeEnergyPerformance：读 { candles, bucket(默认 day), range(默认 30d), summary, user_id }
 *    每个 candle 用 openE / closeE
 *  - EnergyPerformanceHero/MiniCard 的 summary 字段：currentE / deltaE / deltaPct / previousRangeE
 * 上面是 camelCase，但同族接口多为 snake_case，所以两边都兜一层。
 */
export const ENERGY_RANGES = [
  { key: '24h', label: '24h' },
  { key: '7d', label: '7天' },
  { key: '30d', label: '30天' },
  { key: 'all', label: '全部' },
] as const;

export type EnergyRange = (typeof ENERGY_RANGES)[number]['key'];

export interface EnergyPoint {
  label: string;
  value: number;
}

export interface EnergyKline {
  points: EnergyPoint[];
  /** 当前能量（summary.currentE，缺失时取最后一个点） */
  currentE: number | null;
  deltaE: number | null;
  deltaPct: number | null;
  range: string;
  min: number;
  max: number;
}

function candleValue(c: Raw): number | undefined {
  return pickNum(c, ['closeE', 'close_e', 'value', 'balance_e', 'balanceE', 'e', 'amount', 'amount_e']);
}

function candleLabel(c: Raw, i: number): string {
  const t = pick<string | number>(c, ['time', 'bucket_time', 'bucketTime', 'date', 'label', 'day', 'ts', 'timestamp', 'created_at']);
  if (t === undefined || t === null || t === '') return String(i + 1);
  if (typeof t === 'number') {
    const d = new Date(t < 1e12 ? t * 1000 : t);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  const s = String(t);
  const d = Date.parse(s);
  if (Number.isFinite(d) && /\d{4}-\d{2}-\d{2}/.test(s)) {
    const dt = new Date(d);
    return `${dt.getMonth() + 1}/${dt.getDate()}`;
  }
  return s;
}

export function normalizeEnergyKline(raw: Raw | null | undefined): EnergyKline {
  const candles = (pick<Raw[]>(raw, ['candles', 'points', 'list', 'items']) || []) as Raw[];
  const points: EnergyPoint[] = [];
  candles.forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const v = candleValue(c);
    if (v === undefined) return;
    points.push({ label: candleLabel(c, i), value: v });
  });

  const summary = (pick<Raw>(raw, ['summary']) || {}) as Raw;
  const values = points.map((p) => p.value);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 0;

  const currentE =
    pickNum(summary, ['currentE', 'current_e']) ?? pickNum(raw, ['currentE', 'current_e']) ??
    (values.length ? values[values.length - 1] : undefined);

  return {
    points,
    currentE: currentE ?? null,
    deltaE: pickNum(summary, ['deltaE', 'delta_e']) ?? null,
    deltaPct: pickNum(summary, ['deltaPct', 'delta_pct']) ?? null,
    range: String(pick(summary, ['range']) || pick(raw, ['range']) || ''),
    min,
    max,
  };
}

export function useEnergyKline(userId: string | undefined, range: EnergyRange, enabled = true) {
  return useQuery({
    queryKey: ['energy', userId, range],
    enabled: !!userId && enabled,
    staleTime: 60_000,
    retry: false,
    // App 的 getEnergyKlineBucket：24h→hour，其余→day；query 是 {bucket, range}
    queryFn: () => apiGet<Raw>(EP.userEnergyKline(userId as string), { bucket: range === '24h' ? 'hour' : 'day', range }),
    select: normalizeEnergyKline,
  });
}

/** 钱包概览：App 的 MyProfileScreen 顶部展示余额 / 累计获得 / 累计消耗。 */
export function useWalletBalance(enabled = true) {
  return useQuery({
    queryKey: ['wallet', 'balance'],
    enabled,
    retry: false,
    queryFn: () => apiGet<Raw>(EP.walletBalance),
  });
}

const TRANSACTION_PAGE_SIZE = 20;

export interface WalletTransaction {
  id: string;
  amount: number;
  direction: WalletTransactionDirection;
  balance: number | null;
  title: string;
  description: string;
  createdAt: string | number | undefined;
}

export type WalletTransactionDirection = 'income' | 'expense' | 'unknown';

interface WalletTransactionPage {
  items: WalletTransaction[];
  page: number;
  hasMore: boolean;
}

function transactionItems(data: Raw | Raw[] | null | undefined): Raw[] {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  const list = pick<unknown>(data, ['list', 'items', 'transactions', 'records', 'flows']);
  return Array.isArray(list) ? list as Raw[] : [];
}

function transactionHasMore(data: Raw | Raw[] | null | undefined, page: number, count: number): boolean {
  if (!data || Array.isArray(data)) return count >= TRANSACTION_PAGE_SIZE;
  const pagination = pick<Raw>(data, ['pagination']);
  for (const source of [pagination, data]) {
    const value = pick<unknown>(source, ['has_more', 'hasMore']);
    if (typeof value === 'boolean') return value;
  }
  const total = pickNum(pagination, ['total', 'total_count', 'totalCount']) ?? pickNum(data, ['total', 'total_count', 'totalCount']);
  if (total !== undefined) return page * TRANSACTION_PAGE_SIZE < total;
  return count >= TRANSACTION_PAGE_SIZE;
}

function normalizeTransaction(item: Raw, index: number, page: number): WalletTransaction {
  const createdAt = pick<string | number>(item, [
    'created_at', 'createdAt', 'timestamp', 'time', 'occurred_at', 'occurredAt',
  ]);
  const rawTimestamp = typeof createdAt === 'number' && createdAt > 0 && createdAt < 1e12
    ? createdAt * 1000
    : createdAt;
  // App 的 getTransactionAmount 会取绝对值，收支符号由 direction 决定，而不是 amount 本身。
  const amount = Math.abs(pickNum(item, [
    'amount_e', 'amountE', 'delta_e', 'deltaE', 'change_e', 'changeE', 'amount', 'energy', 'value',
  ]) ?? 0);
  const rawDirection = String(pick(item, ['direction']) || '').toLowerCase();
  const direction: WalletTransactionDirection = rawDirection === 'income' || rawDirection === 'expense'
    ? rawDirection
    : 'unknown';
  const description = String(pick(item, ['description', 'remark', 'memo', 'note', 'source']) || '');
  const txType = String(pick(item, ['tx_type', 'txType']) || '');
  const bizType = String(pick(item, ['biz_type', 'bizType']) || '');
  const knownTitle: Record<string, string> = {
    recharge: '能量充值',
    new_user_reward: '新用户奖励',
    ai_insight_cost: 'AI解读支出',
    ai_insight_creator_income: 'AI解读收益',
    ai_super_like_return_income: '超级赞回报收益',
    ai_reward_income: 'AI解读收益',
    ai_followup: direction === 'expense' ? 'AI 对话支出' : '能量退回',
  };
  const title = String(pick(item, ['summary', 'title', 'type_name', 'typeName', 'reason', 'action', 'category']) ||
    knownTitle[txType] || knownTitle[bizType] ||
    (direction === 'expense' ? '能量消费' : direction === 'income' ? '能量获得' : '能量变动'));
  const id = String(pick(item, [
    'transaction_id', 'transactionId', 'flow_id', 'flowId', 'id', 'record_id', 'recordId',
  ]) || `${page}-${index}`);
  return {
    id,
    amount,
    direction,
    balance: pickNum(item, [
      'balance_after_e',
      'balanceAfterE',
      'balance_e',
      'balanceE',
      'balance',
      'after_balance',
      'afterBalance',
    ]) ?? null,
    title,
    description,
    createdAt: rawTimestamp,
  };
}

/** 能量钱包明细：与 App 的 WalletTransactionsScreen 一致，按页滚动加载。 */
export function useWalletTransactions(direction: WalletTransactionDirection | '' = '') {
  return useInfiniteQuery({
    queryKey: ['wallet', 'transactions', direction],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const params: Record<string, unknown> = {
        page: pageParam,
        size: TRANSACTION_PAGE_SIZE,
      };
      if (direction) params.direction = direction;
      const data = await apiGet<Raw | Raw[]>(EP.walletTransactions, params);
      const raw = transactionItems(data);
      return {
        items: raw.map((item, index) => normalizeTransaction(item, index, pageParam)),
        page: pageParam,
        hasMore: transactionHasMore(data, pageParam, raw.length),
      } satisfies WalletTransactionPage;
    },
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
    select: (data) => {
      const seen = new Set<string>();
      const items: WalletTransaction[] = [];
      for (const page of data.pages) {
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
      }
      return items;
    },
  });
}
