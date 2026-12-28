from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from common import (
    UPLOAD_STATE_JS,
    data_dir,
    deadline_sleep,
    dismiss_guide_popovers,
    file_input_locator,
    fill_input_robust,
    fill_rich_text_robust,
    finish_context,
    flush_exit,
    goto_ready,
    insert_topic_tags,
    join_official_activity,
    js_click_text,
    launch_persistent,
    log,
    normalize_tags,
    profile_dir,
    success_banner,
    verification_open,
)

TAG = "xhs-upload"
UPLOAD_URL = "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video"
LOGIN_URL = "https://creator.xiaohongshu.com/login?source=&redirectReason=401"
MIN_INTERVAL_SECS = 20 * 60
DAILY_LIMIT = 3


def is_logged_in(page: Any, timeout_secs: float = 20.0) -> bool:
    try:
        if "creator.xiaohongshu.com/publish" not in page.url:
            goto_ready(page, UPLOAD_URL)
    except Exception:
        pass
    deadline = time.time() + timeout_secs
    while time.time() < deadline:
        try:
            if "/login" in page.url:
                return False
            loc = file_input_locator(page, "video")
            if loc is not None and loc.count() > 0:
                return True
            if page.evaluate(
                "() => /上传视频|发布笔记/.test(document.body?.innerText || '') && !/短信登录/.test(document.body?.innerText || '')"
            ):
                return True
        except Exception:
            pass
        deadline_sleep(1.0)
    return False


def open_login_page(page: Any) -> None:
    goto_ready(page, LOGIN_URL)
    deadline_sleep(2.5)
    try:
        page.evaluate(
            """() => {
                const byText = [...document.querySelectorAll('*')].find(e =>
                    e.children.length === 0 && /扫码登录|二维码登录/.test((e.textContent || '').trim()));
                if (byText) { byText.click(); return; }
                const icons = [...document.querySelectorAll('img,svg,div')].filter(e => {
                    const r = e.getBoundingClientRect();
                    return r.width >= 24 && r.width <= 72 && r.height >= 24 && r.height <= 72 && r.x > window.innerWidth * 0.45 && r.y < 420;
                });
                if (icons.length) icons[icons.length - 1].click();
            }"""
        )
    except Exception:
        pass


def history_path() -> Path:
    return profile_dir("xhs", "shared").parent / "xhs-publish-history.json"


def check_rate_limit(bypass: bool) -> None:
    if bypass:
        return
    path = history_path()
    now = time.time()
    items: list[float] = []
    if path.is_file():
        try:
            items = [float(v) for v in json.loads(path.read_text(encoding="utf-8")) if now - float(v) < 86400]
        except Exception:
            items = []
    if len(items) >= DAILY_LIMIT:
        raise RuntimeError(f"今日已自动发布 {len(items)} 篇（防风控上限 {DAILY_LIMIT} 篇），请明天再发或手动发布")
    if items and now - max(items) < MIN_INTERVAL_SECS:
        wait_min = max(1, int((MIN_INTERVAL_SECS - (now - max(items))) / 60) + 1)
        raise RuntimeError(f"距上次自动发布不足 20 分钟（防风控间隔），请约 {wait_min} 分钟后再试")


def record_publish() -> None:
    path = history_path()
    now = time.time()
    items: list[float] = []
    if path.is_file():
        try:
            items = [float(v) for v in json.loads(path.read_text(encoding="utf-8")) if now - float(v) < 86400]
        except Exception:
            items = []
    items.append(now)
    path.write_text(json.dumps(items), encoding="utf-8")


def title_locator(page: Any):
    candidates = [
        page.locator('input[placeholder*="标题"]'),
        page.locator(".title-input input"),
        page.locator("input").nth(0),
    ]
    for loc in candidates:
        if loc.count() > 0 and loc.first.is_visible():
            return loc.first
    return None


def desc_locator(page: Any):
    for selector in (
        'textarea[placeholder*="描述"]',
        'textarea[placeholder*="正文"]',
        '[contenteditable="true"][data-placeholder*="描述"]',
        '[contenteditable="true"]',
        'textarea',
    ):
        loc = page.locator(selector)
        if loc.count() > 0 and loc.first.is_visible():
            return loc.first
    return None


