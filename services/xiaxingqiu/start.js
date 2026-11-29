#!/usr/bin/env node
// 一键启动脚本 —— 同时拉起前端 (Vite, :51888) 和后端 (Express, :3000)
//
// 用法:
//   node start.js          开发模式（默认）：前端热更新 + 后端 API 代理
//   node start.js --prod   生产模式：先构建前端，再单端口 :3000 托管
//   node start.js --no-open  禁止自动打开浏览器
//
// 行为:
//  - 首次运行若缺少 node_modules 会自动 npm install
//  - 两个子进程的输出按行加 [vite] / [server] 前缀，便于区分
//  - 任意一端异常退出则关闭另一端并退出
//  - Ctrl+C 优雅关闭全部子进程（Windows 用 taskkill /T 树杀）
'use strict';

const { spawn, spawnSync, exec } = require('child_process');
const path = require('path');
const fs = require('fs');

const isWin = process.platform === 'win32';
const ROOT = __dirname;
const argv = process.argv.slice(2);
const prodMode = argv.includes('--prod');
const noOpen = argv.includes('--no-open');
const NPM = isWin ? 'npm.cmd' : 'npm';

const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const FRONTEND_URL = 'http://127.0.0.1:51888';
const BACKEND_URL = 'http://localhost:3000';

// ---- 工具 ----
function tag(label, msg) {
  // 青色前缀，普通文字内容，避免吞掉子进程本身的彩色输出
  console.log(`\x1b[36m[${label}]\x1b[0m ${msg}`);
}

function ensureDeps() {
  if (fs.existsSync(path.join(ROOT, 'node_modules')) && fs.existsSync(VITE_BIN)) return;
  tag('setup', '未检测到 node_modules，自动执行 npm install（仅首次）…');
  // Windows 上 npm 实为 npm.cmd：Node 的 2024 安全加固（CVE-2024-27980，18.20.2 / 20.12.2 /
  // 21.7.3 / 22 起）禁止直接 spawn .cmd/.bat——不经 shell 会报 EINVAL，npm 根本没跑起来；
  // 而 spawn 失败时 r.status 是 null、真相在 r.error，不打印它就只剩一句「失败」无从判断。
  // 命令串是固定字面量（无用户输入拼接），经 shell 执行没有注入面。
  const r = spawnSync(`${NPM} install`, { cwd: ROOT, stdio: 'inherit', shell: true });
  if (r.status !== 0) {
    tag('setup', `npm install 失败${r.error ? `（${r.error.code || r.error.message}）` : ''}，请手动运行 npm install 后重试`);
    process.exit(1);
  }
}

/** 启动一个子进程，按行带前缀转发 stdout/stderr */
function startProc(label, cmd, args, opts = {}) {
  const p = spawn(cmd, args, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    detached: !isWin, // Unix: 独立进程组，便于整组杀掉；Windows 不需要
    ...opts,
  });
  let buf = '';
  const onChunk = (chunk) => {
    buf += chunk.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      tag(label, line);
      onLine(label, line);
    }
  };
  p.stdout.on('data', onChunk);
  p.stderr.on('data', onChunk);
  p.on('exit', (code, sig) => tag(label, `进程退出 (code=${code}, signal=${sig})`));
  return p;
}

let browserOpened = false;
function onLine(label, line) {
  // Vite 就绪后会打印含 127.0.0.1:51888 的行，此时自动打开浏览器
  if (!noOpen && !browserOpened && label === 'vite' && /127\.0\.0\.1:51888/.test(line)) {
    browserOpened = true;
    openBrowser(FRONTEND_URL);
  }
}

function openBrowser(url) {
  const cmd = isWin
    ? `start "" "${url}"`
    : process.platform === 'darwin'
      ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

/** 杀掉子进程及其后代（Windows 树杀 / Unix 进程组信号） */
function killTree(p) {
  if (!p || p.exitCode !== null || p.signalCode) return;
  try {
    if (isWin) spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-p.pid, 'SIGTERM');
  } catch (_) {
    try { p.kill('SIGKILL'); } catch { /* 已退出 */ }
  }
}

/** 任一进程退出即关停全部；Ctrl+C 优雅退出 */
function wireShutdown(procs) {
  let exiting = false;
  const shutdown = (reason) => {
    if (exiting) return;
    exiting = true;
    tag('start', reason || '正在关闭所有服务…');
    for (const p of procs) killTree(p);
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', () => shutdown('收到 Ctrl+C，正在关闭服务…'));
  process.on('SIGTERM', () => shutdown('收到 SIGTERM，正在关闭服务…'));
  for (const p of procs) {
    p.on('exit', (code) => {
      if (code !== 0 && code !== null) shutdown(`子进程异常退出 (code=${code})，关闭其余服务。`);
    });
  }
}

// ---- 启动 ----
ensureDeps();

if (prodMode) {
  // 生产模式：构建后由 server.js 单端口托管静态资源 + API
  tag('build', '生产模式：先构建前端…');
  // 同 ensureDeps：npm.cmd 必须经 shell 启动，否则 EINVAL
  const r = spawnSync(`${NPM} run build`, { cwd: ROOT, stdio: 'inherit', shell: true });
  if (r.status !== 0) {
    tag('build', `构建失败${r.error ? `（${r.error.code || r.error.message}）` : ''}，终止。`);
    process.exit(1);
  }
  tag('build', `构建完成，启动单端口服务 ${BACKEND_URL}`);
  const server = startProc('server', 'node', ['server.js']);
  if (!noOpen) setTimeout(() => openBrowser(BACKEND_URL), 1200);
  wireShutdown([server]);
} else {
  // 开发模式：Vite 热更新 (51888) + Express 后端 (3000)
  // Vite 已配好 /api /auth /oss-upload → :3000 代理，前端无需感知后端端口
  tag('start', `开发模式：前端 ${FRONTEND_URL}  +  后端 ${BACKEND_URL}`);
  tag('start', '前端已自动代理 /api /auth /oss-upload → 后端 :3000');
  const server = startProc('server', 'node', ['server.js']);
  const vite = startProc('vite', 'node', [VITE_BIN]);
  // 兜底：若 5s 内没捕获到 vite 就绪行，仍尝试打开浏览器
  if (!noOpen) {
    setTimeout(() => {
      if (!browserOpened) { browserOpened = true; openBrowser(FRONTEND_URL); }
    }, 5000);
  }
  wireShutdown([server, vite]);
}
