from __future__ import annotations

import argparse
import json
import re
import tempfile
import time
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from bgm import _automatic_pool, attach_platform_music_tag, fetch_hot_songs, prepare_bgm

from common import (
    UPLOAD_STATE_JS,
    deadline_sleep,
    file_input_locator,
    fill_input_robust,
    fill_rich_text_robust,
    finish_context,
    flush_exit,
    goto_ready,
    insert_topic_tags,
    js_click_text,
    launch_persistent,
    log,
    normalize_tags,
    profile_dir,
    success_banner,
    verification_open,
)

TAG = "douyin-upload"
UPLOAD_URL = "https://creator.douyin.com/creator-micro/content/upload"


def is_logged_in(page: Any, timeout_secs: float = 20.0) -> bool:
    try:
        if "creator.douyin.com/creator-micro/content/upload" not in page.url:
            goto_ready(page, UPLOAD_URL)
    except Exception:
        pass
    deadline = time.time() + timeout_secs
    while time.time() < deadline:
        try:
            loc = file_input_locator(page, "video")
            if loc is not None and loc.count() > 0:
                return True
        except Exception:
            pass
        deadline_sleep(1.0)
    return False


def open_login_entry(page: Any) -> None:
    try:
        goto_ready(page, UPLOAD_URL)
    except Exception:
        pass
    deadline_sleep(3.0)
    if file_input_locator(page, "video") is not None:
        return
    js_click_text(page, ["我是创作者"], exact=True)
    deadline_sleep(2.0)
    js_click_text(page, ["登录", "扫码登录"], exact=True)


def title_locator(page: Any):
    for selector in (
        'input[placeholder*="标题"]',
        'input[placeholder*="作品标题"]',
        'input[placeholder*="填写作品"]',
        '[class*="title"] input[type="text"]',
        '[class*="Title"] input',
        ".title-input input",
    ):
        loc = page.locator(selector)
        if loc.count() > 0 and loc.first.is_visible():
            return loc.first
    return None


def desc_locator(page: Any):
    for selector in (
        '[contenteditable="true"][data-placeholder*="简介"]',
        '[data-placeholder*="简介"] [contenteditable="true"]',
        '[contenteditable="true"][placeholder*="简介"]',
        'textarea[placeholder*="简介"]',
        'textarea[placeholder*="描述"]',
        'div[contenteditable="true"]',
        "[contenteditable='true']",
        "textarea",
    ):
        loc = page.locator(selector)
        if loc.count() > 0 and loc.first.is_visible():
            return loc.first
    return None


def wait_video_ready(page: Any, timeout_secs: float = 300.0) -> bool:
    deadline = time.time() + timeout_secs
    stable = 0
    last_log = 0.0
    last_state: Any = None
    while time.time() < deadline:
        state = page.evaluate(UPLOAD_STATE_JS)
        changed = state != last_state
        last_state = state
        if not state["active"] and state["hasReupload"] and title_locator(page) is not None:
            stable += 1
            if stable >= 2:
                return True
        else:
            stable = 0
        now = time.time()
        if changed or now - last_log > 20:
            log(TAG, f"上传状态检查：{state}（脚本未点击发布）")
            last_log = now
        deadline_sleep(2.0)
    log(TAG, f"等待上传超时，最后状态：{last_state}")
    return False


def click_publish_once(page: Any) -> bool:
    loc = page.locator("button")
    for index in range(min(loc.count(), 200)):
        item = loc.nth(index)
        try:
            if not item.is_visible():
                continue
            text = (item.inner_text(timeout=1000) or "").strip()
            if text not in ("发布", "发布作品"):
                continue
            if item.is_disabled() or item.get_attribute("aria-disabled") == "true":
                continue
            item.click(timeout=5000)
            return True
        except Exception:
            continue
    return js_click_text(page, ["发布"], exact=True)


def is_published(page: Any, context: Any, start_url: str, responses: list[Any], checked: set[int]) -> bool:
    try:
        url = page.url.lower()
        if url != start_url.lower() and ("/content/manage" in url or "/content/post-manage" in url):
            return True
    except Exception:
        pass
    if success_banner(page):
        return True
    for resp in list(responses):
        key = id(resp)
        if key in checked:
            continue
        checked.add(key)
        try:
            path = resp.url.lower().split("?")[0]
            if "/aweme/create" in path or ("/media/aweme" in path and "create" in path):
                data = resp.json()
                if isinstance(data, dict):
                    code = data.get("status_code")
                    msg = str(data.get("status_msg") or data.get("message") or "")[:100]
                    log(TAG, f"发布接口返回：path={path[-40:]} status_code={code} msg={msg}")
                    if code == 0 and data.get("aweme_id") is not None:
                        return True
                    if code != 0:
                        return False
        except Exception:
            continue
    return False


