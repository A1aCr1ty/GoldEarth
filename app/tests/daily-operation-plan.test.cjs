const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

let config = {};
let notes = [];
let runCalls = [];
let savedPatches = [];
let refreshCount = 0;
let streamCount = 0;
let runImplementation;
let createNoteImplementation;

const state = {
  agents: [
    { id: 'agent-1', name: '复盘助手', enabled: true },
    { id: 'agent-2', name: '备用助手', enabled: true },
  ],
  runs: [],
  async refresh() { refreshCount += 1; },
  async initStream() { streamCount += 1; },
  async run(...args) {
    runCalls.push(args);
    const run = await runImplementation(args, runCalls.length);
    state.runs = [run, ...state.runs.filter((item) => item.id !== run.id)];
    return run;
  },
};

const tauri = {
  async stockQuotes(codes) {
    return codes.map((code) => ({ code, name: code, price: 12.34, prevClose: 12, changePct: 2.8, time: '2026-11-30 09:00:00' }));
  },
  async stockKline(code) {
    return [{ date: '2026-11-27', open: 12, close: 12.34, high: 12.5, low: 11.8, volume: 1000, code }];
  },
  async zettarancAnalyze(code, bars) {
    if (!bars.length) throw new Error('缺少日K');
    if (code === '588170') throw new Error('本地指标尚未同步');
    return { tsCode: `${code}.SH`, analysis: { diagnosis: { sell_score: 4 } }, marketData: { count: bars.length } };
  },
  async zettarancKnowledge(horizon) {
    return { documents: [{ path: 'wiki/test.md', content: `规则：${horizon}` }] };
  },
  async createNote(input) { return createNoteImplementation(input); },
};

const stubs = {
  '@/lib/tauri': { tauri },
  '@/store/agents': { useAgents: { getState: () => state } },
  '@/lib/stockAccountMarket': { accountQuoteCode: (code) => code },
  '@/lib/stockAccountReview': {
    reviewSymbols: (account) => account.positions.map((position) => position.code),
    buildAccountReviewContext: (account, quotes, charts, options, zettaranc, knowledge) => JSON.stringify({
      accountId: account.id,
      quotes: Object.keys(quotes),
      charts: charts.map((chart) => chart.code),
      options,
      zettaranc,
      knowledge,
    }),
  },
  './ledgerAutoSync': {
    dayKey: (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    loadAutoSyncConfig: () => ({ ...config }),
    saveAutoSyncConfig: (patch) => { savedPatches.push(patch); Object.assign(config, patch); return { ...config }; },
  },
  './stockPlanDocument': {
    planDocumentTitle: (accountName) => `持仓操作方案-${accountName}-20261130-0900`,
    buildPlanDocumentMarkdown: ({ account, output, agentName }) => `# 持仓操作方案｜${account.name}\n\n${output}\n\n分析助手：${agentName}`,
  },
};

const moduleValue = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib/dailyOperationPlan.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  module: moduleValue,
  exports: moduleValue.exports,
  require: (id) => {
    if (!(id in stubs)) throw new Error(`未模拟依赖：${id}`);
    return stubs[id];
  },
  setTimeout,
  clearTimeout,
  console,
});
const { generateDailyOperationPlans, DAILY_OPERATION_PLAN_PROMPT } = moduleValue.exports;

const accounts = [
  { id: 'a1', name: '主账户', broker: '测试', number: 'secret-1', positions: [{ code: '601899', name: '紫金矿业', quantity: 1000, cost: 24.86 }] },
  { id: 'a2', name: '波段账户', broker: '测试', number: 'secret-2', positions: [{ code: '588170', name: '科创半导体ETF', quantity: 5400, cost: 1.2 }] },
];

