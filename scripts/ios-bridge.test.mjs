import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function startServer(port = 0) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goldearth-bridge-'));
    const dist = path.join(tmp, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><title>t</title></head><body>app</body></html>');
    fs.writeFileSync(path.join(dist, 'bridge-client.js'), 'window.__testBridge=1;');
    fs.writeFileSync(path.join(dist, 'assets', 'demo.mp4'), Buffer.from('0123456789'));
    const pythonBin = process.env.PYTHON || 'python';
    const child = spawn(pythonBin, [path.join(root, 'scripts/ios_bridge.py'), '--host', '127.0.0.1', '--port', String(port), '--dist', dist, '--state-dir', tmp, '--quiet'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let settled = false;
    let text = '';
    let errText = '';
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`server start timeout: ${text} ${errText}`));
    }, 8000);
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.stdout.on('data', chunk => {
      text += chunk.toString();
      const line = text.split(/\r?\n/).find(l => l.trim().startsWith('{'));
      if (!line || settled) return;
      settled = true;
      clearTimeout(timer);
      const info = JSON.parse(line);
      resolve({ child, tmp, dist, info, base: `http://127.0.0.1:${info.port}` });
    });
    child.stderr.on('data', chunk => { errText += chunk.toString(); });
    child.on('exit', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}): ${errText}`));
    });
  });
}

function httpRequest(base, method, urlPath, { headers = {}, body, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const rawBody = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const finalHeaders = { Connection: 'close', ...headers };
    if (rawBody !== undefined && finalHeaders['Content-Length'] === undefined) finalHeaders['Content-Length'] = Buffer.byteLength(rawBody);
    const u = new URL(urlPath.startsWith('http') ? urlPath : base + urlPath);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: finalHeaders, agent: false, timeout: timeoutMs }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, text: () => buf.toString('utf8'), json: () => JSON.parse(buf.toString('utf8')) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('HTTP request timeout')));
    req.on('error', reject);
    if (rawBody !== undefined) req.write(rawBody);
    req.end();
  });
}

function openSse(base, urlPath) {
  const u = new URL(base + urlPath);
  const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', agent: false, timeout: 15000 });
  return new Promise((resolve, reject) => {
    req.on('error', err => {
      if (req._endedCleanly) return;
      reject(err);
    });
    req.on('response', res => {
      if (res.statusCode !== 200) { req.destroy(); reject(new Error(`SSE status ${res.statusCode}`)); return; }
      let buffer = '';
      const items = [];
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const line = block.split(/\r?\n/).find(l => l.startsWith('data:'));
          if (!line) continue;
          const data = JSON.parse(line.slice(5).trim());
          if (waiters.length) waiters.shift().resolve(data);
          else items.push(data);
        }
      });
      resolve({
        next(timeoutMs = 5000) {
          if (items.length) return Promise.resolve(items.shift());
          return new Promise((resNext, rejNext) => {
            const timer = setTimeout(() => rejNext(new Error('SSE item timeout')), timeoutMs);
            waiters.push({ resolve: value => { clearTimeout(timer); resNext(value); } });
          });
        },
        async close() {
          req._endedCleanly = true;
          req.destroy();
          res.destroy();
        },
      });
    });
    req.end();
  });
}

test('bridge server_bind never performs reverse DNS via getfqdn', async () => {
  const code = `
