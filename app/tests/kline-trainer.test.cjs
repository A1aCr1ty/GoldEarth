const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const moduleUnderTest = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/klineTrainer.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { module: moduleUnderTest, exports: moduleUnderTest.exports });
const {
  createTrainingSession, visibleTrainingCandles, estimateTrainingOrder, placeTrainingOrder,
  advanceTraining, summarizeTraining, maxTrainingDrawdown, trainingAssets,
} = moduleUnderTest.exports;

const config = { initialCapital: 100000, duration: 60, period: 'day', difficulty: 'standard' };
function bars(length = 200, price = 10) {
  return Array.from({ length }, (_, index) => ({
    date: `2026-01-${String(index + 1).padStart(2, '0')}`,
    open: price, close: price + index * 0.01, high: price + index * 0.01 + 0.2,
    low: price - 0.2, volume: 1000, amount: 10000,
    amplitude: 2, changePct: 0.1, change: 0.01, turnover: 1,
  }));
}

test('random start keeps warmup and future candles invisible', () => {
  const first = createTrainingSession('sh600000', '测试股票', bars(), config, () => 0, '2026-01-01T00:00:00Z');
  const last = createTrainingSession('sh600000', '测试股票', bars(), config, () => 0.999999, '2026-01-01T00:00:00Z');
  assert.equal(first.start, 60);
  assert.equal(first.end, 119);
  assert.equal(last.end, 199);
  assert.equal(visibleTrainingCandles(first).length, 61);
  assert.equal(visibleTrainingCandles(first).at(-1).date, first.candles[first.start].date);
  assert.equal(first.candles.length, 200);
  assert.equal(visibleTrainingCandles(first).at(-1), first.candles[60]);
});

test('buy uses board lots, includes minimum commission and never overdraws cash', () => {
  let session = createTrainingSession('sh600000', '测试股票', bars(), { ...config, initialCapital: 10000 }, () => 0);
  let estimate = estimateTrainingOrder(session, 'buy', 0.25);
  assert.equal(estimate.shares, 200);
  assert.equal(estimate.fee, 5);
  assert.equal(estimate.total, 2125);
  session = placeTrainingOrder(session, 'buy', 0.25).session;
  assert.equal(session.shares, 200);
  assert.equal(session.cash, 7875);
  session = createTrainingSession('sh600000', '测试股票', bars(), config, () => 0);
  estimate = estimateTrainingOrder(session, 'buy', 1);
  assert.ok(estimate.total <= config.initialCapital);
  assert.equal(estimate.shares % 100, 0);
  assert.ok(estimate.fee >= 5);
});

test('T+1 blocks same-day sale and selling updates cash, cost and realized profit', () => {
  let session = createTrainingSession('sh600000', '测试股票', bars(), config, () => 0);
  session = placeTrainingOrder(session, 'buy', 0.5).session;
  const bought = session.shares;
  assert.equal(session.availableShares, 0);
  assert.match(placeTrainingOrder(session, 'sell', 1).error, /下一交易日/);
  session = advanceTraining(session);
  assert.equal(session.availableShares, bought);
  const sold = placeTrainingOrder(session, 'sell', 0.5);
  assert.equal(sold.error, undefined);
  assert.equal(sold.session.shares, bought - Math.floor(bought / 2 / 100) * 100);
  assert.equal(sold.session.trades.at(-1).side, 'sell');
  assert.ok(Number.isFinite(sold.session.trades.at(-1).profit));
  assert.equal(estimateTrainingOrder(session, 'sell', 0.01).shares, 0);
});

test('advance marks equity to market and stops at the final training bar', () => {
  let session = createTrainingSession('sh600000', '测试股票', bars(), { ...config, duration: 20 }, () => 0);
  session = placeTrainingOrder(session, 'buy', 0.5).session;
  const before = trainingAssets(session);
  session = advanceTraining(session);
  assert.ok(trainingAssets(session) > before);
  assert.equal(session.equity.at(-1).cursor, session.cursor);
  while (session.cursor < session.end) session = advanceTraining(session);
  const finished = advanceTraining(session);
  assert.equal(finished.cursor, session.end);
  assert.equal(finished.equity.length, session.equity.length);
  const result = summarizeTraining(session, '2026-02-01T00:00:00Z');
  assert.equal(result.bars, 20);
  assert.equal(result.finishedAt, '2026-02-01T00:00:00Z');
  assert.equal(result.tradeCount, 1);
  assert.ok(result.buyHoldPct > 0);
  assert.ok(result.returnPct > 0);
});

test('drawdown and input validation are deterministic', () => {
  assert.equal(maxTrainingDrawdown([
    { cursor: 0, value: 100 }, { cursor: 1, value: 120 },
    { cursor: 2, value: 90 }, { cursor: 3, value: 108 },
  ]), -25);
  assert.throws(() => createTrainingSession('x', 'x', bars(20), config), /不足/);
  assert.throws(() => createTrainingSession('x', 'x', bars(), { ...config, initialCapital: 100 }), /10,000/);
});
