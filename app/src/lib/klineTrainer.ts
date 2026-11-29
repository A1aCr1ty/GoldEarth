import type { Candle, KlinePeriod } from "@/types";

export type TrainingPeriod = Exclude<KlinePeriod, "minute">;
export type TrainingSide = "buy" | "sell";
export type TrainingDifficulty = "standard" | "expert";

export interface TrainingConfig {
  initialCapital: number;
  duration: 20 | 60 | 120 | 240;
  period: TrainingPeriod;
  difficulty: TrainingDifficulty;
}

export interface TrainingTrade {
  id: string;
  side: TrainingSide;
  date: string;
  price: number;
  shares: number;
  amount: number;
  fee: number;
  profit: number | null;
}

export interface EquityPoint {
  cursor: number;
  value: number;
}

export interface TrainingSession {
  code: string;
  name: string;
  candles: Candle[];
  config: TrainingConfig;
  start: number;
  cursor: number;
  end: number;
  cash: number;
  shares: number;
  availableShares: number;
  cost: number;
  trades: TrainingTrade[];
  equity: EquityPoint[];
  startedAt: string;
  finishedAt?: string;
}

export interface TrainingResult {
  id: string;
  code: string;
  name: string;
  period: TrainingPeriod;
  startedAt: string;
  finishedAt: string;
  initialCapital: number;
  finalAssets: number;
  returnPct: number;
  buyHoldPct: number;
  maxDrawdownPct: number;
  tradeCount: number;
  roundTrips: number;
  winRate: number | null;
  bars: number;
}

export interface OrderEstimate {
  shares: number;
  amount: number;
  fee: number;
  total: number;
  error?: string;
}

const COMMISSION_RATE = 0.0003;
const STAMP_DUTY_RATE = 0.0005;
const MIN_COMMISSION = 5;

export function createTrainingSession(
  code: string,
  name: string,
  candles: Candle[],
  config: TrainingConfig,
  random = Math.random,
  startedAt = new Date().toISOString(),
): TrainingSession {
  if (candles.length < 30) throw new Error("有效 K 线不足 30 根，无法开局");
  if (!Number.isFinite(config.initialCapital) || config.initialCapital < 10_000) {
    throw new Error("起始资金不能低于 10,000 元");
  }
  const duration = Math.min(config.duration, candles.length - 20);
  const maxStart = candles.length - duration;
  const minStart = Math.min(60, maxStart);
  const start = minStart + Math.floor(random() * (maxStart - minStart + 1));
  return {
    code,
    name,
    candles,
    config,
    start,
    cursor: start,
    end: start + duration - 1,
    cash: config.initialCapital,
    shares: 0,
    availableShares: 0,
    cost: 0,
    trades: [],
    equity: [{ cursor: start, value: config.initialCapital }],
    startedAt,
  };
}

export function visibleTrainingCandles(session: TrainingSession): Candle[] {
  return session.candles.slice(0, session.cursor + 1);
}

export function currentTrainingCandle(session: TrainingSession): Candle {
  return session.candles[session.cursor];
}

export function trainingAssets(session: TrainingSession): number {
  return session.cash + session.shares * currentTrainingCandle(session).close;
}

function feeFor(side: TrainingSide, amount: number): number {
  const commission = Math.max(MIN_COMMISSION, amount * COMMISSION_RATE);
  return commission + (side === "sell" ? amount * STAMP_DUTY_RATE : 0);
}

export function estimateTrainingOrder(
  session: TrainingSession,
  side: TrainingSide,
  ratio: number,
): OrderEstimate {
  const price = currentTrainingCandle(session).close;
  if (session.finishedAt) return { shares: 0, amount: 0, fee: 0, total: 0, error: "本局已经结算" };
  if (!(ratio > 0 && ratio <= 1)) return { shares: 0, amount: 0, fee: 0, total: 0, error: "请选择仓位比例" };
  if (side === "sell") {
    if (session.availableShares <= 0) {
      return { shares: 0, amount: 0, fee: 0, total: 0, error: session.shares > 0 ? "当日买入，下一交易日可卖" : "当前没有可卖持仓" };
    }
    const shares = ratio === 1
      ? session.availableShares
      : Math.floor(session.availableShares * ratio / 100) * 100;
    if (shares <= 0) return { shares: 0, amount: 0, fee: 0, total: 0, error: "不足 100 股，请提高卖出比例或选择全部" };
    const amount = shares * price;
    const fee = feeFor(side, amount);
    return { shares, amount, fee, total: amount - fee };
  }
  let shares = Math.floor(session.cash * ratio / price / 100) * 100;
  while (shares > 0) {
    const amount = shares * price;
    const fee = feeFor(side, amount);
    if (amount + fee <= session.cash + 1e-8) return { shares, amount, fee, total: amount + fee };
    shares -= 100;
  }
  return { shares: 0, amount: 0, fee: 0, total: 0, error: "可用资金不足 100 股" };
}