import socket, sys
sys.path.insert(0, ${JSON.stringify(path.join(root, 'scripts'))})
import ios_bridge
socket.getfqdn = lambda *a, **k: (_ for _ in ()).throw(AssertionError('getfqdn called'))
from pathlib import Path
s = ios_bridge.BridgeState(Path('${(os.tmpdir() + '/ge-fqdn-test').replace(/\\/g, '/')}/dist'), Path('${(os.tmpdir() + '/ge-fqdn-state').replace(/\\/g, '/')}/st'))
srv = ios_bridge.make_server('127.0.0.1', 0, s, True)
print('ok', srv.server_address[1])
srv.server_close()
`;
  const py = process.env.PYTHON || 'python';
  const r = await new Promise((resolve, reject) => {
    const p = spawn(py, ['-c', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', c => out += c);
    p.stderr.on('data', c => err += c);
    p.on('error', reject);
    p.on('exit', code => resolve({ code, out, err }));
  });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ok \d+/m);
});

test('iOS bridge authenticates clients, routes commands and forwards filtered events', { timeout: 20000 }, async () => {
  const srv = await startServer();
  const { info, base, child } = srv;
  const auth = { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' };
  let hostEvents, clientEvents;
  try {
    const healthBefore = (await httpRequest(base, 'GET', '/health')).json();
    assert.deepEqual(healthBefore, { ok: true, hostConnected: false, service: 'goldearth-ios-bridge' });

    const noAuth = await httpRequest(base, 'POST', '/api/invoke', { headers: { 'Content-Type': 'application/json' }, body: { cmd: 'ping', args: {} } });
    assert.equal(noAuth.status, 401);

    const wrongPair = await httpRequest(base, 'POST', '/api/pair', { headers: { 'Content-Type': 'application/json' }, body: { code: info.pairCode === '000000' ? '000001' : '000000' } });
    assert.equal(wrongPair.status, 401);
    const paired = (await httpRequest(base, 'POST', '/api/pair', { headers: { 'Content-Type': 'application/json' }, body: { code: info.pairCode } })).json();
    assert.equal(paired.ok, true);
    assert.equal(paired.token, info.token);

    const config = (await httpRequest(base, 'GET', '/__host/config')).json();
    assert.equal(config.token, info.token);

    hostEvents = await openSse(base, '/__host/stream');
    const ready = await hostEvents.next();
    assert.equal(ready.type, 'ready');
    assert.equal((await httpRequest(base, 'GET', '/health')).json().hostConnected, true);

    const badClient = await httpRequest(base, 'GET', '/api/events?token=wrong&clientId=c1');
    assert.equal(badClient.status, 401);

    clientEvents = await openSse(base, `/api/events?token=${encodeURIComponent(info.token)}&clientId=c1`);
    assert.deepEqual(await clientEvents.next(), { type: 'status', hostConnected: true });

    assert.equal((await httpRequest(base, 'POST', '/api/subscriptions', {
      headers: auth, body: { clientId: 'c1', events: ['agent-stream'] },
    })).status, 200);
    const sync = await hostEvents.next();
    assert.equal(sync.type, 'sync-events');
    assert.deepEqual(sync.events, ['agent-stream']);

    const invokePromise = httpRequest(base, 'POST', '/api/invoke', {
      headers: auth, body: { cmd: 'stock_quote', args: { code: 'sh600519' } }, timeoutMs: 10000,
    }).then(r => r.json());
    const req = await hostEvents.next();
    assert.equal(req.type, 'invoke');
    assert.equal(req.cmd, 'stock_quote');
    assert.deepEqual(req.args, { code: 'sh600519' });
    await httpRequest(base, 'POST', '/__host/response', {
      body: { requestId: req.requestId, result: { ok: true, data: { price: 1500 } } },
    });
    assert.deepEqual(await invokePromise, { ok: true, data: { price: 1500 } });

    await httpRequest(base, 'POST', '/__host/event', { body: { event: 'agent-stream', payload: { chunk: '你好' } } });
    assert.deepEqual(await clientEvents.next(), { type: 'event', event: 'agent-stream', payload: { chunk: '你好' } });

    assert.match((await httpRequest(base, 'GET', '/')).text(), /<script src="\/bridge-client\.js"><\/script>/);
    const range = await httpRequest(base, 'GET', '/assets/demo.mp4', { headers: { Range: 'bytes=2-5' } });
    assert.equal(range.status, 206);
    assert.equal(range.text(), '2345');

    await hostEvents.close();
    hostEvents = null;
    await httpRequest(base, 'POST', '/__host/disconnect');
    const offline = await httpRequest(base, 'POST', '/api/invoke', { headers: auth, body: { cmd: 'ping', args: {} } });
    assert.equal(offline.status, 503);
  } finally {
    if (clientEvents) await clientEvents.close();
    if (hostEvents) await hostEvents.close();
    const exited = new Promise(r => child.once('exit', r));
    child.kill('SIGKILL');
    await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
    fs.rmSync(srv.tmp, { recursive: true, force: true });
  }
});
