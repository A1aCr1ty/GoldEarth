import { PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight, BarChart3, Check, ChevronRight, CircleHelp, EyeOff, History,
  LoaderCircle, Pause, Play, RotateCcw, ShoppingCart, SkipForward, Trophy, Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { KlineChart, type SubIndicator, type TradeMarker } from "@/components/stock/KlineChart";
import { colorOf, fixed, signed, volumeText } from "@/lib/format";
import {
  advanceTraining, createTrainingSession, currentTrainingCandle, estimateTrainingOrder,
  placeTrainingOrder, summarizeTraining, trainingAssets, visibleTrainingCandles,
  type TrainingConfig, type TrainingResult, type TrainingSession, type TrainingSide,
} from "@/lib/klineTrainer";
import { tauri } from "@/lib/tauri";
import { useLocalRecord } from "@/lib/useLocalRecord";
import { cn } from "@/lib/utils";

const HISTORY_KEY = "goldearth.kline-trainer.history.v1";
const CONFIG_KEY = "goldearth.kline-trainer.config.v1";
const DEFAULT_CONFIG: TrainingConfig = { initialCapital: 200_000, duration: 60, period: "day", difficulty: "standard" };
const PERIOD_LABEL = { day: "日 K", week: "周 K", month: "月 K" } as const;
const RATIOS = [{ value: 0.25, label: "1/4" }, { value: 0.5, label: "1/2" }, { value: 0.75, label: "3/4" }, { value: 1, label: "全部" }];

function money(value: number) {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[0.625rem] text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate font-mono text-sm font-semibold" style={{ color: tone }}>{value}</div>
    </div>
  );
}

