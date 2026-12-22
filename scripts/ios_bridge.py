#!/usr/bin/env python3
"""LAN bridge between the GoldEarth iOS client and the running desktop Tauri app."""

from __future__ import annotations

import argparse
import hmac
import json
import mimetypes
import os
import queue
import secrets
import socket
import socketserver
import threading
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/wasm", ".wasm")

MAX_BODY = 32 * 1024 * 1024
PAIR_WINDOW_SECONDS = 300
PAIR_MAX_FAILURES = 5


def lan_ipv4_addresses(timeout: float = 1.0) -> list[str]:
    found: set[str] = set()

    def collect() -> None:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.connect(("192.0.2.1", 80))
                ip = sock.getsockname()[0]
                if ip and not ip.startswith("127."):
                    found.add(ip)
        except OSError:
            pass
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                ip = info[4][0]
                if not ip.startswith("127."):
                    found.add(ip)
        except OSError:
            pass

    worker = threading.Thread(target=collect, daemon=True)
    worker.start()
    worker.join(timeout=timeout)
    return sorted(found, key=lambda ip: (not ip.startswith("192.168."), ip))


class BridgeState:
    def __init__(self, dist_dir: Path, state_dir: Path) -> None:
        self.dist_dir = dist_dir.resolve()
        self.state_dir = state_dir.resolve()
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.host_queue: queue.Queue | None = None
        self.host_session: str | None = None
        self.host_queues: list[queue.Queue] = []
        self.client_queues: dict[str, set[queue.Queue]] = defaultdict(set)
        self.client_events: dict[str, set[str]] = {}
        self.subscribed_events: set[str] = set()
        self.pending: dict[str, queue.Queue] = {}
        self.pair_failures: dict[str, list[float]] = defaultdict(list)

        token_file = self.state_dir / "ios-bridge-token.json"
        token = secrets.token_urlsafe(24)
        pair_code = f"{secrets.randbelow(1_000_000):06d}"
        if token_file.exists():
            try:
                saved = json.loads(token_file.read_text(encoding="utf-8"))
                if isinstance(saved.get("token"), str) and len(saved["token"]) >= 24:
                    token = saved["token"]
                if isinstance(saved.get("pairCode"), str) and len(saved["pairCode"]) == 6 and saved["pairCode"].isdigit():
                    pair_code = saved["pairCode"]
            except (OSError, ValueError):
                pass
        self.token = token
        self.pair_code = pair_code
        self._write_private_json(token_file, {"token": token, "pairCode": pair_code})

    @staticmethod
    def _write_private_json(path: Path, value: dict) -> None:
        path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    def verify_token(self, token: str | None) -> bool:
        return bool(token) and hmac.compare_digest(token, self.token)

    def verify_pair_code(self, ip: str, code: str) -> tuple[int, str | None]:
        now = time.time()
        with self.lock:
            recent = [t for t in self.pair_failures[ip] if now - t < PAIR_WINDOW_SECONDS]
            if len(recent) >= PAIR_MAX_FAILURES:
                self.pair_failures[ip] = recent
                return 429, "尝试次数过多，请 5 分钟后再试"
            if hmac.compare_digest(code.strip(), self.pair_code):
                self.pair_failures.pop(ip, None)
                return 200, self.token
            recent.append(now)
            self.pair_failures[ip] = recent
            return 401, "配对码不正确"

    def active_host_queue(self) -> queue.Queue | None:
        with self.lock:
            return self.host_queue if self.host_session is not None else None

    def host_connected(self) -> bool:
        return self.active_host_queue() is not None

    def attach_host(self) -> tuple[str, queue.Queue]:
        q: queue.Queue = queue.Queue(maxsize=500)
        session = uuid.uuid4().hex
        with self.lock:
            self.host_session = session
            self.host_queue = q
            self.host_queues = [q]
        self.broadcast_status()
        return session, q

    def detach_host(self, session: str) -> None:
        with self.lock:
            if self.host_session != session:
                return
            self.host_session = None
            self.host_queue = None
            pending = list(self.pending.values())
            self.pending.clear()
        for p in pending:
            _offer(p, {"ok": False, "error": "电脑端桌面应用连接已断开"})
        self.broadcast_status()

    def sync_host_subscriptions(self) -> None:
        with self.lock:
            merged = sorted(set().union(*self.client_events.values())) if self.client_events else []
            self.subscribed_events = set(merged)
            hq = self.host_queue if self.host_session else None
        if hq is not None:
            _offer(hq, {"type": "sync-events", "events": merged})

    def set_client_events(self, client_id: str, events: list[str]) -> None:
        clean = {str(e) for e in events if isinstance(e, str) and 0 < len(e) <= 200}
        with self.lock:
            self.client_events[client_id] = clean
        self.sync_host_subscriptions()

    def attach_client(self, client_id: str) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=500)
        with self.lock:
            self.client_queues[client_id].add(q)
        _offer(q, {"type": "status", "hostConnected": self.host_connected()})
        return q

    def detach_client(self, client_id: str, q: queue.Queue) -> None:
        changed = False
        with self.lock:
            group = self.client_queues.get(client_id)
            if group is not None:
                group.discard(q)
                if not group:
                    self.client_queues.pop(client_id, None)
                    if client_id in self.client_events:
                        self.client_events.pop(client_id, None)
                        changed = True
        if changed:
            self.sync_host_subscriptions()

    def broadcast_status(self) -> None:
        msg = {"type": "status", "hostConnected": self.host_connected()}
        with self.lock:
            queues = [q for group in self.client_queues.values() for q in group]
        for q in queues:
            _offer(q, msg)

    def publish_host_event(self, event: str, payload: object) -> None:
        if not event or len(event) > 200:
            return
        msg = {"type": "event", "event": event, "payload": payload}
        with self.lock:
            queues = [
                q
                for cid, group in self.client_queues.items()
                if event in self.client_events.get(cid, set())
                for q in group
            ]
        for q in queues:
            _offer(q, msg)

    def dispatch_invoke(self, cmd: str, args: dict, timeout: float) -> tuple[int, dict]:
        hq = self.active_host_queue()
        if hq is None:
            return HTTPStatus.SERVICE_UNAVAILABLE, {
                "ok": False,
                "error": "未连接到电脑端 GoldEarth：请保持桌面应用打开并运行桥接服务",
            }
        request_id = uuid.uuid4().hex
        result_q: queue.Queue = queue.Queue(maxsize=1)
        with self.lock:
            if self.host_session is None:
                return HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": "电脑端连接已断开"}
            self.pending[request_id] = result_q
        _offer(hq, {"type": "invoke", "requestId": request_id, "cmd": cmd, "args": args})
        try:
            result = result_q.get(timeout=timeout)
            return HTTPStatus.OK, result
        except queue.Empty:
            return HTTPStatus.GATEWAY_TIMEOUT, {"ok": False, "error": f"电脑端执行超时（{int(timeout)} 秒）"}
        finally:
            with self.lock:
                self.pending.pop(request_id, None)

    def resolve_result(self, request_id: str, body: dict) -> bool:
        with self.lock:
            result_q = self.pending.get(request_id)
        if result_q is None:
            return False
        _offer(result_q, body)
        return True

    def lan_urls(self, port: int) -> list[str]:
        return [f"http://{ip}:{port}" for ip in lan_ipv4_addresses()]


