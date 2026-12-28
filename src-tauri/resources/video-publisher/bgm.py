from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

from common import data_dir, log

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
    play = raw.get("play_url") or raw.get("playUrl") or raw.get("play_url_info")
    if isinstance(play, dict):
        urls = play.get("url_list") or play.get("urlList") or []
        play_url = urls[0] if urls else play.get("url", "")
    else:
        play_url = play if isinstance(play, str) else ""
    mid = str(raw.get("music_id") or raw.get("mid") or raw.get("id") or "").strip()
    name = str(raw.get("music_name") or raw.get("title") or raw.get("name") or "").strip()
    author = str(raw.get("music_author") or raw.get("author") or raw.get("author_name") or "").strip()
    count = raw.get("user_count", raw.get("use_count", raw.get("usage_count", 0)))
    try:
        users = int(count or 0)
    except Exception:
        users = 0
    if not play_url or not name:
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


def fetch_hot_songs(context: Any, pages: int = 2) -> list[dict[str, Any]]:
    headers = {"Referer": CREATOR_REFERER}
    category_id = DEFAULT_HOT_CATEGORY
    cat_resp = context.request.get(f"{MUSIC_BASE}/category", headers=headers, timeout=20000)
    if cat_resp.status == 200:
        data = cat_resp.json()
        cats = data.get("categories") or []
        for item in cats:
            if isinstance(item, dict) and item.get("type") == "rank" and "热门" in str(item.get("category_name", "")):
                category_id = str(item["category_id"])
                break

    songs: list[dict[str, Any]] = []
    for cursor in range(0, max(1, pages) * 20, 20):
        resp = context.request.get(
            f"{MUSIC_BASE}/list",
            params={"cursor": cursor, "type": "rank", "count": 20, "category_id": category_id},
            headers=headers,
            timeout=20000,
        )
        data = resp.json()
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


def _bigrams(text: str) -> set[str]:
    clean = re.sub(r"[\W_]+", "", text or "")
    grams = {clean[i : i + 2] for i in range(max(0, len(clean) - 1))}
    return {g for g in grams if not g.isdigit()}


def pick_song(songs: list[dict[str, Any]], keyword: str, title: str, desc: str, tags: str) -> tuple[dict[str, Any], bool]:
    kw = (keyword or "").strip().lower()
    if kw:
        matched = [
            s for s in songs
            if kw in f"{s['music_name']} {s['music_author']}".lower()
            or f"{s['music_name']} {s['music_author']}".lower() in kw
        ]
        if matched:
            best = sorted(matched, key=lambda s: -s["user_count"])[0]
            return best, True
        return songs[0], False

    context_grams = _bigrams(f"{title} {tags}")
    desc_grams = _bigrams(desc[:80])
    scored = []
    for idx, song in enumerate(songs):
        name_grams = _bigrams(song["music_name"])
        overlap = len(context_grams & name_grams) * 2 + len(desc_grams & name_grams) * 0.5
        scored.append((overlap, idx, song))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return scored[0][2], False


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
        if captured:
            return captured[0]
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


def download_audio(context: Any, song: dict[str, Any]) -> Path:
    cache_dir = data_dir() / "bgm-cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    safe_id = re.sub(r"[^0-9A-Za-z_.-]+", "_", song["music_id"])[:80]
    target = cache_dir / f"{safe_id}.m4a"
    if target.is_file() and target.stat().st_size > 20000:
        return target
    resp = context.request.get(song["play_url"], headers={"Referer": CREATOR_REFERER}, timeout=45000)
    if resp.status != 200:
        raise RuntimeError(f"音频下载返回 HTTP {resp.status}")
    body = resp.body()
    if len(body) < 10000:
        raise RuntimeError(f"下载的音频体积异常（{len(body)} 字节）")
    target.write_bytes(body)
    return target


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
    if duration <= 1:
        duration = 30.0

    base_name = re.sub(r"-\d+$", "", source_video.parent.name)
    out_dir = source_video.parent.parent / f"{base_name}-{int(time.time() * 1000)}"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "final.mp4"
    cmd = [
        ffmpeg, "-y",
        "-i", str(source_video),
        "-stream_loop", "-1", "-i", str(audio_path),
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-t", f"{duration:.3f}",
    ]
    if duration >= 5:
        cmd += ["-af", f"afade=t=out:st={max(0.0, duration - 1.5):.3f}:d=1.5"]
    cmd += ["-movflags", "+faststart", str(out_file)]

    result = subprocess.run(
        cmd, capture_output=True, text=True, timeout=180,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode != 0 or not out_file.is_file() or out_file.stat().st_size == 0:
        raise RuntimeError(f"FFmpeg BGM 合成失败：{(result.stderr or '')[-350:]}")
    return out_file


def prepare_bgm(context: Any, page: Any, source_video: str, keyword: str, title: str, desc: str, tags: str):
    if is_original_keyword(keyword):
        log(TAG, "已配置保留原声，跳过热门 BGM 替换")
        return source_video, None, "已按配置保留成片原声"

    video_path = Path(source_video)
    try:
        songs = fetch_hot_songs(context, pages=2)
        song, matched_kw = pick_song(songs, keyword, title, desc, tags)
        mode_label = "热门榜自动匹配"
        if keyword.strip():
            mode_label = "热门榜关键词匹配" if matched_kw else "热门榜兜底选曲"
            if not matched_kw:
                ui_song = _search_song_via_ui(page, keyword.strip())
                if ui_song:
                    song = ui_song
                    mode_label = "音乐库搜索匹配"
                    log(TAG, f"热门榜未收录「{keyword}」，已通过音乐库搜索匹配到《{song['music_name']}》")

        audio_path = download_audio(context, song)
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
        source_mode = mode_label
        note = f"《{song['music_name']}》- {song['music_author']}（{source_mode}，使用人数 {song['user_count']}）"
        log(TAG, f"BGM 选定并已合成音轨：{note}；成片副本已保留")
        return str(out_file), song, note
    except Exception as exc:
        log(TAG, f"热门 BGM 准备未完成（{str(exc)[:300]}），本次回退原成片上传")
        return source_video, None, f"BGM 自动选曲未完成（{str(exc)[:80]}），已回退原成片上传"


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

        def try_click_use() -> bool:
            names = page.locator('[class*="song-name"]')
            for index in range(min(names.count(), 80)):
                item = names.nth(index)
                try:
                    if (item.inner_text(timeout=800) or "").strip() != song["music_name"]:
                        continue
                    card = item.locator('xpath=ancestor::div[contains(@class,"card-wrapper")][1]')
                    use_btn = card.locator("button").filter(has_text="使用").first
                    if use_btn.count() and use_btn.is_visible():
                        use_btn.click(timeout=5000)
                        page.wait_for_timeout(1500)
                        return True
                except Exception:
                    continue
            return False

        if try_click_use():
            close_music_drawer(page)
            log(TAG, "已同步挂载抖音底部平台音乐标签")
            return True

        close_music_drawer(page)
        log(TAG, "音轨已合成；网页音乐标签入口未直接展示该曲目（不影响成片声音）")
        return False
    except Exception as exc:
        close_music_drawer(page)
        log(TAG, f"平台音乐标签挂载跳过（{str(exc)[:100]}），不影响已合成的 BGM 音轨")
        return False
