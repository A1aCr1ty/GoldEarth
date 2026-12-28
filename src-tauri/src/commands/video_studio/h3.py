import json
import time
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
from urllib.request import Request, build_opener, ProxyHandler

import av

settings = json.load(sys.stdin)
prefix = settings["prefix"]
opener = build_opener(ProxyHandler({}))


BASE = "http://127.0.0.1:8188"
graph = {}


def node(node_type, **inputs):
    node_id = str(len(graph) + 1)
    graph[node_id] = {"class_type": node_type, "inputs": inputs}
    return [node_id, 0]


model = node("UNETLoader", unet_name="minimax_h3_fl2va_pruned_int8_convrot.safetensors",
             weight_dtype="default")
model = node("LoraLoaderModelOnly", model=model,
             lora_name="minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
             strength_model=1.0)
clip = node("CLIPLoader", clip_name="qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
            type="minimax", device="default")
video_vae = node("VAELoader", vae_name="minimax_h3_video_vae_int8_convrot.safetensors")
audio_vae = node("VAELoader", vae_name="minimax_h3_audio_vae_fp32.safetensors")
conditioning = node("MiniMaxH3ImageToVideo", clip=clip, vae=video_vae,
                    prompt=settings["prompt"], width=settings["width"],
                    height=settings["height"], length=settings["frames"])
latent = [conditioning[0], 1]
guider = node("BasicGuider", model=model, conditioning=conditioning)
sampler = node("KSamplerSelect", sampler_name="res_multistep")
sigmas = node("BasicScheduler", model=model, scheduler="simple", steps=8, denoise=1.0)
noise = node("RandomNoise", noise_seed=secrets.randbits(48))
samples = node("SamplerCustomAdvanced", noise=noise, guider=guider,
               sampler=sampler, sigmas=sigmas, latent_image=latent)
images = node("VAEDecode", samples=samples, vae=video_vae)
audio = node("VAEDecodeAudio", samples=samples, vae=audio_vae)
video = node("CreateVideo", images=images, audio=audio, fps=24)
node("SaveVideo", video=video, filename_prefix="video/" + prefix, format="auto",
     **{"format.codec": "auto"})


def read_json(path, data=None):
    body = None if data is None else json.dumps(data).encode()
    request = Request(BASE + path, data=body, headers={"Content-Type": "application/json"})
    with opener.open(request, timeout=30) as response:
        return json.load(response)


def generate():
    job = read_json("/prompt", {"prompt": graph})["prompt_id"]
    deadline = time.monotonic() + 3600
    while time.monotonic() < deadline:
        result = read_json(f"/history/{job}").get(job)
        if not result:
            time.sleep(3)
            continue
        if result["status"]["status_str"] != "success":
            for event, data in result["status"]["messages"]:
                if event == "execution_error":
                    raise RuntimeError(data.get("exception_message", "推理失败"))
            raise RuntimeError("生成任务被中断")
        files = list(Path("ComfyUI/output/video").glob(prefix + "_*.mp4"))
        if len(files) != 1:
            raise RuntimeError("无法定位生成的 MP4，请检查 ComfyUI 输出目录")
        with av.open(str(files[0])) as media:
            if not media.streams.video or not media.streams.audio:
                raise RuntimeError("生成文件缺少视频或音轨")
        print(files[0].name)
        return
    raise TimeoutError("等待生成超过一小时，请检查 ComfyUI 队列")


def generate_with_source():
    source = settings.get("source")
    if not source:
        return generate()
    width, height = settings["width"], settings["height"]
    with tempfile.TemporaryDirectory(dir="ComfyUI/input") as folder:
        frame = Path(folder) / "first.png"
        seek = ["-ss", str(settings["start"])] if settings.get("start") else []
        subprocess.run([
            settings["ffmpeg"], "-nostdin", "-v", "error",
            "-protocol_whitelist", "file,pipe", *seek, "-i", source,
            "-frames:v", "1", "-vf",
            f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1",
            str(frame),
        ], check=True)
        if not frame.is_file():
            raise RuntimeError("素材没有可解码的首帧")
        image = node("LoadImage", image=f"{frame.parent.name}/first.png")
        graph[conditioning[0]]["inputs"]["first_frame"] = image
        generate()


def main():
    server = None
    try:
        try:
            read_json("/system_stats")
        except ConnectionError:
            raise
        except OSError as error:
            if not isinstance(getattr(error, "reason", None), ConnectionRefusedError):
                raise
            server = subprocess.Popen([
                sys.executable, "-s", "ComfyUI/main.py", "--listen", "127.0.0.1",
                "--port", "8188", "--disable-auto-launch", "--offline", "--reserve-vram", "1.0",
            ], stdin=subprocess.DEVNULL, stdout=sys.stderr)
            for _ in range(120):
                if server.poll() is not None:
                    raise RuntimeError("ComfyUI 启动失败")
                try:
                    read_json("/system_stats")
                    break
                except OSError:
                    time.sleep(1)
            else:
                raise TimeoutError("ComfyUI 启动超时")
        generate_with_source()
    finally:
        if server and server.poll() is None:
            server.terminate()
            server.wait()


if __name__ == "__main__":
    main()
