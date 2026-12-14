import contextlib
import hashlib
import importlib.metadata
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time


def desktop_name():
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    user32.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    user32.OpenInputDesktop.restype = wintypes.HANDLE
    user32.GetUserObjectInformationW.argtypes = [wintypes.HANDLE, ctypes.c_uint, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    user32.GetUserObjectInformationW.restype = wintypes.BOOL
    user32.CloseDesktop.argtypes = [wintypes.HANDLE]
    user32.CloseDesktop.restype = wintypes.BOOL
    desktop = user32.OpenInputDesktop(0, False, 0x0001)
    if not desktop:
        return "unknown"
    try:
        value = ctypes.create_unicode_buffer(256)
        required = wintypes.DWORD()
        user32.GetUserObjectInformationW(desktop, 2, value, ctypes.sizeof(value), ctypes.byref(required))
        return value.value or "unknown"
    finally:
        user32.CloseDesktop(desktop)


def ensure_unlocked():
    if desktop_name().lower() == "winlogon":
        raise RuntimeError("Windows 当前处于锁屏状态；请解锁后重试剪映导出")


def status():
    import pyJianYingDraft
    import uiautomation

    executable = Path(os.environ.get("GOLDEARTH_JIANYING", r"D:\JianyingPro\JianyingPro.exe"))
    if not executable.is_file():
        candidates = [
            Path(os.environ.get("LOCALAPPDATA", "")) / "JianyingPro" / "JianyingPro.exe",
            Path(os.environ.get("PROGRAMFILES", "")) / "JianyingPro" / "JianyingPro.exe",
        ]
        executable = next((path for path in candidates if path.is_file()), executable)
    desktop = desktop_name()
    locked = desktop.lower() == "winlogon"
    print(json.dumps({
        "ready": executable.is_file() and not locked,
        "executable": str(executable),
        "desktop": desktop,
        "message": "Windows 当前锁屏，无法操作剪映；请解锁后重试" if locked else "剪映环境已就绪",
        "draftVersion": importlib.metadata.version("pyJianYingDraft"),
        "automationVersion": importlib.metadata.version("uiautomation"),
    }, ensure_ascii=False))


def patched_controller():
    from pyJianYingDraft import jianying_controller

    def desc_matcher(target_desc, depth=2, exact=False):
        target = target_desc.lower()
        if target == "exportpath":
            target = "exportpathinput"

        def matcher(control, _depth):
            description = (control.GetPropertyValue(30159) or "").lower()
            return target == description if exact else target in description

        return matcher

    jianying_controller.ControlFinder.desc_matcher = staticmethod(desc_matcher)
    original_get_window = jianying_controller.JianyingController.get_window

    def get_window(self):
        original_get_window(self)
        if self.app_status == "edit":
            export_window = self.app.WindowControl(
                searchDepth=1,
                Compare=lambda control, _depth: "ExportWindow" in control.ClassName,
            )
            if export_window.Exists(0):
                self.app = export_window
                self.app_status = "pre_export"
        if self.app.IsMinimize():
            self.app.Restore()
            self.app.SetActive()
            time.sleep(1)
        self.app.SetTopmost()

    jianying_controller.JianyingController.get_window = get_window
    return jianying_controller.JianyingController


def ensure_foreground(control):
    import ctypes

    control.SetActive()
    control.SetTopmost()
    if ctypes.windll.user32.GetForegroundWindow() != control.NativeWindowHandle:
        raise RuntimeError("剪映未处于前台；请暂停其他桌面操作，点击剪映窗口后重试，避免误触其他应用")


def export_current_draft(controller, draft_name, output):
    import uiautomation as uia
    from pyJianYingDraft import jianying_controller

    controller.get_window()
    if controller.app_status != "edit":
        raise RuntimeError("剪映草稿没有进入编辑状态")
    app = controller.app
    ensure_foreground(app)
    export_path = Path.home() / "Videos" / f"{draft_name}.mp4"
    if export_path.exists():
        raise FileExistsError(f"默认导出位置已有同名文件，已停止覆盖：{export_path}")
    rectangle = app.BoundingRectangle
    width = rectangle.right - rectangle.left
    height = rectangle.bottom - rectangle.top
    uia.Click(int(rectangle.left + width * 0.916), int(rectangle.top + height * 0.018))

    finder = jianying_controller.ControlFinder.desc_matcher
    started = time.time()
    previous_size = -1
    stable_reads = 0
    confirmed = False
    while time.time() - started < 1200:
        if export_path.is_file():
            size = export_path.stat().st_size
            stable_reads = stable_reads + 1 if size > 0 and size == previous_size else 0
            previous_size = size
            if stable_reads >= 3:
                shutil.move(str(export_path), str(output))
                return
        if not confirmed and time.time() - started > 5:
            controller.get_window()
            if controller.app_status == "pre_export":
                confirm = controller.app.TextControl(searchDepth=5, Compare=finder("ExportOkBtn", exact=True))
                if confirm.Exists(0):
                    confirm.Click(simulateMove=False)
                    confirmed = True
        time.sleep(1)
    raise TimeoutError(f"等待剪映导出文件超时：{export_path}；请检查导出窗口和默认输出目录")


def export_with_compatibility(controller, draft_name, output):
    import uiautomation as uia
    from pyJianYingDraft import exceptions

    try:
        controller.export_draft(draft_name, str(output), timeout=1200)
        return
    except exceptions.DraftNotFound:
        if controller.app_status != "home":
            raise
    controller.app.Restore()
    controller.app.Maximize()
    controller.app.SetActive()
    controller.app.SetTopmost()
    time.sleep(2)
    ensure_foreground(controller.app)
    rectangle = controller.app.BoundingRectangle
    width = rectangle.right - rectangle.left
    height = rectangle.bottom - rectangle.top
    uia.Click(int(rectangle.left + width * 0.19), int(rectangle.top + height * 0.765))
    time.sleep(10)
    export_current_draft(controller, draft_name, output)


def render(payload):
    import pyJianYingDraft as draft

    ensure_unlocked()
    directory = Path(payload["directory"]).resolve()
    clips = payload["clips"]
    bgm_path = Path(payload["bgmPath"]).resolve()
    output = directory / "video.mp4"
    if not clips or not bgm_path.is_file():
        raise ValueError("缺少画面片段或 BGM")
    if output.exists():
        raise FileExistsError("目标成片已存在，已停止重复导出")

    draft_root = Path(os.environ["LOCALAPPDATA"]) / "JianyingPro" / "User Data" / "Projects" / "com.lveditor.draft"
    draft_root.mkdir(parents=True, exist_ok=True)
    draft_name = f"GE-{hashlib.sha256(payload['jobId'].encode('utf-8')).hexdigest()[:12]}"
    script = draft.DraftFolder(str(draft_root)).create_draft(draft_name, 1080, 1920, allow_replace=False)
    script.append_track(draft.TrackSpec(draft.TrackType.video, "画面"))
    script.append_track(draft.TrackSpec(draft.TrackType.audio, "BGM"))

    cursor = 0
    for index, clip in enumerate(clips):
        path = Path(clip["path"]).resolve()
        duration = int(round(float(clip["duration"]) * 1_000_000))
        if not path.is_file() or duration < 100_000:
            raise ValueError(f"第 {index + 1} 个片段无效")
        material = draft.VideoMaterial(str(path))
        segment = draft.VideoSegment(material, draft.trange(cursor, duration), volume=0.0)
        script.add_segment(segment, "画面")
        cursor += duration

    bgm = draft.AudioMaterial(str(bgm_path))
    if bgm.duration < cursor:
        raise ValueError(f"BGM 只有 {bgm.duration / 1_000_000:.1f} 秒，短于成片 {cursor / 1_000_000:.1f} 秒；请更换更长的音频")
    audio = draft.AudioSegment(
        bgm,
        draft.trange(0, cursor),
        source_timerange=draft.trange(0, cursor),
        volume=0.6,
    )
    audio.add_fade(min(300_000, cursor // 10), min(800_000, cursor // 5))
    script.add_segment(audio, "BGM")
    script.save()

    draft_file = draft_root / draft_name / "draft_content.json"
    content = json.loads(draft_file.read_text(encoding="utf-8"))
    if content.get("materials", {}).get("texts"):
        raise ValueError("剪映草稿包含文字轨，已停止导出")
    if not content.get("materials", {}).get("audios"):
        raise ValueError("剪映草稿缺少独立 BGM 音轨")

    executable = Path(payload["jianyingPath"])
    controller_class = patched_controller()
    try:
        controller = controller_class()
    except Exception:
        if not executable.is_file():
            raise FileNotFoundError(f"剪映专业版未安装或路径无效：{executable}")
        subprocess.Popen([str(executable)], cwd=str(executable.parent))
        deadline = time.time() + 60
        while True:
            try:
                controller = controller_class()
                break
            except Exception:
                if time.time() >= deadline:
                    raise TimeoutError("等待剪映专业版启动超时")
                time.sleep(1)

    with contextlib.redirect_stdout(io.StringIO()):
        export_with_compatibility(controller, draft_name, output)
    if not output.is_file() or output.stat().st_size == 0:
        raise FileNotFoundError("剪映已返回，但没有生成有效 MP4")
    print(json.dumps({
        "outputPath": str(output),
        "draftPath": str(draft_file),
        "duration": cursor / 1_000_000,
        "bgmPath": str(bgm_path),
    }, ensure_ascii=False))


def main():
    if os.name != "nt":
        raise RuntimeError("剪映专业版自动导出目前仅支持 Windows")
    if len(sys.argv) == 2 and sys.argv[1] == "status":
        status()
        return
    if len(sys.argv) != 3 or sys.argv[1] != "render":
        raise ValueError("用法：jianying_render.py status | render input.json")
    payload = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    render(payload)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
