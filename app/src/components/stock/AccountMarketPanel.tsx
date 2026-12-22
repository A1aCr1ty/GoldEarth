import { DataTable } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Bot, Loader2, RefreshCw, Square, TrendingDown, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MarkdownView } from "@/components/markdown/MarkdownView";
import { useAgents } from "@/store/agents";
import { tauri } from "@/lib/tauri";
import { accountQuoteCode } from "@/lib/stockAccountMarket";
import { buildMarketOpportunityContext, MARKET_ANALYSIS_PROMPT, marketAnalysisScope, summarizePositionSectors } from "@/lib/stockAccountOpportunities";
import type { StockAccount } from "@/lib/stockAccountImport";
import type { AgentRun, MarketOverview, Quote, SectorQuote } from "@/types";

const percent = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
const money = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : `¥${value.toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`;
const weight = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : `${value.toFixed(2)}%`;
const flow = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : `${value > 0 ? "+" : ""}${(value / 100_000_000).toFixed(2)} 亿`;
const changeClass = (value: number | null | undefined) => value == null || value === 0 ? "text-muted-foreground" : value > 0 ? "text-red-500" : "text-emerald-600";
const AGENT_KEY = "goldearth.marketAgentId";

export function AccountMarketPanel({ account, quotes, quoteError }: { account: StockAccount; quotes: Record<string, Quote>; quoteError: string }) {
  const codes = useMemo(() => [...new Set(account.positions.map((position) => accountQuoteCode(position.code)).filter((code): code is string => !!code))].sort(), [account.positions]);
  const [overview, setOverview] = useState<MarketOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [marketError, setMarketError] = useState("");
  const [agentError, setAgentError] = useState("");
  const [agentId, setAgentId] = useState(() => localStorage.getItem(AGENT_KEY) ?? "");
  const [history, setHistory] = useState<AgentRun[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const requestRef = useRef<Promise<MarketOverview | null> | null>(null);
  const sendLock = useRef(false);
  const aliveRef = useRef(true);
  const agents = useAgents((state) => state.agents);
  const runs = useAgents((state) => state.runs);
  const stream = useAgents((state) => state.stream);
  const refreshAgents = useAgents((state) => state.refresh);
  const initStream = useAgents((state) => state.initStream);
  const runAgent = useAgents((state) => state.run);
  const cancel = useAgents((state) => state.cancel);
  const enabledAgents = useMemo(() => agents.filter((agent) => agent.enabled), [agents]);
  const scope = marketAnalysisScope(account.id);
  const busy = preparing || activeId !== null;

  const refresh = useCallback(() => {
    if (requestRef.current) return requestRef.current;
    setLoading(true);
    const request = tauri.marketOverview(codes).then((result) => {
      if (!aliveRef.current) return result;
      if (!result.sectors.length) {
        setMarketError(result.warnings.join("；") || "行业板块暂无数据，请稍后重试");
        return null;
      }
      setOverview(result);
      setMarketError("");
      return result;
    }).catch((reason) => {
      if (aliveRef.current) setMarketError(`市场刷新失败，保留上次快照：${String(reason)}`);
      return null;
    }).finally(() => {
      if (aliveRef.current) setLoading(false);
    });
    requestRef.current = request;
    void request.finally(() => { if (requestRef.current === request) requestRef.current = null; });
    return request;
  }, [codes]);

  useEffect(() => {
    aliveRef.current = true;
    void refreshAgents();
    void initStream().catch((reason) => aliveRef.current && setAgentError(String(reason)));
    return () => { aliveRef.current = false; };
  }, [refreshAgents, initStream]);

  useEffect(() => {
    void refresh();
    const visibleRefresh = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(visibleRefresh, 30_000);
    document.addEventListener("visibilitychange", visibleRefresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibleRefresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (!enabledAgents.some((agent) => agent.id === agentId)) setAgentId(enabledAgents[0]?.id ?? "");
  }, [enabledAgents, agentId]);

  useEffect(() => {
    let alive = true;
    setHistory([]);
    setActiveId(null);
    if (!agentId) return;
    setLoadingHistory(true);
    tauri.listStockPlanRuns(scope, agentId).then((records) => {
      if (!alive) return;
      setHistory(records);
      setActiveId(records.find((run) => run.status === "running" || run.status === "pending")?.id ?? null);
    }).catch((reason) => alive && setAgentError(`读取市场分析记录失败：${String(reason)}`))
      .finally(() => alive && setLoadingHistory(false));
    return () => { alive = false; };
  }, [scope, agentId]);

  const finished = activeId ? runs.find((run) => run.id === activeId) : undefined;
  useEffect(() => {
    if (!finished || finished.status === "running" || finished.status === "pending") return;
    setHistory((previous) => [finished, ...previous.filter((run) => run.id !== finished.id)]);
    setActiveId(null);
  }, [finished]);

  async function analyze() {
    if (!agentId || busy || loadingHistory || sendLock.current) return;
    sendLock.current = true;
    setPreparing(true);
    setAgentError("");
    try {
      const snapshot = await refresh();
      if (!snapshot) throw new Error("未取得最新行业板块，本轮未启动 Agent");
      let latestQuotes = { ...quotes };
      let latestQuoteError = quoteError;
      if (codes.length) {
        try {
          const fresh = await tauri.stockQuotes(codes);
          for (const code of codes) delete latestQuotes[code];
          for (const quote of fresh) {
            const code = accountQuoteCode(quote.code);
            if (code && codes.includes(code) && Number.isFinite(quote.price) && quote.price > 0) latestQuotes[code] = quote;
          }
          const missing = codes.filter((code) => !latestQuotes[code]);
          latestQuoteError = missing.length ? `部分持仓缺少本轮报价，估值可能沿用导入价：${missing.join("、")}` : "";
        } catch (reason) {
          latestQuoteError = `本轮持仓报价刷新失败，使用页面上带报价时间的最近数据：${String(reason)}`;
        }
      }
      const context = buildMarketOpportunityContext(account, snapshot, latestQuotes, latestQuoteError);
      const run = await runAgent(agentId, MARKET_ANALYSIS_PROMPT, undefined, undefined, context, undefined, undefined, account.id, scope);
      if (!aliveRef.current) return;
      setHistory((previous) => [run, ...previous.filter((item) => item.id !== run.id)]);
      setActiveId(run.id);
    } catch (reason) {
      if (aliveRef.current) setAgentError(`市场分析启动失败：${String(reason)}`);
    } finally {
      sendLock.current = false;
      if (aliveRef.current) setPreparing(false);
    }
  }

  const summary = useMemo(() => overview ? summarizePositionSectors(account.positions, overview, quotes) : null, [account.positions, overview, quotes]);
  const ranked = useMemo(() => [...(overview?.sectors ?? [])].sort((a, b) => b.changePct - a.changePct), [overview]);
  const advancing = ranked.filter((sector) => sector.changePct > 0).length;
  const declining = ranked.filter((sector) => sector.changePct < 0).length;

  return <div className="space-y-4">
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div><CardTitle className="flex items-center gap-2"><Activity className="h-4 w-4" />A 股市场实时情况</CardTitle><CardDescription className="mt-1.5">主要指数、全部行业板块涨跌与资金流；页面可见时每 30 秒更新，闭市时保留最近交易时段数据。</CardDescription></div>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void refresh()}><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />刷新市场</Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {marketError && <p role="alert" className="text-sm text-destructive">{marketError}</p>}
        {!!overview?.warnings.length && <p role="status" className="text-xs leading-5 text-amber-600">{overview.warnings.join("；")}</p>}
        {overview ? <>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {overview.indices.map((index) => <div key={index.code} className="rounded-md border bg-muted/20 p-3"><div className="text-xs text-muted-foreground">{index.name}</div><div className="mt-1.5 font-semibold tabular-nums">{index.price.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div><div className={`mt-0.5 text-xs tabular-nums ${changeClass(index.changePct)}`}>{percent(index.changePct)}</div></div>)}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"><span>行业板块 {ranked.length} 个</span><span className="text-red-500">上涨 {advancing}</span><span className="text-emerald-600">下跌 {declining}</span><span>快照 {new Date(overview.fetchedAt).toLocaleString("zh-CN", { hour12: false })}</span></div>
          <div className="grid gap-4 xl:grid-cols-2">
            <SectorTable title="领涨行业" icon="up" sectors={ranked.slice(0, 8)} />
            <SectorTable title="领跌行业" icon="down" sectors={[...ranked].reverse().slice(0, 8)} />
          </div>
          <p className="text-xs leading-5 text-muted-foreground">行业包含不同层级，同一股票可能同时属于多个行业板块，因此板块数量与家数不能相加理解为全市场股票宽度。主力净流入是行情供应商按成交单划分的统计口径。</p>
        </> : <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />}{loading ? "正在获取全量行业板块…" : "暂无市场快照"}</div>}
      </CardContent>
    </Card>

    <Card>
      <CardHeader><CardTitle>我的持仓板块暴露</CardTitle><CardDescription>按行情接口返回的行业分类聚合。占比只针对已导入持仓市值，不包含现金，不代表账户总仓位。</CardDescription></CardHeader>
      <CardContent>
        {summary?.exposures.length ? <div className="overflow-x-auto rounded-md border"><DataTable className="w-full min-w-[820px] text-sm"><thead className="bg-muted/40 text-xs text-muted-foreground"><tr>{["行业板块", "相关持仓", "持仓市值 / 内部占比", "板块涨跌", "主力净流入", "当日估算贡献"].map((label) => <th key={label} className="px-3 py-2.5 text-left font-medium">{label}</th>)}</tr></thead><tbody>{summary.exposures.map((exposure) => <tr key={exposure.industry} className="border-t"><td className="px-3 py-3"><div className="font-medium">{exposure.industry}</div>{exposure.sector && <div className="mt-1 text-xs text-muted-foreground">上涨 {exposure.sector.upCount} / 下跌 {exposure.sector.downCount} / 平盘 {exposure.sector.flatCount}</div>}</td><td className="max-w-56 px-3 py-3 text-xs leading-5">{exposure.positions.map((position) => position.name).join("、")}</td><td className="px-3 py-3 tabular-nums"><div>{money(exposure.marketValue)}</div><div className="mt-1 text-xs text-muted-foreground">{weight(exposure.weightPct)}</div></td><td className={`px-3 py-3 tabular-nums ${changeClass(exposure.sector?.changePct)}`}>{percent(exposure.sector?.changePct)}</td><td className={`px-3 py-3 tabular-nums ${changeClass(exposure.sector?.mainNet)}`}>{flow(exposure.sector?.mainNet)}</td><td className={`px-3 py-3 tabular-nums ${changeClass(exposure.estimatedDayProfit)}`}>{money(exposure.estimatedDayProfit)}</td></tr>)}</tbody></DataTable></div> : <p className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{account.positions.length ? "持仓行业尚未匹配成功，可刷新市场重试。" : "当前账户无持仓，仍可查看市场与板块机会。"}</p>}
        {summary && <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"><span>持仓市值 {money(summary.totalMarketValue)}</span><span>已匹配板块市值 {money(summary.matchedMarketValue)}</span>{summary.unmatchedPositions.length > 0 && <span>未匹配：{summary.unmatchedPositions.map((position) => position.name).join("、")}</span>}</div>}
        <p className="mt-3 text-xs leading-5 text-muted-foreground">当日估算贡献 = 个股最新价相对昨收的涨跌额 × 导入持仓数量，不含费用、分红和导入后的新成交；成分报价不完整时显示“—”。</p>
      </CardContent>
    </Card>

    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><Bot className="h-4 w-4" />Agent 板块机会分析</CardTitle><CardDescription>每次点击都重新获取市场与持仓报价，结合本轮行业暴露独立分析，不沿用旧会话中的价格和结论。</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {agentError && <p role="alert" className="text-sm text-destructive">{agentError}</p>}
        {enabledAgents.length ? <>
          <div className="flex flex-wrap items-center gap-2"><FieldSelect aria-label="市场分析 Agent" className="h-8 rounded-md border bg-background px-2 text-xs" value={agentId} disabled={busy} onChange={(event) => { setAgentId(event.target.value); localStorage.setItem(AGENT_KEY, event.target.value); }}>{enabledAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</FieldSelect><Button size="sm" disabled={busy || loadingHistory} onClick={() => void analyze()}>{preparing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bot className="h-3.5 w-3.5" />}{preparing ? "正在更新快照…" : activeId ? "Agent 正在分析…" : "分析最新市场与我的持仓"}</Button>{activeId && <Button size="sm" variant="outline" onClick={() => void cancel(activeId).catch((reason) => setAgentError(String(reason)))}><Square className="h-3.5 w-3.5" />停止</Button>}</div>
          <div className="max-h-[520px] space-y-4 overflow-y-auto rounded-md border p-4">
            {activeId && <div className="border-b pb-4">{stream[activeId] ? <MarkdownView source={stream[activeId]} /> : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Agent 正在分析最新市场与持仓…</p>}</div>}
            {loadingHistory ? <p className="text-sm text-muted-foreground">正在读取分析记录…</p> : !history.length && !activeId && <p className="text-sm text-muted-foreground">还没有市场分析。点击上方按钮生成本轮板块强弱、持仓影响与机会情景。</p>}
            {history.filter((run) => run.id !== activeId).map((run) => <div key={run.id} className="border-b pb-4 last:border-0 last:pb-0"><div className="mb-2 text-xs text-muted-foreground">{new Date(run.startedAt).toLocaleString("zh-CN", { hour12: false })}</div>{run.output && run.status !== "running" && run.status !== "pending" ? <MarkdownView source={run.output} /> : run.status === "running" || run.status === "pending" ? <p className="text-sm text-muted-foreground">分析仍在运行…</p> : null}{run.error && <p className="text-sm text-destructive">{run.error}</p>}{run.status === "cancelled" && <p className="text-xs text-muted-foreground">已停止</p>}</div>)}
          </div>
        </> : <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-4 text-sm text-muted-foreground"><span>先在 Agent 页面配置并启用分析助手，再生成市场机会分析。</span><Button size="sm" variant="outline" onClick={() => { window.location.hash = "#/agents"; }}>配置 Agent</Button></div>}
        <div className="flex flex-col gap-1 text-xs leading-5 text-muted-foreground"><span>发送内容包括持仓代码、名称、数量、成本、估值和本轮市场行情；不发送账户名称、券商与账号。历史结果按账户和 Agent 独立保存。</span><span>分析只描述当前数据与观察情景，可能出错，不构成投资建议，不执行交易；请自主核验并决策。</span></div>
      </CardContent>
    </Card>
  </div>;
}

function SectorTable({ title, icon, sectors }: { title: string; icon: "up" | "down"; sectors: SectorQuote[] }) {
  return <div className="overflow-hidden rounded-md border"><div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2.5 text-sm font-medium">{icon === "up" ? <TrendingUp className="h-4 w-4 text-red-500" /> : <TrendingDown className="h-4 w-4 text-emerald-600" />}{title}</div><div className="overflow-x-auto"><DataTable className="w-full min-w-[440px] text-xs"><thead className="text-muted-foreground"><tr>{["板块 / 领涨股", "涨跌幅", "主力净流入", "涨 / 跌家数"].map((label) => <th key={label} className="px-3 py-2 text-left font-medium">{label}</th>)}</tr></thead><tbody>{sectors.map((sector) => <tr key={sector.code} className="border-t"><td className="px-3 py-2.5"><div className="font-medium">{sector.name}</div><div className="mt-0.5 text-[10px] text-muted-foreground">{sector.leaderName || "—"} {sector.leaderName ? percent(sector.leaderChangePct) : ""}</div></td><td className={`px-3 py-2.5 font-medium tabular-nums ${changeClass(sector.changePct)}`}>{percent(sector.changePct)}</td><td className={`px-3 py-2.5 tabular-nums ${changeClass(sector.mainNet)}`}>{flow(sector.mainNet)}</td><td className="px-3 py-2.5 tabular-nums"><span className="text-red-500">{sector.upCount}</span><span className="text-muted-foreground"> / </span><span className="text-emerald-600">{sector.downCount}</span></td></tr>)}</tbody></DataTable></div></div>;
}
