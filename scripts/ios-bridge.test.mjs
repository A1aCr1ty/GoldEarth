import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function startServer(port = 0) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goldearth-bridge-'));
  const dist = path.join(tmp, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><title>t</title></head><body>app</body></html>');
  fs.writeFileSync(path.join(dist, 'bridge-client.js'), 'window.__testBridge=1;');
  fs.writeFileSync(path.join(dist, 'assets', 'demo.mp4'), Buffer.from('0123456789'));
  const pythonBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const child = spawn(pythonBin, [path.join(root, 'scripts/ios_bridge.py'), '--host', '127.0.0.1', '--port', String(port), '--dist', dist, '--state-dir', tmp, '--quiet'], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(`server start timeout: ${text}`)), 10000);
    child.stdout.on('data', chunk => {
      text += chunk.toString();
      const line = text.split(/\r?\n/).find(l => l.trim().startsWith('{'));
      if (!line) return;
      clearTimeout(timer);
      const info = JSON.parse(line);
      resolve({ child, tmp, dist, info, base: `http://127.0.0.1:${info.port}` });
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited early: ${code}`)); });
  });
}

function sseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const items = [];
  const waiters = [];
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const line = block.split(/\r?\n/).find(l => l.startsWith('data:'));
          if (!line) continue;
          const data = JSON.parse(line.slice(5).trim());
          if (waiters.length) waiters.shift()(data);
          else items.push(data);
        }
      }
    } catch {
      // closing the connection ends the reader intentionally
    }
  })();
  return {
    next(timeoutMs = 5000) {
      if (items.length) return Promise.resolve(items.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE item timeout')), timeoutMs);
        waiters.push(value => { clearTimeout(timer); resolve(value); });
      });
    },
    async close() {
      try { await reader.cancel(); } catch {}
      await Promise.race([pump, new Promise(r => setTimeout(r, 500))]);
    },
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('iOS bridge authenticates clients, routes commands and forwards filtered events', async () => {
  const srv = await startServer();
  const { info, base, child } = srv;
  const auth = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
  let hostEvents, clientEvents;
  try {
    const healthBefore = await (await fetch(`${base}/health`)).json();
    assert.deepEqual(healthBefore, { ok: true, hostConnected: false, service: 'goldearth-ios-bridge' });

    const noAuth = await fetch(`${base}/api/invoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: 'ping', args: {} }) });
    assert.equal(noAuth.status, 401);

    const wrongPair = await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: info.pairCode === '000000' ? '000001' : '000000' }) });
    assert.equal(wrongPair.status, 401);
    const paired = await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: info.pairCode }) }).then(r => r.json());
    assert.equal(paired.ok, true);
    assert.equal(paired.token, info.token);

    const config = await fetch(`${base}/__host/config`).then(r => r.json());
    assert.equal(config.token, info.token);

    hostEvents = sseReader(await fetch(`${base}/__host/stream`));
    const ready = await hostEvents.next();
    assert.equal(ready.type, 'ready');
    const healthAfter = await (await fetch(`${base}/health`)).json();
    assert.equal(healthAfter.hostConnected, true);

    const badClient = await fetch(`${base}/api/events?token=wrong&clientId=c1`);
    assert.equal(badClient.status, 401);

    clientEvents = sseReader(await fetch(`${base}/api/events?token=${encodeURIComponent(info.token)}&clientId=c1`));
    assert.deepEqual(await clientEvents.next(), { type: 'status', hostConnected: true });

    const subRes = await fetch(`${base}/api/subscriptions`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ clientId: 'c1', events: ['agent-stream'] }),
    });
    assert.equal(subRes.status, 200);
    const sync = await hostEvents.next();
    assert.equal(sync.type, 'sync-events');
    assert.deepEqual(sync.events, ['agent-stream']);

    const invokePromise = fetch(`${base}/api/invoke`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ cmd: 'stock_quote', args: { code: 'sh600519' } }),
    }).then(r => r.json());
    const req = await hostEvents.next();
    assert.equal(req.type, 'invoke');
    assert.equal(req.cmd, 'stock_quote');
    assert.deepEqual(req.args, { code: 'sh600519' });
    await fetch(`${base}/__host/response`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: req.requestId, result: { ok: true, data: { price: 1500 } } }),
    });
    assert.deepEqual(await invokePromise, { ok: true, data: { price: 1500 } });

    await fetch(`${base}/__host/event`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'agent-stream', payload: { chunk: '你好' } }),
    });
    assert.deepEqual(await clientEvents.next(), { type: 'event', event: 'agent-stream', payload: { chunk: '你好' } });

    await fetch(`${base}/__host/event`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'other-event', payload: { secret: 1 } }),
    });

    const html = await fetch(`${base}/`).then(r => r.text());
    assert.match(html, /<script src="\/bridge-client\.js"><\/script>/);
    const range = await fetch(`${base}/assets/demo.mp4`, { headers: { Range: 'bytes=2-5' } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), '2345');

    await hostEvents.close();
    await fetch(`${base}/__host/disconnect`, { method: 'POST' });
    const offline = await fetch(`${base}/api/invoke`, { method: 'POST', headers: auth, body: JSON.stringify({ cmd: 'ping', args: {} }) });
    assert.equal(offline.status, 503);
  } finally {
    try { await clientEvents?.close(); } catch {}
    child.kill();
    fs.rmSync(srv.tmp, { recursive: true, force: true });
  }
});
