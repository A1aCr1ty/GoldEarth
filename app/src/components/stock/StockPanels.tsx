import { computeAll, lastOf } from "@/lib/indicators";
import { amountText, fixed, netText, quoteTime, signed, signedNum, volumeText } from "@/lib/format";
import { MA_COLORS } from "@/components/stock/KlineChart";
import { RefreshCw } from "lucide-react";
import type { Candle, FundFlow, Quote } from "@/types";

const RED = "text-red-500";
const GREEN = "text-emerald-500";

function priceTone(value: number, base: number) {
  if (!Number.isFinite(value) || !Number.isFinite(base) || base <= 0 || value === base) return "";
  return value > base ? RED : GREEN;
}

function signedTone(value: number | undefined) {
  if (!value) return "";
  return value > 0 ? RED : GREEN;
}

function boardLabel(code: string) {
  if (code.startsWith("bj")) return "北交所";
  if (/^sh68/.test(code)) return "科创板";
  if (/^sz30/.test(code)) return "创业板";
  if (code.startsWith("sh")) return "沪主板";
  if (code.startsWith("sz")) return "深主板";
  return "";
}

function handCompact(v: number) {
  if (!Number.isFinite(v)) return "--";
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (v >= 1e4) return `${(v / 1e4).toFixed(1)}万`;
  return Math.round(v).toLocaleString();
}

function netCompact(yuan: number) {
  const abs = Math.abs(yuan);
  if (abs >= 1e8) return netText(yuan);
  if (abs >= 1e4) return `${yuan > 0 ? "+" : ""}${(yuan / 1e4).toFixed(0)}万`;
  return `${yuan > 0 ? "+" : ""}${yuan.toFixed(0)}`;
}

function Metric({ label, value, color, title }: { label: string; value: string; color?: string; title?: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-1.5 whitespace-nowrap" title={title}>
      <span className="shrink-0 text-[0.625rem] text-muted-foreground">{label}</span>
      <span className={`truncate font-mono text-[0.6875rem] font-medium tabular-nums ${color ?? "text-foreground"}`}>{value}</span>
    </div>
  );
}

/** 个股头部：名称、现价、区间位置与核心盘口指标 */
export function StockHeader({ quote }: { quote: Quote | null }) {
  if (!quote) {
    return <div className="flex h-20 items-center border-b px-4 text-sm text-muted-foreground">选择一只股票查看详情</div>;
  }
  const tone = quote.changePct > 0 ? RED : quote.changePct < 0 ? GREEN : "text-muted-foreground";
  const arrow = quote.changePct > 0 ? "▲" : quote.changePct < 0 ? "▼" : "";
  const pos = quote.high > quote.low ? Math.min(100, Math.max(0, ((quote.price - quote.low) / (quote.high - quote.low)) * 100)) : 50;
  const timeText = quote.time.length >= 14 ? quoteTime(quote.time).slice(11) : "";

  return (
    <div className="shrink-0 border-b border-border/80 bg-card/30">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-3.5 pt-2.5 pb-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold leading-6">{quote.name}</h2>
            <span className="shrink-0 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground">
              {quote.code.toUpperCase()}
            </span>
            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[0.625rem] font-medium text-primary">{boardLabel(quote.code)}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 text-[0.625rem] text-muted-foreground tabular-nums">
            <span>总市值 {fixed(quote.totalMv)}亿</span>
            <span>流通 {fixed(quote.floatMv)}亿</span>
            <span>PE {fixed(quote.pe)}</span>
            <span>PB {fixed(quote.pb)}</span>
            {timeText && <span className="font-mono">{timeText}</span>}
          </div>
        </div>

        <div className="hidden min-w-[8rem] max-w-[13rem] flex-1 flex-col gap-1 lg:flex" title={`今低 ${fixed(quote.low)} — 今高 ${fixed(quote.high)}`}>
          <div className="flex justify-between text-[0.625rem] text-muted-foreground tabular-nums">
            <span>低 <b className={`font-mono font-medium ${GREEN}`}>{fixed(quote.low)}</b></span>
            <span>区间位置 <b className="font-mono font-medium text-foreground">{fixed(pos, 0)}%</b></span>
            <span>高 <b className={`font-mono font-medium ${RED}`}>{fixed(quote.high)}</b></span>
          </div>
          <div className="relative h-1.5 rounded-full bg-gradient-to-r from-emerald-500/40 via-muted to-red-500/40">
            <span
              className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-2 ring-card shadow"
              style={{ left: `${pos}%` }}
            />
          </div>
        </div>

        <div className="flex items-baseline gap-2">
          <span className={`font-mono text-[1.625rem] font-bold leading-8 tabular-nums ${tone}`}>{fixed(quote.price)}</span>
          <span className={`font-mono text-xs font-medium tabular-nums ${tone}`}>{signedNum(quote.change)}</span>
          <span className={`rounded px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${tone} ${quote.changePct > 0 ? "bg-red-500/10" : quote.changePct < 0 ? "bg-emerald-500/10" : "bg-muted"}`}>
            {arrow && <span className="mr-0.5 text-[0.625rem]">{arrow}</span>}
            {signed(quote.changePct)}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-x-4 gap-y-1.5 px-3.5 pb-2.5 sm:grid-cols-6 sm:gap-x-3">
        <Metric label="今开" value={fixed(quote.open)} color={priceTone(quote.open, quote.prevClose)} />
        <Metric label="昨收" value={fixed(quote.prevClose)} />
        <Metric label="最高" value={fixed(quote.high)} color={priceTone(quote.high, quote.prevClose)} />
        <Metric label="最低" value={fixed(quote.low)} color={priceTone(quote.low, quote.prevClose)} />
        <Metric label="均价" value={fixed(quote.avgPrice)} />
        <Metric label="量比" value={fixed(quote.volumeRatio)} color={quote.volumeRatio >= 1.5 ? RED : undefined} />
        <Metric label="成交量" value={volumeText(quote.volume)} title={`${quote.volume.toLocaleString()} 手`} />
        <Metric label="成交额" value={amountText(quote.amount)} />
        <Metric label="换手率" value={`${fixed(quote.turnoverRate)}%`} />
        <Metric label="振幅" value={`${fixed(quote.amplitude)}%`} />
        <Metric label="涨停" value={fixed(quote.limitUp)} color={RED} />
        <Metric label="跌停" value={fixed(quote.limitDown)} color={GREEN} />
      </div>
    </div>
  );
}

