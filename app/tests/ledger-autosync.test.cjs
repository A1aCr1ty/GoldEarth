const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const store = new Map();
const moduleValue = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib/ledgerAutoSync.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  module: moduleValue, exports: moduleValue.exports,
  localStorage: {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  },
});
const { shouldAutoSync, shouldAutoGeneratePlan, isAutoSyncTime, dayKey, loadLedgerLink, saveLedgerLink, loadAutoSyncConfig, saveAutoSyncConfig } = moduleValue.exports;

// 2026-11-27 是周五，2026-11-28 周六，2026-11-30 周一。
const fridayMorning = new Date(2026, 10, 27, 9, 0);
const fridayNoon = new Date(2026, 10, 27, 12, 0);
const saturday = new Date(2026, 10, 28, 10, 0);
const monday = new Date(2026, 10, 30, 10, 0);

test('工作日 09:00 起允许同步，周末与 09:00 前不同步', () => {
  assert.equal(isAutoSyncTime(fridayMorning), true);
  assert.equal(isAutoSyncTime(fridayNoon), true);
  assert.equal(isAutoSyncTime(new Date(2026, 10, 27, 8, 59)), false);
  assert.equal(isAutoSyncTime(saturday), false);
  assert.equal(isAutoSyncTime(new Date(2026, 10, 29, 10, 0)), false, '周日不同步');
  assert.equal(isAutoSyncTime(monday), true);
});

test('同一天只尝试一次，跨天后恢复，开关关闭时永不触发', () => {
  assert.equal(shouldAutoSync(fridayNoon, true, ''), true);
  assert.equal(shouldAutoSync(fridayNoon, true, dayKey(fridayNoon)), false, '当天已尝试则跳过');
  assert.equal(shouldAutoSync(monday, true, dayKey(fridayNoon)), true, '下一交易日可再次同步');
  assert.equal(shouldAutoSync(fridayNoon, false, ''), false);
  assert.equal(shouldAutoSync(saturday, true, ''), false);
});

test('账本关联按账户隔离保存，空关联视为未关联', () => {
  assert.equal(loadLedgerLink('a1'), null);
  saveLedgerLink('a1', { fundKey: '128969689', manualId: '2138356' });
  saveLedgerLink('a2', { fundKey: 'other' });
  assert.deepEqual(JSON.parse(JSON.stringify(loadLedgerLink('a1'))), { fundKey: '128969689', manualId: '2138356' });
  assert.equal(loadLedgerLink('a1').rzrqFundKey, undefined);
  assert.equal(loadLedgerLink('a3'), null, '未关联账户返回 null');
  saveLedgerLink('a4', {});
  assert.equal(loadLedgerLink('a4'), null, '空关联不生效');
});

test('自动同步开关与日期配置可持久化', () => {
  assert.equal(loadAutoSyncConfig().enabled, false);
  saveAutoSyncConfig({ enabled: true, lastAttempt: '2026-11-27' });
  assert.equal(loadAutoSyncConfig().enabled, true);
  assert.equal(loadAutoSyncConfig().lastAttempt, '2026-11-27');
  saveAutoSyncConfig({ lastSuccess: '2026-11-27' });
  assert.equal(loadAutoSyncConfig().enabled, true, '局部更新不清空已有开关');
});

test('自动生成方案配置保留 Agent 与风险偏好', () => {
  assert.equal(loadAutoSyncConfig().generatePlan, false, '默认不自动生成');
  saveAutoSyncConfig({ generatePlan: true, planAgentId: 'agent-1', planHorizon: '波段（数周）', planRiskBudget: '均衡，接受中等波动' });
  const config = loadAutoSyncConfig();
  assert.equal(config.generatePlan, true);
  assert.equal(config.planAgentId, 'agent-1');
  assert.equal(config.planHorizon, '波段（数周）');
  assert.equal(config.planRiskBudget, '均衡，接受中等波动');
  assert.equal(config.enabled, true, '不清空每日同步开关');
  saveAutoSyncConfig({ generatePlan: false });
  assert.equal(loadAutoSyncConfig().planAgentId, 'agent-1', '关闭自动生成仍保留偏好');
});

test('只有同步成功且当天未生成时才启动自动方案', () => {
  const base = { ...loadAutoSyncConfig(), generatePlan: true, lastPlanAttempt: '' };
  assert.equal(shouldAutoGeneratePlan(fridayNoon, base, 1), true);
  assert.equal(shouldAutoGeneratePlan(fridayNoon, base, 0), false, '没有账户同步成功则不生成');
  assert.equal(shouldAutoGeneratePlan(fridayNoon, { ...base, generatePlan: false }, 1), false, '开关关闭则不生成');
  assert.equal(shouldAutoGeneratePlan(fridayNoon, { ...base, lastPlanAttempt: dayKey(fridayNoon) }, 1), false, '当天最多一次');
  assert.equal(shouldAutoGeneratePlan(monday, { ...base, lastPlanAttempt: dayKey(fridayNoon) }, 2), true, '下一交易日可生成多个同步成功账户');
});
