import { PageHeader } from "@/components/layout/PageHeader";
import { PlainButton } from "@/components/ui/fields";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStocks } from "@/store/stocks";
import { IndexTicker, PanelTitle, RANK_ROW_GRID, RankBoard, WatchList } from "@/components/stock/Panels";
import { FundFlowPanel, IndicatorPanel, OrderBook, StatusBar, StockHeader } from "@/components/stock/StockPanels";
import { KlineChart, type SubIndicator } from "@/components/stock/KlineChart";
import { KlineTrainer } from "@/components/stock/KlineTrainer";
import { TimeChart } from "@/components/stock/TimeChart";
import { StockAgentPanel } from "@/components/stock/StockAgentPanel";
import { StockQuantPanel } from "@/components/stock/StockQuantPanel";
import { StockFundamentalPanel } from "@/components/stock/StockFundamentalPanel";
import { IndexPicker } from "@/components/stock/IndexPicker";
import { IndexSwingPanel } from "@/components/stock/IndexSwingPanel";
import { StockSearch } from "@/components/stock/StockSearch";
import { StrategyPlatform } from "@/components/stock/StrategyPlatform";
import { ValueResearch } from "@/components/stock/ValueResearch";
import type { KlinePeriod, RankKind } from "@/types";

const PERIODS: { value: KlinePeriod; label: string }[] = [
  { value: "minute", label: "分时" },
  { value: "day", label: "日K" },
  { value: "week", label: "周K" },
  { value: "month", label: "月K" },
];

const SUBS: { value: SubIndicator; label: string }[] = [
  { value: "macd", label: "MACD" },
  { value: "kdj", label: "KDJ" },
  { value: "rsi", label: "RSI" },
];

const RANKS: { value: RankKind; label: string }[] = [
  { value: "gainers", label: "涨幅" },
  { value: "losers", label: "跌幅" },
  { value: "amount", label: "成交" },
  { value: "turnover", label: "换手" },
];

