import { FieldInput, PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { FormEvent, useEffect, useRef, useState } from "react";
import { Check, Download, ExternalLink, Globe2, ListFilter, Loader2, Music2, Play, Radio, Search, Sparkles, X } from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { OnlineMusic, onlineMusicId } from "@/lib/onlineMusic";
import { DEFAULT_AI_MUSIC_QUERY, MUSIC_PROVIDERS, MusicProvider, musicProviderName, searchMusicProvider } from "@/lib/musicCatalog";
import { musicTime } from "@/lib/music";
import { useMusic } from "@/store/music";

type Selection = "all" | MusicProvider;
type PlaybackFilter = "all" | "stream" | "download";
interface Results {
  query: string;
  items: OnlineMusic[];
  next: Partial<Record<MusicProvider, number | null>>;
  status: Partial<Record<MusicProvider, string>>;
  warnings: Partial<Record<MusicProvider, string>>;
}
const emptyResults = (query = ""): Results => ({ query, items: [], next: {}, status: {}, warnings: {} });
const TOPICS = [["AI 精选", DEFAULT_AI_MUSIC_QUERY], ["Lo-fi", "lofi"], ["电子", "electronic"], ["氛围", "ambient"], ["赛博朋克", "cyberpunk"], ["爵士", "jazz"], ["钢琴", "piano"]];
const FORMATS = ["MP3", "OGG", "WAV", "FLAC", "M4A", "AAC", "OPUS", "WEBM"];

export function OnlineMusicSearch({ active }: { active: boolean }) {
  const [query, setQuery] = useState(DEFAULT_AI_MUSIC_QUERY);
  const [selection, setSelection] = useState<Selection>("all");
  const [playback, setPlayback] = useState<PlaybackFilter>("all");
  const [format, setFormat] = useState("all");
  const [results, setResults] = useState<Results>(() => emptyResults());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<OnlineMusic | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const state = useMusic();
  const request = useRef(0);
  const mounted = useRef(true);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; ++request.current; }; }, []);
  useEffect(() => { if (!active || state.playing) audio.current?.pause(); }, [active, state.playing]);
  useEffect(() => { if (active && !results.query && !loading) void search(DEFAULT_AI_MUSIC_QUERY); }, [active]);

  async function search(value: string, append = false, filter = selection) {
    const text = value.trim();
    if (!text) { setError("请输入音乐风格、情绪或场景关键词，也可以点击下方灵感标签。"); return; }
    const targets = MUSIC_PROVIDERS.filter(p => (filter === "all" || p.id === filter) && (!append || results.next[p.id] != null));
    if (!targets.length) return;
    const token = ++request.current;
    setLoading(true); setError("");
    if (!append) { setPreview(null); setResults(emptyResults(text)); }
    setResults(previous => ({ ...previous, status: { ...previous.status, ...Object.fromEntries(targets.map(p => [p.id, "搜索中…"])) } }));
    await Promise.allSettled(targets.map(async provider => {
      try {
        const response = await searchMusicProvider(provider.id, text, append ? results.next[provider.id] ?? 0 : 0);
        if (token !== request.current) return;
        setResults(previous => {
          const ids = new Set(previous.items.map(onlineMusicId));
          const items = [...previous.items, ...response.items.filter(item => {
            const id = onlineMusicId(item);
            if (ids.has(id)) return false;
            ids.add(id); return true;
          })];
          const order = (item: OnlineMusic) => MUSIC_PROVIDERS.findIndex(p => p.id === (item.provider ?? "commons"));
          items.sort((a, b) => order(a) - order(b));
          return { ...previous, items, next: { ...previous.next, [provider.id]: response.nextOffset },
            status: { ...previous.status, [provider.id]: `${items.filter(item => (item.provider ?? "commons") === provider.id).length} 首 AI 歌曲` },
            warnings: { ...previous.warnings, [provider.id]: response.warnings?.join("；") ?? "" } };
        });
      } catch (cause) {
        if (token !== request.current) return;
        setResults(previous => ({ ...previous, next: { ...previous.next, [provider.id]: append ? previous.next[provider.id] ?? 0 : 0 },
          status: { ...previous.status, [provider.id]: "暂不可用" },
          warnings: { ...previous.warnings, [provider.id]: cause instanceof Error ? cause.message : String(cause) } }));
      }
    }));
    if (token === request.current) setLoading(false);
  }
  function submit(event: FormEvent) { event.preventDefault(); void search(query); }
  function chooseSource(value: Selection) { setSelection(value); if (query.trim() || results.query) void search(query.trim() || results.query, false, value); }
  async function importTrack(item: OnlineMusic, play = false) {
    setDownloading(onlineMusicId(item)); setError("");
    try { await useMusic.getState().importOnline(item); if (play) useMusic.getState().play(onlineMusicId(item)); }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (mounted.current) setDownloading(null); }
  }
  async function openSource(item: OnlineMusic) {
    try { if (isTauri()) await invoke("open_reader", { url: item.pageUrl, title: item.title }); else window.open(item.pageUrl, "_blank", "noopener,noreferrer"); }
    catch { setError("无法打开来源页面，请稍后重试。"); }
  }
  const visibleItems = results.items.filter(item => (playback === "all" || (playback === "stream" ? item.downloadable === false : item.downloadable !== false))
    && (format === "all" || item.format === format || (format === "OGG" && item.format === "OGA")));
  const hasMore = Object.values(results.next).some(offset => offset != null);

  return <section className="music-online" aria-label="AI 音乐搜索">
    <form className="music-online-form" onSubmit={submit}>
      <label><Sparkles size={18} /><FieldInput id="ai-music-search" aria-label="AI 音乐搜索关键词" maxLength={120} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索 AI 音乐风格、情绪或场景，如 Lo-fi、赛博朋克" /></label>
      <PlainButton className="music-button" type="submit" disabled={loading}>{loading ? <Loader2 className="animate-spin" size={16} /> : <Search size={16} />}{loading ? "搜索中…" : "搜索 AI 音乐"}</PlainButton>
    </form>
    <div className="music-source-filters" role="group" aria-label="AI 音源筛选"><PlainButton aria-pressed={selection === "all"} className={selection === "all" ? "active" : ""} onClick={() => chooseSource("all")}><Globe2 size={13} />全部 AI 音源</PlainButton>{MUSIC_PROVIDERS.map(provider => <PlainButton key={provider.id} title={provider.description} aria-pressed={selection === provider.id} className={selection === provider.id ? "active" : ""} onClick={() => chooseSource(provider.id)}>{provider.name}</PlainButton>)}</div>
    <div className="music-online-suggestions"><span>AI 灵感</span>{TOPICS.map(([label, value]) => <PlainButton key={value} disabled={loading} onClick={() => { setQuery(value); void search(value); }}>{label}</PlainButton>)}</div>
    {!!results.query && <div className="music-playback-filters"><span><ListFilter size={14} />播放方式</span>{([["all", "全部"], ["stream", "在线播放"], ["download", "可下载"]] as const).map(([value, label]) => <PlainButton key={value} className={playback === value ? "active" : ""} aria-pressed={playback === value} onClick={() => setPlayback(value)}>{label}</PlainButton>)}<label>格式<FieldSelect aria-label="音频格式筛选" value={format} onChange={event => setFormat(event.target.value)}><option value="all">全部格式</option>{FORMATS.map(value => <option key={value}>{value}</option>)}</FieldSelect></label></div>}
    {!!results.query && <div className="music-provider-status" aria-live="polite">{MUSIC_PROVIDERS.filter(p => results.status[p.id]).map(provider => <div key={provider.id} title={results.warnings[provider.id]} className={results.warnings[provider.id] ? "has-warning" : ""}><span>{provider.name}</span><small>{results.status[provider.id]}</small></div>)}</div>}
    {Object.entries(results.warnings).filter(([, message]) => message).map(([source, message]) => <div className="music-source-warning" key={source}>{MUSIC_PROVIDERS.find(p => p.id === source)?.name}：{message}</div>)}
    {error && <div className="music-alert" role="alert"><span>{error}</span><PlainButton aria-label="关闭在线搜索提示" onClick={() => setError("")}><X size={16} /></PlainButton></div>}
    {preview && <div className="music-online-preview"><div><Music2 size={17} /><strong>试听：{preview.title}</strong><PlainButton className="music-icon" aria-label="关闭试听" onClick={() => setPreview(null)}><X size={16} /></PlainButton></div><audio key={onlineMusicId(preview)} ref={audio} controls autoPlay preload="metadata" src={preview.url} onPlay={() => useMusic.setState({ playing: false })} onError={() => setError("此音频暂时无法播放，请检查网络或尝试其他歌曲。")} /></div>}
    {!!results.query && <div className="music-online-summary" aria-live="polite">「{results.query}」· {visibleItems.length} 首可播放 AI 歌曲{visibleItems.length !== results.items.length ? `（已从 ${results.items.length} 首中筛选）` : ""}{loading ? " · 继续搜索其他来源…" : ""}</div>}
    <div className="music-online-results" aria-busy={loading}>{visibleItems.map(item => {
      const id = onlineMusicId(item); const imported = state.tracks.some(track => track.id === id); const streaming = item.downloadable === false;
      return <article key={id} className="music-online-result">
        <div className={`music-song-cover ${streaming ? "music-stream-cover" : ""}`}>{streaming ? <Radio size={20} /> : <Music2 size={20} />}</div>
        <div className="music-online-info"><h3 title={item.filename}>{item.title}</h3><p title={item.artist}>{item.artist}</p><div><span className="music-ai-badge"><Sparkles size={10} />AI 创作</span><span className="music-source-badge">{musicProviderName(item)}</span><span className="music-format">{item.format}</span><span>{item.duration ? musicTime(item.duration) : "时长未知"}</span><span>{streaming ? "在线播放" : `${(item.size / 1024 / 1024).toFixed(1)} MB · 可下载`}</span>{item.genre && <span>{item.genre}</span>}</div><PlainButton className="music-source-link" title={item.license} onClick={() => void openSource(item)}><ExternalLink size={11} />{item.license} · 来源详情</PlainButton></div>
        <div className="music-online-actions"><PlainButton className="music-button music-button-outline" onClick={() => { setError(""); setPreview(item); }}><Play size={13} />试听</PlainButton><PlainButton className="music-button" disabled={imported || state.importing || state.loading} onClick={() => void importTrack(item)}>{imported ? <Check size={14} /> : downloading === id ? <Loader2 size={14} className="animate-spin" /> : streaming ? <Radio size={14} /> : <Download size={14} />}{imported ? "已加入" : downloading === id ? streaming ? "加入中…" : "下载中…" : streaming ? "加入在线曲库" : "下载入库"}</PlainButton>{streaming && <PlainButton className="music-stream-play" disabled={state.importing || state.loading} onClick={() => void importTrack(item, true)}>加入并播放</PlainButton>}</div>
      </article>;
    })}</div>
    {!!results.query && !loading && !visibleItems.length && <div className="music-empty"><div><Search size={28} /></div><h3>{results.items.length ? "当前筛选下没有歌曲" : "还没有找到可播放的 AI 音乐"}</h3><p>{results.items.length ? "试试其他播放方式或音频格式。" : "试试上方灵感标签、英文风格关键词，或切换 AI 音源。"}</p>{!!results.items.length && <PlainButton className="music-button music-button-outline" onClick={() => { setPlayback("all"); setFormat("all"); }}>清除筛选</PlainButton>}</div>}
    {hasMore && <PlainButton className="music-online-more music-button music-button-outline" disabled={loading} onClick={() => void search(results.query, true)}>{loading ? "正在加载…" : "加载更多 / 重试来源"}</PlainButton>}
    <p className="music-codec-note">结果依据创作者填写的 AI 标记、标题、简介或标签筛选。Audius 提供 MP3 在线播放；Internet Archive 提供开放授权音频下载。实际解码能力取决于当前系统。</p>
  </section>;
}