/** 五档盘口：三列严格对齐 + 挂单量深度条 + 委比与内外盘 */
export function OrderBook({ quote }: { quote: Quote | null }) {
  if (!quote) return <p className="px-3 py-4 text-center text-[0.6875rem] text-muted-foreground">暂无盘口数据</p>;
  const maxVol = Math.max(
    ...quote.bids.map((b) => b.volume),
    ...quote.asks.map((a) => a.volume),
    1
  );
  const bidTotal = quote.bids.reduce((s, b) => s + b.volume, 0);
  const askTotal = quote.asks.reduce((s, a) => s + a.volume, 0);
  const bidRatio = bidTotal + askTotal > 0 ? (bidTotal / (bidTotal + askTotal)) * 100 : 50;
  const outerTotal = quote.outer + quote.inner;
  const outerPct = outerTotal > 0 ? (quote.outer / outerTotal) * 100 : 50;

  const row = (label: string, price: number, volume: number, isBid: boolean) => (
    <div key={label} className="relative px-3">
      <div
        className={`absolute inset-y-0.5 right-1 rounded-sm ${isBid ? "bg-red-500/10" : "bg-emerald-500/10"}`}
        style={{ width: `${(volume / maxVol) * 96}%` }}
      />
      <div className="relative grid grid-cols-[2.25rem_1fr_4.25rem] items-center py-0.5 font-mono text-[0.6875rem] tabular-nums">
        <span className={`font-sans ${isBid ? RED : GREEN}`}>{label}</span>
        <span className={`text-right font-medium ${priceTone(price, quote.prevClose)}`}>{fixed(price)}</span>
        <span className="text-right text-muted-foreground">{handCompact(volume)}</span>
      </div>
    </div>
  );

  return (
    <div>
      <div className="px-3 pt-2 pb-1">
        <div className="mb-1 flex items-center justify-between text-[0.625rem]">
          <span className="text-muted-foreground">委比</span>
          <span className={`font-mono font-medium tabular-nums ${quote.orderRatio >= 0 ? RED : GREEN}`}>
            {quote.orderRatio > 0 ? "+" : ""}
            {fixed(quote.orderRatio)}%
          </span>
        </div>
        <div className="flex h-1 overflow-hidden rounded-full bg-muted">
          <div className="bg-red-500/75" style={{ width: `${bidRatio}%` }} />
          <div className="flex-1 bg-emerald-500/75" />
        </div>
      </div>

      <div className="grid grid-cols-[2.25rem_1fr_4.25rem] px-3 py-1 text-[0.625rem] text-muted-foreground">
        <span>档位</span>
        <span className="text-right">价格</span>
        <span className="text-right">手数</span>
      </div>

      {[...quote.asks].reverse().map((a, i) => row(`卖${5 - i}`, a.price, a.volume, false))}

      <div className="my-1 flex items-center justify-between border-y border-border/70 bg-muted/30 px-3 py-1.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[0.625rem] text-muted-foreground">现价</span>
          <span className={`font-mono text-sm font-bold tabular-nums ${quote.changePct > 0 ? RED : quote.changePct < 0 ? GREEN : ""}`}>
            {fixed(quote.price)}
          </span>
        </div>
        <span className={`font-mono text-[0.6875rem] font-medium tabular-nums ${signedTone(quote.changePct)}`}>{signed(quote.changePct)}</span>
      </div>

      {quote.bids.map((b, i) => row(`买${i + 1}`, b.price, b.volume, true))}

      <div className="px-3 pt-2 pb-2.5 text-[0.625rem]">
        <div className="mb-1 flex items-center justify-between tabular-nums">
          <span className={RED}>外盘 {handCompact(quote.outer)}手</span>
          <span className="font-mono text-muted-foreground">{fixed(outerPct, 0)}%</span>
          <span className={GREEN}>内盘 {handCompact(quote.inner)}手</span>
        </div>
        <div className="flex h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="bg-red-500/80" style={{ width: `${outerPct}%` }} />
          <div className="flex-1 bg-emerald-500/80" />
        </div>
      </div>
    </div>
  );
}

