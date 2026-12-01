const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const cache = new Map();
function load(name) {
  if (cache.has(name)) return cache.get(name);
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib', `${name}.ts`), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { module, exports: module.exports, require: dep => dep.startsWith('./') ? load(dep.slice(2)) : require(dep), Date, TextDecoder });
  cache.set(name, module.exports); return module.exports;
}
const { valueAccountPositions, accountQuoteCode } = load('stockAccountMarket');
const { buildAccountReviewContext, reviewSymbols } = load('stockAccountReview');
const position = { code: '000001', name: '示例证券', quantity: 100, available: null, cost: 20, price: 21, profit: 95, marketValue: 2100 };

test('quote valuation preserves ledger costs, includes fee basis and never compounds on polling', () => {
  const quotes = { sz000001: { code: 'sz000001', price: 22, time: '20261030150000' } };
  const valued = valueAccountPositions([position], quotes)[0];
  assert.equal(valued.marketValue, 2200);
  assert.equal(valued.profit, 195);
  assert.equal(valued.cost, 20);
  assert.equal(valued.quantity, 100);
  assert.equal(position.price, 21);
  assert.equal(valueAccountPositions([position], quotes)[0].profit, 195);
  assert.equal(valueAccountPositions([position], { sz000001: { price: 23 } })[0].profit, 295);
});

test('missing or invalid quotes keep imported values and do not silently value a suspended stock at zero', () => {
  for (const price of [0, NaN, -1]) {
    const valued = valueAccountPositions([position], { sz000001: { price } })[0];
    assert.equal(valued.price, 21); assert.equal(valued.profit, 95); assert.equal(valued.priceSource, 'import');
  }
  assert.equal(valueAccountPositions([position], {})[0].marketValue, 2100);
  assert.equal(accountQuoteCode('SH.600519'), 'sh600519');
  assert.equal(accountQuoteCode('000001'), 'sz000001');
  assert.equal(accountQuoteCode('00700'), null);
});

test('review sends latest values with bounded history, without account identifiers, and exposes coverage', () => {
  const transactions = Array.from({ length: 130 }, (_, i) => ({ id: `fill-${i}`, date: '2026-10-01', time: '', code: '000001', name: '示例证券', kind: '买入', side: 'buy', quantity: 100, price: 20, amount: 2000, fee: 5, cashAmount: -2005 }));
  const account = { id: 'private-id', name: 'private-name', number: 'private-number', broker: 'private-broker', positions: [position], transactions, syncedAt: '2026-10-01' };
  const quotes = { sz000001: { code: 'sz000001', name: '示例证券', price: 23, prevClose: 22, time: '20261030150000' } };
  const text = buildAccountReviewContext(account, quotes, [{ code: 'sz000001', bars: [], error: '历史不可用' }], { focus: 'all', asOf: '2026-10-31T00:00:00Z', horizon: '', riskBudget: '', quoteError: '' });
  const data = JSON.parse(text.split('\n').at(-1));
  assert.equal(data.valuations[0].price, 23);
  assert.equal(data.valuations[0].profit, 295);
  assert.equal(data.transactionCoverage.total, 130);
  assert.equal(data.transactions.length, 120);
  assert.equal(data.history[0].error, '历史不可用');
  assert.equal(data.history[0].tradeDatesOutsideHistory.length, 120);
  for (const secret of ['private-id', 'private-name', 'private-number', 'private-broker', 'fill-1']) assert.ok(!text.includes(secret));
  assert.equal(data.preferences.riskBudget, '未设置');
});

test('review scope includes sold securities and limits quote requests without hiding that other holdings exist', () => {
  const account = { positions: [position], transactions: Array.from({ length: 10 }, (_, i) => ({ code: `60000${i}`, side: 'sell' })) };
  assert.equal(reviewSymbols(account, 'all').length, 5);
  assert.ok(reviewSymbols(account, 'all').includes('sh600000'));
  assert.equal(reviewSymbols(account, '600001')[0], 'sh600001');
});

test('single-security review excludes other positions, transactions and quote entries', () => {
  const account = { positions: [position, { ...position, code: '000002' }], transactions: [{ code: '000001', date: '2026-10-01', id: 'one' }, { code: '000002', date: '2026-10-01', id: 'two' }] };
  const text = buildAccountReviewContext(account, { sz000001: { price: 22 }, sz000002: { price: 33 } }, [], { focus: '000001', asOf: '2026-10-31T00:00:00Z', horizon: '', riskBudget: '', quoteError: '' });
  const data = JSON.parse(text.split('\n').at(-1));
  assert.equal(data.positionsAtImport.length, 1);
  assert.equal(data.transactions.length, 1);
  assert.equal(data.quotes.sz000002, undefined);
});

