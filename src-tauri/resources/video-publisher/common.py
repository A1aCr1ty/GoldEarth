from __future__ import annotations

import os
import re
import sys
import time
from pathlib import Path
from typing import Any


def log(tag: str, message: str) -> None:
    line = f"[{tag}] {message}"
    print(line, flush=True)
    try:
        import datetime

        log_dir = data_dir() / "publisher-logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with (log_dir / f"{tag}.log").open("a", encoding="utf-8") as handle:
            handle.write(f"{stamp} {line}\n")
    except Exception:
        pass


UPLOAD_STATE_JS = """() => {
    const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    const shortTexts = [...document.querySelectorAll('span,div,p,label,button')]
        .filter(el => visible(el) && el.children.length <= 2)
        .map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim())
        .filter(t => t.length > 0 && t.length <= 28);
    const uploadingLabel = shortTexts.some(t =>
        /^(上传中|正在上传|视频上传中|处理中|转码中)([.… ]*|\\s*\\d+(\\.\\d+)?%)?$/.test(t)
    );
    const bars = [...document.querySelectorAll('[role="progressbar"], [class*="progress-bar"]')].filter(visible);
    const barActive = bars.some(b => {
        const now = b.getAttribute('aria-valuenow');
        if (now !== null && now !== '') return Number(now) < 100;
        return false;
    });
    const hasReupload = shortTexts.some(t => t === '重新上传' || t === '替换视频' || t === '更换视频');
    const hasVideo = [...document.querySelectorAll('video')].some(v => visible(v) && (v.readyState >= 1 || !!v.poster));
    return { active: uploadingLabel || barActive, hasReupload, hasVideo };
}"""


def data_dir() -> Path:
    configured = os.environ.get("GOLDEARTH_VIDEO_DATA_DIR", "").strip()
    root = Path(configured) if configured else Path.home() / ".goldearth" / "video-studio"
    root.mkdir(parents=True, exist_ok=True)
    return root


def profile_dir(platform: str, account: str = "default") -> Path:
    safe = re.sub(r"[^0-9A-Za-z_.-]+", "_", account).strip("._") or "default"
    path = data_dir() / "publisher-profiles" / f"{platform}-{safe}"
    path.mkdir(parents=True, exist_ok=True)
    return path


def launch_persistent(p: Any, profile: Path, headless: bool):
    options = dict(
        user_data_dir=str(profile),
        headless=headless,
        viewport={"width": 1440, "height": 900},
        locale="zh-CN",
        timezone_id="Asia/Shanghai",
        ignore_default_args=["--enable-automation"],
        args=["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"],
    )
    last_error: Exception | None = None
    for channel in ("chrome", "msedge"):
        try:
            context = p.chromium.launch_persistent_context(channel=channel, **options)
            context.add_init_script(
                "Object.defineProperty(navigator, 'webdriver', { get: () => undefined });"
            )
            return context
        except Exception as exc:
            last_error = exc
    try:
        context = p.chromium.launch_persistent_context(**options)
        context.add_init_script(
            "Object.defineProperty(navigator, 'webdriver', { get: () => undefined });"
        )
        return context
    except Exception as exc:
        last_error = exc
    raise RuntimeError(
        "无法启动浏览器（已尝试 Chrome、Edge 和 Playwright Chromium）。"
        "请先在创作设置点击「一键初始化/修复上传环境」，或关闭已占用同一档案的浏览器窗口。"
        f"原始错误：{str(last_error)[-400:]}"
    ) from last_error


def goto_ready(page: Any, url: str, timeout: int = 45000) -> None:
    page.goto(url, wait_until="domcontentloaded", timeout=timeout)
    page.set_default_timeout(15000)


def js_click_text(page: Any, texts: list[str], exact: bool = True) -> bool:
    return bool(
        page.evaluate(
            """({texts, exact}) => {
                const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
                const nodes = [...document.querySelectorAll('button,a,[role="button"],div,span,xhs-publish-btn')].filter(el => {
                    if (!visible(el)) return false;
                    const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
                    if (!text || text.length > 40) return false;
                    return texts.some(t => exact ? text === t : text.includes(t));
                });
                nodes.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length || a.querySelectorAll('*').length - b.querySelectorAll('*').length);
                if (!nodes.length) return false;
                const target = nodes[0].closest('button,a,[role="button"],xhs-publish-btn') || nodes[0];
                target.click();
                return true;
            }""",
            {"texts": texts, "exact": exact},
        )
    )


