"""Rank song metadata against confirmed Douyin uploads. No network or audio I/O."""
from __future__ import annotations

import array
import json
import math
import re
import sys
import unicodedata
import zlib
from datetime import datetime
from pathlib import Path

HISTORY_SIZE = 5
_RECEIPT = re.compile(r"BGM[：:]\s*《([^》]+)》\s*(?:[-—]\s*([^（｜；\n]*))?")
_VERSION = r"(?:dj\b|remix|mix\b|live\b|cover\b|sped\s*up|slowed|edit\b|instrumental|acoustic|伴奏|翻唱|纯音乐|钢琴|变速|原版|加速|慢速|降调|升调|现场|抖音|片段|节选|副歌|完整版|[^()]{0,18}版$)"
_THEMES = (
    (("小猪", "海豹", "小猫", "小狗", "萌宠", "小鹿", "松鼠", "小动物"),
     ("俏皮", "可爱", "轻快", "跳跃", "小小", "快乐", "泡泡", "开心", "你笑", "微笑", "playful", "happy", "bounce", "cute", "smile")),
    (("小船", "岩洞", "峡谷", "瀑布", "溪", "湖", "森林", "云海", "雪山"),
     ("空灵", "远方", "山谷", "水面", "岸", "森林", "清晨", "微光", "钢琴", "山河", "氛围", "river", "mist", "echo", "sky", "ambient")),
    (("海岸", "沙丘", "海岛", "海水", "滑沙", "冲浪", "飞跃", "浪花", "海浪", "滑板"),
     ("自由", "海风", "浪花", "夏天", "出发", "节奏", "奔跑", "wave", "summer", "ocean", "drive", "house")),
    (("麦田", "指尖", "草", "花田", "树叶", "黄昏", "晚霞", "落日", "日落", "四季"),
     ("温柔", "日落", "晚风", "风吹", "回忆", "四季", "时光", "暖", "民谣", "梦", "dream", "sunset", "acoustic", "breeze")),
)
_OCCASIONS = (
    ("圣诞", "平安夜", "christmas", "xmas", "jingle bells", "santa claus", "noël"),
    ("迎新年", "新年", "跨年", "春节", "拜年", "过年", "new year"),
    ("生日", "birthday"),
    ("婚礼", "结婚", "wedding"),
    ("万圣", "halloween"),
    ("语录", "配音", "铃声", "儿歌", "童谣"),
    ("接运", "转运", "发财", "暴富", "大富大贵"),
    ("搞笑", "鬼畜", "整活", "哈基米", "电瓶车", "抽象", "喊麦"),
)
_WINTER = ("冬天", "下雪", "雪地", "雪山", "雪景", "雪化", "winter", "snow")


def clean(value):
    return unicodedata.normalize("NFKC", str(value or "")).casefold().strip()


def compact(value):
    return re.sub(r"[\W_]+", "", clean(value))


def song_key(name):
    """Recognize labeled alternate versions without collapsing unrelated subtitles."""
    text = clean(name)
    text = re.sub(r"[\(\[【]([^)\]】]*)[)\]】]",
                  lambda m: "" if re.search(_VERSION, m[1].strip()) else m[0], text)
    text = re.sub(r"(?:\s+|[-_·|:—])+(?:dj|remix|slowed|sped\s*up|cover|live|instrumental|钢琴版|加速版|伴奏版|纯音乐版|翻唱版|全曲|副歌|剪辑版[一二三\d]?)\s*$", "", text)
    return compact(text) or compact(name)


def _confirmed_records(root: Path):
    try:
        jobs = json.loads((root / "jobs.json").read_text(encoding="utf-8-sig"))
        if not isinstance(jobs, list):
            raise ValueError()
    except FileNotFoundError:
        return []
    except (ValueError, OSError) as e:
        raise ValueError("发布历史无法读取，请先核对工作室记录") from e
    records = []
    for job in jobs:
        if not isinstance(job, dict) or job.get("publishStatus") != "published" or job.get("status") != "ready":
            continue
        message = str(job.get("publishMessage") or "")
        match = _RECEIPT.search(message)
        if (not match or "小红书" in message or not song_key(match[1])
                or re.search(r"平台状态[：:]\s*(?:已提交|审核中)|已按本地状态记录为已发布", message)):
            continue
        try:
            at = datetime.fromisoformat(job["publishedAt"]).timestamp()
        except (KeyError, TypeError, ValueError, OSError, OverflowError):
            continue
        records.append((at, match[1], (match[2] or "").strip(), str(job.get("outputPath") or "")))
    records.sort(key=lambda item: item[0], reverse=True)
    return records[:HISTORY_SIZE]


def recent_uploads(root: Path):
    """Only trust confirmed receipts, not a draft, chart hint or abandoned retry."""
    return [(name, author) for _, name, author, _ in _confirmed_records(root)]


def recent_output_paths(root: Path, limit: int = 5):
    return [Path(path) for _, _, _, path in _confirmed_records(root) if path][:limit]


