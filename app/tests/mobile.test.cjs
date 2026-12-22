const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadTs(rel) {
  const file = path.resolve(__dirname, rel);
  const m = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText,
    { module: m, exports: m.exports, URLSearchParams },
  );
  return m.exports;
}

const mobile = loadTs('../src/lib/mobile.ts');

test('iOS shell detection covers iPhone, iPadOS touch and touch phones, with explicit overrides', () => {
  assert.equal(mobile.detectMobileShell({ width: 393, coarsePointer: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }), true);
  assert.equal(mobile.detectMobileShell({ width: 1024, coarsePointer: true, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', maxTouchPoints: 5 }), true);
  assert.equal(mobile.detectMobileShell({ width: 390, coarsePointer: true, userAgent: 'Mozilla/5.0 (Linux; Android 15)' }), true);
  assert.equal(mobile.detectMobileShell({ width: 390, coarsePointer: false, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), false);
  assert.equal(mobile.detectMobileShell({ width: 393, coarsePointer: true, userAgent: 'iPhone', preference: 'desktop' }), false);
  assert.equal(mobile.detectMobileShell({ width: 393, coarsePointer: true, userAgent: 'iPhone', preference: 'desktop', search: '?layout=mobile' }), true);
  assert.equal(mobile.detectMobileShell({ width: 1280, coarsePointer: false, preference: 'auto', search: '?layout=mobile' }), true);
});

test('primary mobile tabs and back guard are deterministic', () => {
  assert.equal(mobile.mobileActiveTab('/stocks'), '/stocks');
  assert.equal(mobile.mobileActiveTab('/stocks/'), '/stocks');
  assert.equal(mobile.mobileActiveTab('/stock-accounts'), null);
  assert.equal(mobile.mobileActiveTab('/home'), '/home');
  assert.equal(mobile.mobileCanGoBack(3), true);
  assert.equal(mobile.mobileCanGoBack(0), false);
  assert.equal(mobile.mobileCanGoBack(undefined), false);
});

function runBridgeScript(nativeIpc = false) {
  const store = new Map();
  const opened = [];
  const listeners = {};
  const events = [];
  class FakeEventSource {
    constructor(src) { this.url = src; FakeEventSource.last = this; }
    close() { this.closed = true; }
  }
  const callbacks = new Map();
  const nativeInternals = nativeIpc ? { invoke: async () => 'native' } : undefined;
  const windowObj = {
    location: { href: 'http://192.168.112.78:17890/?token=test-secret-token-1234567890#/home', origin: 'http://192.168.112.78:17890', search: '?token=test-secret-token-1234567890' },
    history: { replaceState(_s, _t, next) { windowObj.location.href = next; } },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: (name, cb) => { (listeners[name] ||= []).push(cb); },
    dispatchEvent() {},
    setInterval() { return 1; },
    setTimeout(cb) { cb(); return 1; },
    clearTimeout() {},
    open(...args) { opened.push(args); return null; },
  };
  const fetchCalls = [];
  const context = {
    window: windowObj, localStorage: windowObj.localStorage, URL, URLSearchParams,
    EventSource: FakeEventSource, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    console, Math, JSON, Map, Set, Number, String, Boolean, Promise, AbortController,
    fetch: async (target, init = {}) => {
      fetchCalls.push({ target, init });
      if (String(target).endsWith('/health')) return { ok: true, json: async () => ({ hostConnected: true }) };
      return { ok: true, json: async () => ({ ok: true, data: { echoed: JSON.parse(init.body || '{}') } }) };
    },
  };
  if (nativeInternals) {
    windowObj.__TAURI_INTERNALS__ = nativeInternals;
    context.fetch = context.fetch;
  }
  const code = fs.readFileSync(path.resolve(__dirname, '../public/bridge-client.js'), 'utf8');
  vm.runInNewContext(code, context);
  return { windowObj, FakeEventSource, callbacks: windowObj.__TAURI_INTERNALS__?.callbacks || callbacks, fetchCalls, opened };
}

test('bridge client stays out of native Tauri WebView', () => {
  const env = runBridgeScript(true);
  assert.equal(env.windowObj.__TAURI_INTERNALS__.invoke.toString(), 'async () => \'native\'');
  assert.equal(env.windowObj.__GOLDEARTH_BRIDGE__, undefined);
});

test('bridge client exposes Tauri-compatible invoke and event callbacks', async () => {
  const env = runBridgeScript(false);
  const w = env.windowObj;
  assert.equal(w.isTauri, true);
  assert.equal(w.__GOLDEARTH_BRIDGE__.enabled, true);
  assert.ok(!String(w.location.href).includes('token='));
  assert.equal(w.localStorage.getItem('goldearth.iosBridge').includes('test-secret-token-1234567890'), true);

  let received = null;
  const cbId = w.__TAURI_INTERNALS__.transformCallback(payload => { received = payload; });
  const eventId = await w.__TAURI_INTERNALS__.invoke('plugin:event|listen', { event: 'agent-stream', handler: cbId });
  await new Promise(r => setImmediate(r));
  const source = env.FakeEventSource.last;
  source.onmessage({ data: JSON.stringify({ type: 'event', event: 'agent-stream', payload: { chunk: 'hi' } }) });
  assert.deepEqual(JSON.parse(JSON.stringify(received)), { event: 'agent-stream', id: eventId, payload: { chunk: 'hi' } });
  await w.__TAURI_INTERNALS__.invoke('plugin:event|unlisten', { event: 'agent-stream', eventId });

  const result = await w.__TAURI_INTERNALS__.invoke('market_indices', { limit: 2 });
  assert.equal(result.echoed.cmd, 'market_indices');
  const invokeCall = env.fetchCalls.filter(c => String(c.target).endsWith('/api/invoke')).pop();
  assert.equal(invokeCall.init.headers.Authorization, 'Bearer test-secret-token-1234567890');

  await w.__TAURI_INTERNALS__.invoke('plugin:shell|open', { path: 'https://example.com' });
  assert.equal(env.opened[0][0], 'https://example.com');
});