def _offer(q: queue.Queue, item: dict) -> None:
    try:
        q.put_nowait(item)
    except queue.Full:
        pass


class BridgeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "GoldEarthIOSBridge/1.0"

    @property
    def state(self) -> BridgeState:
        return self.server.bridge_state  # type: ignore[attr-defined]

    def log_message(self, fmt: str, *args: object) -> None:
        if getattr(self.server, "quiet", False):  # type: ignore[attr-defined]
            return
        clean_args = tuple(str(a).replace(self.state.token, "***") for a in args)
        super().log_message(fmt, *clean_args)

    def is_loopback(self) -> bool:
        ip = self.client_address[0]
        return ip == "::1" or ip.startswith("127.")

    def cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")

    def send_json(self, status: int, body: dict, cache: str = "no-store") -> None:
        raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", cache)
        if status >= 400:
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self) -> dict | None:
        length_raw = self.headers.get("Content-Length")
        try:
            length = int(length_raw or "0")
        except ValueError:
            self.send_json(400, {"ok": False, "error": "非法 Content-Length"})
            return None
        if length <= 0 or length > MAX_BODY:
            self.send_json(413 if length > MAX_BODY else 400, {"ok": False, "error": "请求体大小不合法"})
            return None
        raw = self.rfile.read(length)
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self.send_json(400, {"ok": False, "error": "JSON 解析失败"})
            return None
        if not isinstance(value, dict):
            self.send_json(400, {"ok": False, "error": "请求体必须是 JSON 对象"})
            return None
        return value

    def token_from(self, query: dict[str, list[str]]) -> str | None:
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return auth[7:].strip()
        values = query.get("token")
        return values[0] if values else None

    def require_token(self, query: dict[str, list[str]]) -> bool:
        if self.state.verify_token(self.token_from(query)):
            return True
        self.send_json(401, {"ok": False, "error": "访问令牌无效，请重新扫码或输入配对码"})
        return False

    def handle_one_request(self) -> None:
        try:
            super().handle_one_request()
        except (ConnectionResetError, BrokenPipeError, TimeoutError):
            self.close_connection = True

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        if path == "/health":
            self.send_json(200, {"ok": True, "hostConnected": self.state.host_connected(), "service": "goldearth-ios-bridge"})
            return
        if path == "/__host/config":
            if not self.is_loopback():
                self.send_json(403, {"ok": False, "error": "仅限本机桌面端"})
                return
            self.send_json(200, {"token": self.state.token, "port": self.server.server_address[1]})
            return
        if path == "/__host/stream":
            if not self.is_loopback():
                self.send_json(403, {"ok": False, "error": "仅限本机桌面端"})
                return
            self.stream_host()
            return
        if path == "/api/events":
            if not self.require_token(query):
                return
            client_id = (query.get("clientId") or [uuid.uuid4().hex])[0][:80]
            self.stream_client(client_id)
            return
        if path == "/api/file":
            if not self.require_token(query):
                return
            raw_file = query.get("path", [""])[0]
            candidate = Path(raw_file).resolve() if raw_file else None
            allowed = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".mp4", ".mov", ".mp3", ".wav", ".m4a", ".ogg", ".pdf"}
            if candidate is None or candidate.suffix.lower() not in allowed or not candidate.is_file():
                self.send_json(404, {"ok": False, "error": "媒体文件不存在或格式不支持"})
                return
            self.serve_media(candidate)
            return
        if path.startswith("/api/") or path.startswith("/__host/"):
            self.send_json(404, {"ok": False, "error": "未知接口"})
            return
        self.serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if path in ("/__host/response", "/__host/event", "/__host/disconnect"):
            if not self.is_loopback():
                self.send_json(403, {"ok": False, "error": "仅限本机桌面端"})
                return
            if path == "/__host/disconnect":
                with self.state.lock:
                    session = self.state.host_session
                if session:
                    self.state.detach_host(session)
                self.send_json(200, {"accepted": True})
                return
            body = self.read_json()
            if body is None:
                return
            if path == "/__host/response":
                req_id = str(body.get("requestId") or "")
                found = self.state.resolve_result(req_id, body.get("result") if isinstance(body.get("result"), dict) else {"ok": False, "error": "桌面端返回格式错误"})
                self.send_json(200, {"accepted": found})
            else:
                event = str(body.get("event") or "")
                self.state.publish_host_event(event, body.get("payload"))
                self.send_json(200, {"accepted": True})
            return

        if path == "/api/pair":
            body = self.read_json()
            if body is None:
                return
            status, result_or_error = self.state.verify_pair_code(self.client_address[0], str(body.get("code") or ""))
            if status == 200 and result_or_error:
                self.send_json(status, {"ok": True, "token": result_or_error})
            else:
                self.send_json(status, {"ok": False, "error": result_or_error})
            return

        if not self.require_token(parse_qs(parsed.query)):
            return
        body = self.read_json()
        if body is None:
            return
        if path == "/api/invoke":
            cmd = body.get("cmd")
            args = body.get("args") or {}
            if not isinstance(cmd, str) or not cmd or len(cmd) > 160 or not isinstance(args, dict):
                self.send_json(400, {"ok": False, "error": "命令参数不合法"})
                return
            timeout = min(600.0, max(1.0, float(body.get("timeoutSeconds") or 180)))
            status, result = self.state.dispatch_invoke(cmd, args, timeout)
            self.send_json(status, result)
        elif path in ("/api/subscriptions", "/api/subscribe", "/api/unsubscribe"):
            client_id = str(body.get("clientId") or "")[:80]
            if not client_id:
                self.send_json(400, {"ok": False, "error": "缺少 clientId"})
                return
            if path == "/api/subscriptions":
                events = body.get("events") if isinstance(body.get("events"), list) else []
            elif path == "/api/subscribe":
                event = str(body.get("event") or "")
                with self.state.lock:
                    current = set(self.state.client_events.get(client_id, set()))
                events = sorted(current | {event})
            else:
                event = str(body.get("event") or "")
                with self.state.lock:
                    current = set(self.state.client_events.get(client_id, set()))
                current.discard(event)
                events = sorted(current)
            self.state.set_client_events(client_id, [str(e) for e in events])
            self.send_json(200, {"ok": True})
        else:
            self.send_json(404, {"ok": False, "error": "未知接口"})

    def start_sse(self) -> None:
        self.send_response(200)
        self.cors_headers()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

    def write_sse(self, data: dict | None = None, comment: str | None = None) -> None:
        if comment is not None:
            raw = f": {comment}\n\n".encode("utf-8")
        else:
            raw = f"data: {json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n\n".encode("utf-8")
        self.wfile.write(raw)
        self.wfile.flush()

    def stream_host(self) -> None:
        session, q = self.state.attach_host()
        self.start_sse()
        with self.state.lock:
            initial_events = sorted(self.state.subscribed_events)
        try:
            self.write_sse({"type": "ready", "events": initial_events})
            while True:
                with self.state.lock:
                    if self.state.host_session != session:
                        break
                try:
                    item = q.get(timeout=15)
                    self.write_sse(item)
                except queue.Empty:
                    self.write_sse(comment="ping")
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.state.detach_host(session)
            self.close_connection = True

    def stream_client(self, client_id: str) -> None:
        q = self.state.attach_client(client_id)
        self.start_sse()
        try:
            while True:
                try:
                    item = q.get(timeout=15)
                    self.write_sse(item)
                except queue.Empty:
                    self.write_sse(comment="ping")
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.state.detach_client(client_id, q)
            self.close_connection = True

    def serve_static(self, raw_path: str) -> None:
        rel = unquote(raw_path).lstrip("/")
        if rel == "" or not Path(rel).suffix:
            rel = "index.html"
        candidate = (self.state.dist_dir / rel).resolve()
        if rel == "bridge-client.js":
            public_script = (self.state.dist_dir.parent / "public" / "bridge-client.js").resolve()
            if public_script.is_file():
                candidate = public_script
        if rel != "bridge-client.js" and not candidate.is_relative_to(self.state.dist_dir):
            self.send_json(404, {"ok": False, "error": "静态资源不存在"})
            return
        if not candidate.is_file():
            self.send_json(404, {"ok": False, "error": "静态资源不存在"})
            return
        if candidate.name == "index.html":
            text = candidate.read_text(encoding="utf-8")
            tag = '<script src="/bridge-client.js"></script>'
            if tag not in text:
                text = text.replace("<head>", "<head>\n    " + tag, 1)
            data = text.encode("utf-8")
            self.send_response(200)
            self.cors_headers()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)
            return
        self.serve_media(candidate)

    def serve_media(self, candidate: Path) -> None:
        content_type = mimetypes.guess_type(str(candidate))[0] or "application/octet-stream"
        if content_type.startswith("text/") or content_type in ("application/javascript", "application/json", "image/svg+xml"):
            content_type += "; charset=utf-8"
        size = candidate.stat().st_size
        start, end, status = 0, size - 1, 200
        range_header = self.headers.get("Range", "")
        if range_header.startswith("bytes="):
            try:
                left, right = range_header[6:].split("-", 1)
                start = int(left) if left else 0
                end = min(size - 1, int(right) if right else size - 1)
                if start < 0 or start > end or start >= size:
                    raise ValueError
                status = 206
            except ValueError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        self.send_response(status)
        self.cors_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "public, max-age=31536000" if "assets" in candidate.parts else "no-cache")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        remaining = end - start + 1
        try:
            with candidate.open("rb") as fh:
                fh.seek(start)
                while remaining > 0:
                    chunk = fh.read(min(1024 * 256, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            self.close_connection = True


class BridgeHTTPServer(ThreadingHTTPServer):
    def server_bind(self) -> None:
        socketserver.TCPServer.server_bind(self)
        self.server_name = "localhost"
        self.server_port = self.server_address[1]


def make_server(host: str, port: int, state: BridgeState, quiet: bool = False) -> ThreadingHTTPServer:
    server = BridgeHTTPServer((host, port), BridgeHandler)
    server.daemon_threads = True
    server.bridge_state = state  # type: ignore[attr-defined]
    server.quiet = quiet  # type: ignore[attr-defined]
    return server


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="GoldEarth iOS LAN bridge")
    parser.add_argument("--host", default=os.environ.get("GOLDEARTH_BRIDGE_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("GOLDEARTH_BRIDGE_PORT", "17890")))
    parser.add_argument("--dist", type=Path, default=Path(os.environ.get("GOLDEARTH_BRIDGE_DIST", str(repo_root / "app" / "dist"))))
    parser.add_argument("--state-dir", type=Path, default=Path(os.environ.get("GOLDEARTH_BRIDGE_STATE_DIR", str(repo_root / ".runlogs"))))
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    state = BridgeState(args.dist, args.state_dir)
    server = make_server(args.host, args.port, state, args.quiet)
    port = server.server_address[1]
    info = {
        "pid": os.getpid(),
        "port": port,
        "token": state.token,
        "pairCode": state.pair_code,
        "urls": state.lan_urls(port),
        "dist": str(state.dist_dir),
        "startedAt": datetime.now(timezone.utc).isoformat(),
    }
    (args.state_dir.resolve() / "ios-bridge.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False), flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
