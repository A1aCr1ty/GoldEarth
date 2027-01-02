"""Local, synthetic creator exports. No login, browser or network required."""
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.sax.saxutils import escape
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src-tauri" / "resources" / "video-publisher"))
from work_report import number, rate, summarize


class ReportTest(unittest.TestCase):
    def report(self, rows):
        headers = "作品名称 发布时间 体裁 审核状态 播放量 点赞量 分享量 收藏量 平均播放时长 2s跳出率 5s完播率 完播率 封面点击率 评论量 主页访问量 粉丝增量".split()
        xml = []
        for i, row in enumerate([headers] + rows, 1):
            cells = []
            for j, value in enumerate(row):
                if value is None:
                    continue
                ref = chr(ord("A") + j) + str(i)
                if value == "视频":
                    cells.append(f'<c r="{ref}" t="s"><v>0</v></c>')
                elif isinstance(value, str):
                    cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(value)}</t></is></c>')
                else:
                    cells.append(f'<c r="{ref}"><v>{value}</v></c>')
            xml.append("<row>" + "".join(cells) + "</row>")
        with TemporaryDirectory() as folder:
            path = Path(folder) / "report.xlsx"
            with ZipFile(path, "w") as book:
                book.writestr("xl/sharedStrings.xml", "<sst><si><t>视频</t></si></sst>")
                book.writestr("xl/worksheets/sheet1.xml",
                              "<worksheet><sheetData>" + "".join(xml) + "</sheetData></worksheet>")
            return summarize(path, datetime(2026, 3, 2, 4, tzinfo=timezone.utc))

    def test_valid_samples_medians_and_boundary(self):
        data = self.report([
            ["甲 一句文案 #测试", "2026/03/01 12:00", "视频", "公开", 40, 1, 0, 2, 4.5, "65％", "20%", 0.05],
            ["乙", "2026-03-01 12:00:01", "视频", "公开", 20, 2, 1, None, 8, "40%", "32%", 0.08],
            ["丙", "2026-02-28 11:00", "视频", "公开", 80, 3, None, 1, None, 0.8, None, 0],
            ["丁", "时间未知", "视频", "公开", 5, 1, 0, 0, 2, 2, "110%", None],
            ["零播放", "2026-02-28 10:00", "视频", "公开", 0, 1, 3, 0, 9, 0, 1, 1],
            ["待查", "2026-02-28 11:00", "视频", "需优化", 10, 1, 4, 0, 1, 0.9, 0, 0],
            ["缺失", "2026-02-28 11:00", "视频", "公开", None],
            ["图集", "2026-02-28 11:00", "图文", "公开", 800],
        ])
        self.assertEqual(data["collectedAt"], "2026-03-02 12:00")
        self.assertEqual((data["total"], data["count"], data["flagged"], data["zeros"]), (7, 4, 1, 1))
        self.assertEqual(data["totals"], {"shares": 1, "saves": 3})
        self.assertEqual(data["samples"]["five"], 2)
        self.assertAlmostEqual(data["metrics"]["five"], 0.26)
        mature = data["mature"]
        self.assertEqual(mature["count"], 2)
        self.assertEqual(mature["metrics"]["views"], 60)
        self.assertEqual(mature["metrics"]["finish"], 0.025)
        self.assertEqual(mature["samples"]["shares"], 1)
        self.assertEqual(mature["totals"], {"shares": 0, "saves": 3})
        ages = {w["title"]: w["ageHours"] for w in data["works"]}
        self.assertEqual(ages["甲 一句文案"], 24)
        self.assertEqual(ages["乙"], 23)
        self.assertIsNone(ages["丁"])

    def test_totals_use_the_entire_export_and_preserve_missing_values(self):
        data = self.report([[str(i), "2026-03-02 11:00", "视频", "公开", i + 1, 0, 1] for i in range(51)])
        self.assertEqual(len(data["works"]), 50)
        self.assertEqual(data["totals"]["shares"], 51)
        self.assertIsNone(data["totals"]["saves"])
        self.assertEqual(data["mature"]["count"], 0)
        self.assertIsNone(data["mature"]["metrics"]["five"])
        self.assertIsNone(data["mature"]["totals"]["shares"])

    def test_cover_and_profile_keep_missing_distinct_from_zero(self):
        data = self.report([
            ["甲", "2026-02-28 13:00", "视频", "公开", 10] + [None]*7 + ["12.5%", 0, 1, -1],
            ["乙", "2026-02-28 14:00", "视频", "公开", 15] + [None]*7 + ["--", 2, None, 1],
            ["丙", "2026-02-28 15:00", "视频", "公开", 0] + [None]*7 + ["75%", 6, 19, 4],
        ])
        self.assertEqual(data["metrics"]["cover"], .125)
        self.assertEqual(data["samples"]["cover"], 1)
        self.assertEqual(data["totals"]["comments"], 2)
        self.assertEqual(data["totals"]["profile"], 1)
        self.assertEqual(data["totals"]["followers"], 0)
        self.assertIsNone(data["works"][1]["profile"])

    def test_unavailable_values_and_non_video_exports(self):
        self.assertEqual(number(" 1,200 "), 1200)
        self.assertEqual(rate("100％"), 1)
        for x in ("--", "-0.5", "120%", "NaN", "inf", "", None):
            self.assertIsNone(rate(x))
        with self.assertRaisesRegex(ValueError, "未找到视频"):
            self.report([["图集", "2026-03-02 11:00", "图文", "公开", 10]])


if __name__ == "__main__":
    unittest.main()