def wait_upload_finished(page: Any, timeout_secs: float = 300.0) -> bool:
    deadline = time.time() + timeout_secs
    stable = 0
    last_log = 0.0
    last_state: Any = None
    while time.time() < deadline:
        state = page.evaluate(UPLOAD_STATE_JS)
        changed = state != last_state
        last_state = state
        if not state["active"] and (state["hasReupload"] or state["hasVideo"]):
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


def is_published(page: Any, start_url: str, responses: list[Any], checked: set[int]) -> bool:
    try:
        url = page.url.lower()
        if url != start_url.lower() and ("publish/success" in url or "publish/published" in url or "/note-manager" in url):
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
            if "/web_api/sns/v2/note" in path or ("publish" in path and "xiaohongshu" in path):
                data = resp.json()
                if isinstance(data, dict) and (data.get("success") is True or data.get("code") == 0):
                    return True
        except Exception:
            continue
    return False


def click_publish_once(page: Any) -> bool:
    last_error = ""
    for selector in ('button:has-text("发布")', '[role="button"]'):
        loc = page.locator(selector)
        for index in range(min(loc.count(), 20)):
            item = loc.nth(index)
            try:
                if not item.is_visible():
                    continue
                text = (item.inner_text(timeout=800) or "").strip()
                if text != "发布":
                    continue
                disabled = item.is_disabled() or item.get_attribute("aria-disabled") == "true"
                if disabled:
                    continue
                item.click(timeout=5000)
                return True
            except Exception as exc:
                last_error = str(exc)[:160]

    xp = page.locator("xhs-publish-btn")
    for index in range(min(xp.count(), 5)):
        host = xp.nth(index)
        try:
            if not host.is_visible():
                continue
            if (host.get_attribute("submit-disabled") or "false") == "true":
                last_error = "xhs-publish-btn submit-disabled=true"
                continue
            box = host.bounding_box(timeout=5000)
            if not box or box["width"] < 200 or box["height"] < 30:
                continue
            position = {"x": box["width"] / 2.0 + 72.0, "y": box["height"] / 2.0}
            log(TAG, f"发布按钮位于 closed shadow DOM，按宿主坐标偏移点击 position={position}")
            host.click(position=position, timeout=8000)
            return True
        except Exception as exc:
            last_error = str(exc)[:200]
            try:
                host.dispatch_event("click")
                return True
            except Exception:
                pass

    if js_click_text(page, ["发布"], exact=True):
        return True
    log(TAG, f"发布按钮点击失败详情：{last_error or '无匹配候选'}")
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="GoldEarth 小红书内置上传 CLI")
    parser.add_argument("--file", default="")
    parser.add_argument("--title", default="")
    parser.add_argument("--desc", default="")
    parser.add_argument("--tags", default="")
    parser.add_argument("--login", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--timeout", type=int, default=300)
    parser.add_argument("--no-rate-limit", action="store_true")
    parser.add_argument("--profile", default="default")
    args = parser.parse_args()

    headless = args.check and not args.login
    profile = profile_dir("xhs", args.profile)

    with sync_playwright() as p:
        context = launch_persistent(p, profile, headless)
        try:
            page = context.pages[0] if context.pages else context.new_page()
            if args.check:
                ok = is_logged_in(page, 25.0)
                log(TAG, "登录状态有效" if ok else "未登录或登录已过期")
                return 0 if ok else 3

            if args.login:
                if "xiaohongshu.com/publish" in page.url and is_logged_in(page, 3.0):
                    log(TAG, "当前小红书档案已登录，无需重复扫码")
                    return 0
                open_login_page(page)
                log(TAG, f"请在浏览器窗口中扫码或登录小红书（{args.timeout} 秒内有效），脚本会自动识别登录结果…")
                deadline = time.time() + max(15, args.timeout)
                while time.time() < deadline:
                    if "/login" not in page.url and is_logged_in(page, 3.0):
                        log(TAG, "小红书扫码/登录成功，正在保存专用浏览器档案")
                        deadline_sleep(2.0)
                        return 0
                    deadline_sleep(2.0)
                log(TAG, "扫码登录超时，未检测到登录成功")
                return 2

            if not args.file or not Path(args.file).is_file():
                log(TAG, f"成片文件不存在：{args.file}")
                return 2

            goto_ready(page, UPLOAD_URL)
            if "/login" in page.url or not is_logged_in(page, 25.0):
                log(TAG, "小红书未登录或登录已过期，请先在创作设置点击「扫码登录 / 重新登录小红书」")
                return 2

            check_rate_limit(args.no_rate_limit)
            js_click_text(page, ["上传视频"], exact=True)
            deadline_sleep(1.0)
            file_input = file_input_locator(page, "video")
            if file_input is None:
                log(TAG, "未找到小红书视频上传输入框，页面结构可能已变更")
                return 2
            file_input.set_input_files(str(Path(args.file).resolve()), timeout=60000)
            log(TAG, "已将 MP4 交给小红书上传控件，等待上传完成…")

            upload_deadline = time.time() + 120
            title_box = None
            while time.time() < upload_deadline:
                title_box = title_locator(page)
                if title_box is not None:
                    break
                deadline_sleep(1.0)
            if title_box is None:
                log(TAG, "上传后未出现标题输入框（可能仍在转码或触发风控），请检查浏览器窗口")
                return 2
            if not wait_upload_finished(page):
                log(TAG, "等待视频上传完成超时，未点击发布")
                return 2

            title = (args.title or "").strip()[:20]
            body = (args.desc or "").strip()
            tags = normalize_tags(args.tags)

            dismiss_guide_popovers(page)
            fill_input_robust(page, ['input[placeholder*="标题"]', ".title-input input"], title)
            if body:
                fill_rich_text_robust(
                    page,
                    ['textarea[placeholder*="描述"]', 'textarea', 'div[contenteditable="true"]', '[contenteditable="true"]'],
                    body,
                )
            activity_name = join_official_activity(page, "xhs", TAG)
            added_tags, _chips = insert_topic_tags(page, tags, "xhs", TAG)
            dismiss_guide_popovers(page)
            log(TAG, f"标题与正文已填写并校验（活动/话题入口：{activity_name or '未选到'}，标签 {added_tags} 个），准备单次提交")

            start_url = page.url
            responses: list[Any] = []

            def on_response(resp: Any) -> None:
                try:
                    if resp.request.method == "POST" and "xiaohongshu" in resp.url.lower():
                        responses.append(resp)
                        if len(responses) > 100:
                            del responses[0]
                except Exception:
                    pass

            page.on("response", on_response)
            check_rate_limit(args.no_rate_limit)
            if not click_publish_once(page):
                log(TAG, "未找到可点击的发布按钮（按钮可能仍在上传处理中），未重复点击")
                return 2
            log(TAG, "已点击一次发布（不会自动重复提交），正在核验发布结果；若弹出验证窗口请勿关闭…")

            deadline = time.time() + 600
            last_notice = 0.0
            checked: set[int] = set()
            while time.time() < deadline:
                try:
                    if page.is_closed():
                        log(TAG, "浏览器页面已被关闭，发布未确认完成")
                        return 5
                    if is_published(page, start_url, responses, checked):
                        record_publish()
                        log(TAG, "小红书发布成功并已确认")
                        print("小红书发布成功", flush=True)
                        return 0
                    now = time.time()
                    if verification_open(page, context):
                        if now - last_notice > 15:
                            log(TAG, "已检测到平台安全/扫码验证：窗口会保持打开，请在窗口内完成验证，脚本最多等待 10 分钟")
                            last_notice = now
                        deadline_sleep(2.0)
                        continue
                    if now - last_notice > 30:
                        log(TAG, f"仍在等待发布确认（当前页面 {page.url[-70:]}）")
                        last_notice = now
                except Exception as exc:
                    log(TAG, f"结果检查异常（继续等待，不关闭窗口）：{str(exc)[:120]}")
                deadline_sleep(2.0)

            log(TAG, "等待发布结果超时（10 分钟），未确认发布成功：请先到小红书「笔记管理」核实，再决定是否重试")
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
