import { DataTable } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Check, FileDown, Loader2, Plus, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MarkdownView } from "@/components/markdown/MarkdownView";
import { useAgents } from "@/store/agents";
import { tauri } from "@/lib/tauri";
import { buildSectorSelectionContext, buildSectorSelectionDocument, SECTOR_SELECTION_PROMPT, SECTOR_STRATEGIES, sectorSelectionDocumentTitle, sectorSelectionScope, stockCodeFromTs, type SectorDeepResult, type SectorStrategy } from "@/lib/sectorStockSelection";
import type { StockAccount } from "@/lib/stockAccountImport";
import type { AgentRun, Candle, SectorStockPool, ZettarancScreenResult } from "@/types";

const AGENT_KEY = "goldearth.sectorSelectionAgentId";
const selectClass = "h-9 rounded-md border bg-background px-2 text-xs";

function displayDate(value: string) {
  return /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value || "未知";
}

interface SelectionSnapshot {
  pool: SectorStockPool;
  screen: ZettarancScreenResult;
  strategy: SectorStrategy;
}

export function SectorStockPicker({ account }: { account: StockAccount }) {
  const agents = useAgents((state) => state.agents);
  const runs = useAgents((state) => state.runs);
  const stream = useAgents((state) => state.stream);
  const refreshAgents = useAgents((state) => state.refresh);
  const initStream = useAgents((state) => state.initStream);
  const runAgent = useAgents((state) => state.run);
  const cancel = useAgents((state) => state.cancel);
  const enabledAgents = useMemo(() => agents.filter((agent) => agent.enabled), [agents]);
  const [agentId, setAgentId] = useState(() => localStorage.getItem(AGENT_KEY) ?? "");
  const [sector, setSector] = useState("");
  const [strategy, setStrategy] = useState<SectorStrategy>("b1");
  const [limit, setLimit] = useState(30);
  const [horizon, setHorizon] = useState("波段（数周）");
  const [riskBudget, setRiskBudget] = useState("均衡，接受中等波动");
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [snapshot, setSnapshot] = useState<SelectionSnapshot | null>(null);
  const [history, setHistory] = useState<AgentRun[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [latestRunId, setLatestRunId] = useState<string | null>(null);
  const [watchAdded, setWatchAdded] = useState<Set<string>>(new Set());
  const [savedFile, setSavedFile] = useState("");
  const aliveRef = useRef(true);
  const sendLock = useRef(false);
  const scope = sectorSelectionScope(account.id);
  const busy = !!phase || activeId !== null;

  useEffect(() => {
    aliveRef.current = true;
    void refreshAgents();
    void initStream().catch((reason) => aliveRef.current && setError(String(reason)));
    return () => { aliveRef.current = false; };
  }, [refreshAgents, initStream]);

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
    }).catch((reason) => alive && setError(`读取板块选股记录失败：${String(reason)}`))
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
    const query = sector.trim();
    if (!query || !agentId || busy || loadingHistory || sendLock.current) return;
    sendLock.current = true;
    setError("");
    setNotice("");
    setSavedFile("");
    setSnapshot(null);
    setLatestRunId(null);
    try {
      await initStream();
      setPhase("正在匹配行业 / 概念板块并读取成分股…");
      const pool = await tauri.sectorStockCandidates(query, limit);
      if (!aliveRef.current) return;
      const charts: Record<string, Candle[]> = {};
      const klineFailures: { tsCode: string; name: string; error: string }[] = [];
      let cursor = 0;
      let completed = 0;
      const worker = async () => {
        while (cursor < pool.stocks.length) {
          const stock = pool.stocks[cursor++];
          try {
            const bars = await tauri.stockKline(stock.code, "day", 500);
            if (bars.length < 120) throw new Error(`有效日K不足 120 根（${bars.length}）`);
            charts[stock.code] = bars;
          } catch (reason) {
            klineFailures.push({ tsCode: `${stock.code.slice(2)}.${stock.code.slice(0, 2).toUpperCase()}`, name: stock.name, error: String(reason) });
          }
          completed += 1;
          if (aliveRef.current) setPhase(`正在读取日K并初筛：${completed} / ${pool.stocks.length}`);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, pool.stocks.length) }, worker));
      if (!aliveRef.current) return;
      const inputs = pool.stocks.filter((stock) => charts[stock.code]).map((stock) => ({ code: stock.code, name: stock.name, bars: charts[stock.code] }));
      if (!inputs.length) throw new Error(`本轮没有取得足够日K：${klineFailures.slice(0, 3).map((item) => `${item.name} ${item.error}`).join("；")}`);
      setPhase(`Zettaranc 正在按${SECTOR_STRATEGIES.find((item) => item.value === strategy)?.label}筛选 ${inputs.length} 只股票…`);
      const rawScreen = await tauri.zettarancScreen(inputs, strategy);
      const screen = { ...rawScreen, failures: [...klineFailures, ...rawScreen.failures] };
      const current = { pool, screen, strategy };
      if (!aliveRef.current) return;
      setSnapshot(current);
      const matches = screen.results.filter((item) => item.matched);
      if (!matches.length) {
        setNotice(`本轮 ${screen.scanned} 只有效成分股没有命中所选图形，未启动 Agent 复核。可更换图形或等待后续交易日重新筛选。`);
        return;
      }

      const deepCandidates = matches.slice(0, 5);
      const knowledgePromise = tauri.zettarancSelectionKnowledge().then((data) => ({ data }), (reason) => ({ error: String(reason) }));
      const deepResults: SectorDeepResult[] = [];
      for (let index = 0; index < deepCandidates.length; index += 1) {
        const candidate = deepCandidates[index];
        const code = stockCodeFromTs(candidate.tsCode);
        setPhase(`正在深度复核候选 ${index + 1} / ${deepCandidates.length}：${candidate.name}`);
        try {
          deepResults.push({ code, data: await tauri.zettarancAnalyze(code, charts[code] ?? []) });
        } catch (reason) {
          deepResults.push({ code, error: String(reason) });
        }
      }
      const knowledge = await knowledgePromise;
      if (!aliveRef.current) return;
      setPhase("正在整理候选证据并启动 Agent 制定后续计划…");
      const context = buildSectorSelectionContext({ account, pool, strategy, screen, charts, deepResults, knowledge, horizon, riskBudget, asOf: new Date().toISOString() });
      const strategyLabel = SECTOR_STRATEGIES.find((item) => item.value === strategy)?.label;
      const prompt = `本轮板块：${pool.sector.name}（${pool.sector.code}）；图形：${strategyLabel}。\n${SECTOR_SELECTION_PROMPT}`;
      const run = await runAgent(agentId, prompt, undefined, undefined, context, undefined, undefined, account.id, scope);
      if (!aliveRef.current) {
        await cancel(run.id);
        return;
      }
      setHistory((previous) => [run, ...previous.filter((item) => item.id !== run.id)]);
      setLatestRunId(run.id);
      setActiveId(run.id);
    } catch (reason) {
      if (aliveRef.current) setError(`板块选股失败：${String(reason)}`);
    } finally {
      sendLock.current = false;
      if (aliveRef.current) setPhase("");
    }
  }

  async function addWatch(tsCode: string, name: string) {
    setError("");
    try {
      const code = stockCodeFromTs(tsCode);
      const existing = await tauri.getWatchlist();
      if (!existing.some((item) => item.code === code)) {
        await tauri.saveWatchlist([...existing, { code, name, group: snapshot?.pool.sector.name ?? "板块选股" }]);
      }
      setWatchAdded((previous) => new Set(previous).add(tsCode));
    } catch (reason) {
      setError(`加入自选失败：${String(reason)}`);
    }
  }

  async function saveDocument(run: AgentRun) {
    if (!snapshot || !run.output) return;
    setError("");
    try {
      const agentName = agents.find((agent) => agent.id === run.agentId)?.name ?? "未记录";
      const note = await tauri.createNote({
        categoryId: null,
        title: sectorSelectionDocumentTitle(snapshot.pool.sector.name),
        format: "markdown",
        content: buildSectorSelectionDocument({ ...snapshot, output: run.output, agentName }),
        tags: ["股票账户", "板块选股", "操作方案"],
      });
      const path = await tauri.getNoteFilePath(note.id).catch(() => null);
      setSavedFile(path || "已保存到未分类笔记");
    } catch (reason) {
      setError(`保存板块选股方案失败：${String(reason)}`);
    }
  }

  const matches = snapshot?.screen.results.filter((item) => item.matched) ?? [];
  const latestRun = latestRunId ? history.find((run) => run.id === latestRunId) : null;

  return <Card>
    <CardHeader><CardTitle className="flex items-center gap-2"><Bot className="h-4 w-4" />Agent 板块选股与后续计划</CardTitle><CardDescription>输入行业或概念板块，先按成交额选取成分股并读取真实日K，使用 Zettaranc 原版选股器初筛，再由 Agent 结合本地深度分析与知识库复核，生成观察、触发、止损和复核计划。</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      {enabledAgents.length ? <>
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-6">
          <label className="space-y-1 text-xs text-muted-foreground xl:col-span-2"><span>行业 / 概念板块</span><Input aria-label="选股板块" placeholder="例如：半导体、白酒、人工智能" value={sector} disabled={busy} onChange={(event) => setSector(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void analyze(); }} /></label>
          <label className="space-y-1 text-xs text-muted-foreground"><span>目标图形</span><FieldSelect aria-label="选股图形" className={`${selectClass} w-full`} value={strategy} disabled={busy} onChange={(event) => setStrategy(event.target.value as SectorStrategy)}>{SECTOR_STRATEGIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</FieldSelect></label>
          <label className="space-y-1 text-xs text-muted-foreground"><span>扫描规模</span><FieldSelect aria-label="板块扫描规模" className={`${selectClass} w-full`} value={limit} disabled={busy} onChange={(event) => setLimit(Number(event.target.value))}>{[20, 30, 40, 60].map((value) => <option key={value} value={value}>成交额前 {value} 只</option>)}</FieldSelect></label>
          <label className="space-y-1 text-xs text-muted-foreground"><span>计划周期</span><FieldSelect aria-label="板块计划周期" className={`${selectClass} w-full`} value={horizon} disabled={busy} onChange={(event) => setHorizon(event.target.value)}>{["短线（数日）", "波段（数周）", "中长期（数月及以上）"].map((value) => <option key={value}>{value}</option>)}</FieldSelect></label>
          <label className="space-y-1 text-xs text-muted-foreground"><span>风险偏好</span><FieldSelect aria-label="板块风险预算" className={`${selectClass} w-full`} value={riskBudget} disabled={busy} onChange={(event) => setRiskBudget(event.target.value)}>{["保守，优先控制回撤", "均衡，接受中等波动", "积极，接受较高波动"].map((value) => <option key={value}>{value}</option>)}</FieldSelect></label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FieldSelect aria-label="板块选股 Agent" className={selectClass} value={agentId} disabled={busy} onChange={(event) => { setAgentId(event.target.value); localStorage.setItem(AGENT_KEY, event.target.value); }}>{enabledAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</FieldSelect>
          <Button size="sm" disabled={!sector.trim() || busy || loadingHistory} onClick={() => void analyze()}>{phase ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bot className="h-3.5 w-3.5" />}{activeId ? "Agent 正在制定计划…" : phase ? "正在筛选…" : "筛选并生成操作计划"}</Button>
          {activeId && <Button size="sm" variant="outline" onClick={() => void cancel(activeId).catch((reason) => setError(String(reason)))}><Square className="h-3.5 w-3.5" />停止</Button>}
          <span className="text-xs text-muted-foreground">{SECTOR_STRATEGIES.find((item) => item.value === strategy)?.description}</span>
        </div>
        {phase && <p role="status" className="flex items-center gap-2 rounded-md bg-muted/30 px-3 py-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{phase}</p>}
        {notice && <p role="status" className="rounded-md border bg-muted/20 px-3 py-2 text-sm text-muted-foreground">{notice}</p>}
        {snapshot && <section className="space-y-3 rounded-lg border p-3" aria-label="板块初筛结果">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-semibold">{snapshot.pool.sector.name} · {SECTOR_STRATEGIES.find((item) => item.value === snapshot.strategy)?.label}</h3><p className="mt-1 text-xs text-muted-foreground">{snapshot.pool.sectorKind === "concept" ? "概念" : "行业"} {snapshot.pool.sector.code} · 报告成分 {snapshot.pool.total} 只 · 本轮扫描 {snapshot.pool.stocks.length} 只 · 有效 {snapshot.screen.scanned} 只 · 命中 {snapshot.screen.matched} 只</p></div><span className="text-xs text-muted-foreground">快照 {new Date(snapshot.pool.fetchedAt).toLocaleString("zh-CN", { hour12: false })}</span></div>
          {matches.length ? <div className="overflow-x-auto rounded-md border"><DataTable className="w-full min-w-[940px] text-xs"><thead className="bg-muted/40 text-muted-foreground"><tr>{["股票", "综合 / B1 / 趋势 / 量价 / 风险", "命中依据", "风险警告", "数据日期", "后续"].map((label) => <th key={label} className="px-3 py-2 text-left font-medium">{label}</th>)}</tr></thead><tbody>{matches.map((item) => <tr key={item.tsCode} className="border-t align-top"><td className="px-3 py-3"><div className="font-medium">{item.name}</div><div className="mt-0.5 text-muted-foreground">{item.tsCode}</div></td><td className="px-3 py-3 tabular-nums"><span className="font-medium">{item.score.toFixed(1)}</span> / {item.b1Score.toFixed(0)} / {item.trendScore.toFixed(0)} / {item.volumeScore.toFixed(0)} / {item.riskScore.toFixed(0)}</td><td className="max-w-64 px-3 py-3 leading-5">{item.reasons.slice(0, 4).join("；") || "策略条件命中"}</td><td className="max-w-56 px-3 py-3 leading-5 text-amber-600">{item.warnings.slice(0, 3).join("；") || "—"}</td><td className="px-3 py-3 whitespace-nowrap">{displayDate(item.dataDate)}</td><td className="px-3 py-3"><Button size="sm" variant="ghost" className="h-7 px-2" disabled={watchAdded.has(item.tsCode)} onClick={() => void addWatch(item.tsCode, item.name)}>{watchAdded.has(item.tsCode) ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}{watchAdded.has(item.tsCode) ? "已加入" : "加入自选"}</Button></td></tr>)}</tbody></DataTable></div> : null}
          {!!snapshot.screen.failures.length && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">数据与筛选失败（{snapshot.screen.failures.length}）</summary><ul className="mt-2 max-h-36 space-y-1 overflow-auto pl-4">{snapshot.screen.failures.map((item, index) => <li key={`${item.tsCode}-${index}`}>{item.name} · {item.tsCode}：{item.error}</li>)}</ul></details>}
          <p className="text-xs leading-5 text-muted-foreground">评分来自 Zettaranc 工具，仅用于候选排序，不是收益评级。本轮按成交额截取成分股，未覆盖的股票不能据此判定不符合；日K为前复权，实际下单价需另核对。</p>
        </section>}
        <section className="space-y-3 rounded-lg border p-3" aria-label="板块选股 Agent 计划">
          <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Agent 复核与操作计划</h3>{latestRun?.status === "succeeded" && latestRun.output && <Button size="sm" variant="outline" disabled={!!savedFile} onClick={() => void saveDocument(latestRun)}><FileDown className="h-3.5 w-3.5" />{savedFile ? "已保存方案" : "保存本轮方案"}</Button>}</div>
          {savedFile && <p role="status" className="break-all text-xs text-muted-foreground">已保存：{savedFile}</p>}
          {activeId && <div>{stream[activeId] ? <MarkdownView source={stream[activeId]} /> : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Agent 正在复核候选并制定计划…</p>}</div>}
          {loadingHistory ? <p className="text-xs text-muted-foreground">正在读取选股记录…</p> : !history.length && !activeId && <p className="text-sm text-muted-foreground">完成初筛后，这里会显示候选复核、后续触发条件与操作顺序；历史结果按账户和 Agent 保存。</p>}
          {history.filter((run) => run.id !== activeId).map((run) => <div key={run.id} className="border-t pt-3"><div className="mb-2 whitespace-pre-line text-xs text-muted-foreground">{new Date(run.startedAt).toLocaleString("zh-CN", { hour12: false })} · {run.prompt.split("\n")[0]}</div>{run.output && run.status !== "running" && run.status !== "pending" ? <MarkdownView source={run.output} /> : run.status === "running" || run.status === "pending" ? <p className="text-sm text-muted-foreground">分析仍在运行…</p> : null}{run.error && <p className="text-sm text-destructive">{run.error}</p>}{run.status === "cancelled" && <p className="text-xs text-muted-foreground">已停止</p>}</div>)}
        </section>
        <p className="text-xs leading-5 text-muted-foreground">发送内容包括板块成分、行情、日K、Zettaranc 结果及同板块持仓数量与成本，不发送账户名称、券商与账号。结果只用于观察与计划，不自动下单；请自行核验数据和风险。</p>
      </> : <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-4 text-sm text-muted-foreground"><span>先在 Agent 页面配置并启用分析助手，再开始板块选股。</span><Button size="sm" variant="outline" onClick={() => { window.location.hash = "#/agents"; }}>配置 Agent</Button></div>}
      {error && <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">{error}</p>}
    </CardContent>
  </Card>;
}