export function KlineTrainer() {
  const { value: history, save: saveHistory, error: historyError } = useLocalRecord<TrainingResult[]>(HISTORY_KEY, []);
  const { value: savedConfig, save: saveConfig } = useLocalRecord<TrainingConfig>(CONFIG_KEY, DEFAULT_CONFIG);
  const [config, setConfig] = useState<TrainingConfig>(() => ({ ...DEFAULT_CONFIG, ...savedConfig }));
  const [session, setSession] = useState<TrainingSession | null>(null);
  const [sub, setSub] = useState<SubIndicator>("macd");
  const [showBoll, setShowBoll] = useState(true);
  const [showBbi, setShowBbi] = useState(false);
  const [showTrades, setShowTrades] = useState(true);
  const [side, setSide] = useState<TrainingSide>("buy");
  const [ratio, setRatio] = useState(0.25);
  const [loading, setLoading] = useState(false);
  const [autoPlay, setAutoPlay] = useState(false);
  const [speed, setSpeed] = useState(700);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [review, setReview] = useState<TrainingResult | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const assets = session ? trainingAssets(session) : config.initialCapital;
  const returnPct = session ? (assets / session.config.initialCapital - 1) * 100 : 0;
  const candle = session ? currentTrainingCandle(session) : null;
  const estimate = useMemo(
    () => session ? estimateTrainingOrder(session, side, ratio) : null,
    [session, side, ratio],
  );
  const markers = useMemo<TradeMarker[]>(() => session?.trades.map((trade) => ({
    date: trade.date,
    side: trade.side,
    price: trade.price,
    shares: trade.shares,
    fee: trade.fee,
    profit: trade.profit,
  })) ?? [], [session?.trades]);
  const stats = useMemo(() => {
    const completed = history.filter((item) => item.roundTrips > 0);
    return {
      winRate: completed.length ? completed.filter((item) => item.returnPct > 0).length / completed.length * 100 : null,
      average: history.length ? history.reduce((sum, item) => sum + item.returnPct, 0) / history.length : null,
      best: history.length ? Math.max(...history.map((item) => item.returnPct)) : null,
    };
  }, [history]);

  const begin = useCallback(async () => {
    if (config.initialCapital < 10_000 || config.initialCapital > 100_000_000) {
      setError("起始资金需在 1 万至 1 亿元之间");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    setAutoPlay(false);
    setReview(null);
    saveConfig(config);
    try {
      const responses = await Promise.allSettled([
        tauri.getWatchlist(),
        tauri.marketRankings("gainers", 30),
        tauri.marketRankings("losers", 30),
        tauri.marketRankings("amount", 30),
      ]);
      const pool = new Map<string, { code: string; name: string }>();
      for (const response of responses) {
        if (response.status !== "fulfilled") continue;
        for (const item of response.value) if (item.code) pool.set(item.code, { code: item.code, name: item.name });
      }
      const candidates = [...pool.values()].sort(() => Math.random() - 0.5);
      if (!candidates.length) throw new Error("股票池为空，请先在行情看板添加自选股");
      let lastError = "";
      for (const candidate of candidates.slice(0, 8)) {
        try {
          const candles = await tauri.stockKline(candidate.code, config.period, 500);
          const next = createTrainingSession(candidate.code, candidate.name, candles, config);
          setSession(next);
          setSide("buy");
          setRatio(0.25);
          setShowHistory(false);
          setLoading(false);
          return;
        } catch (reason) {
          lastError = String(reason);
        }
      }
      throw new Error(lastError || "暂时没有足够的历史行情，请稍后重试");
    } catch (reason) {
      setError(`开局失败：${String(reason).replace(/^Error:\s*/, "")}`);
    } finally {
      setLoading(false);
    }
  }, [config, saveConfig]);

  const finish = useCallback(() => {
    if (!session || session.finishedAt) return;
    setAutoPlay(false);
    const result = summarizeTraining(session);
    setSession({ ...session, finishedAt: result.finishedAt });
    setReview(result);
    saveHistory([result, ...history.filter((item) => item.id !== result.id)].slice(0, 50));
  }, [session, history, saveHistory]);

  const next = useCallback(() => {
    if (!session || session.finishedAt) return;
    if (session.cursor >= session.end) finish();
    else setSession(advanceTraining(session));
  }, [session, finish]);

  const execute = useCallback(() => {
    if (!session || session.finishedAt) return;
    const placed = placeTrainingOrder(session, side, ratio);
    if (placed.error) {
      setNotice(placed.error);
      return;
    }
    const trade = placed.session.trades[placed.session.trades.length - 1];
    setSession(placed.session);
    setNotice(`${side === "buy" ? "买入" : "卖出"} ${trade.shares.toLocaleString()} 股 · 成交价 ${fixed(trade.price)} · 费用 ${fixed(trade.fee)}`);
  }, [session, side, ratio]);

  useEffect(() => {
    if (!autoPlay || !session || session.finishedAt || review) return;
    const timer = window.setInterval(next, speed);
    return () => window.clearInterval(timer);
  }, [autoPlay, speed, session, next, review]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!session || session.finishedAt || review || loading) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true]")) return;
      if ((event.key === " " || event.key === "Enter") && target?.closest("button")) return;
      if (event.key === " " || event.key === "ArrowRight") { event.preventDefault(); next(); }
      else if (event.key.toLowerCase() === "b") setSide("buy");
      else if (event.key.toLowerCase() === "s") setSide("sell");
      else if (event.key === "Enter") { event.preventDefault(); execute(); }
      else if (event.key === "Escape") setAutoPlay(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, review, loading, next, execute]);

  const historyPanel = (
    <div className="border-t">
      <PlainButton className="flex w-full items-center justify-between px-4 py-3 text-left" onClick={() => setShowHistory(!showHistory)}>
        <span className="flex items-center gap-2 text-xs font-semibold"><History className="h-3.5 w-3.5" />训练成绩</span>
        <span className="text-[0.625rem] text-muted-foreground">{history.length} 局 <ChevronRight className={cn("inline h-3 w-3 transition-transform", showHistory && "rotate-90")} /></span>
      </PlainButton>
      {showHistory && (
        <div className="max-h-64 overflow-y-auto px-4 pb-4">
          <div className="mb-3 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-2.5 text-center">
            <Metric label="胜率" value={stats.winRate === null ? "--" : fixed(stats.winRate, 0) + "%"} />
            <Metric label="平均收益" value={stats.average === null ? "--" : signed(stats.average)} tone={stats.average === null ? undefined : colorOf(stats.average)} />
            <Metric label="最佳收益" value={stats.best === null ? "--" : signed(stats.best)} tone={stats.best === null ? undefined : colorOf(stats.best)} />
          </div>
          {history.length === 0 ? <p className="py-3 text-center text-[0.6875rem] text-muted-foreground">完成一局后，成绩会保存在本机</p> : (
            <div className="space-y-1.5">
              {history.slice(0, 10).map((item) => (
                <PlainButton key={item.id} className="w-full rounded-md border px-2.5 py-2 text-left hover:bg-accent" onClick={() => setReview(item)}>
                  <span className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate">{item.name}</span>
                    <b className="font-mono" style={{ color: colorOf(item.returnPct) }}>{signed(item.returnPct)}</b>
                  </span>
                  <span className="mt-1 flex justify-between text-[0.625rem] text-muted-foreground">
                    <span>{PERIOD_LABEL[item.period]} · {item.bars} 根 · {item.tradeCount} 笔</span>
                    <span>{new Date(item.finishedAt).toLocaleDateString("zh-CN")}</span>
                  </span>
                </PlainButton>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b bg-card/40 px-4">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><BarChart3 className="h-3.5 w-3.5" /></span>
          <span className="text-sm font-semibold">知行合一 · 交易训练</span>
        </div>
        <span className="hidden items-center gap-1 text-[0.625rem] text-muted-foreground xl:flex"><EyeOff className="h-3 w-3" />名称隐藏 · 未来行情不可见</span>
        <div className="ml-auto flex items-center gap-2">
          {session && <span className="rounded-full border px-2 py-0.5 text-[0.625rem] text-muted-foreground">{PERIOD_LABEL[session.config.period]} · {session.config.difficulty === "expert" ? "纯 K 线" : "指标辅助"}</span>}
          <Button size="sm" variant={session ? "outline" : "default"} onClick={() => session ? finish() : void begin()} disabled={loading}>
            {loading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : session ? <Trophy className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {loading ? "正在随机开局" : session ? "结束并结算" : "随机开局"}
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col">
          {session && candle ? (
            <>
              <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2">
                <div>
                  <div className="font-mono text-xs font-semibold">{candle.date}</div>
                  <div className="text-[0.5625rem] text-muted-foreground">未知股票 · {session.code.replace(/^(sh|sz|bj).*/, "A 股")}</div>
                </div>
                <Metric label="开盘" value={fixed(candle.open)} />
                <Metric label="最高" value={fixed(candle.high)} tone={colorOf(candle.changePct)} />
                <Metric label="最低" value={fixed(candle.low)} tone={colorOf(candle.changePct)} />
                <Metric label="收盘" value={fixed(candle.close)} tone={colorOf(candle.changePct)} />
                <Metric label="涨跌幅" value={signed(candle.changePct)} tone={colorOf(candle.changePct)} />
                <Metric label="成交量" value={volumeText(candle.volume)} />
                <div className="ml-auto flex items-center gap-1">
                  {(["macd", "kdj", "rsi"] as SubIndicator[]).map((value) => (
                    <Button key={value} size="sm" variant={sub === value ? "secondary" : "ghost"} className="h-6 px-2 text-[0.625rem]" onClick={() => setSub(value)}>{value.toUpperCase()}</Button>
                  ))}
                  {session.config.difficulty === "standard" && <>
                    <Button size="sm" variant={showBoll ? "secondary" : "ghost"} className="h-6 px-2 text-[0.625rem]" onClick={() => setShowBoll(!showBoll)}>BOLL</Button>
                    <Button size="sm" variant={showBbi ? "secondary" : "ghost"} className="h-6 px-2 text-[0.625rem]" onClick={() => setShowBbi(!showBbi)} title="BBI 多空指数：(MA3 + MA6 + MA12 + MA24) / 4">BBI</Button>
                  </>}
                  <Button size="sm" variant={showTrades ? "secondary" : "ghost"} className="h-6 px-2 text-[0.625rem]" onClick={() => setShowTrades(!showTrades)} aria-pressed={showTrades} title="显示或隐藏买卖点与持仓成本线">交易</Button>
                </div>
              </div>
              <div className="relative min-h-0 flex-1">
                <KlineChart candles={visibleTrainingCandles(session)} sub={sub} showBoll={showBoll && session.config.difficulty === "standard"} showBbi={showBbi && session.config.difficulty === "standard"} showMa={session.config.difficulty === "standard"} tradeMarkers={showTrades ? markers : []} costPrice={showTrades && session.shares > 0 ? session.cost / session.shares : undefined} />
                {session.finishedAt && (
                  <PlainButton onClick={() => setReview(summarizeTraining(session, session.finishedAt))} className="absolute inset-0 flex items-center justify-center bg-background/55 backdrop-blur-[1px]">
                    <span className="flex items-center gap-2 rounded-xl border bg-card px-5 py-3 text-sm font-semibold shadow-xl"><Trophy className="h-4 w-4 text-amber-500" />本局已结束 · 查看复盘</span>
                  </PlainButton>
                )}
              </div>
              <div className="shrink-0 border-t bg-card/50 px-4 py-3">
                <div className="mb-2 h-1 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${(session.cursor - session.start + 1) / (session.end - session.start + 1) * 100}%` }} />
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span className="mr-2 font-mono text-[0.6875rem] text-muted-foreground">{session.cursor - session.start + 1} / {session.end - session.start + 1}</span>
                  <Button size="sm" variant="outline" onClick={next} disabled={!!session.finishedAt}><SkipForward className="h-3.5 w-3.5" />下一根</Button>
                  <Button size="sm" variant={autoPlay ? "secondary" : "default"} onClick={() => session.cursor >= session.end ? finish() : setAutoPlay(!autoPlay)} disabled={!!session.finishedAt}>
                    {autoPlay ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{autoPlay ? "暂停" : "连续播放"}
                  </Button>
                  <FieldSelect aria-label="播放速度" value={speed} onChange={(event) => setSpeed(Number(event.target.value))} className="h-8 rounded-md border bg-background px-2 text-xs">
                    <option value={1200}>0.5×</option><option value={700}>1×</option><option value={300}>2×</option>
                  </FieldSelect>
                  <span className="ml-2 hidden text-[0.625rem] text-muted-foreground 2xl:inline">空格 下一根 · B 买入 · S 卖出 · Enter 下单</span>
                </div>
              </div>
            </>
          ) : (
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-8">
              <div className="pointer-events-none absolute inset-0 opacity-40 [background-image:linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] [background-size:48px_48px] [mask-image:radial-gradient(circle_at_center,black,transparent_75%)]" />
              <div className="relative max-w-lg text-center">
                <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary"><BarChart3 className="h-7 w-7" /></div>
                <h2 className="text-xl font-semibold tracking-tight">看懂，更要做到</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">从真实历史行情随机抽取一段，隐去股票名称和未来走势。逐根决策、模拟交易，用结果检验自己的交易体系。</p>
                <div className="mt-7 grid grid-cols-3 gap-3 text-left">
                  {[["01", "观察", "只依据已出现的 K 线"], ["02", "决策", "选择仓位，逐根推进"], ["03", "复盘", "对比收益与持有基准"]].map(([number, title, text]) => (
                    <div key={number} className="rounded-xl border bg-card/80 p-3">
                      <span className="font-mono text-[0.625rem] text-primary">{number}</span>
                      <div className="mt-1 text-xs font-semibold">{title}</div>
                      <p className="mt-1 text-[0.625rem] leading-4 text-muted-foreground">{text}</p>
                    </div>
                  ))}
                </div>
                {error && <p className="mt-5 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</p>}
              </div>
            </div>
          )}
        </section>

        <aside className="flex w-[clamp(16rem,25vw,20rem)] shrink-0 flex-col overflow-y-auto border-l bg-card/30">
          {!session ? (
            <div className="p-4">
              <div className="mb-4">
                <h3 className="text-sm font-semibold">开局设置</h3>
                <p className="mt-1 text-[0.625rem] text-muted-foreground">股票从自选股与行情榜单中随机抽取</p>
              </div>
              <label className="mb-3 block text-xs">
                <span className="mb-1.5 block text-muted-foreground">起始资金</span>
                <div className="relative"><Input type="number" min={10000} max={100000000} step={10000} value={config.initialCapital} onChange={(event) => setConfig({ ...config, initialCapital: Number(event.target.value) })} className="pr-10 font-mono" /><span className="absolute right-3 top-2.5 text-xs text-muted-foreground">元</span></div>
              </label>
              <label className="mb-3 block text-xs">
                <span className="mb-1.5 block text-muted-foreground">K 线周期</span>
                <FieldSelect value={config.period} onChange={(event) => setConfig({ ...config, period: event.target.value as TrainingConfig["period"] })} className="h-9 w-full rounded-md border bg-background px-3 text-xs">
                  <option value="day">日 K · 适合波段训练</option><option value="week">周 K · 适合中期训练</option><option value="month">月 K · 适合长期训练</option>
                </FieldSelect>
              </label>
              <label className="mb-3 block text-xs">
                <span className="mb-1.5 block text-muted-foreground">训练时长</span>
                <FieldSelect value={config.duration} onChange={(event) => setConfig({ ...config, duration: Number(event.target.value) as TrainingConfig["duration"] })} className="h-9 w-full rounded-md border bg-background px-3 text-xs">
                  <option value={20}>20 根 · 快速练习</option><option value={60}>60 根 · 标准一局</option><option value={120}>120 根 · 完整波段</option><option value={240}>240 根 · 长期考验</option>
                </FieldSelect>
              </label>
              <div className="mb-4 text-xs">
                <span className="mb-1.5 block text-muted-foreground">训练难度</span>
                <div className="grid grid-cols-2 gap-2">
                  {([{ value: "standard", label: "指标辅助" }, { value: "expert", label: "纯 K 线" }] as const).map((item) => (
                    <PlainButton key={item.value} onClick={() => setConfig({ ...config, difficulty: item.value })} className={cn("rounded-lg border px-2 py-2.5 text-xs transition-colors", config.difficulty === item.value ? "border-primary bg-primary/10 font-semibold" : "hover:bg-accent")}>{item.label}</PlainButton>
                  ))}
                </div>
              </div>
              <Button className="w-full" onClick={() => void begin()} disabled={loading}>{loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}{loading ? "正在准备行情" : "开始训练"}<ArrowRight className="h-4 w-4" /></Button>
              <div className="mt-4 rounded-lg bg-muted/50 p-3 text-[0.625rem] leading-5 text-muted-foreground">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-foreground"><CircleHelp className="h-3 w-3" />模拟规则</div>
                按当前 K 线收盘价成交；100 股整手买入，当日买入次日可卖。佣金万 3、最低 5 元，卖出印花税万 5。
              </div>
            </div>
          ) : (
            <>
              <div className="border-b p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-semibold"><Wallet className="h-3.5 w-3.5" />模拟账户</span>
                  <span className="font-mono text-sm font-semibold" style={{ color: colorOf(returnPct) }}>{signed(returnPct)}</span>
                </div>
                <div className="rounded-xl border bg-background p-3">
                  <div className="text-[0.625rem] text-muted-foreground">总资产</div>
                  <div className="mt-1 font-mono text-xl font-semibold tracking-tight">{money(assets)}</div>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Metric label="可用资金" value={money(session.cash)} />
                    <Metric label="持仓市值" value={money(session.shares * candle!.close)} />
                    <Metric label="持仓数量" value={`${session.shares.toLocaleString()} 股`} />
                    <Metric label="持仓成本" value={session.shares ? money(session.cost / session.shares) : "--"} />
                  </div>
                </div>
              </div>
              <div className="border-b p-4">
                <div className="mb-3 grid grid-cols-2 rounded-lg bg-muted p-1">
                  <PlainButton disabled={!!session.finishedAt} onClick={() => { setSide("buy"); setNotice(""); }} className={cn("rounded-md py-1.5 text-xs font-semibold transition-all", side === "buy" ? "bg-background text-red-500 shadow-sm" : "text-muted-foreground")}>买入 <span className="font-mono text-[0.5625rem]">B</span></PlainButton>
                  <PlainButton disabled={!!session.finishedAt} onClick={() => { setSide("sell"); setNotice(""); }} className={cn("rounded-md py-1.5 text-xs font-semibold transition-all", side === "sell" ? "bg-background text-emerald-600 shadow-sm" : "text-muted-foreground")}>卖出 <span className="font-mono text-[0.5625rem]">S</span></PlainButton>
                </div>
                <div className="mb-2 flex items-center justify-between text-[0.625rem] text-muted-foreground"><span>{side === "buy" ? "资金使用比例" : "持仓卖出比例"}</span><span>市价 · {fixed(candle!.close)}</span></div>
                <div className="grid grid-cols-4 gap-1.5">
                  {RATIOS.map((item) => <PlainButton disabled={!!session.finishedAt} key={item.value} onClick={() => setRatio(item.value)} className={cn("rounded-md border py-1.5 text-[0.6875rem]", ratio === item.value ? "border-primary bg-primary/10 font-semibold" : "hover:bg-accent")}>{item.label}</PlainButton>)}
                </div>
                <div className="my-3 rounded-lg bg-muted/50 px-3 py-2.5 text-[0.625rem] leading-5 text-muted-foreground">
                  <div className="flex justify-between"><span>预计数量</span><span className="font-mono text-foreground">{estimate?.shares.toLocaleString() ?? 0} 股</span></div>
                  <div className="flex justify-between"><span>预计费用</span><span className="font-mono text-foreground">{money(estimate?.fee ?? 0)} 元</span></div>
                  <div className="flex justify-between"><span>{side === "buy" ? "预计支出" : "预计到账"}</span><span className="font-mono text-foreground">{money(estimate?.total ?? 0)} 元</span></div>
                </div>
                <Button className={cn("w-full", side === "buy" ? "bg-red-600 text-white hover:bg-red-600/90" : "bg-emerald-600 text-white hover:bg-emerald-600/90")} onClick={execute} disabled={!!estimate?.error || !!session.finishedAt}>
                  <ShoppingCart className="h-3.5 w-3.5" />确认{side === "buy" ? "买入" : "卖出"}
                </Button>
                {notice && <div className={cn("mt-2 flex items-start gap-1.5 text-[0.625rem] leading-4", notice.includes("成交价") ? "text-muted-foreground" : "text-amber-600")}><Check className="mt-0.5 h-3 w-3 shrink-0" />{notice}</div>}
                {estimate?.error && !notice && <p className="mt-2 text-center text-[0.625rem] text-muted-foreground">{estimate.error}</p>}
              </div>
              <div className="min-h-28 flex-1 p-4">
                <div className="mb-2 flex items-center justify-between text-xs"><span className="font-semibold">交易流水</span><span className="text-[0.625rem] text-muted-foreground">{session.trades.length} 笔</span></div>
                {session.trades.length === 0 ? <p className="py-5 text-center text-[0.625rem] text-muted-foreground">尚未交易，可先观察再决策</p> : (
                  <div className="space-y-1.5">{[...session.trades].reverse().slice(0, 5).map((trade) => (
                    <div key={trade.id} className="flex items-center justify-between rounded-md border px-2.5 py-2 text-[0.625rem]">
                      <div><b className={trade.side === "buy" ? "text-red-500" : "text-emerald-600"}>{trade.side === "buy" ? "买入" : "卖出"}</b><span className="ml-2 font-mono">{trade.shares.toLocaleString()} 股</span><div className="mt-0.5 font-mono text-muted-foreground">{trade.date}</div></div>
                      <div className="text-right font-mono"><div>{fixed(trade.price)}</div>{trade.profit !== null && <div style={{ color: colorOf(trade.profit) }}>{trade.profit >= 0 ? "+" : ""}{money(trade.profit)}</div>}</div>
                    </div>
                  ))}</div>
                )}
              </div>
            </>
          )}
          {historyPanel}
          {historyError && <p className="p-3 text-[0.625rem] text-destructive">{historyError}</p>}
        </aside>
      </div>

      <Dialog open={!!review} onOpenChange={(open) => { if (!open) setReview(null); }}>
        <DialogContent className="max-w-md">
          {review && <>
            <DialogHeader>
              <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-full bg-amber-500/10"><Trophy className="h-5 w-5 text-amber-500" /></div>
              <DialogTitle className="text-center">训练复盘</DialogTitle>
              <DialogDescription className="text-center">{review.name} · {review.code} · {PERIOD_LABEL[review.period]}</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl border bg-muted/30 p-4 text-center">
              <div className="text-xs text-muted-foreground">本局收益率</div>
              <div className="mt-1 font-mono text-3xl font-bold" style={{ color: colorOf(review.returnPct) }}>{signed(review.returnPct)}</div>
              <div className="mt-1 font-mono text-xs text-muted-foreground">期末资产 {money(review.finalAssets)} 元</div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border p-3"><Metric label="同期持有不动" value={signed(review.buyHoldPct)} tone={colorOf(review.buyHoldPct)} /><div className="mt-1 text-[0.625rem] text-muted-foreground">{review.returnPct >= review.buyHoldPct ? "操作跑赢了持有基准" : "操作未跑赢持有基准"}</div></div>
              <div className="rounded-lg border p-3"><Metric label="最大回撤" value={fixed(review.maxDrawdownPct) + "%"} tone={colorOf(review.maxDrawdownPct)} /></div>
              <div className="rounded-lg border p-3"><Metric label="交易 / 卖出次数" value={`${review.tradeCount} / ${review.roundTrips} 笔`} /></div>
              <div className="rounded-lg border p-3"><Metric label="卖出胜率" value={review.winRate === null ? "--" : fixed(review.winRate, 0) + "%"} /></div>
            </div>
            <p className="text-center text-[0.625rem] leading-4 text-muted-foreground">模拟结果未计入滑点与分红，仅用于交易训练，不构成投资建议。</p>
            <DialogFooter className="gap-2 sm:justify-center">
              <Button variant="outline" onClick={() => setReview(null)}>返回图表</Button>
              <Button onClick={() => { setSession(null); setReview(null); }}><RotateCcw className="h-4 w-4" />再来一局</Button>
            </DialogFooter>
          </>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