test('Zettaranc results and failures join review context with read-only knowledge guidance', () => {
  const account = { positions: [position], transactions: [] };
  const analysis = { tsCode: '000001.SZ', analysis: { indicators: { kdj: { j: -12 } } }, knowledgeRoot: 'C:/kb' };
  const text = buildAccountReviewContext(account, {}, [], { focus: 'all', asOf: '2026-10-31T00:00:00Z', horizon: '', riskBudget: '', quoteError: '' }, [
    { code: 'sz000001', data: analysis },
    { code: 'sh600000', error: '数据不足' },
  ], { data: { documents: [{ path: 'wiki/zettaranc/concepts/交易闭环.md', content: '止损规则' }] } });
  const data = JSON.parse(text.split('\n').at(-1));
  assert.equal(data.zettaranc.results[0].data.analysis.indicators.kdj.j, -12);
  assert.equal(data.zettaranc.results[1].error, '数据不足');
  assert.match(data.zettaranc.command, /--json/);
  assert.equal(data.zettaranc.knowledge.data.documents[0].content, '止损规则');
  assert.match(text, /无需再访问文件系统或远程仓库/);
  assert.match(text, /知识库只读/);
  assert.match(text, /不得把缺失指标当成 0 或 false/);
});


test('new account review session clears the view and does not resume the previous session', async () => {
  let cursor = 0, effects = [], tree;
  const hooks = [], runCalls = [];
  const previousRun = { id: 'old-run', agentId: 'agent-1', prompt: '旧分析', output: '旧回答', status: 'succeeded', startedAt: '2026-10-01T00:00:00Z', sessionId: 'old-session', stockAccountId: 'account-1' };
  const agentState = {
    agents: [{ id: 'agent-1', name: '分析助手', enabled: true }], runs: [], stream: {},
    refresh: async () => {}, initStream: async () => {}, cancel: async () => {},
    run: async (...args) => { runCalls.push(args); return { ...previousRun, id: 'new-run', prompt: args[1], status: 'pending', output: '', sessionId: args[2] }; },
  };
  const tauri = {
    listStockAccountRuns: async () => [previousRun], getStockAccountAgentSession: async () => 'old-session',
    zettarancKnowledge: async () => ({ data: { documents: [] } }), stockQuotes: async () => [],
  };
  const react = {
    useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = { current: initial }; return hooks[i]; },
    useEffect(fn, deps) { const i = cursor++; if (!hooks[i] || deps.some((value, j) => value !== hooks[i][j])) { hooks[i] = deps; effects.push(fn); } },
    useMemo(fn, deps) { const i = cursor++; if (!hooks[i] || deps.some((value, j) => value !== hooks[i].deps[j])) hooks[i] = { deps, value: fn() }; return hooks[i].value; },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve('../src/components/stock/AccountReviewPanel.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, {
    module, exports: module.exports,
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
      if (name === '@/components/ui/button') return { Button: 'Button' };
      if (name === '@/components/ui/card') return { Card: 'Card', CardContent: 'CardContent', CardDescription: 'CardDescription', CardHeader: 'CardHeader', CardTitle: 'CardTitle' };
      if (name === '@/components/ui/dialog') return { Dialog: 'Dialog', DialogContent: 'DialogContent', DialogDescription: 'DialogDescription', DialogFooter: 'DialogFooter', DialogHeader: 'DialogHeader', DialogTitle: 'DialogTitle' };
      if (name === '@/components/ui/input') return { Input: 'Input' };
      if (name === '@/components/ui/textarea') return { Textarea: 'Textarea' };
      if (name === '@/components/markdown/MarkdownView') return { MarkdownView: 'MarkdownView' };
      if (name === '@/store/agents') return { useAgents: selector => selector(agentState) };
      if (name === '@/lib/tauri') return { tauri };
      if (name === '@/lib/stockAccountMarket') return { accountQuoteCode: code => code };
      if (name === '@/lib/stockAccountReview') return { ACCOUNT_REVIEW_PROMPTS: [], buildAccountReviewContext: () => 'context', reviewSymbols: () => [] };
      if (name === '@/lib/stockPlanDocument') return { buildPlanDocumentMarkdown: () => '', planDocumentTitle: () => '' };
      if (name === '@/lib/ledgerAutoSync') return { loadAutoSyncConfig: () => ({ planAgentId: 'agent-1', planHorizon: '', planRiskBudget: '', generatePlan: false }), saveAutoSyncConfig: () => {} };
      if (name === 'lucide-react') return new Proxy({}, { get: (_, key) => key });
      return {};
    },
  });
  const props = { account: { id: 'account-1', name: '账户', positions: [], transactions: [] }, quotes: {}, quoteError: '' };
  function render() { cursor = 0; effects = []; tree = module.exports.AccountReviewPanel(props); effects.forEach(fn => fn()); }
  function find(predicate, node = tree) {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) { if (child == null) continue; const found = find(predicate, child); if (found) return found; }
  }
  function hasText(text, node = tree) {
    if (typeof node === 'string') return node.includes(text);
    if (!node || typeof node !== 'object') return false;
    return [node.props?.children].flat(Infinity).some(child => child != null && hasText(text, child));
  }
  function button(label) { return find(node => node.type === 'Button' && hasText(label, node)); }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  render();
  await flush();
  render();
  assert.ok(hasText('旧分析'));
  button('新会话').props.onClick();
  render();
  assert.equal(hasText('旧分析'), false);
  assert.ok(hasText('新会话已开始'));
  find(node => node.type === 'Textarea').props.onChange({ target: { value: '新的分析' } });
  render();
  button('发送').props.onClick();
  await flush();
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0][2], undefined);
});