export function placeTrainingOrder(
  session: TrainingSession,
  side: TrainingSide,
  ratio: number,
): { session: TrainingSession; error?: string } {
  const estimate = estimateTrainingOrder(session, side, ratio);
  if (estimate.error) return { session, error: estimate.error };
  const candle = currentTrainingCandle(session);
  const averageCost = session.shares > 0 ? session.cost / session.shares : 0;
  const trade: TrainingTrade = {
    id: `${session.cursor}-${side}-${session.trades.length}`,
    side,
    date: candle.date,
    price: candle.close,
    shares: estimate.shares,
    amount: estimate.amount,
    fee: estimate.fee,
    profit: side === "sell" ? estimate.total - averageCost * estimate.shares : null,
  };
  const cash = side === "buy" ? session.cash - estimate.total : session.cash + estimate.total;
  const shares = side === "buy" ? session.shares + estimate.shares : session.shares - estimate.shares;
  const cost = side === "buy" ? session.cost + estimate.total : Math.max(0, session.cost - averageCost * estimate.shares);
  const next: TrainingSession = {
    ...session,
    cash: Math.abs(cash) < 1e-8 ? 0 : cash,
    shares,
    availableShares: side === "sell" ? session.availableShares - estimate.shares : session.availableShares,
    cost: shares === 0 ? 0 : cost,
    trades: [...session.trades, trade],
  };
  return { session: { ...next, equity: equityWithCurrent(next) } };
}

export function advanceTraining(session: TrainingSession): TrainingSession {
  if (session.finishedAt || session.cursor >= session.end) return session;
  const cursor = session.cursor + 1;
  const next = { ...session, cursor, availableShares: session.shares };
  return { ...next, equity: [...next.equity, { cursor, value: trainingAssets(next) }] };
}

function equityWithCurrent(session: TrainingSession): EquityPoint[] {
  const value = trainingAssets(session);
  const equity = [...session.equity];
  if (equity[equity.length - 1]?.cursor === session.cursor) equity[equity.length - 1] = { cursor: session.cursor, value };
  else equity.push({ cursor: session.cursor, value });
  return equity;
}

export function maxTrainingDrawdown(points: EquityPoint[]): number {
  let peak = -Infinity;
  let drawdown = 0;
  for (const point of points) {
    peak = Math.max(peak, point.value);
    if (peak > 0) drawdown = Math.min(drawdown, (point.value / peak - 1) * 100);
  }
  return drawdown;
}

export function summarizeTraining(session: TrainingSession, finishedAt = new Date().toISOString()): TrainingResult {
  const equity = equityWithCurrent(session);
  const finalAssets = trainingAssets(session);
  const sells = session.trades.filter((trade) => trade.side === "sell" && trade.profit !== null);
  const wins = sells.filter((trade) => (trade.profit ?? 0) > 0).length;
  return {
    id: `${session.startedAt}-${session.code}`,
    code: session.code,
    name: session.name,
    period: session.config.period,
    startedAt: session.startedAt,
    finishedAt,
    initialCapital: session.config.initialCapital,
    finalAssets,
    returnPct: (finalAssets / session.config.initialCapital - 1) * 100,
    buyHoldPct: (currentTrainingCandle(session).close / session.candles[session.start].close - 1) * 100,
    maxDrawdownPct: maxTrainingDrawdown(equity),
    tradeCount: session.trades.length,
    roundTrips: sells.length,
    winRate: sells.length > 0 ? wins / sells.length * 100 : null,
    bars: session.cursor - session.start + 1,
  };
}