function reset() {
  config = { generatePlan: true, planAgentId: 'agent-1', planHorizon: '波段（数周）', planRiskBudget: '均衡，接受中等波动', lastPlanSuccess: '' };
  notes = [];
  runCalls = [];
  savedPatches = [];
  refreshCount = 0;
  streamCount = 0;
  state.agents = [
    { id: 'agent-1', name: '复盘助手', enabled: true },
    { id: 'agent-2', name: '备用助手', enabled: true },
  ];
  state.runs = [];
  runImplementation = async (_args, index) => ({ id: `run-${index}`, agentId: 'agent-1', prompt: DAILY_OPERATION_PLAN_PROMPT, status: 'succeeded', output: `第 ${index} 个账户：今日观望，等待触发条件。`, startedAt: '2026-11-30T01:00:00Z' });
  createNoteImplementation = async (input) => { notes.push(input); return { id: `note-${notes.length}` }; };
}

test('同步成功后逐账户运行 AI 并自动保存每日 Markdown 方案', async () => {
  reset();
  const summary = await generateDailyOperationPlans(accounts);
  assert.equal(refreshCount, 1);
  assert.equal(streamCount, 1);
  assert.equal(runCalls.length, 2);
  assert.equal(notes.length, 2);
  assert.equal(runCalls[0][0], 'agent-1');
  assert.equal(runCalls[0][7], 'a1');
  assert.match(runCalls[0][1], /本日操作方案/);
  const context = JSON.parse(runCalls[0][4]);
  assert.equal(context.options.horizon, '波段（数周）');
  assert.equal(context.options.riskBudget, '均衡，接受中等波动');
  assert.deepEqual(Array.from(context.quotes), ['601899']);
  assert.equal(context.zettaranc[0].data.analysis.diagnosis.sell_score, 4);
  assert.equal(context.zettaranc[0].data.marketData.count, 1);
  assert.equal(context.knowledge.data.documents[0].content, '规则：波段（数周）');
  const secondContext = JSON.parse(runCalls[1][4]);
  assert.match(secondContext.zettaranc[0].error, /本地指标尚未同步/);
  assert.equal(notes.length, 2, '单只股票的 Zettaranc 失败不阻断其他账户或方案');
  assert.equal(notes[0].categoryId, null);
  assert.equal(notes[0].format, 'markdown');
  assert.deepEqual(Array.from(notes[0].tags), ['股票账户', '操作方案', '每日自动']);
  assert.match(notes[0].content, /主账户/);
  assert.match(notes[0].content, /今日观望/);
  assert.match(notes[0].content, /复盘助手/);
  assert.ok(!notes[0].content.includes('secret-1'), '账号不写入方案');
  assert.match(summary, /已自动生成本日操作方案：主账户、波段账户/);
  assert.equal(config.planAgentId, 'agent-1');
  assert.ok(config.lastPlanSuccess);
});

test('自动生成开关关闭时不请求 Agent 或保存文件', async () => {
  reset();
  config.generatePlan = false;
  const summary = await generateDailyOperationPlans(accounts);
  assert.equal(summary, '');
  assert.equal(runCalls.length, 0);
  assert.equal(notes.length, 0);
  assert.equal(refreshCount, 0);
});

test('没有启用的 Agent 时明确报错且不创建空方案', async () => {
  reset();
  state.agents = [];
  await assert.rejects(() => generateDailyOperationPlans(accounts), /没有已启用的 Agent/);
  assert.equal(notes.length, 0);
});

test('单个账户保存失败不阻断其他账户并汇总结果', async () => {
  reset();
  createNoteImplementation = async (input) => {
    if (input.title.includes('主账户')) throw new Error('磁盘写入失败');
    notes.push(input);
    return { id: 'note-ok' };
  };
  const summary = await generateDailyOperationPlans(accounts);
  assert.equal(runCalls.length, 2);
  assert.equal(notes.length, 1);
  assert.match(summary, /已自动生成本日操作方案：波段账户/);
  assert.match(summary, /主账户（(?:Error: )?磁盘写入失败）/);
});

test('AI 失败时保留错误说明且不保存空文件', async () => {
  reset();
  runImplementation = async () => ({ id: 'run-failed', agentId: 'agent-1', prompt: DAILY_OPERATION_PLAN_PROMPT, status: 'failed', output: '', error: '模型服务不可用', startedAt: '2026-11-30T01:00:00Z' });
  const summary = await generateDailyOperationPlans([accounts[0]]);
  assert.equal(notes.length, 0);
  assert.match(summary, /模型服务不可用/);
  assert.equal(config.lastPlanSuccess, '');
});
