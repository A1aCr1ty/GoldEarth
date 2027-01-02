"""Offline tests for music selection, cache fallbacks and local audio headroom."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src-tauri/resources/video-publisher"))
import bgm
from music_rotation import envelope_fingerprint, fingerprints_match, recent_uploads, rank_songs, song_key


def song(name, author="测试乐手", count=1):
    return dict(music_name=name, music_author=author, music_id=name + author, user_count=count)


def published(name, day, author="示例艺人"):
    return dict(status="ready", publishStatus="published",
                publishMessage=f"抖音回执 · 平台状态：已发布｜BGM：《{name}》- {author}（热门榜自动匹配）",
                publishedAt=f"2027-01-{day:02d}T11:00:00+08:00")


class Rotation(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = self.root / "jobs.json"
        env = patch.dict(os.environ, GOLDEARTH_VIDEO_DATA_DIR=temp.name,
                         GOLDEARTH_EDIT_STYLE="other", GOLDEARTH_BGM_SUGGESTION="")
        env.start()
        self.addCleanup(env.stop)

    def write_history(self, items):
        self.file.write_text(json.dumps(items), encoding="utf-8")

    def test_history_is_published_only_ordered_and_bounded(self):
        pending = dict(published("失败", 22), publishStatus="publish_failed")
        elsewhere = dict(published("其他平台", 21), publishMessage="小红书｜BGM：《其他平台》")
        manual = dict(published("手工", 20), publishMessage="已按本地状态记录为已发布")
        unverified = dict(published("审核中", 19), publishMessage="平台状态：审核中｜BGM：《审核中》")
        self.write_history([pending, elsewhere, manual, unverified, None] + [published(f"歌{day}", day) for day in range(1, 8)])
        history = recent_uploads(self.root)
        self.assertEqual([s for s, _ in history], ["歌7", "歌6", "歌5", "歌4", "歌3"])
        self.assertEqual(history[0][1], "示例艺人")

    def test_season_and_subject(self):
        choices = list(map(song, ["Winter Christmas", "无提示", "清晨的山谷", "快乐泡泡", "浪花跳动"]))
        first = lambda title: bgm.pick_song(choices, "", title, "", "治愈系风景")[0]["music_name"]
        self.assertEqual(first("小猪从碧蓝的水里探头"), "快乐泡泡")
        self.assertEqual(first("小船从岩洞旁划过"), "清晨的山谷")
        self.assertEqual(first("滑过沙丘"), "浪花跳动")
        self.assertEqual(first("Christmas in town"), "Winter Christmas")
        self.assertNotIn("Winter Christmas", [s["music_name"] for s in rank_songs(choices, "雪山", "", "")])

    def test_variants_and_body(self):
        for name in ["Morning wave", "MORNING WAVE（钢琴版）", "Morning Wave - Live", "Morning Wave (2025 Remix)",
                     "Morning wave_加速版", "Morning Wave [Instrumental]"]:
            self.assertEqual(song_key(name), "morningwave")
        self.assertNotEqual(song_key("远方（南风）"), song_key("远方（北风）"))
        choices = [song("远方", "甲"), song("远方（翻唱）", "乙"), song("晚风", "甲"), song("微光", "丙")]
        pool = rank_songs(choices, "风景", "", "", recent=[("远方", "甲")], hint="远方")
        self.assertEqual([s["music_name"] for s in pool], ["微光", "晚风"])

    def test_preserve_manual_keyword_original_and_do_not_fall_back_to_first(self):
        choices = [song("晴天 (伴奏)", count=40), song("晴天", count=1)]
        self.write_history([published("晴天", 1)])
        self.assertEqual(bgm.pick_song(choices, "晴天", "", "", ""), (choices[1], True))
        with patch.object(bgm, "fetch_hot_songs", side_effect=AssertionError("no chart for original")):
            self.assertEqual(bgm.prepare_bgm(None, None, "film.mp4", "原声", "", "", "", self.root)[0], "film.mp4")
        with patch.object(bgm, "fetch_hot_songs", return_value=choices), \
             patch.object(bgm, "_search_song_via_ui", return_value=None), \
             patch.object(bgm, "download_audio", side_effect=AssertionError("unexpected audio call")) as fetch:
            with self.assertRaisesRegex(RuntimeError, "未匹配"):
                bgm.prepare_bgm(None, None, "film.mp4", "另一首", "", "", "", self.root)
            fetch.assert_not_called()

    def test_every_fallback_obeys_rotation_even_with_stale_plan_and_cache(self):
        old, old_alt, new, warm = song("片头"), song("片头 (Live)"), song("快乐泡泡"), song("夜雾")
        self.write_history([published("片头", 1)])
        os.environ["GOLDEARTH_BGM_SUGGESTION"] = "片头"
        cached = self.root / "cache"
        cached.write_bytes(bytes(21000))
        with patch.object(bgm, "fetch_hot_songs", return_value=[old, old_alt, new, warm]), \
             patch.object(bgm, "_audio_cache_path", side_effect=lambda s: cached if s is old else self.root / "absent"), \
             patch.object(bgm, "download_audio", side_effect=[ValueError("offline"), cached]) as fetch, \
             patch.object(bgm, "mux_bgm_video", return_value=self.root / "result.mp4"):
            _, picked, _ = bgm.prepare_bgm(None, None, str(self.root / "video.mp4"), "片头", "小猪", "", "", self.root)
            self.assertEqual(picked, warm)
            self.assertEqual([c.args[1] for c in fetch.call_args_list], [new, warm])

    def test_no_eligible_tracks_stops_before_audio_or_publication(self):
        self.write_history([published("一路", 1)])
        with patch.object(bgm, "fetch_hot_songs", return_value=[song("一路 (Remix)"), song("生日歌")]), \
             patch.object(bgm, "download_audio") as fetch:
            with self.assertRaisesRegex(RuntimeError, "没有可用的新曲"):
                bgm.prepare_bgm(None, None, "film.mp4", "", "旅行", "", "", self.root)
            fetch.assert_not_called()

    def test_stable_ties_vary_with_context(self):
        choices = [song("甲"), song("乙"), song("丙")]
        pick = lambda text: rank_songs(choices, text, "", "")[0]["music_name"]
        self.assertEqual(pick("森林"), pick("森林"))
        self.assertGreater(len({pick(f"素材{i}") for i in range(20)}), 1)

    def test_bracketed_rhythm_label_does_not_override_genre_mood(self):
        choices = [song("诛仙台 (节奏氛围)-全曲", "DJ甲"), song("Dreams（deep house）-全曲", "乙"), song("白日梦醒（节奏版）", "丙")]
        pool = rank_songs(choices, "冲浪板上站起一个人", "海湾", "冲浪,沙滩", style="moments")
        self.assertEqual(pool[0]["music_name"], "Dreams（deep house）-全曲")

    def test_volume_headroom(self):
        self.assertAlmostEqual(bgm.level_gain(-10.6, 1.1), -5.4)
        self.assertAlmostEqual(bgm.level_gain(-26, 0.2), -2.7)
        self.assertAlmostEqual(bgm.level_gain(-30, -18), 6)
        self.assertAlmostEqual(bgm.level_gain(-6, 2), -10)

    @staticmethod
    def pcm_signal(variant=0, seconds=12):
        import array
        import math
        rate = 8000
        samples = array.array("h")
        for i in range(rate * seconds):
            t = i / rate
            beat = 0.35 + 0.65 * ((math.sin(2 * math.pi * (3 + variant) * t) + 1) / 2) ** 4
            slow = 0.5 + 0.5 * math.sin(2 * math.pi * (0.7 + 0.23 * variant) * t)
            freq = (180 + 90 * variant) if int(t * 2) % 3 else (310 + 70 * variant)
            samples.append(int(24000 * beat * slow * math.sin(2 * math.pi * freq * t)))
        return samples.tobytes()

    def test_audio_fingerprint_gain_offset_and_distinct_tracks(self):
        first = envelope_fingerprint(self.pcm_signal(0))
        quieter = envelope_fingerprint(self.pcm_signal(0))
        # Rebuild with a 0.6 s offset and smaller amplitude to simulate lead-in and gain changes.
        import array
        shifted = array.array("h", [int(x * 0.45) for x in array.array("h", self.pcm_signal(0))[4800:]])
        shifted_fp = envelope_fingerprint(shifted.tobytes())
        other = envelope_fingerprint(self.pcm_signal(1))
        self.assertIsNotNone(first)
        self.assertIsNone(envelope_fingerprint(b"\x00\x00" * 400))
        self.assertTrue(fingerprints_match(first, quieter))
        self.assertTrue(fingerprints_match(first, shifted_fp))
        self.assertFalse(fingerprints_match(first, other))

    def test_auto_skips_same_audio_under_different_names_and_stops_when_exhausted(self):
        self.write_history([published("片头旧名", 1)])
        songs = [song("片头替身甲", "甲"), song("片头替身乙", "乙"), song("全新配乐", "丙")]
        for s in songs:
            (self.root / f"{s['music_id']}.m4a").write_bytes(b"x")
        audio_files = {self.root / f"{s['music_id']}.m4a": s for s in songs}
        old_fp = [[10.0, 0.2]] * 100
        new_fp = [[float(i % 7), 0.1] for i in range(100)]
        fetch_fp = lambda _ffmpeg, path: old_fp if audio_files[path]["music_name"] != "全新配乐" else new_fp
        with patch.object(bgm, "fetch_hot_songs", return_value=songs), \
             patch.object(bgm, "download_audio", side_effect=lambda _ctx, s, max_urls=4: self.root / f"{s['music_id']}.m4a") as dl, \
             patch.object(bgm, "audio_fingerprint", side_effect=fetch_fp), \
             patch.object(bgm, "recent_audio_fingerprints", return_value=[old_fp]), \
             patch.object(bgm, "mux_bgm_video", return_value=self.root / "mixed.mp4") as mux:
            _, picked, note = bgm.prepare_bgm(None, None, str(self.root / "video.mp4"), "", "小猪", "", "", self.root)
            self.assertEqual(picked["music_name"], "全新配乐")
            called = [c.args[1]["music_name"] for c in dl.call_args_list]
            self.assertEqual(called[-1], "全新配乐")
            self.assertIn("片头替身甲", called[:-1])
            self.assertIn("全新配乐", note)
            self.assertTrue(mux.called)

            dl.reset_mock()
            mux.reset_mock()
            with patch.object(bgm, "audio_fingerprint", return_value=old_fp):
                with self.assertRaisesRegex(RuntimeError, "实际音轨与近期发布重复"):
                    bgm.prepare_bgm(None, None, str(self.root / "video.mp4"), "", "小猪", "", "", self.root)
            self.assertFalse(mux.called)

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires FFmpeg")
    def test_real_ffmpeg_reencoded_audio_matches(self):
        import subprocess
        wav = self.root / "tone.wav"
        m4a = self.root / "tone.m4a"
        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
                        "-i", "-", "-c:a", "pcm_s16le", str(wav)], input=self.pcm_signal(2), check=True, timeout=20)
        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-i", str(wav), "-af", "volume=0.5",
                        "-c:a", "aac", "-b:a", "64k", str(m4a)], check=True, timeout=20)
        fp_a = bgm.audio_fingerprint("ffmpeg", wav)
        fp_b = bgm.audio_fingerprint("ffmpeg", m4a)
        self.assertTrue(fingerprints_match(fp_a, fp_b))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires FFmpeg")
    def test_local_encoded_output_noise_only(self):
        # Non-musical, deterministic test signal. No account, browser or network.
        source = self.root / "example" / "video.mp4"
        source.parent.mkdir()
        sound = self.root / "noise.wav"
        def run(*args):
            subprocess.run(["ffmpeg", "-v", "error", "-nostdin", *args], check=True, timeout=20)
        run("-f", "lavfi", "-i", "color=c=gray:s=90x160:r=30:d=6.4", "-an", str(source))
        run("-f", "lavfi", "-i", "anoisesrc=d=2.5:a=0.95:s=2", str(sound))
        dest = bgm.mux_bgm_video(source, sound)
        level, peak = bgm.measure_audio("ffmpeg", dest)
        self.assertLessEqual(peak, -1)
        self.assertAlmostEqual(level, -16., delta=.5)
        probe = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=duration", "-of", "json", str(dest)])
        durations = [float(s["duration"]) for s in json.loads(probe)["streams"]]
        self.assertEqual(len(durations), 2)
        for d in durations:
            self.assertAlmostEqual(d, 6.4, delta=.05)


if __name__ == "__main__":
    unittest.main()