def print_chart(args, songs) -> int:
    if args.title:
        # Rank locally using exactly the text and history used at upload.
        # Never return playback links, browser state or full chart objects.
        try:
            pool = _automatic_pool(songs, args.title, args.desc, ",".join(normalize_tags(args.tags)))
        except ValueError as exc:
            print("OPTIONS=" + json.dumps({"choices": [], "notice": str(exc)}), flush=True)
            return 0
        choices = [{"name": s["music_name"], "author": s["music_author"]} for s in pool[:3]]
        print("OPTIONS=" + json.dumps({"choices": choices}), flush=True)
    else:
        print("CHART=" + json.dumps([s["music_name"] for s in songs[:40]]), flush=True)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="GoldEarth 抖音内置上传 CLI")
    parser.add_argument("--account", default="main")
    parser.add_argument("--file", default="")
    parser.add_argument("--title", default="")
    parser.add_argument("--desc", default="")
    parser.add_argument("--tags", default="")
    parser.add_argument("--bgm", default="")
    parser.add_argument("--cover", default="")
    parser.add_argument("--headed", action="store_true")
    parser.add_argument("--login", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--music-chart", action="store_true")
    parser.add_argument("--work-report", action="store_true")
    parser.add_argument("--legacy-account", action="store_true")
    parser.add_argument("--timeout", type=int, default=300)
    args = parser.parse_args()

    if args.work_report:
        from work_report import export_report
    headless = args.work_report or args.music_chart or (args.check and not args.login and not args.headed)
    if (args.music_chart or args.work_report) and args.legacy_account:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", args.account):
            return 2
        # Use the configured social-auto-upload session read-only, for creator metrics or chart metadata.
        state = Path.home() / "tools" / "social-auto-upload" / "cookies" / f"douyin_{args.account}.json"
        if not state.is_file():
            return 3
        with sync_playwright() as p:
            if args.work_report:
                browser = p.chromium.launch(channel="msedge", headless=True)
                try:
                    return export_report(browser.new_context(storage_state=str(state),
                                         viewport={"width": 1500, "height": 1000}))
                finally:
                    browser.close()
            api = p.request.new_context(storage_state=str(state))
            try:
                songs = fetch_hot_songs(api)
                return print_chart(args, songs)
            finally:
                api.dispose()
    profile = profile_dir("douyin", args.account)

    with tempfile.TemporaryDirectory(prefix="gold-earth-publish-") as scratch, sync_playwright() as p:
        context = launch_persistent(p, profile, headless)
        try:
            if args.work_report:
                return export_report(context)
            if args.music_chart:
                songs = fetch_hot_songs(context.request)
                return print_chart(args, songs)
            page = context.pages[0] if context.pages else context.new_page()
            if args.check:
                ok = is_logged_in(page, 25.0)
                log(TAG, "抖音登录状态有效" if ok else "抖音未登录或登录已过期")
                return 0 if ok else 3

            if args.login:
                open_login_entry(page)
                if is_logged_in(page, 4.0):
                    log(TAG, f"抖音账号（{args.account}）已登录，无需重复扫码")
                    return 0
                log(TAG, f"请在打开的浏览器窗口中用抖音扫码登录（账号 {args.account}，{args.timeout} 秒内有效）…")
                deadline = time.time() + max(15, args.timeout)
                while time.time() < deadline:
                    if is_logged_in(page, 3.0):
                        log(TAG, "抖音扫码登录成功，专用浏览器档案已更新")
                        deadline_sleep(2.0)
                        return 0
                    deadline_sleep(2.0)
                log(TAG, "抖音扫码登录超时，未检测到上传后台")
                return 2

            if not args.file or not Path(args.file).is_file():
                log(TAG, f"成片文件不存在：{args.file}")
                return 2

            nav_error: Exception | None = None
            for nav_attempt in range(3):
                try:
                    goto_ready(page, UPLOAD_URL)
                    nav_error = None
                    break
                except Exception as exc:
                    nav_error = exc
                    log(TAG, f"打开抖音上传页第 {nav_attempt + 1} 次未成功（网络可能在切换）：{' '.join(str(exc).split())[:120]}")
                    time.sleep(3.0)
            if nav_error is not None:
                log(TAG, "打开抖音上传页失败，未上传任何文件")
                return 2
            if not is_logged_in(page, 30.0):
                log(TAG, f"抖音账号（{args.account}）未登录或登录已过期，请在「创作设置 → 抖音」点击「扫码登录抖音」")
                return 2

            tags_preview = ",".join(normalize_tags(args.tags))
            try:
                upload_source, bgm_song, bgm_note = prepare_bgm(
                    context,
                    page,
                    str(Path(args.file).resolve()),
                    args.bgm,
                    args.title,
                    args.desc,
                    tags_preview,
                    Path(scratch),
                )
            except Exception as exc:
                log(TAG, f"已中止上传：{' '.join(str(exc).split())[:240]}")
                return 2

            file_input = file_input_locator(page, "video")
            if file_input is None:
                log(TAG, "未找到抖音视频上传输入框，页面结构可能已变更")
                return 2
            file_input.set_input_files(str(Path(upload_source).resolve()), timeout=60000)
            log(TAG, f"已将 MP4 交给抖音上传控件（{Path(upload_source).name}，来自 {Path(upload_source).parent.name}），等待上传完成…")

            upload_deadline = time.time() + 120
            title_box = None
            while time.time() < upload_deadline:
                title_box = title_locator(page)
                if title_box is not None:
                    break
                deadline_sleep(1.0)
            if title_box is None:
                log(TAG, "上传后未出现标题输入框，请检查浏览器窗口是否触发验证")
                return 2
            if not wait_video_ready(page):
                log(TAG, "等待抖音视频上传完成超时，未点击发布")
                return 2

            title = (args.title or "").strip()[:55]
            body = (args.desc or "").strip()
            tags = normalize_tags(args.tags)

            fill_input_robust(
                page,
                ['input[placeholder*="标题"]', 'input[placeholder*="作品标题"]', 'input[placeholder*="填写作品"]'],
                title,
            )
            if body:
                fill_rich_text_robust(
                    page,
                    ['div[contenteditable="true"]', '[contenteditable="true"]', "textarea"],
                    body,
                )
            added_tags, _chips = insert_topic_tags(page, tags, "douyin", TAG)
            log(TAG, f"标题与文案已填写并校验（标签 {added_tags} 个），准备单次提交")
            if bgm_song is not None:
                if attach_platform_music_tag(page, bgm_song):
                    bgm_note += "｜平台选曲已确认"
                    log(TAG, "平台底部音乐标签也已同步")
                else:
                    bgm_note += "｜平台选曲未确认"
                    log(TAG, "平台选曲未确认，上传文件已包含合成音轨")

            start_url = page.url
            responses: list[Any] = []

            def on_response(resp: Any) -> None:
                try:
                    if resp.request.method == "POST" and "douyin.com" in resp.url.lower():
                        responses.append(resp)
                        if len(responses) > 100:
                            del responses[0]
                except Exception:
                    pass

            page.on("response", on_response)
            if not click_publish_once(page):
                log(TAG, "未找到可点击的发布按钮，未重复点击")
                return 2
            log(TAG, "已点击一次发布（不会自动重复提交），正在核验抖音发布结果；若弹出验证码窗口请勿关闭…")

            deadline = time.time() + 600
            last_notice = 0.0
            checked: set[int] = set()
            while time.time() < deadline:
                try:
                    if page.is_closed():
                        log(TAG, "浏览器页面已被关闭，发布未确认完成")
                        return 5
                    if is_published(page, context, start_url, responses, checked):
                        summary = f"平台状态：已发布｜BGM：{bgm_note}" if bgm_note else "平台状态：已发布"
                        log(TAG, summary)
                        print(summary, flush=True)
                        return 0
                    now = time.time()
                    if verification_open(page, context):
                        if now - last_notice > 15:
                            log(TAG, "已检测到抖音验证码/安全验证窗口：窗口会保持打开，请放心完成输入，脚本最多等待 10 分钟")
                            last_notice = now
                        deadline_sleep(2.0)
                        continue
                    if now - last_notice > 30:
                        log("douyin-upload", f"仍在等待发布确认（当前页面 {page.url[-70:]}）")
                        last_notice = now
                except Exception as exc:
                    log(TAG, f"结果检查异常（继续等待，不关闭窗口）：{str(exc)[:120]}")
                deadline_sleep(2.0)

            log(TAG, "等待抖音发布结果超时（10 分钟），未确认发布成功：请先到抖音「内容管理」核实，避免重复上传")
            return 5
        finally:
            finish_context(context)


if __name__ == "__main__":
    try:
        code = main()
    except Exception as exc:
        log(TAG, f"执行异常：{exc}")
        code = 1
    flush_exit(code)
