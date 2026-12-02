const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const libCache = new Map();
function loadLib(name) {
  if (libCache.has(name)) return libCache.get(name);
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve(`../src/lib/${name}.ts`), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { module, exports: module.exports, require: dep => dep.startsWith('./') ? loadLib(dep.slice(2)) : require(dep), Date });
  libCache.set(name, module.exports);
  return module.exports;
}

test('sector picker connects input, real pipeline calls, watchlist and saved agent plan', async () => {
  let cursor = 0, effects = [], tree;
  const hooks = [], runCalls = [], screenCalls = [], deepCalls = [], savedWatchlist = [], savedNotes = [];
  const bars = Array.from({ length: 130 }, (_, index) => ({ date: `2026-06-${String(index % 28 + 1).padStart(2, '0')}`, open: 19, close: 20, high: 21, low: 18, volume: 1000, amount: 20000, amplitude: 5, changePct: 1, change: 0.2, turnover: 2 }));
  const pool = {
    query: '半导体', sectorKind: 'industry', fetchedAt: '2026-12-02T10:00:00+08:00', total: 1,
    sector: { code: 'BK1036', name: '半导体', price: 1000, changePct: 1, mainNet: 100, mainNetPct: 1, upCount: 1, downCount: 0, flatCount: 0, leaderCode: 'sh600000', leaderName: '命中股份', leaderChangePct: 5 },
    stocks: [{ code: 'sh600000', name: '命中股份', price: 20, changePct: 1, amount: 20000, turnoverRate: 2, volumeRatio: 1, totalMv: 100 }],
  };
  const screen = {
    engine: 'zettaranc-skill modules.screener.engine', criteria: 'b1', scanned: 1, matched: 1, failures: [],
    results: [{ tsCode: '600000.SH', name: '命中股份', matched: true, score: 72, b1Score: 65, trendScore: 70, volumeScore: 68, riskScore: 75, rating: '工具评级', reasons: ['J值低位'], warnings: [], dataDate: '20261201', barsCount: 130 }],
  };
  const agentState = {
    agents: [{ id: 'agent-1', name: '分析助手', enabled: true }], runs: [], stream: {},
    refresh: async () => {}, initStream: async () => {}, cancel: async () => {},
    run: async (...args) => { runCalls.push(args); return { id: 'run-1', agentId: 'agent-1', prompt: args[1], status: 'pending', output: '', startedAt: '2026-12-02T02:00:00Z' }; },
  };
  const tauri = {
    listStockPlanRuns: async () => [], sectorStockCandidates: async () => pool, stockKline: async () => bars,
    zettarancScreen: async (...args) => { screenCalls.push(args); return screen; },
    zettarancAnalyze: async (...args) => { deepCalls.push(args); return { analysis: { price: 20 }, marketData: { to: '20261201' } }; },
    zettarancSelectionKnowledge: async () => ({ documents: [{ path: 'wiki/B1.md', content: 'J<13' }] }),
    getWatchlist: async () => [], saveWatchlist: async items => { savedWatchlist.push(items); return items; },
    createNote: async input => { savedNotes.push(input); return { id: 'note-1' }; }, getNoteFilePath: async () => 'vault/未分类/板块选股.md',
  };
  const react = {
    useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial; return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = { current: initial }; return hooks[i]; },
    useEffect(fn, deps) { const i = cursor++; if (!hooks[i] || deps.some((value, j) => value !== hooks[i][j])) { hooks[i] = deps; effects.push(fn); } },
    useMemo(fn, deps) { const i = cursor++; if (!hooks[i] || deps.some((value, j) => value !== hooks[i].deps[j])) hooks[i] = { deps, value: fn() }; return hooks[i].value; },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve('../src/components/stock/SectorStockPicker.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, {
    module, exports: module.exports, localStorage: { getItem: () => 'agent-1', setItem: () => {} },
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
      if (name === '@/components/ui/button') return { Button: 'Button' };
      if (name === '@/components/ui/card') return { Card: 'Card', CardContent: 'CardContent', CardDescription: 'CardDescription', CardHeader: 'CardHeader', CardTitle: 'CardTitle' };
      if (name === '@/components/ui/input') return { Input: 'Input' };
      if (name === '@/components/markdown/MarkdownView') return { MarkdownView: 'MarkdownView' };
      if (name === '@/store/agents') return { useAgents: selector => selector(agentState) };
      if (name === '@/lib/tauri') return { tauri };
      if (name === '@/lib/sectorStockSelection') return loadLib('sectorStockSelection');
      if (name === 'lucide-react') return new Proxy({}, { get: (_, key) => key });
      return {};
    },
  });
  const props = { account: { id: 'account-1', name: '私有账户', broker: '私有券商', number: '私有账号', positions: [{ code: '600000', name: '命中股份', quantity: 100, available: 100, cost: 18 }] } };
  function render() { cursor = 0; effects = []; tree = module.exports.SectorStockPicker(props); effects.forEach(fn => fn()); }
  function find(predicate, node = tree) {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) { if (child == null) continue; const found = find(predicate, child); if (found) return found; }
  }
  function hasText(text, node = tree) {
    if (typeof node === 'string') return node.includes(text);
    if (typeof node === 'number') return String(node).includes(text);
    if (!node || typeof node !== 'object') return false;
    return [node.props?.children].flat(Infinity).some(child => child != null && hasText(text, child));
  }
  function button(label) { return find(node => node.type === 'Button' && hasText(label, node)); }
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

  render();
  await flush();
  render();
  find(node => node.type === 'Input' && node.props['aria-label'] === '选股板块').props.onChange({ target: { value: '半导体' } });
  render();
  const analyzeButton = button('筛选并生成操作计划');
  assert.equal(analyzeButton.props.disabled, false);
  analyzeButton.props.onClick();
  await flush();
  render();

  assert.equal(screenCalls.length, 1, String(find(node => node.props?.role === 'alert' || node.props?.role === 'status')?.props.children ?? 'not started'));
  assert.equal(screenCalls[0][0][0].code, 'sh600000');
  assert.equal(screenCalls[0][0][0].bars.length, 130);
  assert.deepEqual(deepCalls[0][0], 'sh600000');
  assert.equal(runCalls.length, 1);
  assert.match(runCalls[0][1], /半导体/);
  assert.equal(runCalls[0][7], 'account-1');
  assert.equal(runCalls[0][8], 'sector-selection:account-1');
  const context = runCalls[0][4];
  const data = JSON.parse(context.split('\n').at(-1));
  assert.equal(data.candidates[0].tsCode, '600000.SH');
  assert.equal(data.relatedHoldings[0].quantity, 100);
  assert.ok(!context.includes('私有账号'));
  assert.ok(hasText('命中股份'));
  assert.ok(hasText('J值低位'));

  button('加入自选').props.onClick();
  await flush();
  assert.equal(savedWatchlist[0][0].code, 'sh600000');
  assert.equal(savedWatchlist[0][0].group, '半导体');

  agentState.runs = [{ id: 'run-1', agentId: 'agent-1', prompt: runCalls[0][1], status: 'succeeded', output: '## 后续计划\n等待缩量企稳确认。', startedAt: '2026-12-02T02:00:00Z' }];
  render();
  render();
  assert.ok(find(node => node.type === 'MarkdownView' && node.props.source?.includes('等待缩量企稳确认')));
  button('保存本轮方案').props.onClick();
  await flush();
  assert.equal(savedNotes.length, 1);
  assert.match(savedNotes[0].content, /命中股份/);
  assert.match(savedNotes[0].content, /等待缩量企稳确认/);
  assert.equal(savedNotes[0].tags.join(','), '股票账户,板块选股,操作方案');
});
