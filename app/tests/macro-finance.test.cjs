const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const m = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/macroFinance.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { module: m, exports: m.exports, require: () => ({}) });
const lib = m.exports;

function video(overrides = {}) {
  return {
    bvid: 'BV1234567890', title: '', description: '', summary: '', summaryStatus: 'pending',
    summarySource: '', publishedAt: '', views: 0, comments: 0, duration: '', cover: '',
    aid: 0, cid: null, summaryError: null, summarizedAt: null, ...overrides,
  };
}

test('macro topics count matching videos and sort by frequency', () => {
  const videos = [
    video({ title: '美联储降息与美债收益率', summary: '黄金与实际利率' }),
    video({ title: '黄金牛市', summary: '央行购买黄金' }),
    video({ title: 'AI 泡沫', summary: '纳斯达克估值' }),
  ];
  const topics = lib.macroTopicCounts(videos);
  assert.equal(topics[0].id, 'gold');
  assert.equal(topics[0].count, 2);
  assert.ok(topics.some(topic => topic.id === 'fed' && topic.count === 1));
  assert.ok(topics.some(topic => topic.id === 'ai' && topic.count === 1));
  assert.equal(lib.macroTopicCounts([]).length, 0);
});

test('summary excerpts remove markdown structure and clip by characters', () => {
  const source = '## 一句话结论\n**债务扩张**支撑[黄金](https://example.com)。\n\n## 核心观点\n- 第一条';
  const excerpt = lib.macroExcerpt(source, 30);
  assert.ok(excerpt.startsWith('债务扩张 支撑黄金'));
  assert.ok(!excerpt.includes('##'));
  assert.ok(!excerpt.includes('https://'));
  assert.equal(lib.macroExcerpt('  **短句**  '), '短句');
});

test('summary provenance and official video URLs stay explicit', () => {
  assert.equal(lib.macroSourceLabel('subtitle'), '字幕总结');
  assert.equal(lib.macroSourceLabel('bilibili_ai'), '官方 AI 内容');
  assert.equal(lib.macroSourceLabel('description'), '简介总结');
  assert.equal(lib.macroVideoUrl({ bvid: 'BV14quv6TEAH' }), 'https://www.bilibili.com/video/BV14quv6TEAH');
});