def file_input_locator(page: Any, kind: str = "video"):
    inputs = page.locator('input[type="file"]')
    count = inputs.count()
    for index in range(count):
        item = inputs.nth(index)
        accept = (item.get_attribute("accept") or "").lower()
        if kind == "video" and ("video" in accept or ".mp4" in accept or not accept):
            return item
        if kind != "video":
            return item
    return inputs.first if count else None


def set_input_value(locator: Any, value: str) -> None:
    locator.fill(value)
    try:
        locator.evaluate(
            "el => { el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); }"
        )
    except Exception:
        pass


def fill_rich_text(page: Any, locator: Any, text: str) -> None:
    locator.click(timeout=15000)
    try:
        page.keyboard.press("Control+A")
        page.keyboard.press("Delete")
    except Exception:
        pass
    page.keyboard.insert_text(text)


def _visible_handles(page: Any, selector: str) -> list[Any]:
    handles = []
    for handle in page.query_selector_all(selector):
        try:
            if not handle.is_visible():
                continue
            box = handle.bounding_box()
            if box and box["width"] >= 40 and box["height"] >= 18:
                handles.append(handle)
        except Exception:
            continue
    return handles


def fill_input_robust(page: Any, selectors: list[str], value: str) -> Any:
    last_error: Exception | None = None
    for attempt in range(3):
        for selector in selectors:
            for handle in _visible_handles(page, selector):
                try:
                    handle.fill(value, timeout=8000)
                    current = handle.evaluate("el => el.value")
                    if value and str(current).strip():
                        return handle
                except Exception as exc:
                    last_error = exc
        if attempt < 2:
            deadline_sleep(1.5)
    raise RuntimeError(f"标题输入框填写失败：{str(last_error)[-300:]}")


def fill_rich_text_robust(page: Any, selectors: list[str], text: str) -> None:
    last_error: Exception | None = None
    probe = next((part for part in text.splitlines() if part.strip() and not part.strip().startswith("#")), "")
    probe = probe.strip()[:8]
    for _ in range(3):
        handles: list[Any] = []
        seen = set()
        for selector in selectors:
            for handle in _visible_handles(page, selector):
                key = handle.evaluate("el => { el.__geSeen = el.__geSeen || Math.random(); return el.__geSeen; }")
                if key not in seen:
                    seen.add(key)
                    handles.append(handle)
        for handle in handles:
            try:
                handle.click(timeout=8000)
                page.keyboard.press("Control+A")
                page.keyboard.press("Delete")
                page.keyboard.insert_text(text + " ")
                page.keyboard.press("Escape")
                handle.evaluate("el => el.blur()")
                content = (handle.evaluate("el => el.innerText || el.textContent || ''") or "").strip()
                if content and (not probe or probe in content):
                    return
            except Exception as exc:
                last_error = exc
        deadline_sleep(1.5)
    raise RuntimeError(f"正文输入框填写失败（已重试）：{str(last_error)[-300:]}")


def verification_open(page: Any, context: Any) -> bool:
    try:
        for frame in page.frames:
            fu = (frame.url or "").lower()
            if "verifycenter" in fu or "captcha" in fu or "sec_sdk" in fu or "/verify" in fu:
                return True
        for other in list(context.pages):
            if other != page:
                ou = (other.url or "").lower()
                if "verify" in ou or "captcha" in ou:
                    return True
        return bool(
            page.evaluate(
                """() => {
                    const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
                    for (const f of document.querySelectorAll('iframe')) {
                        const src = (f.src || '').toLowerCase();
                        if (visible(f) && (src.includes('verify') || src.includes('captcha'))) return true;
                    }
                    const labels = [...document.querySelectorAll('div,span,p,label,h2,h3,button')]
                        .filter(el => visible(el) && el.children.length <= 3)
                        .map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim())
                        .filter(t => t.length >= 4 && t.length <= 32);
                    return labels.some(t => /安全验证|身份验证|短信验证|手机验证|输入验证码|滑块验证|扫码验证|拖动滑块/.test(t));
                }"""
            )
        )
    except Exception:
        return False


def success_banner(page: Any) -> bool:
    try:
        return bool(
            page.evaluate(
                """() => {
                    const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
                    return [...document.querySelectorAll('div,span,p')].some(el => {
                        if (!visible(el) || el.children.length > 2) return false;
                        const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
                        return t.length >= 4 && t.length <= 20 && /^(作品|笔记)?发布成功[！!]?$/.test(t);
                    });
                }"""
            )
        )
    except Exception:
        return False


