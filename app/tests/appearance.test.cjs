const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadTs(file, extraRequire) {
  const abs = path.resolve(__dirname, file);
  const m = { exports: {} };
  const sandbox = {
    module: m,
    exports: m.exports,
    require: (spec) => {
      if (extraRequire) {
        const resolved = extraRequire(spec);
        if (resolved !== undefined) return resolved;
      }
      return require(spec);
    },
    document: { documentElement: { classList: { toggle() {} }, style: { setProperty() {} } } },
    window: {},
    localStorage: { getItem: () => null, setItem() {} },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(abs, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
    sandbox
  );
  return m.exports;
}

const uiScale = loadTs('../src/lib/uiScale.ts');
const {
  ZH_FONT_PRESETS,
  LATIN_FONT_PRESETS,
  composeFontStack,
  normalizeAppearance,
  appearanceVars,
} = loadTs('../src/lib/appearance.ts', (spec) => {
  if (spec === '@/lib/uiScale') return uiScale;
  return undefined;
});

test('preset keys match backend whitelists', () => {
  assert.deepEqual(Array.from(ZH_FONT_PRESETS.map(p => p.key)), ['thepeak', 'yshi', 'jason2', 'muyao', 'cef', 'cefmono', 'yshisc', 'system', 'sans', 'dengxian', 'serif', 'kai', 'fangsong']);
  assert.deepEqual(Array.from(LATIN_FONT_PRESETS.map(p => p.key)), ['excalifont', 'system', 'sans', 'serif', 'mono', 'yshi', 'jason2', 'muyao', 'cef', 'cefmono', 'yshisc']);
});

test('composeFontStack puts latin fonts first and generic fallback last', () => {
  const custom = composeFontStack('serif', 'kai');
  assert.ok(custom.startsWith('Georgia, "Times New Roman", "Kaiti SC"'), custom);
  assert.ok(custom.endsWith('serif'), custom);
  assert.ok(!custom.includes('sans-serif'), custom);
  assert.equal(composeFontStack('georgia', 'kai'), composeFontStack('system', 'kai'));
});

test('normalizeAppearance migrates legacy font and lets explicit fields win', () => {
  const legacyKai = normalizeAppearance({ font: 'kai' });
  assert.equal(legacyKai.fontZh, 'kai');
  assert.equal(legacyKai.fontEn, 'system');

  const legacyMono = normalizeAppearance({ font: 'mono' });
  assert.equal(legacyMono.fontZh, 'sans');
  assert.equal(legacyMono.fontEn, 'mono');

  const explicit = normalizeAppearance({ font: 'kai', fontZh: 'dengxian', fontEn: 'serif' });
  assert.equal(explicit.fontZh, 'dengxian');
  assert.equal(explicit.fontEn, 'serif');

  const dirty = normalizeAppearance({ font: 'system', fontZh: 'comic-sans', fontEn: 'unknown' });
  assert.equal(dirty.fontZh, 'system');
  assert.equal(dirty.fontEn, 'system');
  assert.equal(normalizeAppearance({}).fontZh, 'thepeak');
  assert.equal(normalizeAppearance({}).fontEn, 'excalifont');
});

test('appearanceVars writes combined stack into --app-font', () => {
  const vars = appearanceVars(normalizeAppearance({ fontZh: 'fangsong', fontEn: 'mono' }), 'light');
  assert.ok(vars['--app-font'].includes('Cascadia Mono'));
  assert.ok(vars['--app-font'].includes('FangSong'));
  assert.ok(vars['--app-font'].endsWith('sans-serif'));
});