def envelope_fingerprint(pcm: bytes, sample_rate: int = 8000, block_ms: int = 100):
    """Volume-independent 100 ms loudness and zero-crossing envelope from mono s16le PCM."""
    if sample_rate < 1000 or block_ms < 20:
        return None
    step = int(sample_rate * block_ms / 1000)
    usable = len(pcm) // 2 * 2
    if len(pcm) < sample_rate * 4 * 2 or step < 2:
        return None
    samples = array.array("h", pcm[:usable])
    if sys.byteorder != "little":
        samples.byteswap()
    blocks = []
    for offset in range(0, len(samples) - step + 1, step):
        chunk = samples[offset:offset + step]
        energy = sum(value * value for value in chunk) / step
        if energy <= 1.0:
            blocks.append([-80.0, 0.0])
            continue
        crossings = sum(1 for a, b in zip(chunk, chunk[1:]) if (a < 0) != (b < 0)) / step
        blocks.append([round(10 * math.log10(energy), 3), round(crossings, 5)])
    return blocks


def _correlation(xs, ys):
    n = len(xs)
    mean_x, mean_y = sum(xs) / n, sum(ys) / n
    dx = [x - mean_x for x in xs]
    dy = [y - mean_y for y in ys]
    sx = math.sqrt(sum(v * v for v in dx))
    sy = math.sqrt(sum(v * v for v in dy))
    if sx < 1e-6 or sy < 1e-6:
        return 1.0 if abs(mean_x - mean_y) < 1.0 else 0.0
    return sum(a * b for a, b in zip(dx, dy)) / (sx * sy)


def fingerprints_match(a, b, threshold: float = 0.92) -> bool:
    """Same master recording, tolerating re-encoding, gain and up to 1 s lead-in offset."""
    if not a or not b:
        return False
    length = min(len(a), len(b))
    if length < 40:
        return False
    left, right = a[:length], b[:length]
    for shift in range(-10, 11, 2):
        if shift >= 0:
            lseg, rseg = left[shift:], right[:length - shift]
        else:
            lseg, rseg = left[:length + shift], right[-shift:]
        if len(lseg) < 40:
            continue
        energy = _correlation([p[0] for p in lseg], [p[0] for p in rseg])
        zcr = _correlation([p[1] for p in lseg], [p[1] for p in rseg])
        if 0.6 * energy + 0.4 * zcr >= threshold:
            return True
    return False


def _grams(text):
    return {word[i:i+2] for word in re.findall(r"[^\W_]+", clean(text))
            for i in range(len(word)-1) if not word[i:i+2].isdigit()}


def _has(text, words):
    return any(w in text for w in words)


def _themes(text):
    return {i for i, (scene, _) in enumerate(_THEMES) if _has(text, scene)}


def _moods(name):
    # Generic version labels like "(节奏氛围)" describe the edit, not the scene.
    text = re.sub(r"[（(\[【][^（）()\[\]【】]*?(?:节奏|氛围)[^（）()\[\]【】]*?[)）\]】]", " ", name)
    return {i for i, (_, cues) in enumerate(_THEMES) if _has(clean(text), cues)}


def rank_songs(songs, title, desc, tags, *, recent=(), style="", hint=""):
    """Filter before ranking so cached and secondary choices obey the same rules."""
    blocked = {song_key(name) for name, _ in recent}
    authors = {compact(author) for _, author in recent[:2] if compact(author)}
    last_mood = _moods(recent[0][0]) if recent else set()
    headline = clean(title)
    context = clean(f"{title} {tags} {desc[:80]}")
    focus = _themes(headline) or _themes(context)
    extra = _themes(context) - focus
    if not focus and style in ("moments", "vista"):
        extra.add(2 if style == "moments" else 1)
    main, secondary = _grams(f"{title} {tags}"), _grams(desc[:80])
    preferred = song_key(hint)
    result = []
    for idx, song in enumerate(songs):
        name = clean(song.get("music_name"))
        key = song_key(name)
        if not key or key in blocked:
            continue
        if (any(_has(name, group) and not _has(context, group) for group in _OCCASIONS)
                or (_has(name, _WINTER) and not _has(context, _WINTER + _OCCASIONS[0]))
                or any(year not in context for year in re.findall(r"20\d\d年", name))):
            continue
        mood, grams = _moods(name), _grams(name)
        score = 10 * bool(focus & mood) + 2 * bool(extra & mood)
        if focus and mood and not mood & focus:
            score -= 2
        score += 3 * min(2, len(main & grams)) + min(2, len(secondary & grams))
        score += 4 * (key == preferred) - 3 * bool(mood & last_mood)
        score -= 8 * (compact(song.get("music_author")) in authors)
        # Keep a small chart preference, but avoid always picking the first
        # entry when no title overlaps. The same edit has a stable tie break.
        tie = zlib.crc32(f"{context}|{style}|{key}".encode("utf-8"))
        result.append((score, -(idx // 10), tie, -idx, key, song))
    unique = {}
    for *_, key, song in sorted(result, reverse=True):
        unique.setdefault(key, song)
    if not unique:
        raise ValueError("没有可用的新曲，已排除近期同曲及不相关的节庆曲。请选择其他已授权曲目或保留原声")
    return list(unique.values())
