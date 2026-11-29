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
const { mapLedgerPositions, ledgerErrorMessage } = moduleValue.exports;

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