def _editor_handles(page: Any) -> list[Any]:
    handles = _visible_handles(page, 'div[contenteditable="true"], [contenteditable="true"]')
    if handles:
        return handles
    return _visible_handles(page, "textarea")


def _editor_end_focus(page: Any, handle: Any) -> None:
    try:
        handle.evaluate("el => el.focus()")
    except Exception:
        pass
    try:
        page.keyboard.press("Control+End")
    except Exception:
        pass


def join_official_activity(page: Any, platform: str, tag: str = "publish") -> str:
    try:
        if platform == "douyin":
            cards = page.locator('[class*="activity-list-container"] > div')
            best_idx = 0
            best_heat = -1
            for i in range(min(cards.count(), 12)):
                card = cards.nth(i)
                try:
                    if not card.is_visible():
                        continue
                    text = (card.inner_text(timeout=1000) or "").strip()
                    m = re.search(r"热度[:：]\s*(\d+)", text)
                    heat = int(m.group(1)) if m else 0
                    if heat >= best_heat:
                        best_heat = heat
                        best_idx = i
                except Exception:
                    continue
            if cards.count() == 0:
                log(tag, "当前视频未展示可参加的官方活动卡片")
                return ""
            chosen = cards.nth(best_idx)
            title = (chosen.inner_text(timeout=2000) or "").split("\n")[0].strip()[:40]
            ed_list = _editor_handles(page)
            if ed_list:
                _editor_end_focus(page, ed_list[0])
            before_text = (ed_list[0].inner_text() if ed_list else "")
            chosen.click(timeout=6000)
            deadline_sleep(1.5)
            cls_after = (chosen.get_attribute("class") or "")
            ed_now = _editor_handles(page)
            after_text = (ed_now[0].inner_text() if ed_now else "")
            if (title and title in after_text) or "add-" in cls_after or len(after_text) > len(before_text):
                log(tag, f"已参加官方活动：「{title}」（热度 {best_heat}）")
                return title
            log(tag, f"已点击官方活动「{title}」")
            return title

        act_buttons = page.locator('button.activity-action')
        if act_buttons.count():
            selected_cards = page.locator('.activity-card.selected')
            for i in range(min(selected_cards.count(), 5)):
                name_el = selected_cards.nth(i).locator('.activity-name').first
                if name_el.count():
                    name = (name_el.inner_text(timeout=1000) or "").strip()[:40]
                    if name:
                        log(tag, f"小红书活动已处于关联状态：「{name}」（不重复切换）")
                        return name
            for i in range(min(act_buttons.count(), 10)):
                btn = act_buttons.nth(i)
                try:
                    if not btn.is_visible() or (btn.inner_text(timeout=800) or "").strip() != "关联":
                        continue
                    card = btn.locator('xpath=ancestor::div[contains(@class,"activity-card")][1]')
                    name = (card.locator('.activity-name').first.inner_text(timeout=1500) or "").strip()[:40]
                    btn.click(timeout=5000)
                    deadline_sleep(1.5)
                    cls_after = card.get_attribute("class") or ""
                    btn_text_after = (btn.inner_text(timeout=1000) or "").strip()
                    if "selected" in cls_after or "取消" in btn_text_after:
                        log(tag, f"已关联小红书活动：「{name}」")
                        return name
                except Exception:
                    continue
            log(tag, "「关联活动」区块暂无可新关联的活动")
            return ""

        labels = page.locator("div,span").filter(has_text=re.compile(r"^(官方活动|平台活动|活动)$"))
        for i in range(min(labels.count(), 20)):
            lab = labels.nth(i)
            try:
                if not lab.is_visible() or len((lab.inner_text() or "").strip()) > 6:
                    continue
                section = lab.locator('xpath=ancestor::div[contains(@class,"content") or contains(@class,"section") or contains(@class,"item")][1]')
                container = section if section.count() else lab.locator("xpath=..")
                text_nodes = container.locator("div,button,span")
                for j in range(min(text_nodes.count(), 40)):
                    item = text_nodes.nth(j)
                    txt = (item.inner_text(timeout=600) or "").strip()
                    if item.is_visible() and 2 <= len(txt) <= 30 and txt not in ("官方活动", "平台活动", "活动") and "官方活动\n" not in txt:
                        item.click(timeout=3000)
                        deadline_sleep(1.2)
                        log(tag, f"已选择小红书活动标签：「{txt.splitlines()[0][:30]}」")
                        return txt.splitlines()[0][:30]
            except Exception:
                continue

        for btn_text in ("添加话题", "话题", "选择话题"):
            try:
                btn = page.locator("button,span,a").filter(has_text=re.compile(rf"^{re.escape(btn_text)}$")).first
                if btn.count() and btn.is_visible():
                    btn.click(timeout=4000)
                    deadline_sleep(2.0)
                    picked = page.evaluate(
                        r"""() => {
                            const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
                            const btns = [...document.querySelectorAll('button,div,span')].filter(e => visible(e) && /^(参与|参加|添加|选择)$/.test((e.innerText||'').trim()));
                            if (btns.length) { btns[0].click(); return (btns[0].innerText || '').trim(); }
                            const topics = [...document.querySelectorAll('[class*="topic-item"], [class*="topic"] li, li')].filter(e => visible(e) && (e.innerText||'').trim().length < 40 && (e.innerText||'').trim().length > 1);
                            if (topics.length) { const t = topics[0].innerText.trim(); topics[0].click(); return t; }
                            return '';
                        }"""
                    )
                    deadline_sleep(1.0)
                    page.keyboard.press("Escape")
                    if picked:
                        log(tag, f"已通过话题弹窗参加活动/话题：「{picked}」")
                        return picked
            except Exception:
                continue
        log(tag, "未检测到可点击的官方活动卡片（将继续添加话题标签）")
    except Exception as exc:
        log(tag, f"官方活动选择跳过（{str(exc)[:120]}）")
    return ""


