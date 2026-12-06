import { invoke, isTauri } from "@tauri-apps/api/core";

export interface MusicCreationRequest {
  prompt: string;
  style: string;
  mood?: string;
  lyrics?: string;
  instrumental: boolean;
  durationSeconds: number;
}

export interface CreatedMusic {
  blob: Blob;
  format: "MP3";
  duration: number;
}

export const MUSIC_CREATION_ENABLED = true;

export function musicCreationTitle(request: Pick<MusicCreationRequest, "prompt" | "style">) {
  const title = request.prompt.trim().split(/\r?\n/)[0].trim() || request.style.trim() || "AI 灵感歌曲";
  return title.slice(0, 30);
}

export async function createAceStepMusic(request: MusicCreationRequest): Promise<CreatedMusic> {
  if (!isTauri()) throw new Error("AI 音乐创作需要在 GoldEarth 桌面版中使用。");
  const description = [request.style, request.mood ?? "", request.prompt].map(part => part.trim()).filter(Boolean).join("，");
  const lyrics = request.lyrics?.trim() ?? "";
  if (description.length > 2000) throw new Error("音乐描述过长，请控制在 2000 字以内。");
  if (lyrics.length > 3500) throw new Error("歌词过长，请控制在 3500 字以内。");
  if (request.instrumental && !description) throw new Error("纯音乐需要填写风格、情绪或灵感描述。");
  if (!request.instrumental && !description && !lyrics) throw new Error("请填写灵感描述或歌词。");
  if (!Number.isInteger(request.durationSeconds) || request.durationSeconds < 10 || request.durationSeconds > 600) throw new Error("ACE-Step 1.5 的生成时长需为 10–600 秒。");
  const buffer = await invoke<ArrayBuffer>("music_generate", {
    input: {
      prompt: request.prompt,
      style: request.style,
      mood: request.mood ?? "",
      lyrics,
      instrumental: request.instrumental,
      durationSeconds: request.durationSeconds,
    },
  });
  if (!buffer.byteLength) throw new Error("ACE-Step 没有返回音频，请调整描述后重试。");
  return { blob: new Blob([buffer], { type: "audio/mpeg" }), format: "MP3", duration: request.durationSeconds };
}
