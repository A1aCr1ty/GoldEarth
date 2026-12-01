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
const { summarizePositionSectors, buildMarketOpportunityContext, marketAnalysisScope, MARKET_ANALYSIS_PROMPT } = load('stockAccountOpportunities');

const positions = [
  { code: '600519', name: '贵州茅台', quantity: 100, available: 100, cost: 190, price: 200, profit: 1000, marketValue: 20000 },
  { code: '000001', name: '平安银行', quantity: 100, available: 100, cost: 10, price: 10, profit: 0, marketValue: 1000 },
];
const sector = (code, name, changePct, mainNet = 0) => ({ code, name, price: 100, changePct, mainNet, mainNetPct: 0, upCount: 3, downCount: 1, flatCount: 0, leaderCode: 'sz000001', leaderName: '领涨样本', leaderChangePct: changePct + 1 });
const overview = {
  fetchedAt: '2026-12-01T10:30:00+08:00',
  indices: [{ code: 'sh000001', name: '上证指数', price: 3900, changePct: 0.5, amount: 123, time: '20261201103000' }],
  sectors: [sector('BK1277', '白酒Ⅱ', 1.1, -100), sector('BK0475', '银行Ⅱ', -0.03, 200)],
  stockIndustries: [{ code: 'sh600519', name: '贵州茅台', industry: '白酒Ⅱ' }, { code: 'sz000001', name: '平安银行', industry: '银行Ⅱ' }],
  warnings: [],
};
const quotes = {
  sh600519: { code: 'sh600519', name: '贵州茅台', price: 210, prevClose: 200, change: 10, changePct: 5, time: '20261201102959' },
  sz000001: { code: 'sz000001', name: '平安银行', price: 10.1, prevClose: 10, change: 0.1, changePct: 1, time: '20261201102959' },
};

test('position exposure matches live industries, uses holding-only weights and estimates daily contribution', () => {
  const result = summarizePositionSectors(positions, overview, quotes);
  assert.equal(result.totalMarketValue, 22010);
  assert.equal(result.matchedMarketValue, 22010);
  assert.equal(result.exposures.length, 2);
  const liquor = result.exposures.find(item => item.industry === '白酒Ⅱ');
  assert.equal(liquor.marketValue, 21000);
  assert.ok(Math.abs(liquor.weightPct - 21000 / 22010 * 100) < 1e-9);
  assert.equal(liquor.estimatedDayProfit, 1000);
  assert.equal(liquor.positions[0].quoteTime, '20261201102959');
  assert.equal(liquor.positions[0].profit, 2000);
  assert.equal(positions[0].price, 200, 'polling must not mutate the imported basis');
  assert.equal(marketAnalysisScope('account-1'), 'account-market:account-1');
});

test('incomplete quotes make sector daily contribution unknown instead of zero and preserve imported valuation', () => {
  const result = summarizePositionSectors(positions, overview, {});
  assert.equal(result.totalMarketValue, 21000);
  assert.equal(result.exposures.find(item => item.industry === '白酒Ⅱ').estimatedDayProfit, null);
  assert.equal(result.exposures.find(item => item.industry === '白酒Ⅱ').positions[0].priceSource, 'import');
  const partial = summarizePositionSectors(positions, overview, { sh600519: quotes.sh600519 });
  assert.equal(partial.exposures.find(item => item.industry === '银行Ⅱ').estimatedDayProfit, null);
  assert.equal(partial.exposures.find(item => item.industry === '银行Ⅱ').positions[0].estimatedDayProfit, null);
});

test('unmapped securities stay visible and are not assigned an invented sector', () => {
  const result = summarizePositionSectors(positions, { ...overview, stockIndustries: [] }, quotes);
  assert.equal(result.exposures.length, 0);
  assert.equal(result.unmatchedPositions.length, 2);
  assert.equal(result.matchedMarketValue, 0);
  assert.equal(result.totalMarketValue, 22010);
});

test('agent context bounds sector payload, includes held sectors and excludes all account identifiers', () => {
  const filler = Array.from({ length: 80 }, (_, index) => sector(`BK${index + 2000}`, `行业${index}`, 20 - index));
  const account = { id: 'private-id', name: 'private-name', number: 'private-number', broker: 'private-broker', positions, syncedAt: '2026-12-01 09:00:00' };
  const text = buildMarketOpportunityContext(account, { ...overview, sectors: [...overview.sectors, ...filler] }, quotes, '部分报价缺失');
  const data = JSON.parse(text.split('\n').at(-1));
  assert.equal(data.sectorCoverage.total, 82);
  assert.ok(data.sectorCoverage.included <= 52);
  assert.ok(data.sectors.some(item => item.name === '白酒Ⅱ'));
  assert.ok(data.sectors.some(item => item.name === '银行Ⅱ'));
  assert.equal(data.portfolio.exposures.length, 2);
  assert.equal(data.warnings[0], '部分报价缺失');
  assert.match(data.portfolio.weightDefinition, /不是包含现金的账户总仓位/);
  for (const secret of ['private-id', 'private-name', 'private-number', 'private-broker']) assert.ok(!text.includes(secret));
  assert.match(text, /不预测点位和收益/);
  assert.match(text, /不得断言主力意图/);
  assert.match(MARKET_ANALYSIS_PROMPT, /确认条件、失效条件和主要风险/);
});
