import { PlainButton } from "@/components/ui/fields";
import { X } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { fixed, signed } from "@/lib/format";
import type { Quote } from "@/types";

function toneOf(value: number | undefined) {
  if (value === undefined || value === 0) return "flat";
  return value > 0 ? "up" : "down";
}

const textTone: Record<string, string> = {
  up: "text-red-500",
  down: "text-emerald-500",
  flat: "text-muted-foreground",
};

const badgeTone: Record<string, string> = {
  up: "bg-red-500/12 text-red-500 dark:bg-red-500/15",
  down: "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400",
  flat: "bg-muted text-muted-foreground",
};

function cleanCode(code: string) {
  return code.replace(/^(sh|sz|bj)/, "");
}

/** 顶部指数条 */
export function IndexTicker({
  indices,
  trailing,
}: {
  indices: Quote[];
  trailing?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-8 shrink-0 items-stretch border-b border-border/70 bg-card/40">
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {indices.map((q) => {
          const tone = textTone[toneOf(q.changePct)];
          return (
            <div
              key={q.code}
              className="flex min-w-[8.5rem] flex-1 items-center justify-center gap-1.5 whitespace-nowrap border-r border-border/50 px-2.5 py-1.5"
            >
              <span className="truncate text-[0.6875rem] text-muted-foreground">{q.name}</span>
              <span className={`font-mono text-xs font-semibold tabular-nums ${tone}`}>{fixed(q.price, 2)}</span>
              <span className={`font-mono text-[0.6875rem] tabular-nums ${tone}`}>{signed(q.changePct)}</span>
            </div>
          );
        })}
      </div>
      {trailing && <div className="flex shrink-0 items-center border-l border-border/50 bg-card/60 px-2.5">{trailing}</div>}
    </div>
  );
}

/** 列表共用列宽：名称 / 最新价 / 涨跌幅 */
export const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_3.75rem_4.25rem] items-center gap-x-2";
export const RANK_ROW_GRID = "grid grid-cols-[1rem_minmax(0,1fr)_3.75rem_4.25rem] items-center gap-x-1.5";

/** 自选股列表 */
export function WatchList({
  items,
  quotes,
  current,
  onSelect,
  onRemove,
  toolbar,
}: {
  items: { code: string; name: string }[];
  quotes: Record<string, Quote>;
  current: string;
  onSelect: (code: string) => void;
  onRemove: (code: string) => void;
  toolbar?: React.ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <PanelTitle
        extra={
          <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.625rem] tabular-nums text-muted-foreground">
            {items.length}
          </span>
        }
      >
        自选股
      </PanelTitle>
      {toolbar}
      <div className={`${ROW_GRID} shrink-0 border-b border-border/60 bg-muted/25 px-2.5 py-1 text-[0.625rem] text-muted-foreground`}>
        <span>名称 / 代码</span>
        <span className="text-right">最新价</span>
        <span className="text-center">涨跌幅</span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {items.length === 0 && (
          <p className="px-3 py-6 text-center text-xs leading-relaxed text-muted-foreground">
            还没有自选股
            <br />
            在上方搜索名称或代码添加
          </p>
        )}
        {items.map((w) => {
          const q = quotes[w.code];
          const name = q?.name || w.name || w.code;
          const tone = textTone[toneOf(q?.changePct)];
          const active = current === w.code;
          return (
            <div
              key={w.code}
              className={`group relative border-l-2 transition-colors ${
                active ? "border-l-primary bg-accent/75" : "border-l-transparent hover:bg-accent/40"
              }`}
            >
              <PlainButton
                type="button"
                title={`${name} ${w.code}`}
                aria-pressed={active}
                onClick={() => onSelect(w.code)}
                className={`${ROW_GRID} w-full px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}
              >
                <span className="min-w-0">
                  <span className={`block truncate text-xs leading-4 ${active ? "font-semibold" : "font-medium"}`}>{name}</span>
                  <span className="block font-mono text-[0.625rem] leading-4 text-muted-foreground">{cleanCode(w.code)}</span>
                </span>
                <span className={`text-right font-mono text-xs tabular-nums ${q ? tone : "text-muted-foreground"}`}>
                  {q ? fixed(q.price, 2) : "--"}
                </span>
                <span className="flex justify-end">
                  <span
                    className={`inline-flex h-5 w-full items-center justify-center rounded font-mono text-[0.6875rem] font-medium tabular-nums ${
                      q ? badgeTone[toneOf(q.changePct)] : "text-muted-foreground"
                    }`}
                  >
                    {q ? signed(q.changePct) : "--"}
                  </span>
                </span>
              </PlainButton>
              <PlainButton
                type="button"
                className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded bg-card/90 text-muted-foreground opacity-0 shadow-sm ring-1 ring-border/60 transition-opacity hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100"
                onClick={() => onRemove(w.code)}
                aria-label={`移出自选：${name}`}
                title="移出自选"
              >
                <X className="h-3 w-3" />
              </PlainButton>
            </div>
          );
        })}
      </ScrollArea>
    </div>
  );
}

/** 榜单 */
export function RankBoard({
  items,
  kind = "gainers",
  onSelect,
}: {
  items: { code: string; name: string; price: number; changePct: number; amount: number; mainNet: number }[];
  kind?: string;
  onSelect: (code: string) => void;
}) {
  return (
    <div>
      {items.length === 0 && <p className="p-3 text-xs text-muted-foreground">加载中…</p>}
      {items.map((r, i) => {
        const tone = textTone[toneOf(r.changePct)];
        const topRank = i < 3 && kind !== "losers";
        const topLoser = i < 3 && kind === "losers";
        return (
          <PlainButton
            key={r.code}
            onClick={() => onSelect(r.code)}
            title={`${r.name} ${cleanCode(r.code)}`}
            className={`${RANK_ROW_GRID} w-full px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/50`}
          >
            <span
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-[0.625rem] font-semibold tabular-nums ${
                topRank
                  ? "bg-red-500/15 text-red-500"
                  : topLoser
                    ? "bg-emerald-500/15 text-emerald-500"
                    : "text-muted-foreground"
              }`}
            >
              {i + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium leading-4">{r.name}</span>
              <span className="block font-mono text-[0.625rem] leading-3.5 text-muted-foreground">{cleanCode(r.code)}</span>
            </span>
            <span className={`text-right font-mono text-xs tabular-nums ${tone}`}>{fixed(r.price)}</span>
            <span className="flex justify-end">
              <span
                className={`inline-flex h-5 w-full items-center justify-center rounded font-mono text-[0.6875rem] font-medium tabular-nums ${badgeTone[toneOf(r.changePct)]}`}
              >
                {signed(r.changePct)}
              </span>
            </span>
          </PlainButton>
        );
      })}
    </div>
  );
}

export function PanelTitle({ children, extra }: { children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-2.5">
      <span className="text-[0.6875rem] font-semibold text-foreground/85">{children}</span>
      {extra}
    </div>
  );
}

/** 涨跌幅色块 */
export function ChangeBadge({ value }: { value: number }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium tabular-nums ${badgeTone[toneOf(value)]}`}
    >
      {signed(value)}
    </span>
  );
}
