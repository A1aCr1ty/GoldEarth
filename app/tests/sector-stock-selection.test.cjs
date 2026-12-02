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
  }).outputText, { module, exports: module.exports, require: dep => dep.startsWith('./') ? load(dep.slice(2)) : require(dep), Date });
  cache.set(name, module.exports);
  return module.exports;
}
const {
  buildSectorSelectionContext,
  buildSectorSelectionDocument,
  sectorSelectionDocumentTitle,
  sectorSelectionScope,
  stockCodeFromTs,
  SECTOR_SELECTION_PROMPT,
} = load('sectorStockSelection');

const stock = (code, name) => ({ code, name, price: 20, changePct: 1.2, change: 0.2, open: 19.8, high: 20.2, low: 19.7, prevClose: 19.8, volume: 1000, amount: 2000000, amplitude: 2, turnoverRate: 2, pe: 20, pb: 2, volumeRatio: 1.1, totalMv: 100, floatMv: 80, mainNet: 1000 });
const pool = {
  query: '半导体', sectorKind: 'industry', fetchedAt: '2026-12-02T10:00:00+08:00', total: 80,
  sector: { code: 'BK1036', name: '半导体', price: 1000, changePct: 1, mainNet: 100, mainNetPct: 1, upCount: 50, downCount: 20, flatCount: 10, leaderCode: 'sh600000', leaderName: '领涨样本', leaderChangePct: 5 },
  stocks: [stock('sh600000', '命中股份'), stock('sz000001', '未中股份')],
};
const screen = {
  engine: 'zettaranc-skill modules.screener.engine', criteria: 'b1', scanned: 2, matched: 1,
  results: [
    { tsCode: '600000.SH', name: '命中股份', matched: true, score: 72, b1Score: 65, trendScore: 70, volumeScore: 68, riskScore: 75, rating: '工具评级', reasons: ['J值低位', '缩量回调'], warnings: ['接近压力'], dataDate: '20261201', barsCount: 500 },
    { tsCode: '000001.SZ', name: '未中股份', matched: false, score: 30, b1Score: 20, trendScore: 40, volumeScore: 30, riskScore: 50, rating: '工具评级', reasons: [], warnings: [], dataDate: '20261201', barsCount: 500 },
  ],
  failures: [{ tsCode: '300001.SZ', name: '失败股份', error: '日K不足' }],
};
const bars = Array.from({ length: 130 }, (_, index) => ({ date: `2026-06-${String(index % 28 + 1).padStart(2, '0')}`, open: 19, close: 20, high: 21, low: 18, volume: 1000, amount: 20000, amplitude: 5, changePct: 1, change: 0.2, turnover: 2 }));
const account = {
  id: 'private-id', name: 'private-name', broker: 'private-broker', number: 'private-number',
  positions: [
    { code: '600000', name: '命中股份', quantity: 100, available: 100, cost: 18, price: 20, profit: 200 },
    { code: '000002', name: '其他行业', quantity: 200, available: 200, cost: 10, price: 10, profit: 0 },
  ],
};

test('sector agent receives only matched candidates, bounded charts and related holdings without account identifiers', () => {
  const text = buildSectorSelectionContext({
    account, pool, strategy: 'b1', screen, charts: { sh600000: bars, sz000001: bars },
    deepResults: [{ code: 'sh600000', data: { marketData: { to: '20261201' } } }, { code: 'sz000001', error: '不应关联' }],
    knowledge: { data: { documents: [{ path: 'wiki/B1.md', content: 'J<13' }] } }, horizon: '波段', riskBudget: '保守', asOf: '2026-12-02T02:00:00Z',
  });
  const data = JSON.parse(text.split('\n').at(-1));
  assert.equal(data.candidates.length, 1);
  assert.equal(data.candidates[0].tsCode, '600000.SH');
  assert.equal(data.history.length, 1);
  assert.equal(data.history[0].code, 'sh600000');
  assert.equal(data.history[0].bars.length, 100);
  assert.equal(data.relatedHoldings.length, 1);
  assert.equal(data.coverage.constituentsReported, 80);
  assert.equal(data.coverage.failures[0].error, '日K不足');
  assert.ok(data.quotes.sh600000);
  assert.equal(data.quotes.sz000001, undefined);
  for (const secret of ['private-id', 'private-name', 'private-broker', 'private-number', '其他行业']) assert.ok(!text.includes(secret));
  assert.match(text, /不得自行添加股票/);
  assert.match(text, /不同页面对 B3/);
  assert.match(text, /缺失不得当成 0/);
  assert.match(SECTOR_SELECTION_PROMPT, /0 至 5 只/);
  assert.match(SECTOR_SELECTION_PROMPT, /时间纪律/);
  assert.equal(sectorSelectionScope('account-1'), 'sector-selection:account-1');
  assert.equal(stockCodeFromTs('600000.SH'), 'sh600000');
  assert.equal(stockCodeFromTs('000001.SZ'), 'sz000001');
});

test('saved sector plan preserves coverage, matched scores, agent plan and execution checklist', () => {
  const output = '## 优先观察\n命中股份等待缩量企稳，跌破失效线退出。';
  const markdown = buildSectorSelectionDocument({ pool, strategy: 'b1', screen, output, agentName: '分析助手', asOf: new Date('2026-12-02T02:03:04Z') });
  assert.match(markdown, /报告 80 只/);
  assert.match(markdown, /本轮按成交额纳入 2 只/);
  assert.match(markdown, /命中股份/);
  assert.match(markdown, /72\.0/);
  assert.match(markdown, /等待缩量企稳/);
  assert.match(markdown, /未将缺失数据当成无风险/);
  assert.ok(!markdown.includes('未中股份 | 000001.SZ'));
  assert.ok(!markdown.includes('private-number'));
});

test('sector document title is filesystem safe', () => {
  const title = sectorSelectionDocumentTitle('半导体/设备:测试', new Date('2026-12-02T02:03:04Z'));
  assert.ok(title.startsWith('板块选股-半导体-设备-测试-20261202-'));
  assert.ok(!/[\\/:*?"<>|]/.test(title));
});
