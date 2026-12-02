const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const m = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/researchReports.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { module: m, exports: m.exports, URL, Date, require: () => ({ invoke() {} }) });
const R = m.exports;

const item = (id, more = {}) => ({
  id, title: `研报 ${id}`, url: `https://example.com/${id}`, summary: '公开摘要', institution: '国信证券',
  region: 'domestic', category: 'company', source: '测试来源', access: '公开 PDF', authors: '分析师',
  publishedAt: '2026-12-02', rating: '增持', previousRating: '买入', targetPrice: null,
  stockName: '聚光科技', stockCode: '300203', industry: '通用设备', pages: 7,
  pdfUrl: `https://example.com/${id}.pdf`, ...more,
});
const options = (more = {}) => ({ query: '', region: 'all', category: 'all', institution: 'all', days: 0, view: 'all', read: [], ...more });

test('feed items deduplicate by stable report id and retain source metadata', () => {
  const first = item('eastmoney:AP1');
  const report = { sources: [{ items: [first] }, { items: [first, item('official:2', { region: 'overseas', category: 'global' })] }] };
  assert.equal(R.researchItems(report).length, 2);
  assert.equal(R.researchItems(report)[0].rating, '增持');
});

test('region, category, institution, keywords and unread filters compose', () => {
  const items = [item('1'), item('2', { institution: 'Goldman Sachs Research', region: 'overseas', category: 'global', title: 'China GDP outlook', stockName: null, stockCode: null, industry: null })];
  assert.equal(R.filterResearchItems(items, options({ region: 'overseas' })).length, 1);
  assert.equal(R.filterResearchItems(items, options({ category: 'company' })).length, 1);
  assert.equal(R.filterResearchItems(items, options({ institution: '国信证券' })).length, 1);
  assert.equal(R.filterResearchItems(items, options({ query: 'china goldman' })).length, 1);
  assert.equal(R.filterResearchItems(items, options({ query: '300203 分析师' })).length, 1);
  assert.equal(R.filterResearchItems(items, options({ view: 'unread', read: ['1', '2'] })).length, 0);
});

test('date filters exclude unknown and old publication dates, unknown dates sort last', () => {
  const items = [item('new'), item('old', { publishedAt: '2026-11-01' }), item('unknown', { publishedAt: null })];
  const now = Date.parse('2026-12-02T12:00:00+08:00');
  const recent = R.filterResearchItems(items, options({ days: 7 }), now);
  assert.deepEqual([...recent.map(value => value.id)], ['new']);
  assert.equal(R.filterResearchItems(items, options(), now).at(-1).id, 'unknown');
  assert.equal(R.isResearchToday(item('today'), new Date(2026, 11, 2, 12)), true);
  assert.equal(R.isResearchToday(item('unknown', { publishedAt: null }), new Date(2026, 11, 2, 12)), false);
});

test('collection restores saved reports and read state without trusting malformed storage', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  assert.equal(R.writeResearchCollection(storage, { saved: { '1': item('1') }, read: ['1'] }), true);
  const restored = R.readResearchCollection(storage);
  assert.equal(restored.saved['1'].title, '研报 1');
  assert.deepEqual([...restored.read], ['1']);
  values.set(R.RESEARCH_COLLECTION_KEY, '{broken');
  const broken = R.readResearchCollection(storage);
  assert.equal(Object.keys(broken.saved).length, 0);
  assert.equal(broken.read.length, 0);
  values.set(R.RESEARCH_COLLECTION_KEY, JSON.stringify({ saved: { wrong: item('1'), bad: { url: 'javascript:alert(1)' } }, read: [1, '2'] }));
  const sanitized = R.readResearchCollection(storage);
  assert.equal(Object.keys(sanitized.saved).length, 0);
  assert.deepEqual([...sanitized.read], ['2']);
});
