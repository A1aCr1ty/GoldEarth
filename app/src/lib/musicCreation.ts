import { OnlineMusic } from "./onlineMusic";

export interface MusicCreationRequest {
  prompt: string;
  style: string;
  mood?: string;
  lyrics?: string;
  instrumental: boolean;
  durationSeconds: number;
}

export interface MusicCreationTask {
  id: string;
  status: "queued" | "processing" | "completed" | "failed";
  track?: OnlineMusic;
  error?: string;
}

export interface MusicCreationProvider {
  create(request: MusicCreationRequest, signal?: AbortSignal): Promise<MusicCreationTask>;
  getTask(id: string, signal?: AbortSignal): Promise<MusicCreationTask>;
}

export const MUSIC_CREATION_ENABLED = false;