def _find_topic_suggestions(page: Any, keyword: str) -> tuple[Any, str]:
    exact_name = page.locator('[class*="mention-suggest"] [class*="tag-hash-view-name"]')
    if exact_name.count():
        chosen = None
        for i in range(min(exact_name.count(), 15)):
            item = exact_name.nth(i)
            try:
                name = (item.inner_text(timeout=500) or "").strip()
                if item.is_visible() and name == keyword:
                    chosen = item
                    break
            except Exception:
                continue
        target = chosen or exact_name.first
        row = target.locator('xpath=ancestor::div[contains(@class,"tag-hash")][1]')
        return (row.first if row.count() else target), "douyin"

    for selector in (
        '[role="option"]',
        '[class*="topic-list"] li, [class*="topic-list"] [class*="item"]',
        '[class*="suggest"] [class*="item"], [class*="suggest"] li',
        '[class*="mention"] li, [class*="mention"] [class*="item"]',
    ):
        loc = page.locator(selector)
        visible_items = []
        for i in range(min(loc.count(), 30)):
            item = loc.nth(i)
            try:
                if not item.is_visible():
                    continue
                txt = (item.inner_text(timeout=400) or "").strip()
                if 1 <= len(txt) <= 40 and ("#" in txt or keyword in txt):
                    visible_items.append(item)
            except Exception:
                continue
        if visible_items:
            chosen = next((it for it in visible_items if keyword in (it.inner_text() or "")), visible_items[0])
            return chosen, "generic"
    return None, ""


def dismiss_guide_popovers(page: Any) -> None:
    try:
        for i in range(3):
            clicked = page.evaluate(
                r"""() => {
                    const btns = [...document.querySelectorAll('button')].filter(b => /^(我知道了|知道了|关闭)$/.test((b.innerText||'').trim()) && (b.offsetWidth || b.offsetHeight));
                    if (!btns.length) return false;
                    btns[0].click();
                    return true;
                }"""
            )
            if not clicked:
                break
            deadline_sleep(0.6)
    except Exception:
        pass


