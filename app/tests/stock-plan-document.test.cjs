const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const moduleValue = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib/stockPlanDocument.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { module: moduleValue, exports: moduleValue.exports });
const { buildPlanDocumentMarkdown, planDocumentTitle } = moduleValue.exports;

const account = {
  id: 'a1', name: '主账户', broker: '同花顺投资账本', number: '128969689',
  positions: [
    { code: '601899', name: '紫金矿业', quantity: 1000, available: 1000, cost: 24.86 },
    { code: '000426', name: '兴业银锡', quantity: 1000, available: 1000, cost: 31.559 },
  ],
};
const asOf = new Date(2026, 10, 29, 15, 4);

test('操作方案文件包含持仓快照、AI 原文、核对清单与风险提示', () => {
  const md = buildPlanDocumentMarkdown({ account, output: '紫金支撑位 23.20，跌破减半。', agentName: 'Codex', asOf });
  assert.match(md, /# 持仓操作方案｜主账户/);
  assert.match(md, /生成时间：2026-11-29 15:04/);
  assert.match(md, /分析助手：Codex/);
  assert.match(md, /\| 紫金矿业 \| 601899 \| 1,000 \| 24\.860 \|/);
  assert.match(md, /\| 兴业银锡 \| 000426 \| 1,000 \| 31\.559 \|/);
  assert.match(md, /## 二、AI 持仓分析原文\n\n紫金支撑位 23\.20，跌破减半。/);
  assert.match(md, /## 三、执行前核对/);
  assert.match(md, /不构成投资建议/);
});

test('账号与券商信息不写入文件，缺失成本显示占位', () => {
  const md = buildPlanDocumentMarkdown({
    account: { ...account, positions: [{ code: '588170', name: '科创半导体ETF', quantity: 5400, cost: null }] },
    output: '分批建仓。', asOf,
  });
  assert.ok(!md.includes('128969689'), '账号不得写入文件');
  assert.ok(!md.includes('同花顺'), '券商信息不写入文件');
  assert.match(md, /\| 科创半导体ETF \| 588170 \| 5,400 \| — \|/);
  assert.match(md, /分析助手：未记录/);
});

test('空持仓与空 AI 输出也能生成完整文档', () => {
  const md = buildPlanDocumentMarkdown({ account: { ...account, positions: [] }, output: '  ', asOf });
  assert.match(md, /当前无持仓/);
  assert.match(md, /## 三、执行前核对/);
});

test('标题剔除 Windows 文件名非法字符并带时间戳', () => {
  assert.equal(planDocumentTitle('主账户', asOf), '持仓操作方案-主账户-20261129-1504');
  const title = planDocumentTitle('A/B:C*D?', asOf);
  assert.ok(!/[\\/:*?"<>|]/.test(title), '标题不能含文件名非法字符');
  assert.match(title, /^持仓操作方案-A-B-C-D--20261129-1504$/);
  assert.equal(planDocumentTitle('   ', asOf), '持仓操作方案-股票账户-20261129-1504');
});
