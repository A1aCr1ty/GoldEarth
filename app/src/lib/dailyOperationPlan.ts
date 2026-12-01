import { tauri } from "@/lib/tauri";
import { useAgents } from "@/store/agents";
import { accountQuoteCode } from "@/lib/stockAccountMarket";
import { buildAccountReviewContext, reviewSymbols } from "@/lib/stockAccountReview";
import { dayKey, loadAutoSyncConfig, saveAutoSyncConfig } from "./ledgerAutoSync";
import { buildPlanDocumentMarkdown, planDocumentTitle } from "./stockPlanDocument";
import type { StockAccount } from "./stockAccountImport";
import type { AgentRun, Quote } from "@/types";

export const DAILY_OPERATION_PLAN_PROMPT = "请根据今天刚同步的账户持仓、已有交易计划、交易流水、最新行情、日K、Zettaranc 本地指标与知识库规则，生成本日操作方案。先列数据时点、覆盖范围与缺失信息，再按“今日优先动作、各持仓触发条件、仓位与风险约束、失效条件与复核时间”输出。逐项明确持有、减仓、加仓、卖出或观望，给出可执行且不追高的触发条件；不编造未提供的现金、基本面或精确仓位。只提供分析，不执行交易。";

const isFinished = (run: AgentRun | undefined): run is AgentRun => !!run && run.status !== "pending" && run.status !== "running";

/** 等待后台 Agent 落库；流式输出仍以 store 中的最终运行记录为准。 */
export async function waitForAgentRun(runId: string, timeoutMs = 10 * 60_000): Promise<AgentRun> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = useAgents.getState().runs.find((item) => item.id === runId);
    if (isFinished(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("等待 AI 分析超时");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 每日自动同步成功后，为本次成功的账户分别生成一份操作方案。
 * 每个账户独立运行、独立保存，失败不会阻断其他账户；不会使用旧会话或自动交易。
 */
export async function generateDailyOperationPlans(accounts: StockAccount[]): Promise<string> {
  if (!accounts.length) return "";
  const config = loadAutoSyncConfig();
  if (!config.generatePlan) return "";

  await Promise.all([useAgents.getState().refresh(), useAgents.getState().initStream()]);
  const enabledAgents = useAgents.getState().agents.filter((agent) => agent.enabled);
  const agent = enabledAgents.find((item) => item.id === config.planAgentId) ?? enabledAgents[0];
  if (!agent) throw new Error("没有已启用的 Agent，请先在 Agent 页面配置");

  const succeeded: string[] = [];
  const failed: string[] = [];
  for (const account of accounts) {
    try {
      const codes = reviewSymbols(account, "all");
      const knowledgePromise = tauri.zettarancKnowledge(config.planHorizon).then((data) => ({ data }), (error) => ({ error: String(error) }));
      const [quoteResult, ...chartResults] = await Promise.allSettled([
        codes.length ? tauri.stockQuotes(codes) : Promise.resolve([] as Quote[]),
        ...codes.map((code) => tauri.stockKline(code, "day", 500)),
      ]);
      const latestQuotes: Record<string, Quote> = {};
      let quoteError = "";
      if (quoteResult.status === "fulfilled") {
        for (const quote of quoteResult.value as Quote[]) {
          const code = accountQuoteCode(quote.code);
          if (code && codes.includes(code) && Number.isFinite(quote.price) && quote.price > 0) latestQuotes[code] = quote;
        }
        if (codes.some((code) => !latestQuotes[code])) quoteError = "部分标的本轮缺少报价，请以各项行情时点为准";
      } else {
        quoteError = `本轮行情获取失败：${errorText(quoteResult.reason)}`;
      }
      const charts = chartResults.map((result, index) => ({
        code: codes[index],
        bars: result.status === "fulfilled" ? result.value as import("@/types").Candle[] : [],
        error: result.status === "rejected" ? errorText(result.reason) : undefined,
      }));
      const [toolResults, knowledge] = await Promise.all([
        Promise.allSettled(charts.map((chart) => tauri.zettarancAnalyze(chart.code, chart.bars))),
        knowledgePromise,
      ]);
      const zettarancResults = toolResults.map((result, index) => ({
        code: codes[index],
        ...(result.status === "fulfilled" ? { data: result.value } : { error: String(result.reason) }),
      }));
      const context = buildAccountReviewContext(account, latestQuotes, charts, {
        focus: "all",
        horizon: config.planHorizon,
        riskBudget: config.planRiskBudget,
        quoteError,
        asOf: new Date().toISOString(),
      }, zettarancResults, knowledge);
      const run = await useAgents.getState().run(
        agent.id,
        DAILY_OPERATION_PLAN_PROMPT,
        undefined,
        undefined,
        context,
        undefined,
        undefined,
        account.id,
      );
      const finished = await waitForAgentRun(run.id);
      if (finished.status !== "succeeded" || !finished.output.trim()) {
        throw new Error(finished.error || `AI 分析未完成（${finished.status}）`);
      }
      const note = await tauri.createNote({
        categoryId: null,
        title: planDocumentTitle(account.name),
        format: "markdown",
        content: buildPlanDocumentMarkdown({ account, output: finished.output, agentName: agent.name }),
        tags: ["股票账户", "操作方案", "每日自动"],
      });
      if (!note.id) throw new Error("方案文件保存失败");
      succeeded.push(account.name);
    } catch (error) {
      failed.push(`${account.name}（${errorText(error)}）`);
    }
  }

  if (succeeded.length) saveAutoSyncConfig({ lastPlanSuccess: dayKey(new Date()), planAgentId: agent.id });
  const parts: string[] = [];
  if (succeeded.length) parts.push(`已自动生成本日操作方案：${succeeded.join("、")}，可在「分类 / 笔记」页查看`);
  if (failed.length) parts.push(`以下账户方案生成失败：${failed.join("、")}`);
  return parts.join("；");
}