/** 资金流向：色条独立成行内轨道，不与文字重叠 */
export function FundFlowPanel({ flow }: { flow: FundFlow | null }) {
  if (!flow) return <p className="p-3 text-[0.6875rem] text-muted-foreground">加载中…</p>;
  const tiers = [
    { label: "超大单", v: flow.superLarge },
    { label: "大单", v: flow.large },
    { label: "中单", v: flow.medium },
    { label: "小单", v: flow.small },
  ];
  const maxAbs = Math.max(...tiers.map((t) => Math.abs(t.v.net)), 1);

  return (
    <div className="px-2.5 pt-2 pb-2.5">
      <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5">
        <span className="text-[0.6875rem] text-muted-foreground">主力净流入</span>
        <div className="flex items-baseline gap-2">
          <span className={`font-mono text-sm font-semibold tabular-nums ${signedTone(flow.main.net)}`}>{netText(flow.main.net)}</span>
          <span className={`font-mono text-[0.625rem] tabular-nums ${signedTone(flow.main.net)}`}>{signed(flow.main.pct)}</span>
        </div>
      </div>

      <div className="mt-2 space-y-1.5">
        {tiers.map((t) => {
          const w = (Math.abs(t.v.net) / maxAbs) * 50;
          const positive = t.v.net >= 0;
          return (
            <div key={t.label} className="grid grid-cols-[2.5rem_1fr_4.5rem] items-center gap-2">
              <span className="text-[0.6875rem] text-muted-foreground">{t.label}</span>
              <div className="relative h-2 overflow-hidden rounded bg-muted/40">
                <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
                <div
                  className={`absolute inset-y-0 rounded-sm ${positive ? "bg-red-500/55" : "bg-emerald-500/55"}`}
                  style={positive ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }}
                />
              </div>
              <span className={`text-right font-mono text-[0.6875rem] font-medium tabular-nums ${signedTone(t.v.net)}`} title={`${netText(t.v.net)} (${signed(t.v.pct)})`}>
                {netCompact(t.v.net)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 技术指标读数 */
export function IndicatorPanel({ candles }: { candles: Candle[]; quote?: Quote | null }) {
  if (candles.length === 0) return <p className="p-3 text-[0.6875rem] text-muted-foreground">切换到 K 线周期后显示均线、MACD 等指标读数</p>;
  const t = computeAll(candles);
  const last = (a: (number | null)[]) => {
    const v = lastOf(a);
    return v === null ? "--" : v.toFixed(2);
  };
  const difV = lastOf(t.macd.dif);
  const deaV = lastOf(t.macd.dea);
  const histV = lastOf(t.macd.hist);
  const macdColor = (v: number | null) => (v === null ? "" : v > 0 ? RED : v < 0 ? GREEN : "");
  const jV = lastOf(t.kdj.j);
  const rsi6V = lastOf(t.rsi6);
  const kdjState = jV === null ? null : jV > 100 ? { text: "J>100 高位", cls: "text-red-500 bg-red-500/10" } : jV < 0 ? { text: "J<0 低位", cls: "text-emerald-500 bg-emerald-500/10" } : null;
  const rsiState = rsi6V === null ? null : rsi6V >= 80 ? { text: "超买", cls: "text-red-500 bg-red-500/10" } : rsi6V <= 20 ? { text: "超卖", cls: "text-emerald-500 bg-emerald-500/10" } : null;

  return (
    <div className="space-y-2.5 px-2.5 py-2">
      <div>
        <SectionLabel>均线</SectionLabel>
        <div className="grid grid-cols-3 gap-x-2.5 gap-y-1.5">
          <MiniCell label="MA5" value={last(t.ma5)} valueStyle={{ color: MA_COLORS[0] }} />
          <MiniCell label="MA10" value={last(t.ma10)} valueStyle={{ color: MA_COLORS[1] }} />
          <MiniCell label="MA20" value={last(t.ma20)} valueStyle={{ color: MA_COLORS[2] }} />
          <MiniCell label="MA60" value={last(t.ma60)} valueStyle={{ color: MA_COLORS[3] }} />
          <MiniCell label="BBI" value={last(t.bbi)} valueStyle={{ color: "#f28c45" }} />
        </div>
      </div>
      <div>
        <SectionLabel>布林带</SectionLabel>
        <div className="grid grid-cols-3 gap-x-2.5 gap-y-1.5">
          <MiniCell label="上轨" value={last(t.boll.upper)} />
          <MiniCell label="中轨" value={last(t.boll.mid)} />
          <MiniCell label="下轨" value={last(t.boll.lower)} />
        </div>
      </div>
      <div>
        <SectionLabel>MACD(12,26,9)</SectionLabel>
        <div className="grid grid-cols-3 gap-x-2.5 gap-y-1.5">
          <MiniCell label="DIF" value={difV?.toFixed(3) ?? "--"} color={macdColor(difV)} />
          <MiniCell label="DEA" value={deaV?.toFixed(3) ?? "--"} color={macdColor(deaV)} />
          <MiniCell label="柱" value={histV?.toFixed(3) ?? "--"} color={macdColor(histV)} />
        </div>
      </div>
      <div>
        <SectionLabel badge={kdjState}>KDJ(9,3,3)</SectionLabel>
        <div className="grid grid-cols-3 gap-x-2.5 gap-y-1.5">
          <MiniCell label="K" value={last(t.kdj.k)} />
          <MiniCell label="D" value={last(t.kdj.d)} />
          <MiniCell label="J" value={last(t.kdj.j)} />
        </div>
      </div>
      <div>
        <SectionLabel badge={rsiState}>RSI(6,12,24)</SectionLabel>
        <div className="grid grid-cols-3 gap-x-2.5 gap-y-1.5">
          <MiniCell label="RSI6" value={last(t.rsi6)} />
          <MiniCell label="RSI12" value={last(t.rsi12)} />
          <MiniCell label="RSI24" value={last(t.rsi24)} />
        </div>
      </div>
    </div>
  );
}

function SectionLabel({ children, badge }: { children: React.ReactNode; badge?: { text: string; cls: string } | null }) {
  return (
    <div className="mb-1 flex items-center justify-between text-[0.625rem] font-medium text-muted-foreground">
      <span>{children}</span>
      {badge && <span className={`rounded px-1 py-px text-[0.5625rem] font-normal ${badge.cls}`}>{badge.text}</span>}
    </div>
  );
}

function MiniCell({ label, value, color, valueStyle }: { label: string; value: string; color?: string; valueStyle?: React.CSSProperties }) {
  return (
    <div className="flex flex-col rounded bg-muted/25 px-1.5 py-1 leading-tight">
      <span className="text-[0.625rem] text-muted-foreground">{label}</span>
      <span className={`mt-0.5 font-mono text-[0.6875rem] font-medium tabular-nums ${color ?? "text-foreground"}`} style={valueStyle}>
        {value}
      </span>
    </div>
  );
}

/** 指数条右侧的内联状态：数据来源与刷新 */
export function StatusBar({ loading, onRefresh }: { error?: string; loading: boolean; onRefresh: () => void }) {
  return (
    <div className="flex items-center gap-1.5 text-[0.625rem] text-muted-foreground">
      <span className={`h-1.5 w-1.5 rounded-full ${loading ? "animate-pulse bg-amber-500" : "bg-emerald-500"}`} />
      <span className="hidden sm:inline">{loading ? "行情刷新中" : "腾讯 · 东财行情"}</span>
      <button
        type="button"
        onClick={onRefresh}
        title="刷新行情"
        aria-label="刷新行情"
        className="ml-0.5 flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
      </button>
    </div>
  );
}
