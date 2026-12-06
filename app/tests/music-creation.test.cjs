const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(path, dependencies = {}, globals = {}) {
  const m = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(require.resolve(path), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { module: m, exports: m.exports, require: name => {
    if (name in dependencies) return dependencies[name];
    throw Error(name);
  }, URL, URLSearchParams, Blob, AbortSignal, Uint8Array, ArrayBuffer, ...globals });
  return m.exports;
}

function request(extra = {}) {
  return { prompt: '雨夜咖啡馆', style: '独立民谣', mood: '忧郁', lyrics: '', instrumental: false, durationSeconds: 60, ...extra };
}

function creationHarness(tauri = true) {
  const calls = [];
  const api = load('../src/lib/musicCreation.ts', { '@tauri-apps/api/core': {
    isTauri: () => tauri,
    invoke: async (command, args) => { calls.push({ command, args }); return new Uint8Array([0x49, 0x44, 0x33, 0x01]).buffer; },
  } });
  return { api, calls };
}

test('ACE-Step creation sends the full-song payload and returns an MP3 with duration', async () => {
  const { api, calls } = creationHarness();
  const created = await api.createAceStepMusic(request());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'music_generate');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args)), { input: { prompt: '雨夜咖啡馆', style: '独立民谣', mood: '忧郁', lyrics: '', instrumental: false, durationSeconds: 60 } });
  assert.equal(created.blob.type, 'audio/mpeg');
  assert.equal(created.blob.size, 4);
  assert.equal(created.format, 'MP3');
  assert.equal(created.duration, 60);
  assert.equal(api.musicCreationTitle(request()), '雨夜咖啡馆');
  assert.equal(api.musicCreationTitle(request({ prompt: '', style: '氛围电子' })), '氛围电子');
});

test('creation validates descriptions, lyrics and duration before invoking the backend', async () => {
  const { api, calls } = creationHarness();
  await assert.rejects(api.createAceStepMusic(request({ prompt: '', style: '', mood: '' })), /灵感描述或歌词/);
  await assert.rejects(api.createAceStepMusic(request({ prompt: '', style: '', mood: '', instrumental: true })), /纯音乐/);
  await assert.rejects(api.createAceStepMusic(request({ prompt: '', style: '', mood: '', lyrics: 'a'.repeat(3501) })), /3500/);
  await assert.rejects(api.createAceStepMusic(request({ durationSeconds: 9 })), /10–600/);
  assert.equal(calls.length, 0);
});

test('creation requires the desktop backend', async () => {
  const browser = creationHarness(false);
  await assert.rejects(browser.api.createAceStepMusic(request()), /桌面版/);
  assert.equal(browser.calls.length, 0);
});

function storeHarness() {
  const saved = [];
  const { useMusic } = load('../src/store/music.ts', {
    zustand: { create: require('zustand').create },
    '@/lib/music': { readMusic: async () => [], saveMusic: async tracks => saved.push(...tracks) },
    '@/lib/onlineMusic': { onlineMusicId: () => 'unused' },
    '@/lib/musicCatalog': { downloadCatalogMusic: async () => { throw Error('unused'); }, musicProviderName: () => 'unused' },
  }, { crypto: { randomUUID: () => 'generated-1' } });
  return { store: useMusic, saved };
}

test('generated music is persisted with ACE-Step attribution, format and duration', async () => {
  const { store, saved } = storeHarness();
  const track = await store.getState().importGenerated({ title: ' 雨夜/星空 ', blob: new Blob(['ID3data']), format: 'MP3', duration: 60 });
  assert.equal(track.id, 'acestep:generated-1');
  assert.equal(track.title, '雨夜_星空');
  assert.equal(track.filename, '雨夜_星空.mp3');
  assert.equal(track.artist, 'ACE-Step 1.5');
  assert.equal(track.aiGenerated, true);
  assert.equal(track.source.name, 'ACE-Step 1.5');
  assert.equal(track.duration, 60);
  assert.equal(track.size, 7);
  assert.equal(saved.length, 1);
  assert.equal(store.getState().tracks.length, 1);
  assert.equal(store.getState().importing, false);
});
