import { FieldArea, FieldInput, PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Sparkles, X } from "lucide-react";
import { MusicTrack } from "@/lib/music";
import { createAceStepMusic, MusicCreationRequest, musicCreationTitle } from "@/lib/musicCreation";
import { useMusic } from "@/store/music";

interface Props {
  onClose: () => void;
  onCreated: (track: MusicTrack) => void;
}

export function MusicCreationPanel({ onClose, onCreated }: Props) {
  const [request, setRequest] = useState<MusicCreationRequest>({ prompt: "", style: "", mood: "", lyrics: "", instrumental: false, durationSeconds: 60 });
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const patch = (value: Partial<MusicCreationRequest>) => setRequest(previous => ({ ...previous, ...value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (creating) return;
    setCreating(true); setError("");
    try {
      const created = await createAceStepMusic(request);
      const track = await useMusic.getState().importGenerated({ title: musicCreationTitle(request), blob: created.blob, format: created.format, duration: created.duration });
      onCreated(track);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mounted.current) setCreating(false);
    }
  }

  return <section className="music-creation" aria-label="AI 歌曲创作">
    <PlainButton className="music-icon music-creation-close" aria-label="关闭 AI 创作" onClick={onClose}><X size={18} /></PlainButton>
    <div className="music-creation-heading"><div className="music-creation-icon"><Sparkles size={24} /></div><div><span className="music-eyebrow">AI MUSIC STUDIO</span><h2>从一句灵感，到一首完整歌曲</h2><p>MiniMax M3 负责写词，ACE-Step 1.5 在本机负责谱曲、演唱和伴奏。歌词留空时自动写词，纯音乐模式无需 MiniMax。</p></div></div>
    <form className="music-creation-form" onSubmit={submit}>
      <div className="music-creation-row">
        <label className="music-creation-field"><span>音乐风格</span><FieldInput maxLength={200} value={request.style} onChange={event => patch({ style: event.target.value })} placeholder="如：独立民谣、赛博朋克电子" /></label>
        <label className="music-creation-field"><span>情绪 / 场景（可选）</span><FieldInput maxLength={200} value={request.mood} onChange={event => patch({ mood: event.target.value })} placeholder="如：忧郁、雨夜咖啡馆" /></label>
      </div>
      <label className="music-creation-field"><span>灵感描述</span><FieldArea rows={2} maxLength={1800} value={request.prompt} onChange={event => patch({ prompt: event.target.value })} placeholder="描述想要的旋律、主题或画面；歌曲标题会取这里的第一句" /></label>
      <label className="music-creation-field"><span>歌词（可选）</span><FieldArea rows={5} maxLength={3500} disabled={request.instrumental} value={request.lyrics} onChange={event => patch({ lyrics: event.target.value })} placeholder={request.instrumental ? "纯音乐无需歌词" : "留空由 MiniMax M3 自动写词；可使用 [Verse]、[Chorus]、[Bridge] 等结构标签"} /></label>
      <div className="music-creation-actions">
        <label className="music-creation-duration">时长<FieldSelect aria-label="歌曲时长" value={request.durationSeconds} onChange={event => patch({ durationSeconds: Number(event.target.value) })}><option value={30}>30 秒</option><option value={60}>60 秒</option><option value={120}>2 分钟</option><option value={180}>3 分钟</option></FieldSelect></label>
        <label className="music-creation-check"><FieldInput type="checkbox" checked={request.instrumental} onChange={event => patch({ instrumental: event.target.checked })} />纯音乐（无人声）</label>
        <PlainButton className="music-button" type="submit" disabled={creating}>{creating ? <Loader2 className="animate-spin" size={16} /> : <Sparkles size={16} />}{creating ? "正在创作…" : "创作歌曲"}</PlainButton>
        <small>{creating ? "首次运行需要下载模型，之后生成通常只需几秒到数分钟。完成后会自动加入曲库并播放。" : "ACE-Step 本地生成不收费；歌词留空时会消耗 MiniMax 写词额度。"}</small>
      </div>
    </form>
    {error && <div className="music-alert" role="alert"><span>{error}{(error.includes("API Key") || error.includes("本地服务")) && <> <Link to="/settings">前往设置</Link></>}</span><PlainButton aria-label="关闭创作错误提示" onClick={() => setError("")}><X size={16} /></PlainButton></div>}
  </section>;
}
