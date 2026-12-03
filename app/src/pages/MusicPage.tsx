import { useRef, useState } from "react";
import { Disc3, Globe2, Headphones, Heart, Library, ListMusic, Music2, Pause, Play, Plus, Search, Sparkles, Trash2, Upload, X } from "lucide-react";
import { useMusic } from "@/store/music";
import { AUDIO_ACCEPT, musicTime } from "@/lib/music";
import { MUSIC_CREATION_ENABLED } from "@/lib/musicCreation";
import { OnlineMusicSearch } from "@/components/music/OnlineMusicSearch";
import { invoke, isTauri } from "@tauri-apps/api/core";

export default function MusicPage() {
  const state = useMusic();
  const input = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState("online");
  const [search, setSearch] = useState("");
  const [dragging, setDragging] = useState(false);
  const [creationOpen, setCreationOpen] = useState(false);
  const current = state.tracks.find(t => t.id === state.currentId);
  const favorites = state.tracks.filter(t => t.favorite);
  const tracks = (tab === "favorites" ? favorites : state.tracks).filter(t => `${t.title} ${t.artist} ${t.filename}`.toLowerCase().includes(search.toLowerCase()));
  async function openTrackSource(url: string) {
    try {
      if (isTauri()) await invoke("open_reader", { url, title: "音频来源与授权" });
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch { useMusic.setState({ error: "无法打开音频来源页面，请稍后重试。" }); }
  }
  return <div className={`music-page ${dragging ? "is-dragging" : ""}`} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); void state.importFiles(Array.from(event.dataTransfer.files)); }}>
    <input ref={input} type="file" accept={AUDIO_ACCEPT} multiple className="hidden" onChange={event => { void state.importFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
    <header className="music-header"><div className="music-brand"><span><Headphones size={22} /></span><strong>AI 音乐空间</strong><small>发现人工智能创作的声音</small></div><div className="music-header-actions"><button className="music-button music-button-outline" onClick={() => setCreationOpen(true)}><Sparkles size={16} />AI 创作<small>待接入</small></button><button className="music-button music-button-outline" disabled={state.importing || state.loading} onClick={() => input.current?.click()}><Plus size={17} />{state.importing ? "正在导入…" : "导入音乐"}</button></div></header>
    <div className="music-body">
      <section className="music-hero"><div className="music-hero-copy"><span className="music-eyebrow">DISCOVER MUSIC MADE WITH AI</span><h1>灵感无界，<br />让 AI 为你发声<span>。</span></h1><p>搜寻创作者公开发布的 AI 歌曲，在线试听，或把喜欢的旋律收进曲库。</p><button className="music-button" onClick={() => { setTab("online"); requestAnimationFrame(() => document.getElementById("ai-music-search")?.focus()); }}><Sparkles size={16} />探索 AI 音乐</button><div className="music-hero-tags"><span>AI 创作</span><i /><span>可播放格式</span><i /><span>开放音源</span></div></div><div className={`music-record ${state.playing ? "is-spinning" : ""}`}><div className="music-record-label"><Music2 size={40} /><span>AI MUSIC</span><i /></div></div><span className="music-hero-note">NEW SOUNDS, NEW POSSIBILITIES.</span></section>
      {creationOpen && <section className="music-creation" aria-label="AI 歌曲创作"><div className="music-creation-icon"><Sparkles size={24} /></div><div><span className="music-eyebrow">AI MUSIC STUDIO</span><h2>从一句灵感，到一首完整歌曲</h2><p>创作接口将在后续接入。服务已预留提示词、风格、情绪、歌词、时长及生成状态的数据结构，接入后即可生成并加入曲库。</p></div><button className="music-button" disabled={!MUSIC_CREATION_ENABLED}>创作歌曲 · 即将开放</button><button className="music-icon music-creation-close" aria-label="关闭 AI 创作介绍" onClick={() => setCreationOpen(false)}><X size={18} /></button></section>}
      <div className="music-library-layout"><section className="music-library">
        <div className="music-library-heading"><h2>{tab === "online" ? "AI 音乐发现" : "我的音乐"}{tab !== "online" && <small>{state.tracks.length}</small>}</h2>
          {tab !== "online" && <label className="music-search"><Search size={16} /><input placeholder="搜索曲库歌曲、歌手" aria-label="搜索歌曲、歌手" value={search} onChange={event => setSearch(event.target.value)} />{search && <button aria-label="清除搜索" onClick={() => setSearch("")}><X size={14} /></button>}</label>}
        </div>
        <div className="music-tabs">
          <button className={tab === "online" ? "active" : ""} onClick={() => setTab("online")}><Globe2 size={16} />发现 AI 音乐</button>
          <button className={tab === "all" ? "active" : ""} onClick={() => setTab("all")}><Library size={16} />我的曲库<span>{state.tracks.length}</span></button>
          <button className={tab === "favorites" ? "active" : ""} onClick={() => setTab("favorites")}><Heart size={16} />我喜欢的<span>{favorites.length}</span></button>
          <button className="music-queue-link" onClick={() => useMusic.setState({ queueOpen: true })}><ListMusic size={16} />播放队列</button>
        </div>
      {state.error && <div className="music-alert" role="alert"><span>{state.error}</span><button aria-label="关闭提示" onClick={() => useMusic.setState({ error: "" })}><X size={16} /></button></div>}
      <div hidden={tab !== "online"}><OnlineMusicSearch active={tab === "online"} /></div>
      <div hidden={tab === "online"}>
      <div className="music-list-toolbar"><button disabled={!tracks.length} onClick={() => state.play(tracks[0].id)}><Play size={13} fill="currentColor" />播放全部</button><span>{tracks.length} 首歌曲</span></div>
      <div className="music-table-scroll"><table className="music-table"><thead><tr><th>#</th><th>歌曲标题</th><th>歌手</th><th>格式</th><th>时长</th><th><span className="sr-only">操作</span></th></tr></thead><tbody>{tracks.map((track, index) => <tr key={track.id} className={state.currentId === track.id ? "active" : ""} onDoubleClick={() => state.play(track.id)}><td><button className="music-row-play" aria-label={`播放 ${track.title}`} onClick={() => state.currentId === track.id ? state.toggle() : state.play(track.id)}>{state.currentId === track.id && state.playing ? <Pause size={15} /> : <><span>{String(index + 1).padStart(2, "0")}</span><Play size={15} /></>}</button></td><td><div className="music-song-title"><div className="music-song-cover"><Music2 size={18} /></div><div><strong title={track.filename}>{track.title}</strong><small>{track.streamUrl ? "需联网播放" : `${(track.size / 1024 / 1024).toFixed(1)} MB`} · {track.source ? <button className="music-source-link" title={`${track.source.name} · ${track.source.license}`} onClick={() => void openTrackSource(track.source!.url)}>{track.aiGenerated ? "AI 创作 · " : ""}{track.source.name} · {track.streamUrl ? "在线歌曲" : "离线音频"}</button> : "本地音乐"}</small></div></div></td><td title={track.artist}><span className="music-local-artist">{track.artist}</span></td><td><span className="music-format">{track.format}</span></td><td>{track.duration ? musicTime(track.duration) : "--:--"}</td><td><div className="music-row-actions"><button className={`music-icon ${track.favorite ? "is-liked" : ""}`} aria-label={`${track.favorite ? "取消收藏" : "收藏"} ${track.title}`} onClick={() => void state.favorite(track.id)}><Heart size={16} fill={track.favorite ? "currentColor" : "none"} /></button><button className="music-icon" aria-label={`从音乐库移除 ${track.title}`} title="从音乐库移除（不删除原文件）" onClick={() => void state.remove(track.id)}><Trash2 size={15} /></button></div></td></tr>)}</tbody></table></div>
      {!tracks.length && <div className="music-empty"><div><Music2 size={30} /></div><h3>{state.loading ? "正在打开音乐库…" : search ? "没有找到这首旋律" : tab === "favorites" ? "收藏你的心动旋律" : "你的私人音乐库，从这里开始"}</h3><p>{search ? "试试其他歌名或歌手名称" : tab === "favorites" ? "点击歌曲旁的爱心，把喜欢的音乐留在这里" : "点击导入或将音频文件拖放到这里"}</p>{!search && tab === "all" && <button className="music-button music-button-outline" disabled={state.importing || state.loading} onClick={() => input.current?.click()}><Plus size={16} />选择音乐文件</button>}</div>}
      <p className="music-codec-note">支持导入 MP3、WAV、FLAC、M4A、AAC、OGG 等音频，实际解码能力取决于系统。音乐保存在本机，原文件不受影响。</p></div></section>
      <aside className="music-listening"><span className="music-eyebrow">NOW PLAYING</span><h3>此刻，听见未来</h3><div className={`music-album ${state.playing ? "is-playing" : ""}`}><Disc3 size={76} strokeWidth={0.8} /><span>AI SOUNDS</span></div><h4>{current?.title ?? "等待一首 AI 好音乐"}</h4><p>{current?.artist ?? "从发现页选择下一段旋律"}</p><div className="music-sound-bars">{Array.from({ length: 17 }, (_, i) => <i key={i} style={{ height: `${8 + ((i * 13 + 7) % 27)}px`, animationDelay: `${i * 0.09}s`, animationPlayState: state.playing ? "running" : "paused" }} />)}</div><div className="music-listening-footer"><Headphones size={16} /><span>戴上耳机，享受你的音乐时光</span></div></aside></div>
    </div>{dragging && <div className="music-drop-overlay"><Upload size={45} /><strong>松开鼠标，导入音乐</strong></div>}
  </div>;
}
