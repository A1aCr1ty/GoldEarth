const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const moduleValue = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib/ledgerSync.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  module: moduleValue, exports: moduleValue.exports,
  require: () => ({ invoke: () => { throw Error('unexpected IPC'); } }),
});
const { mapLedgerPositions, mapLedgerTransactions, ledgerErrorMessage } = moduleValue.exports;

const payload = {
  totalAsset: '54138.9436',
  holdings: [
    { stockCode: '601899', stockName: '紫金矿业', holdQuantity: '1000', costPrice: '24.8600', currentPrice: '24.85', holdProfit: '-9.9300', marketValue: '24850.00' },
    { stockCode: '000426', stockName: '兴业银锡', holdQuantity: '1000', costPrice: '31.5590', currentPrice: '20.47', holdProfit: '-11088.6300', marketValue: '20470.00' },
    { stockCode: '002594', stockName: '比亚迪', holdQuantity: '0', costPrice: '106.5521', currentPrice: '76.13' },
    { stockCode: '', stockName: '无效行', holdQuantity: '100' },
  ],
};

test('账本持仓映射为快照：数量、成本、盈亏与快照价正确解析', () => {
  const positions = mapLedgerPositions(payload);
  assert.equal(positions.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(positions[0])), {
    code: '601899', name: '紫金矿业', quantity: 1000, available: null,
    cost: 24.86, price: 24.85, profit: -9.93, marketValue: 24850,
  });
  assert.equal(positions[1].cost, 31.559);
  assert.equal(positions[1].profit, -11088.63);
});

test('可用数量接口未提供，保持 null 而不是伪造可用持仓', () => {
  for (const position of mapLedgerPositions(payload)) assert.equal(position.available, null);
});

test('业务错误（如服务器繁忙）抛出可读错误而不是当成空持仓', () => {
  const busy = { error_code: '-2', error_msg: '服务器繁忙,请稍后再试' };
  assert.match(ledgerErrorMessage(busy), /服务器繁忙/);
  assert.throws(() => mapLedgerPositions(busy), /服务器繁忙/);
  assert.throws(() => mapLedgerPositions(null), /无法识别/);
});

test('空持仓与缺失 holdings 字段返回空数组', () => {
  assert.equal(mapLedgerPositions({ holdings: [] }).length, 0);
  assert.equal(mapLedgerPositions({ totalAsset: '0' }).length, 0);
});

const buy = { opName: '买入', stockCode: '600519', stockName: '贵州茅台', entryMoney: '1000', entryCount: '10', entryPrice: '100', entryDate: '20261101', feeTotal: '5' };
const sell = { opName: '卖出', stockCode: '600519', stockName: '贵州茅台', entryMoney: '1200', entryCount: '10', entryPrice: '120', entryDate: '2026-11-02', feeTotal: '6' };

test('在线流水同步买入卖出，恢复现金流方向并过滤其他业务', () => {
  const records = mapLedgerTransactions({ list: [buy, sell, { opName: '派息', entryMoney: '20', entryDate: '20261103' }] });
  assert.equal(records.length, 2);
  assert.equal(records[0].side, 'sell');
  assert.equal(records[0].date, '2026-11-02');
  assert.equal(records[0].amount, 1200);
  assert.equal(records[0].cashAmount, 1200);
  assert.equal(records[0].fee, 6);
  assert.equal(records[1].side, 'buy');
  assert.equal(records[1].date, '2026-11-01');
  assert.equal(records[1].amount, 1000);
  assert.equal(records[1].cashAmount, -1000);
  assert.equal(records[1].quantity, 10);
});

test('相同的真实多笔成交保留，重复同步使用稳定指纹去重', () => {
  const first = mapLedgerTransactions({ list: [buy, buy, sell] });
  const second = mapLedgerTransactions({ list: [sell, buy, buy] });
  assert.equal(first.length, 3);
  assert.equal(new Set(first.map(record => record.id)).size, 3);
  assert.deepEqual(first.map(record => record.id).sort(), second.map(record => record.id).sort());
});

test('在线流水与 Excel 相同成交使用同一指纹，可跨来源合并', () => {
  const importModule = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib/stockAccountImport.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { module: importModule, exports: importModule.exports, require, Date });
  const excel = importModule.exports.parseTransactionSheets([{ sheet: '交易记录', data: [
    ['成交日期', '成交时间', '代码', '名称', '交易类别', '成交数量', '成交价格', '成交金额', '发生金额', '费用'],
    ['2026-11-01', '', '600519', '贵州茅台', '买入', 10, 100, 1000, -1000, 5],
  ] }], { name: '', number: '' });
  const online = mapLedgerTransactions({ list: [buy] });
  assert.equal(online[0].id, excel[0].id);
  assert.equal(importModule.exports.mergeTransactions(excel, online).length, 1);
});

test('无效买卖流水抛出错误，业务错误和空结果行为明确', () => {
  assert.throws(() => mapLedgerTransactions({ list: [{ ...buy, entryCount: '' }] }), /有效的成交/);
  assert.throws(() => mapLedgerTransactions({ list: [{ ...buy, entryDate: '20260230' }] }), /日期无效/);
  assert.throws(() => mapLedgerTransactions({ error_code: '-2', error_msg: '服务器繁忙' }), /服务器繁忙/);
  assert.equal(mapLedgerTransactions({ list: [] }).length, 0);
  assert.equal(mapLedgerTransactions({}).length, 0);
});