def _insert_xhs_topic_tags(page: Any, clean_tags: list[str], tag: str) -> tuple[int, int]:
    added = 0
    for keyword in clean_tags:
        keyword = re.sub(r"[#\s]+", "", keyword)
        if not keyword:
            continue
        try:
            dismiss_guide_popovers(page)
            handles = _editor_handles(page)
            if not handles:
                break
            _editor_end_focus(page, handles[0])
            before_count = int(page.evaluate(r"""() => document.querySelectorAll('div[contenteditable="true"] a.tiptap-topic').length""") or 0)

            topic_btn = page.locator('.topic-btn').first
            if topic_btn.count() and topic_btn.is_visible():
                topic_btn.click(timeout=4000)
            else:
                alt = page.locator('button,div,span').filter(has_text=re.compile(r"^话题$")).last
                alt.click(timeout=4000)
            page.keyboard.type(keyword, delay=70)

            items = page.locator('#creator-editor-topic-container .item')
            picked = None
            for _ in range(8):
                deadline_sleep(0.6)
                if items.count() == 0:
                    items = page.locator('div.item', has=page.locator('span.name'))
                if items.count() == 0:
                    continue
                chosen = None
                for i in range(min(items.count(), 20)):
                    it = items.nth(i)
                    try:
                        name = (it.locator('span.name').first.inner_text(timeout=400) or "").strip()
                        if it.is_visible() and name == f"#{keyword}":
                            chosen = it
                            break
                    except Exception:
                        continue
                picked = chosen or items.first
                break

            if picked is not None:
                try:
                    picked.click(timeout=4000)
                except Exception:
                    page.keyboard.press("Enter")
            else:
                page.keyboard.press("Space")

            page.keyboard.press("Escape")
            page.keyboard.type(" ", delay=20)
            deadline_sleep(0.6)
            after_count = int(page.evaluate(r"""() => document.querySelectorAll('div[contenteditable="true"] a.tiptap-topic').length""") or 0)
            added += 1
            if after_count <= before_count:
                log(tag, f"标签「{keyword}」未匹配到候选，已保留为文本")
        except Exception as exc:
            log(tag, f"小红书标签「{keyword}」处理异常：{str(exc)[:100]}")
            try:
                page.keyboard.press("Escape")
            except Exception:
                pass

    handles = _editor_handles(page)
    if handles:
        try:
            handles[0].evaluate("el => el.blur()")
        except Exception:
            pass
    chips = int(page.evaluate(r"""() => document.querySelectorAll('div[contenteditable="true"] a.tiptap-topic').length""") or 0)
    log(tag, f"话题标签已添加 {added}/{len(clean_tags)} 个，其中真实话题链接 {chips} 个")
    return added, chips


def insert_topic_tags(page: Any, tags: list[str], platform: str, tag: str = "publish", max_tags: int = 8) -> tuple[int, int]:
    clean_tags = tags[:max_tags]
    if platform == "xhs":
        return _insert_xhs_topic_tags(page, clean_tags, tag)
    added = 0
    real_chips = 0
    for keyword in clean_tags:
        keyword = re.sub(r"[#\s]+", "", keyword)
        if not keyword:
            continue
        handles = _editor_handles(page)
        if not handles:
            break
        editor = handles[0]
        try:
            is_editable = editor.get_attribute("contenteditable") == "true"
            _editor_end_focus(page, editor)
            page.keyboard.type(f" #{keyword}" if is_editable else f" #{keyword}", delay=60)
            if not is_editable:
                page.keyboard.type(" ", delay=30)
                added += 1
                continue

            picked = None
            for _ in range(6):
                deadline_sleep(0.6)
                cand, _mode = _find_topic_suggestions(page, keyword)
                if cand is not None:
                    picked = cand
                    break
            if picked is not None:
                try:
                    picked.click(timeout=4000)
                except Exception:
                    try:
                        picked.evaluate("el => el.click()")
                    except Exception:
                        page.keyboard.press("Enter")
            else:
                page.keyboard.press("Space")
            page.keyboard.press("Escape")
            page.keyboard.type(" ", delay=20)
            deadline_sleep(0.6)
            added += 1

            if platform == "douyin":
                check = page.evaluate(r"""() => document.querySelectorAll('[data-mention="#"]').length""")
                real_chips = max(real_chips, int(check or 0))
        except Exception as exc:
            log(tag, f"标签「{keyword}」插入异常：{str(exc)[:100]}")

    handles = _editor_handles(page)
    if handles:
        try:
            page.keyboard.press("Escape")
            handles[0].evaluate("el => el.blur()")
        except Exception:
            pass
    if platform == "douyin":
        log(tag, f"话题标签已添加 {added}/{len(clean_tags)} 个，其中真实话题芯片 {real_chips} 个")
    else:
        log(tag, f"话题标签已添加 {added}/{len(clean_tags)} 个")
    return added, real_chips


def normalize_tags(raw: str) -> list[str]:
    tags: list[str] = []
    for part in re.split(r"[,，\s]+", raw or ""):
        clean = part.strip().lstrip("#").strip()
        if clean and clean not in tags:
            tags.append(clean)
    return tags[:10]


def deadline_sleep(seconds: float = 1.0) -> None:
    time.sleep(seconds)


def finish_context(context: Any) -> None:
    try:
        context.close()
    except Exception:
        pass


def flush_exit(code: int) -> None:
    sys.stdout.flush()
    sys.stderr.flush()
    raise SystemExit(code)
