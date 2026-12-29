"""Read a Douyin creator export locally. Never submit or modify a work."""
from pathlib import Path
from statistics import median
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import json
import math
import re
import tempfile


def sheet_rows(path):
    with ZipFile(path) as book:
        def xml(name):
            if book.getinfo(name).file_size > 16 * 1024 * 1024:
                raise ValueError("工作表过大")
            return ET.fromstring(book.read(name))

        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            shared = ["".join(item.itertext()) for item in xml("xl/sharedStrings.xml")]
        sheet = xml("xl/worksheets/sheet1.xml")
        headers = {}
        for row in sheet.findall(".//{*}sheetData/{*}row"):
            cells = {}
            for cell in row.findall("{*}c"):
                col = cell.get("r", "").rstrip("0123456789")
                value = cell.findtext("{*}v", "")
                if cell.get("t") == "s" and value:
                    value = shared[int(value)]
                elif cell.get("t") == "inlineStr":
                    value = "".join(cell.itertext())
                cells[col] = value.strip()
            if not headers:
                if "作品名称" in cells.values():
                    headers = cells
            else:
                yield {headers[k]: cells.get(k, "") for k in headers}


def number(value):
    try:
        n = float(value.replace(",", "").rstrip("%"))
        if math.isfinite(n) and n >= 0:
            return n / 100 if value.endswith("%") else n
    except (AttributeError, ValueError, TypeError):
        pass
    return None


def summarize(path):
    works = []
    for row in sheet_rows(path):
        if "视频" not in row.get("体裁", ""):
            continue
        name = row["作品名称"].split()
        works.append(dict(title=name[0][:32] if name else "未命名", time=row["发布时间"][:16],
                          status=row["审核状态"], views=number(row["播放量"]),
                          likes=number(row.get("点赞量")), seconds=number(row.get("平均播放时长")),
                          jump=number(row["2s跳出率"]), five=number(row["5s完播率"]),
                          finish=number(row["完播率"])))
    if not works:
        raise ValueError("未找到视频数据")
    works.sort(key=lambda w: w["time"], reverse=True)
    comparable = [w for w in works if w["status"] == "公开" and (w["views"] or 0) > 0]
    metrics = {}
    for key in ("views", "jump", "five", "finish", "seconds"):
        vals = [w[key] for w in comparable if w[key] is not None]
        metrics[key] = median(vals) if vals else None
    return dict(total=len(works), count=len(comparable), metrics=metrics,
                zeros=sum(w["views"] == 0 and w["status"] == "公开" for w in works),
                flagged=sum(w["status"] != "公开" for w in works), works=works[:50])


def export_report(context):
    page = context.new_page()
    try:
        page.goto("https://creator.douyin.com/creator-micro/content/manage",
                  wait_until="domcontentloaded", timeout=30000)
        page.get_by_text("导出数据", exact=True).first.wait_for(timeout=12000)
        if not re.match(r"^https://creator\.douyin\.com/", page.url):
            return 3
        with tempfile.TemporaryDirectory(prefix="gold-earth-stats-") as scratch:
            with page.expect_download(timeout=20000) as export:
                page.get_by_text("导出数据", exact=True).first.click(timeout=5000)
            path = Path(scratch) / "works.xlsx"
            export.value.save_as(path)
            print("REPORT=" + json.dumps(summarize(path)), flush=True)
        return 0
    finally:
        page.close()
