import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { ExternalLink, MoonStar, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { colorOf, signed, signedNum } from "@/lib/format";
import { errText } from "@/lib/errors";
import { tauri } from "@/lib/tauri";
import { tracker, type NightQuoteReport } from "@/lib/trackers";

const number = (value: number) => value.toLocaleString("zh-CN", { minimumFractionDigits: 0, maximumFractionDigits: 3 });

export function NightFuturesPanel() {
  const [report, setReport] = useState<NightQuoteReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const mounted = useRef(true);

  const load = useCallback(async (silent = false) => {
    if (!isTauri()) {
      setError("请在 GoldEarth 桌面应用内查看夜盘行情。");
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    if (!silent) setBusy(true);
    setError("");
    try {
      const next = await tracker.nightQuotes();
      if (mounted.current) setReport(next);
    } catch (e) {
      if (mounted.current) setError(errText(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 30_000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  async function open(url: string) {
    try {
      await tauri.openReader(url, "期货行情来源");
    } catch (e) {
      setError(errText(e));
    }
  }

  const groups = report ? [...new Set(report.quotes.map(quote => quote.group))] : [];
  return <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="夜盘与暗盘行情">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold"><MoonStar className="h-4 w-4 text-primary" />夜盘 / 暗盘行情</h2>
        <p className="mt-1 text-xs text-muted-foreground">国内期货夜盘与海外交易时段 · 每 30 秒刷新 · 涨跌幅较前结算价</p>
      </div>
      <div className="flex items-center gap-2">
        {report && <span className="text-xs text-muted-foreground">获取于 {new Date(report.fetchedAt).toLocaleTimeString("zh-CN")}</span>}
        <Button size="sm" variant="outline" disabled={busy || !isTauri()} onClick={() => void load()}>
          <RefreshCw className={`mr-1 h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />{busy ? "刷新中…" : "刷新夜盘"}
        </Button>
      </div>
    </div>
    {error && <p role="alert" className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs text-amber-500">{error}{report ? "；保留上次报价，以报价时间为准。" : ""}</p>}
    {!report && !error && <p role="status" className="py-4 text-center text-xs text-muted-foreground">正在获取夜盘报价…</p>}
    {groups.map(group => <div key={group} className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">{group}</h3>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 2xl:grid-cols-4">
        {report?.quotes.filter(quote => quote.group === group).map(quote => <article key={quote.id} className="min-w-0 rounded-lg border bg-background/40 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0"><h4 className="truncate text-xs font-medium" title={quote.name}>{quote.name}</h4><p className="mt-0.5 text-[0.6875rem] text-muted-foreground">{quote.id} · {quote.unit}</p></div>
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" aria-label={`查看${quote.name}行情来源`} onClick={() => void open(quote.sourceUrl)}><ExternalLink className="h-3 w-3" /></Button>
          </div>
          <p className="mt-2 truncate text-xl font-semibold tabular-nums" title={`${quote.price} ${quote.unit}`}>{number(quote.price)}</p>
          <p className="mt-0.5 text-xs tabular-nums" style={{ color: colorOf(quote.changePct) }}>{signedNum(quote.change)} · {signed(quote.changePct)}</p>
          <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[0.6875rem] text-muted-foreground">
            <span>高 {number(quote.high)}</span><span>低 {number(quote.low)}</span>
            <span>开 {number(quote.open)}</span><span>前结 {number(quote.previousSettlement)}</span>
          </div>
          <p className="mt-2 text-[0.6875rem] text-muted-foreground">报价时间 {quote.tradeDate} {quote.time}</p>
        </article>)}
      </div>
    </div>)}
    {!!report?.warnings.length && <details className="text-xs text-amber-500"><summary className="cursor-pointer">{report.warnings.length} 个品种本次未取得报价</summary><ul className="mt-2 space-y-1">{report.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details>}
    <p className="text-[0.6875rem] leading-relaxed text-muted-foreground">“暗盘”在这里指期货夜盘及海外交易时段，不是港股新股暗盘。报价可能延迟或处于休市状态，以各卡片报价时间和交易所数据为准，不与下方日收盘价合并计算。</p>
  </section>;
}
