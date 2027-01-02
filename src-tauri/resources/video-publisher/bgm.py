from __future__ import annotations

import os
import math
import re
import shutil
import json
import subprocess
import time
from pathlib import Path
from typing import Any

from common import data_dir, log
from music_rotation import (
    compact,
    envelope_fingerprint,
    fingerprints_match,
    rank_songs,
    recent_output_paths,
    recent_uploads,
)

TAG = "douyin-upload"
CREATOR_REFERER = "https://creator.douyin.com/creator-micro/content/upload"
MUSIC_BASE = "https://creator.douyin.com/web/api/media/music"
DEFAULT_HOT_CATEGORY = "7088298745502646280"
ORIGINAL_KEYWORDS = {"原声", "无", "保留原声", "原始音轨", "none", "off", "keep", "original"}


def is_original_keyword(keyword: str) -> bool:
    return (keyword or "").strip().lower() in ORIGINAL_KEYWORDS


def _norm_song(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    if isinstance(raw.get("music_info"), dict):
        merged = dict(raw["music_info"])
        for key, value in raw.items():
            merged.setdefault(key, value)
        raw = merged
    mid = str(raw.get("music_id") or raw.get("mid") or raw.get("id") or "").strip()
    name = str(raw.get("music_name") or raw.get("title") or raw.get("name") or "").strip()
    author = str(raw.get("music_author") or raw.get("author") or raw.get("author_name") or "").strip()
    count = raw.get("user_count", raw.get("use_count", raw.get("usage_count", 0)))
    try:
        users = int(count or 0)
    except Exception:
        users = 0
    play = raw.get("play_url") or raw.get("playUrl")
    if isinstance(play, dict):
        urls = play.get("url_list") or play.get("urlList") or []
        play_url = urls[0] if urls else ""
    else:
        play_url = play if isinstance(play, str) else ""
    if not name or not mid or not play_url:
        return None
    return {
        "music_id": mid or f"{name}-{author}",
        "music_name": name,
        "music_author": author,
        "user_count": users,
        "play_url": play_url,
    }


def _extract_songs(payload: Any) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []

    def visit(node: Any) -> None:
        if isinstance(node, dict):
            norm = _norm_song(node)
            if norm:
                found.append(norm)
                return
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for item in node:
                visit(item)

    visit(payload)
    unique: dict[str, dict[str, Any]] = {}
    for song in found:
        unique.setdefault(song["music_id"], song)
    return list(unique.values())


def _clean_reason(exc: Any) -> str:
    text = " ".join(str(exc).split())
    return text.split("Call log:")[0].strip()[:160] or "网络请求超时"


def _request_json(source: Any, url: str, params: dict[str, Any] | None) -> Any:
    from urllib.parse import urlencode

    qs = urlencode(params or {})
    full_url = f"{url}?{qs}" if qs else url
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            if hasattr(source, "evaluate"):
                return source.evaluate(
                    r"""async ({url, timeoutMs}) => {
                        const ctrl = new AbortController();
                        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
                        try {
                            const r = await fetch(url, { credentials: 'include', signal: ctrl.signal });
                            if (!r.ok) throw new Error('HTTP ' + r.status);
                            return await r.json();
                        } finally {
                            clearTimeout(timer);
                        }
                    }""",
                    {"url": full_url, "timeoutMs": 20000},
                )
            api = source.context.request if hasattr(source, "context") else source
            resp = api.get(url, params=params, headers={"Referer": CREATOR_REFERER}, timeout=20000)
            return resp.json()
        except Exception as exc:
            last_error = exc
            log(TAG, f"热门榜请求第 {attempt + 1} 次未成功：{_clean_reason(exc)}")
            if attempt < 2:
                time.sleep(2.0)

    if hasattr(source, "evaluate"):
        try:
            api = source.context.request
            resp = api.get(url, params=params, headers={"Referer": CREATOR_REFERER}, timeout=20000)
            return resp.json()
        except Exception as exc:
            last_error = exc
    raise RuntimeError(_clean_reason(last_error))


def fetch_hot_songs(source: Any, pages: int = 2) -> list[dict[str, Any]]:
    category_id = DEFAULT_HOT_CATEGORY
    data = _request_json(source, f"{MUSIC_BASE}/category", None)
    if isinstance(data, dict):
        cats = data.get("categories") or []
        for item in cats:
            if isinstance(item, dict) and item.get("type") == "rank" and "热门" in str(item.get("category_name", "")):
                category_id = str(item["category_id"])
                break

    songs: list[dict[str, Any]] = []
    for cursor in range(0, max(1, pages) * 20, 20):
        data = _request_json(
            source,
            f"{MUSIC_BASE}/list",
            {"cursor": cursor, "type": "rank", "count": 20, "category_id": category_id},
        )
        if not isinstance(data, dict):
            break
        if data.get("status_code") not in (None, 0):
            log(TAG, f"热门榜接口返回提示：{data.get('status_msg', data.get('status_code'))}")
            break
        batch = _extract_songs(data.get("songs") or [])
        if not batch:
            break
        songs.extend(batch)
    unique: dict[str, dict[str, Any]] = {}
    for song in songs:
        unique.setdefault(song["music_id"], song)
    result = list(unique.values())
    if not result:
        raise RuntimeError("热门榜接口未返回可用曲目（请检查抖音登录状态）")
    return result


def _keyword_match(song: dict[str, Any], keyword: str) -> bool:
    query = compact(keyword)
    name = compact(song["music_name"])
    author = compact(song.get("music_author"))
    return bool(query and name) and (query in name + author or query in author + name)


def pick_song(songs: list[dict[str, Any]], keyword: str, title: str, desc: str, tags: str) -> tuple[dict[str, Any], bool]:
    if not songs:
        raise ValueError("没有可用曲目")
    if keyword.strip():
        matched = [s for s in songs if _keyword_match(s, keyword)]
        if matched:
            best = max(matched, key=lambda s: (compact(s["music_name"]) == compact(keyword), s.get("user_count", 0)))
            return best, True
        return songs[0], False

    return _automatic_pool(songs, title, desc, tags)[0], False


def _automatic_pool(songs, title, desc, tags):
    return rank_songs(songs, title, desc, tags, recent=recent_uploads(data_dir()),
                      style=os.environ.get("GOLDEARTH_EDIT_STYLE", ""),
                      hint=os.environ.get("GOLDEARTH_BGM_SUGGESTION", ""))


def _search_song_via_ui(page: Any, keyword: str) -> dict[str, Any] | None:
    captured: list[dict[str, Any]] = []

    def on_resp(resp: Any) -> None:
        try:
            if "/music/search" in resp.url.lower():
                captured.extend(_extract_songs(resp.json()))
        except Exception:
            pass

    page.on("response", on_resp)
    try:
        btn = page.locator('[class*="preview-button"]').filter(has_text="添加音乐").first
        if btn.count() and btn.is_visible():
            btn.click(timeout=10000)
        else:
            btn2 = page.locator("button").filter(has_text="添加音乐").first
            if btn2.count():
                btn2.click(timeout=10000)
        box = page.locator('input[placeholder="搜索音乐"]').first
        box.wait_for(state="visible", timeout=15000)
        box.fill(keyword[:40])
        box.press("Enter")
        page.wait_for_timeout(5000)
        return next((s for s in captured if _keyword_match(s, keyword)), None)
    except Exception:
        pass
    finally:
        page.remove_listener("response", on_resp)
        close_music_drawer(page)
    return None


def close_music_drawer(page: Any) -> None:
    try:
        page.keyboard.press("Escape")
        page.wait_for_timeout(500)
        closed = page.evaluate(
            """() => {
                const search = [...document.querySelectorAll('input')].find(e => e.placeholder === '搜索音乐' && (e.offsetWidth || e.offsetHeight));
                if (!search) return true;
                let root = search;
                for (let i = 0; i < 8 && root.parentElement; i++) root = root.parentElement;
                const btns = [...root.querySelectorAll('svg')].map(s => s.parentElement).filter(Boolean);
                const closeBtn = btns.find(b => {
                    const r = b.getBoundingClientRect();
                    const sr = search.getBoundingClientRect();
                    return r.width <= 32 && r.height <= 32 && r.y < sr.y && r.x > sr.x;
                });
                if (closeBtn) { closeBtn.click(); return true; }
                return false;
            }"""
        )
        if not closed:
            page.keyboard.press("Escape")
        page.wait_for_timeout(800)
    except Exception:
        pass


def _ffmpeg_bins() -> tuple[str, str]:
    ffmpeg = os.environ.get("GOLDEARTH_FFMPEG", "").strip() or shutil.which("ffmpeg")
    if not ffmpeg and os.name == "nt":
        local = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft/WinGet/Packages"
        if local.is_dir():
            for pkg in local.glob("Gyan.FFmpeg*"):
                hits = sorted(pkg.glob("ffmpeg-*-essentials_build/bin/ffmpeg.exe"))
                if hits:
                    ffmpeg = str(hits[0])
                    break
    ffmpeg = ffmpeg or "ffmpeg"
    fpath = Path(ffmpeg)
    suffix = ".exe" if os.name == "nt" else ""
    sibling_probe = fpath.with_name(f"ffprobe{suffix}")
    ffprobe = str(sibling_probe) if sibling_probe.is_file() else (shutil.which("ffprobe") or f"ffprobe{suffix}")
    return ffmpeg, ffprobe


def _audio_cache_path(song: dict[str, Any]) -> Path:
    cache_dir = data_dir() / "bgm-cache"
    safe_id = re.sub(r"[^0-9A-Za-z_.-]+", "_", song["music_id"])[:80]
    return cache_dir / f"{safe_id}.m4a"


def _candidate_play_urls(play_url: str) -> list[str]:
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit(play_url)
    hosts = []
    for h in [
        parts.hostname or "",
        "sf6-cdn-tos.douyinstatic.com",
        "sf3-cdn-tos.douyinstatic.com",
        "sf1-cdn-tos.douyinstatic.com",
        "sf11-cdn-tos.douyinstatic.com",
    ]:
        if h and h not in hosts:
            hosts.append(h)
    urls = []
    for h in hosts[:4]:
        netloc = h if not parts.port else f"{h}:{parts.port}"
        urls.append(urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment)))
    return urls