export default function StocksPage() {
  const s = useStocks();
  const [view, setView] = useState<"market" | "fundamental" | "indexSwing" | "strategy" | "value" | "trainer">("market");
  const [rankKind, setRankKind] = useState<RankKind>("gainers");
  const [rightTab, setRightTab] = useState<"market" | "agent" | "quant">("market");
  const [showBbi, setShowBbi] = useState(false);
  const [showMa, setShowMa] = useState(true);

  useEffect(() => {
    void s.refreshAll();
    void s.loadIndexCodes();
    // 行情需要自动轮询，10 秒一次足够跟盘又不会把接口打爆
    const timer = setInterval(() => {
      void useStocks.getState().refreshQuotes();
      void useStocks.getState().refreshChart();
    }, 10000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!s.current && s.watchlist.length > 0) s.setCurrent(s.watchlist[0].code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.watchlist]);

  useEffect(() => {
    void s.loadRankings(rankKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rankKind]);

  const ranks = s.rankings[rankKind] ?? [];
  const isMinute = s.period === "minute";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PageHeader>
        <div className="min-w-0">
          <h1 className="text-base font-semibold">股票看板</h1>
          <p className="text-[0.6875rem] text-muted-foreground">实时行情 · K线 · 财报 · 基本面与模型分析</p>
        </div>
        <div className="flex min-w-0 max-w-full items-center gap-2 overflow-x-auto">
          <div className="flex shrink-0 items-center gap-0.5 rounded-xl border border-border/70 bg-sunken p-1">
            {([
              ["market", "行情看板"],
              ["trainer", "交易训练"],
              ["fundamental", "财报分析"],
              ["indexSwing", "指数波段"],
              ["strategy", "策略验证"],
              ["value", "长期研究"],
            ] as const).map(([key, label]) => {
              const active = view === key;
              return (
                <PlainButton
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setView(key)}
                  className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition-all duration-150 ${
                    active
                      ? "bg-raised text-primary shadow-sm ring-1 ring-border/70"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </PlainButton>
              );
            })}
          </div>
          {view !== "trainer" && <>
            <IndexPicker
              selected={s.indexCodes}
              onSaved={() => {
                void s.loadIndexCodes();
                void useStocks.getState().refreshAll();
              }}
            />
            <Button size="sm" variant="ghost" className="shrink-0" onClick={() => void s.refreshAll()}>
              <RefreshCw className={`h-3.5 w-3.5 ${s.loading ? "animate-spin" : ""}`} /> 全部刷新
            </Button>
          </>}
        </div>
      </PageHeader>

      {view === "value" && <ValueResearch />}
      {view === "indexSwing" && <IndexSwingPanel />}
      {view === "trainer" && <KlineTrainer />}
      <div className={view === "fundamental" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <StockFundamentalPanel onAskAgent={() => { setView("market"); setRightTab("agent"); }} />
      </div>
      <div className={view === "strategy" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <StrategyPlatform onOpenStock={() => setView("market")} />
      </div>
      <div className={view === "market" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <IndexTicker indices={s.indices} trailing={<StatusBar loading={s.loading} onRefresh={() => void s.refreshAll()} />} />
        {s.error && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-1 text-[0.6875rem] text-destructive">
            <span className="truncate" title={s.error}>{s.error}</span>
            <PlainButton type="button" className="shrink-0 font-medium hover:underline" onClick={() => void s.refreshAll()}>
              重试
            </PlainButton>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          {/* 左列：自选股 + 榜单 */}
          <aside className="flex min-h-0 w-[13.5rem] shrink-0 flex-col overflow-hidden border-r border-border/80 bg-card/20 xl:w-[15rem]">
            <div className="min-h-0 flex-[1.25] overflow-hidden border-b border-border/80">
              <WatchList
                items={s.watchlist}
                quotes={s.quotes}
                current={s.current}
                onSelect={(c) => s.setCurrent(c)}
                onRemove={(c) => void s.removeWatch(c)}
                toolbar={<StockSearch items={s.watchlist} onAdd={async (stock) => {
                  const added = await s.addWatch(stock.code, stock.name);
                  if (added) s.setCurrent(stock.code);
                  return added;
                }} />}
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex h-7 shrink-0 items-center justify-between gap-1 border-b border-border/60 bg-muted/25 px-2">
                <span className="shrink-0 text-[0.6875rem] font-semibold text-foreground/85">榜单</span>
                <div className="flex items-center gap-0.5">
                  {RANKS.map((r) => {
                    const active = rankKind === r.value;
                    return (
                      <PlainButton
                        key={r.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setRankKind(r.value)}
                        className={`rounded px-1.5 py-0.5 text-[0.625rem] transition-colors ${
                          active ? "bg-raised font-semibold text-primary shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {r.label}
                      </PlainButton>
                    );
                  })}
                </div>
              </div>
              <div className={`${RANK_ROW_GRID} shrink-0 border-b border-border/50 bg-muted/20 px-2 py-1 text-[0.625rem] text-muted-foreground`}>
                <span>#</span>
                <span>名称</span>
                <span className="text-right">最新价</span>
                <span className="text-center">涨跌幅</span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <RankBoard items={ranks} kind={rankKind} onSelect={(c) => s.setCurrent(c)} />
              </div>
            </div>
          </aside>

          {/* 中列：头部 + 图表 */}
          <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <StockHeader quote={s.detail} />
            <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/80 bg-card/20 px-3 py-1.5">
              <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border/60 bg-sunken p-0.5">
                {PERIODS.map((p) => {
                  const active = s.period === p.value;
                  return (
                    <PlainButton
                      key={p.value}
                      type="button"
                      aria-pressed={active}
                      className={`rounded-md px-2.5 py-0.5 font-mono text-xs transition-colors ${
                        active ? "bg-raised font-medium text-primary shadow-sm" : "text-muted-foreground hover:text-foreground"
                      }`}
                      onClick={() => s.setPeriod(p.value)}
                    >
                      {p.label}
                    </PlainButton>
                  );
                })}
              </div>

              <span className="hidden h-4 w-px bg-border/80 sm:block" />

              <div className="flex shrink-0 items-center gap-0.5">
                <span className="mr-1 hidden text-[0.625rem] text-muted-foreground md:inline">副图</span>
                {SUBS.map((v) => {
                  const active = s.sub === v.value && !isMinute;
                  return (
                    <PlainButton
                      key={v.value}
                      type="button"
                      aria-pressed={active}
                      className={`rounded-md px-2 py-0.5 font-mono text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        active ? "bg-primary/12 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                      disabled={isMinute}
                      onClick={() => s.setSub(v.value)}
                    >
                      {v.label}
                    </PlainButton>
                  );
                })}
              </div>

              <span className="hidden h-4 w-px bg-border/80 sm:block" />

              <div className="flex shrink-0 items-center gap-0.5">
                <span className="mr-1 hidden text-[0.625rem] text-muted-foreground md:inline">主图</span>
                {!isMinute && (
                  <PlainButton
                    type="button"
                    aria-pressed={showMa}
                    className={`rounded-md px-2 py-0.5 font-mono text-xs transition-colors ${
                      showMa ? "bg-raised font-medium text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                    onClick={() => setShowMa(!showMa)}
                  >
                    MA
                  </PlainButton>
                )}
                <PlainButton
                  type="button"
                  aria-pressed={s.showBoll && !isMinute}
                  className={`rounded-md px-2 py-0.5 font-mono text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    s.showBoll && !isMinute ? "bg-raised font-medium text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                  disabled={isMinute}
                  onClick={s.toggleBoll}
                >
                  BOLL
                </PlainButton>
                <PlainButton
                  type="button"
                  aria-pressed={showBbi && !isMinute}
                  className={`rounded-md px-2 py-0.5 font-mono text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    showBbi && !isMinute ? "bg-raised font-medium text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                  disabled={isMinute}
                  onClick={() => setShowBbi(!showBbi)}
                  title="BBI 多空指数：(MA3 + MA6 + MA12 + MA24) / 4"
                >
                  BBI
                </PlainButton>
              </div>

              <span className="ml-auto shrink-0 pl-2 text-[0.625rem] text-muted-foreground tabular-nums">
                {s.chartLoading ? "加载中…" : `${s.klines.length || s.trend?.points.length || 0} 条数据`}
              </span>
            </div>
            <div className="min-h-0 flex-1">
              {isMinute ? (
                <TimeChart trend={s.trend} />
              ) : (
                <KlineChart candles={s.klines} sub={s.sub} showBoll={s.showBoll} showBbi={showBbi} showMa={showMa} />
              )}
            </div>
          </section>

          {/* 右栏：行情面板 / Agent 分析 / 量化评价 */}
          <aside className="flex w-[15.5rem] shrink-0 flex-col border-l border-border/80 bg-card/20 xl:w-[17rem]">
            <div className="grid h-9 shrink-0 grid-cols-3 items-center gap-1 border-b border-border/80 bg-muted/25 p-1">
              <TabButton active={rightTab === "market"} onClick={() => setRightTab("market")}>
                盘口指标
              </TabButton>
              <TabButton active={rightTab === "agent"} onClick={() => setRightTab("agent")}>
                Agent
              </TabButton>
              <TabButton active={rightTab === "quant"} onClick={() => setRightTab("quant")}>
                量化评价
              </TabButton>
            </div>
            {rightTab === "quant" ? <StockQuantPanel /> : rightTab === "agent" ? (
              <div className="min-h-0 flex-1">
                <StockAgentPanel />
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="border-b border-border/70">
                  <PanelTitle>五档盘口</PanelTitle>
                  <OrderBook quote={s.detail} />
                </div>
                <div className="border-b border-border/70">
                  <PanelTitle>资金流向</PanelTitle>
                  <FundFlowPanel flow={s.flow} />
                </div>
                <div>
                  <PanelTitle extra={isMinute ? <span className="text-[0.625rem] font-normal text-muted-foreground">切到 K 线查看</span> : undefined}>技术指标</PanelTitle>
                  <IndicatorPanel candles={s.klines} quote={s.detail} />
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <PlainButton
      type="button"
      onClick={onClick}
      className={`flex h-7 w-full items-center justify-center whitespace-nowrap rounded-md px-1 text-[0.6875rem] transition-all ${
        active ? "bg-raised font-medium text-primary shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </PlainButton>
  );
}
