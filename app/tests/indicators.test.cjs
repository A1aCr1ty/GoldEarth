const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const moduleUnderTest = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/indicators.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { module: moduleUnderTest, exports: moduleUnderTest.exports });
const { bbi, computeAll } = moduleUnderTest.exports;

function closeTo(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
}

test('BBI uses the arithmetic mean of MA3, MA6, MA12 and MA24', () => {
  const values = Array.from({ length: 30 }, (_, index) => index + 1);
  const result = bbi(values);
  assert.equal(result.length, values.length);
  assert.ok(Array.from(result.slice(0, 23)).every((value) => value === null));
  closeTo(result[23], 18.875);
  closeTo(result[24], 19.875);
});

test('BBI handles constant prices and insufficient history without fabricated values', () => {
  assert.ok(Array.from(bbi(Array(23).fill(10))).every((value) => value === null));
  const result = bbi(Array(30).fill(10));
  closeTo(result[23], 10);
  closeTo(result[29], 10);
});

test('computeAll exposes BBI and future prices cannot change an earlier reading', () => {
  const candles = Array.from({ length: 40 }, (_, index) => ({
    date: `2026-01-${String(index + 1).padStart(2, '0')}`,
    open: index + 1, close: index + 1, high: index + 1.5, low: index + 0.5,
    volume: 100, amount: 1000, amplitude: 1, changePct: 0, change: 0, turnover: 1,
  }));
  const original = computeAll(candles);
  const changed = candles.map((candle, index) => index >= 24 ? { ...candle, close: 1000 } : candle);
  const modified = computeAll(changed);
  assert.equal(original.bbi.length, candles.length);
  closeTo(original.bbi[23], 18.875);
  closeTo(modified.bbi[23], original.bbi[23]);
  assert.notEqual(modified.bbi[24], original.bbi[24]);
});