def download_audio(context: Any, song: dict[str, Any], max_urls: int = 4) -> Path:
    target = _audio_cache_path(song)
    if target.is_file() and target.stat().st_size > 20000:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    last_err = ""
    for url in _candidate_play_urls(song["play_url"])[:max_urls]:
        try:
            resp = context.request.get(url, headers={"Referer": CREATOR_REFERER}, timeout=10000)
            body = resp.body() if resp.status == 200 else b""
            if resp.status == 200 and len(body) >= 10000:
                target.write_bytes(body)
                return target
            last_err = f"HTTP {resp.status} from {urlsplit(url).hostname}"
        except Exception as exc:
            last_err = f"{urlsplit(url).hostname}: {_clean_reason(exc)}"
            log(TAG, f"音频镜像节点未连通：{last_err}")
    raise RuntimeError(f"热门 BGM 音频下载失败（{last_err}）")


def measure_audio(ffmpeg: str, path: Path, excerpt: str = "") -> tuple[float, float]:
    """Measure the local excerpt including fades, or an entire encoded output."""
    cmd = [ffmpeg, "-nostdin", "-hide_banner", "-nostats"]
    if excerpt:
        cmd += ["-stream_loop", "-1"]
    meter = "ebur128=peak=true:framelog=verbose"
    cmd += ["-i", str(path), "-map", "0:a:0", "-vn", "-af",
            f"{excerpt},{meter}" if excerpt else meter, "-f", "null", "-"]
    result = subprocess.run(cmd, capture_output=True, timeout=60,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    report = result.stderr.decode("utf-8", errors="replace").rsplit("Summary:", 1)[-1]
    level = re.search(r"(?m)^\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", report)
    peak = re.search(r"(?m)^\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dB", report)
    if result.returncode or not level or not peak or float(level[1]) < -50:
        raise ValueError("音轨静音或响度检测失败，请检查音频与 FFmpeg 的 ebur128 支持")
    return float(level[1]), float(peak[1])


def level_gain(loudness: float, peak: float) -> float:
    # Never limit attenuation: the source may already exceed 0 dBTP.
    return min(6., -16. - loudness, -2.5 - peak)


def mux_bgm_video(source_video: Path, audio_path: Path) -> Path:
    ffmpeg, ffprobe = _ffmpeg_bins()
    duration = 0.0
    try:
        probe = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(source_video)],
            capture_output=True, text=True, timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        duration = float(probe.stdout.strip() or "0")
    except Exception:
        duration = 0.0
    if not math.isfinite(duration) or duration <= 1:
        raise ValueError("未取得有效的成片时长，已停止换曲")

    excerpt = f"atrim=duration={duration:.3f},asetpts=PTS-STARTPTS"
    if duration >= 5:
        excerpt += f",afade=t=out:st={duration - 1.5:.3f}:d=1.5"
    gain = level_gain(*measure_audio(ffmpeg, audio_path, excerpt))
    base_name = re.sub(r"-\d+$", "", source_video.parent.name)
    out_dir = source_video.parent.parent / f"{base_name}-{int(time.time() * 1000)}"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "final.mp4"
    cmd = [
        ffmpeg, "-nostdin", "-y",
        "-i", str(source_video),
        "-stream_loop", "-1", "-i", str(audio_path),
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-t", f"{duration:.3f}",
    ]
    cmd += ["-af", f"{excerpt},volume={gain:.2f}dB"]
    cmd += ["-movflags", "+faststart", str(out_file)]
    result = subprocess.run(
        cmd, capture_output=True, text=True, timeout=180,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode != 0 or not out_file.is_file() or out_file.stat().st_size == 0:
        raise RuntimeError(f"FFmpeg BGM 音轨合成失败：{(result.stderr or '')[-200:]}")
    loudness, peak = measure_audio(ffmpeg, out_file)
    if peak > -1.0 or loudness > -14.0:
        raise ValueError(f"换曲后音量过高，已暂停上传（{loudness:.1f} LUFS，{peak:.1f} dBTP）")
    log(TAG, f"上传文件响度 {loudness:.1f} LUFS，真峰值 {peak:.1f} dBTP，整段增益 {gain:+.2f} dB")
    return out_file


def audio_fingerprint(ffmpeg: str, path: Path):
    cmd = [
        ffmpeg, "-nostdin", "-v", "error", "-i", str(path),
        "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "8000",
        "-t", "30", "-f", "s16le", "-",
    ]
    result = subprocess.run(
        cmd, capture_output=True, timeout=45,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode != 0:
        return None
    return envelope_fingerprint(result.stdout)


def recent_audio_fingerprints(ffmpeg: str) -> list:
    root = data_dir()
    cache_file = root / "bgm-fingerprints.json"
    try:
        cached = json.loads(cache_file.read_text(encoding="utf-8"))
        if not isinstance(cached, dict):
            cached = {}
    except (OSError, ValueError):
        cached = {}
    current: dict[str, Any] = {}
    refs = []
    for path in recent_output_paths(root, 5):
        try:
            stat = path.stat()
        except OSError:
            continue
        key = f"{path.resolve()}:{stat.st_size}:{stat.st_mtime_ns}"
        fp = cached[key] if key in cached else audio_fingerprint(ffmpeg, path)
        current[key] = fp
        if fp:
            refs.append(fp)
    try:
        cache_file.write_text(json.dumps(current), encoding="utf-8")
    except OSError:
        pass
    return refs


def prepare_bgm(context: Any, page: Any, source_video: str, keyword: str, title: str, desc: str, tags: str, scratch: Path):
    if is_original_keyword(keyword):
        log(TAG, "已配置保留原声，跳过热门 BGM 替换")
        return source_video, None, "已按配置保留成片原声"

    video_path = Path(source_video)
    if keyword == os.environ.get("GOLDEARTH_BGM_SUGGESTION"):
        # A draft may predate several uploads. Recheck its hint at upload time.
        keyword = ""
    manual = bool(keyword.strip())
    try:
        songs = fetch_hot_songs(page, pages=2)
        mode_label = "按画面选曲·近期去重"
        if manual:
            song, matched_kw = pick_song(songs, keyword, title, desc, tags)
            mode_label = "热门榜关键词匹配"
            if not matched_kw:
                ui_song = _search_song_via_ui(page, keyword.strip())
                if not ui_song:
                    raise ValueError("未匹配到指定曲目，请核对关键词或选择保留原声")
                song = ui_song
                mode_label = "音乐库搜索匹配"
            # Never silently substitute a different track for a manual choice.
            songs = [song]
        else:
            songs = _automatic_pool(songs, title, desc, tags)
            song = songs[0]

        ffmpeg_bin: str | None = None
        recent_refs: list | None = None

        def duplicate_audio(path: Path) -> bool:
            nonlocal ffmpeg_bin, recent_refs
            if manual:
                return False
            if ffmpeg_bin is None:
                ffmpeg_bin = _ffmpeg_bins()[0]
            candidate = audio_fingerprint(ffmpeg_bin, path)
            if not candidate:
                return False
            if recent_refs is None:
                recent_refs = recent_audio_fingerprints(ffmpeg_bin)
            return any(fingerprints_match(candidate, ref) for ref in recent_refs)

        audio_path = None
        last_err: Exception | None = None
        duplicate_seen = False
        max_attempts = 1 if manual else 5
        pending = list(songs)
        first_pass = True
        attempts = 0
        while pending and attempts < max_attempts:
            candidate = pending[0]
            urls = 2
            if not first_pass:
                cached = next(
                    (s for s in pending if _audio_cache_path(s).is_file() and _audio_cache_path(s).stat().st_size > 20000),
                    None,
                )
                if cached is not None:
                    candidate = cached
            first_pass = False
            pending = [s for s in pending if s["music_id"] != candidate["music_id"]]
            attempts += 1
            try:
                candidate_audio = download_audio(context, candidate, max_urls=urls)
            except Exception as exc:
                last_err = exc
                continue
            if duplicate_audio(candidate_audio):
                duplicate_seen = True
                last_err = RuntimeError("候选曲目的实际音轨与近期发布作品相同")
                log(TAG, f"《{candidate['music_name']}》的实际音轨与近期发布作品相同，已跳过并换下一首候选")
                continue
            audio_path = candidate_audio
            song = candidate
            if candidate is not songs[0]:
                mode_label = f"{mode_label}·备选热门曲"
            break

        if audio_path is None:
            if duplicate_seen:
                raise RuntimeError("候选曲目的实际音轨与近期发布重复，未找到可用的新音轨") from last_err
            raise RuntimeError(str(last_err or "热门 BGM 音频下载失败"))

        out_file = mux_bgm_video(video_path, audio_path)
        sidecar = video_path.parent / "douyin_bgm_output.json"
        sidecar.write_text(
            json.dumps(
                {
                    "output_path": str(out_file.resolve()),
                    "bgm_name": song["music_name"],
                    "bgm_author": song["music_author"],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        note = f"《{song['music_name']}》- {song['music_author']}（{mode_label}）"
        log(TAG, f"已下载官方 BGM 并合成进上传音轨：{note}；BGM 副本已写入并设为本地预览版本")
        return str(out_file), song, note
    except Exception as exc:
        reason = _clean_reason(exc)
        log(TAG, f"配乐未就绪，已中止上传：{reason}")
        raise RuntimeError(f"抖音配乐未就绪，已中止上传：{reason}") from exc


def attach_platform_music_tag(page: Any, song: dict[str, Any]) -> bool:
    if not song:
        return False
    try:
        btn = page.locator('[class*="preview-button"]').filter(has_text="添加音乐").first
        if btn.count() and btn.is_visible():
            btn.click(timeout=8000)
        else:
            fallback = page.locator("button").filter(has_text="添加音乐").first
            if not fallback.count():
                return False
            fallback.click(timeout=8000)
        page.locator('input[placeholder="搜索音乐"]').first.wait_for(state="visible", timeout=10000)

        clean_query = re.split(r"[（(_]", song["music_name"])[0].strip() or song["music_name"]

        def norm_name(value: str) -> str:
            return compact(value)

        def wait_rows(timeout_s: float = 30.0) -> list[Any]:
            deadline = time.time() + timeout_s
            while time.time() < deadline:
                names = page.locator('[class*="song-name"]')
                found = []
                for i in range(min(names.count(), 80)):
                    it = names.nth(i)
                    try:
                        if it.is_visible():
                            found.append(it)
                    except Exception:
                        continue
                if found:
                    return found
                time.sleep(1.0)
            return []

        def try_click_use(rows: list[Any]) -> bool:
            target_norm = norm_name(song["music_name"])
            chosen = None
            for item in rows:
                try:
                    txt = norm_name(item.inner_text(timeout=800) or "")
                    if txt == target_norm:
                        chosen = item
                        break
                except Exception:
                    continue
            if chosen is None:
                return False
            card = chosen.locator('xpath=ancestor::div[contains(@class,"card-wrapper")][1]')
            if not card.count():
                card = chosen.locator("xpath=..")
            try:
                card.hover(timeout=2000)
            except Exception:
                pass
            use_btn = card.locator("button").filter(has_text=re.compile("^使用$")).first
            if use_btn.count() and use_btn.is_visible():
                try:
                    use_btn.click(timeout=5000)
                except Exception:
                    use_btn.evaluate("el => el.click()")
                page.wait_for_timeout(2500)
                # The original button normally disappears. Its absence does
                # not prove the correct song was selected.
                return card.locator("button").filter(
                    has_text=re.compile(r"^(已使用|已选择|已选用|取消使用|取消选择)$")
                ).first.is_visible()
            return False

        box = page.locator('input[placeholder="搜索音乐"]').first
        box.fill(clean_query[:30])
        box.press("Enter")
        rows = wait_rows(30.0)
        if try_click_use(rows):
            close_music_drawer(page)
            log(TAG, "已在抖音编辑页选用音乐")
            return True

        close_music_drawer(page)
        log(TAG, "未核实平台选曲结果")
        return False
    except Exception as exc:
        close_music_drawer(page)
        log(TAG, f"平台选曲未确认（{str(exc)[:100]}）")
        return False
