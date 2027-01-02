import { FieldArea, FieldInput, PlainButton } from "@/components/ui/fields";
import { FieldSelect } from "@/components/ui/select";
import { Modal } from "@mantine/core";
import { useEffect, useMemo, useRef, useState } from "react";
import "./VideoStudioPage.css";
import { DouyinReview } from "./DouyinReview";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import {
  Trash2, Undo2, LogIn, Mail, CalendarClock, Check, ChevronDown, CircleAlert, Clapperboard, CloudDownload, ExternalLink,
  FileVideo, Film, FolderOpen, Image, LoaderCircle, Music2, Play, Search, Settings2, Sparkles, Upload, Pencil, RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { tauri } from "@/lib/tauri";
import { errText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
  CatalogEntry, CloudResult, editCatalog, EditDraft, clipTimeline, editDuration, editedPlan, toggleRemovedClip, quarkSync, videoThumbnail, usageByWork, filterLibrary, authorizeVideoMail, retryVideoMail, sendVideoMail, formatBytes, formatDuration, isSameLocalDay, jobStatusLabel, needsVerification, StockAsset,
  VideoAsset, VideoConfig, VideoJob, VideoPlan, VideoSnapshot, videoMediaUrl, videoStudioConfigure, videoStudioGenerate,
  videoStudioMarkPublished, videoStudioOpenOutput, videoStudioDeleteRecords, videoStudioReviewText, videoStudioRevise, videoStudioRegenerateCopy, videoStudioScan, videoStudioUploadDouyin, videoStudioDouyinLogin, videoStudioDouyinAuthCheck, videoStudioPublisherSetup,
  editStyles, EditStyle, stylePreset, previewVideoTopic, videoStudioStatus, videoStudioStockDownload, videoStudioStockSearch, videoStudioH3,
  currentCue, portraitCrop, TrialStyle, VisualCue, uploadSound,
  musicReceipt, recentSongWarning, SongChoices, SongOption, videoStudioSongChoices,
} from "@/lib/videoStudio";
function oversize(job: VideoJob) {
  return job.mailState === "failed" && /附件超限|5\.3\.4|message exceeded/i.test(job.mailNote ?? "");
}

const EMPTY_CONFIG: VideoConfig = {
  editMode: "fine", naturalAudio: false, colorMatch: true,
  sourceDir: "", ffmpegPath: "", visionAgentId: null, autoDaily: false, autoSelectAssets: true, autoManageAssets: false, assetPoolTarget: 500, publishTimes: ["10:00", "18:00"],
  topic: "治愈系旅行、天空与沿途人文", durationSeconds: 28, bgmAssetId: null,
  douyinCliPath: "", douyinCliArgs: "", douyinBgm: "",
};
type StudioView = "works" | "assets" | "online" | "settings";
const views = [
  ["works", "作品与投递", Film],
  ["assets", "素材库", FolderOpen],
  ["online", "在线素材", CloudDownload],
  ["settings", "创作设置", Settings2],
] as const;
const covers = new Map<string,string>();
const pageSize = 18;
function AssetCover({asset, at, focusX, large = false}:{asset:VideoAsset; at?:number; focusX?: number; large?:boolean}) {
  const key = [asset.id,asset.modified,asset.size,at].join("/");
  const [src,setSrc]=useState(()=>covers.get(key));
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if (src || asset.kind==="audio") return;
    let active=true;
    const timer=window.setTimeout(()=>{
      void videoThumbnail(asset.id, at).then(url=>{
        if (!active) return;
        if(covers.size>=144) covers.delete(covers.keys().next().value!);
        covers.set(key,url);
        setSrc(url);
      }).catch(()=>{ if (active) setFailed(true); });
    },180);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[key,src,asset.kind,asset.id,at]);
  const Icon=asset.kind==="audio"?Music2:asset.kind==="image"?Image:FileVideo;
  return <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground",large?"h-48 w-[108px]":"h-24 w-[72px]")}>
    {src?<img className="h-full w-full object-cover" style={{objectPosition: portraitCrop(asset,focusX).percent + "% 50%"}}
      alt={large ? "9 比 16 取景预览" : ""} src={src}/>:large && failed?"无法预览此帧":<Icon className="h-5 w-5"/>}
  </span>;
}

function CueEditor({asset, entry, onChange}: {
  asset: VideoAsset; entry: CatalogEntry; onChange: (cue?: VisualCue) => void;
}) {
  const cue = entry.cue;
  const duration = asset.duration ?? 0;
  if (asset.kind !== "video" || !asset.modified || duration <= 0) return null;
  if (!cue) return <Button size="sm" variant="outline" type="button"
    onClick={() => onChange({ modified: asset.modified, at: 0, label: "", action: false })}>标记关键画面</Button>;
  const valid = currentCue(asset, entry);
  const crop = portraitCrop(asset, cue.focusX);
  const max = Math.max(0, Math.ceil(duration * 100) - 1) / 100;
  return <div className="flex flex-wrap items-center gap-4 rounded-lg border bg-card p-3">
    {valid && <AssetCover key={asset.id + "/" + cue.at} asset={asset} at={cue.at} focusX={cue.focusX} large />}
    <div className="min-w-48 flex-1 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>关键画面 · 原片 {duration.toFixed(2)} 秒</strong>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange()}>清除标记</Button>
      </div>
      <div className="flex items-center gap-2">
        <FieldInput type="range" aria-label="拖动预览关键画面" className="min-w-16 flex-1 accent-primary"
          min={0} max={max} step={0.01} value={valid?.at ?? 0}
          onChange={e => onChange({...cue, at: e.target.valueAsNumber})}/>
        <Input className="w-24" aria-label="原片时间（秒）" type="number" min={0} max={max} step={0.01}
          value={Number.isFinite(cue.at) ? cue.at : ""} onChange={e => onChange({...cue, at: e.target.valueAsNumber})}/> 秒
      </div>
      {!valid && <p role="alert" className="text-destructive">请选择原片范围内的时间点，不能选在片尾。</p>}
      {crop.adjustable && <div className="flex flex-wrap items-center gap-2">
        <span>9:16 取景</span>
        <FieldInput type="range" aria-label="左右调整竖屏取景" className="min-w-24 flex-1 accent-primary"
          min={0} max={100} step={1} value={Math.round(crop.percent)}
          onChange={e=>onChange({...cue,focusX:crop.center(e.target.valueAsNumber)})}/>
        <Button type="button" size="sm" variant="outline" onClick={()=>onChange({...cue,focusX:undefined})}>恢复居中</Button>
      </div>}
      <label className="block">画面短句和关键词（选填）
        <Input maxLength={24} placeholder="指尖拨开一片绿｜绿叶 瀑布" value={cue.label}
          onChange={e => onChange({...cue, label: e.target.value})}/>
      </label>
      <label className="flex items-center gap-2"><FieldInput type="checkbox" checked={!!cue.action}
        onChange={e => onChange({...cue, action: e.target.checked})}/>动作清楚，优先用作开场</label>
      <p className="text-muted-foreground">拖到动作发生的瞬间。前 5 秒剪到这里时，短句可作为标题。{crop.adjustable && "左右取景仅用于剪到标记的新镜头，去黑边后可能略有变化。"}标记只对当前文件版本有效。</p>
    </div>
  </div>;
}

function QuarkSearch(){
  const [query,setQuery]=useState("风景");
  const [kind,setKind]=useState("all");
  const [data,setData]=useState<CloudResult>();
  const [limit,setLimit]=useState(12);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function search(more=false){
    setBusy(true);setError("");
    try{setData(await quarkSync(false,query,kind,more));if(!more)setLimit(12)}
    catch(e){setError(errText(e))}finally{setBusy(false)}
  }
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold">夸克 · 搜寻风景素材</h2>
    <Button size="sm" variant="outline" onClick={()=>void quarkSync(true).catch(e=>setError(errText(e)))}>打开夸克分享 ↗</Button></div>
    <div className="flex flex-wrap gap-2"><Input aria-label="夸克关键词" className="min-w-32 flex-1" disabled={busy} value={query} onChange={e=>{setQuery(e.target.value);setData(undefined)}} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing)void search()}} placeholder="海边、日落、航拍…"/>
    <FieldSelect aria-label="夸克素材类型" className="rounded-md border bg-background px-2" value={kind} disabled={busy} onChange={e=>{setKind(e.target.value);setData(undefined)}}><option value="all">图片和视频</option><option value="image">图片</option><option value="video">视频</option></FieldSelect>
    <Button size="sm" disabled={busy} onClick={()=>void search()}>{busy?"查询中…":"搜索夸克"}</Button></div>
    <p className="text-muted-foreground">分批搜索已保存分享中的文件名和目录名。默认匹配风景相关词，空格分隔多个关键词。只读取清单，不下载。</p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {data && <><div role="status">已查 {data.scanned} 份 · 匹配 {data.items.length} 份 · 待查目录或分页 {data.remaining}</div>
    <div className="max-h-72 divide-y overflow-auto">{data.items.slice(0,limit).map((item,i)=><div className="flex items-center gap-2 py-2" key={i}>
    {item.kind==="video"?<Film className="h-4 w-4"/>:<Image className="h-4 w-4"/>}
    <div className="min-w-0 flex-1 break-all">{item.name}<p className="text-muted-foreground">{item.folder}</p></div>{formatBytes(item.size)}
    <Button size="sm" variant="ghost" onClick={()=>void navigator.clipboard.writeText(item.folder+"/"+item.name).catch(e=>setError(errText(e)))}>复制路径</Button></div>)}</div>
    {limit<data.items.length && <Button size="sm" variant="outline" onClick={()=>setLimit(limit+24)}>更多结果</Button>}
    {data.remaining>0 && <Button size="sm" disabled={busy} onClick={()=>void search(true)}>继续搜索子目录</Button>}</>}
  </section>
}

function JobCard({ job, drafts, names, busy, canMail, canKeepMix, canCheckMusic, douyinUploading, onRetry, onSendMail, onDelete, onUpload, onUploadDouyin, onOpen, onCopy, onRegenerateCopy, onPublished, onRevise }: {
  canKeepMix: boolean;
  canCheckMusic: boolean;
  job: VideoJob;
  drafts: Map<string,EditDraft>;
  names: Map<string, string>;
  busy: boolean;
  canMail: boolean;
  douyinUploading: boolean;
  onRetry: () => void;
  onSendMail: (job: VideoJob) => void;
  onDelete: () => void;
  onUpload: (path: string) => void;
  onUploadDouyin: (job: VideoJob, keepOnce: boolean, song?: SongOption) => Promise<boolean>;
  onOpen: (path: string) => void;
  onCopy: (job: VideoJob) => void;
  onRegenerateCopy: (job: VideoJob) => void;
  onPublished: (job: VideoJob) => void;
  onRevise: (job: VideoJob, plan: VideoPlan) => Promise<boolean>;
}) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const [keepMix, setKeepMix] = useState(false);
  const [checkingMusic, setCheckingMusic] = useState(false);
  const [options, setOptions] = useState<SongChoices>();
  const [songIndex, setSongIndex] = useState(-1);
  const receipt = musicReceipt(job);
  async function checkMusic() {
    setCheckingMusic(true);
    setOptions(undefined);
    setSongIndex(-1);
    try { setOptions(await videoStudioSongChoices(job.id)); }
    catch (e) { setOptions({ choices: [], notice: errText(e) }); }
    finally { setCheckingMusic(false); }
  }
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<EditDraft | null>(()=>drafts.get(job.id) ?? null);
  const revision = draft ? editedPlan(draft) : null;
  const movie = useRef<HTMLVideoElement>(null);
  const reviewingOpening = useRef(false);
  const openingShots = clipTimeline(job.plan?.clips ?? []).filter(item => item.start < 5);
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (draft) drafts.set(job.id, draft);
    else drafts.delete(job.id);
  }, [draft, drafts, job.id]);
  const updateClip = (index: number, patch: Partial<VideoPlan["clips"][number]>) => {
    setDraft(current => current ? { ...current, clips: current.clips.map((clip, i) => i === index ? { ...clip, ...patch } : clip) } : current);
  };
  return <article className="studio-work min-w-0 rounded-xl border bg-card p-4">
    <div className={cn("studio-content",job.status==="ready" && "has-preview")}>
      {job.status==="ready" && <div className="min-w-0">
          {!job.outputPath ? <div className="mt-3 grid grid-cols-2 gap-2">
            {job.producedClips.map((clip, index) => {
              const filename = clip.path.split(/[\\/]/).pop() ?? `${index + 1}.mp4`;
              return <figure key={`${clip.assetId}-${index}`} className="overflow-hidden rounded-lg bg-black">
                {clip.kind === "video" ? <video className="aspect-[9/16] w-full object-contain" controls preload="metadata" playsInline src={videoMediaUrl(job, `clips/${filename}`)} /> : <img className="aspect-[9/16] w-full object-cover" src={videoMediaUrl(job, `clips/${filename}`)} alt={`片段 ${index + 1}`} />}
                <figcaption className="bg-muted px-2 py-1.5 text-[11px] text-muted-foreground">片段 {index + 1} · {clip.duration.toFixed(1)} 秒</figcaption>
              </figure>;
            })}
          </div> : <div className="studio-player">
            <video ref={movie} key={job.outputPath} onError={() => setPreviewFailed(true)} onLoadedData={() => setPreviewFailed(false)}
              onPause={() => { reviewingOpening.current = false; }}
              onSeeking={e => { if (e.currentTarget.currentTime > 0.25) reviewingOpening.current = false; }}
              onTimeUpdate={e => {
                if (reviewingOpening.current && e.currentTarget.currentTime >= 5) {
                  reviewingOpening.current = false;
                  e.currentTarget.pause();
                  e.currentTarget.currentTime = 5;
                }
              }}
              className="block h-full w-full object-contain" controls preload="metadata" playsInline poster={job.coverPath ? videoMediaUrl(job, "cover.jpg") : undefined} src={videoMediaUrl(job, "video.mp4")}>
              你的 WebView 不支持视频播放，可点“查看文件”用系统播放器打开。
            </video>
          </div>}
          {previewFailed && job.outputPath && <p role="alert" className="mt-2 text-xs text-amber-600">预览加载失败，请点击「查看文件」检查本地 MP4 是否存在，或用系统播放器打开。</p>}
      </div>}
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {job.status==="failed" ? <CircleAlert className="h-4 w-4 text-destructive"/> : job.status!=="ready" && <LoaderCircle className="h-4 w-4 animate-spin"/>}
          <Badge variant={job.status === "failed" ? "destructive" : "secondary"}>{jobStatusLabel(job)}</Badge>
          <span className="text-[11px] text-muted-foreground">{new Date(job.createdAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
          {job.slotKey && <span className="text-[11px] text-muted-foreground">每日时段</span>}
        </div>
        <h3 className="break-words text-lg font-semibold leading-snug">{job.title}</h3>
        {job.error && <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-destructive/5 p-3 text-xs leading-5 text-destructive">{job.error}</p>}
        {job.status === "ready" && <>
          <div className="space-y-3">
            <p className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6">{job.description}</p>
            <div className="flex flex-wrap gap-2 text-xs text-primary">{job.tags.map((tag,i) => <span key={i} className="break-all">#{tag.replace(/^#/,"")}</span>)}</div>
            <p className="text-xs text-muted-foreground">{job.plan?.editStyle && editStyles[job.plan.editStyle]?.[0] + " · "}{job.producedClips.length} 个镜头 · {formatDuration(job.producedClips.reduce((sum,c)=>sum+c.duration,0))} · 9:16 竖屏</p>
            {job.outputPath && openingShots.length > 0 && <div className="flex flex-wrap items-center gap-2 text-xs">
              <Button size="sm" variant="outline" disabled={previewFailed} onClick={() => {
                const video = movie.current;
                if (!video) return;
                video.currentTime = 0;
                reviewingOpening.current = true;
                void video.play().catch(() => { reviewingOpening.current = false; });
              }}><Play className="h-3.5 w-3.5"/>回看前 5 秒</Button>
              <span className="text-muted-foreground">{openingShots.length} 镜 · 首镜 {openingShots[0].end.toFixed(2)} 秒</span>
            </div>}
          </div>
          {job.mailState && <div className="space-y-1 rounded-lg bg-muted/50 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2"><Mail className="h-4 w-4"/><strong>{{pending:"等待投递",sending:"正在发送",sent:"已交给邮件服务器",failed:oversize(job)?"附件超限，未投递":job.mailNote?.includes("结果不明") || job.mailNote?.includes("核对收件箱")?"投递未确认":"投递失败"}[job.mailState]}</strong>{job.mailTo}</div>
            {job.mailNote && <p className="leading-5 text-muted-foreground">{oversize(job)?"原片保留在本地。可重新编码一份较小的邮件副本，无需更换授权码。":job.mailNote}</p>}
            {job.mailState==="failed" && <Button size="sm" variant="outline" disabled={busy} onClick={onRetry}>{oversize(job)?"压缩副本并发送":"重试投递"}</Button>}
          </div>}
          <div className="flex flex-wrap gap-2 border-t pt-4">
            {job.outputPath && canCheckMusic && !keepMix && <div className="grid w-full min-w-0 gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy || checkingMusic} onClick={() => void checkMusic()}>
                  <Music2 className="h-3.5 w-3.5"/>{checkingMusic ? "正在查询…" : options ? "更新候选曲名" : "预查候选曲名"}
                </Button>
                <span className="text-muted-foreground">只查曲名，不上传视频</span>
              </div>
              {options?.notice && <p role="status">{options.notice}</p>}
              {!!options?.choices.length && <>
                <FieldSelect aria-label="仅本次上传选择曲目" className="w-full min-w-0 rounded-md border bg-background p-2"
                  value={songIndex} disabled={busy} onChange={e => setSongIndex(Number(e.target.value))}>
                  <option value={-1}>自动选择 · 上传时重新去重</option>
                  {options.choices.map((s,i) => <option key={i} value={i}>《{s.name}》{s.author && " · " + s.author}</option>)}
                </FieldSelect>
                <p className="text-muted-foreground">按标题和近期回执推荐。请先在平台试听并核对授权。手选只对本次有效。</p>
              </>}
            </div>}
            {job.outputPath && canKeepMix && <label className="flex w-full items-center gap-2 text-xs">
              <FieldInput type="checkbox" className="accent-primary" disabled={busy} checked={keepMix}
                onChange={e => setKeepMix(e.target.checked)} />
              这次上传抖音保留成片原声和剪辑节奏
            </label>}
            {job.outputPath && <Button size="sm" disabled={busy} title="打开小红书创作者页并定位成片，手动选择文件上传" onClick={() => onUpload(job.outputPath!)}><Upload className="h-3.5 w-3.5" />上传小红书</Button>}
            {job.outputPath && <Button size="sm" variant="outline" disabled={busy || douyinUploading || checkingMusic} title="确认后通过抖音 CLI 上传视频和文案" onClick={async () => {
              const song = canCheckMusic && !keepMix ? options?.choices[songIndex] : undefined;
              if (await onUploadDouyin(job, canKeepMix && keepMix, song)) {
                setKeepMix(false);
                setSongIndex(-1);
                setOptions(undefined);
              }
            }}>{douyinUploading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}{douyinUploading ? "抖音上传中…" : "上传抖音"}</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onCopy(job)}>复制发布文案</Button>
            <Button size="sm" variant="outline" disabled={busy || !job.plan || !!draft} title={draft ? "请先保存或取消剪辑单修改" : "仅重新生成标题、正文和标签"} onClick={() => onRegenerateCopy(job)}><RefreshCw className="h-3.5 w-3.5" />重新生成文案</Button>
            {canMail && (!job.mailState || job.mailState === "sent") && <Button size="sm" variant="outline" disabled={busy} title="将当前预览的成品视频直接作为附件发送，不重新编码" onClick={() => onSendMail(job)}><Mail className="h-3.5 w-3.5" />{job.mailState === "sent" ? "换发当前成片邮件" : "发送当前成片邮件"}</Button>}
          </div><div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy || !job.plan || !!job.recycledAssetIds?.length} title={job.recycledAssetIds?.length ? "已用原片已回收，可重新生成文案" : "修改剪辑单并重新导出"} onClick={() => { if (!draft && job.plan) setDraft(structuredClone(job.plan)); requestAnimationFrame(()=>editor.current?.scrollIntoView({block:"nearest"})); }}><Pencil className="h-3.5 w-3.5" />{job.recycledAssetIds?.length ? "原片已回收" : "继续修改"}</Button>
            {job.outputPath && <Button size="sm" variant="ghost" onClick={() => onOpen(job.outputPath!)}><FolderOpen className="h-3.5 w-3.5" />查看文件</Button>}
            {(job.publishStatus !== "published" || needsVerification(job)) && <Button size="sm" variant="outline" disabled={busy} onClick={() => onPublished(job)}><Check className="h-3.5 w-3.5" />我已确认发布</Button>}
            <Button size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}><ChevronDown className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-180")} />剪辑单</Button>
          </div>
        </>}
        {job.publishMessage && <p className="mt-3 text-[11px] leading-5 text-muted-foreground">{job.publishMessage}</p>}
        <div className="flex items-center justify-end border-t pt-2"><Button size="sm" variant="ghost" className="text-xs text-muted-foreground hover:text-destructive" disabled={busy} onClick={onDelete}>删除记录</Button></div>
      </div>
    </div>
    <div className="min-w-0 break-words">
        {draft && revision && <div ref={editor} className="mt-4 space-y-4 rounded-lg border bg-muted/20 p-4 text-xs">
          <div><h4 className="font-semibold">修改剪辑单</h4><p className="mt-1 text-[11px] leading-5 text-muted-foreground">可移除多个镜头，重新导出后生效。素材原件和旧版成片都会保留。</p></div>
          <label className="block space-y-1.5">标题<Input value={draft.title} maxLength={20} onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
          <label className="block space-y-1.5">发布正文<FieldArea rows={4} className="w-full rounded-md border bg-background px-3 py-2 leading-5" value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
          <label className="block space-y-1.5">标签（空格分隔）<Input value={draft.tags.join(" ")} onChange={e => setDraft({ ...draft, tags: e.target.value.split(/\s+/).filter(Boolean) })} /></label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span role="status" className="font-medium">保留 {revision.clips.length} 个镜头 · 约 {editDuration(revision.clips).toFixed(1)} 秒 · 已移除 {draft.clips.length - revision.clips.length} 个</span>
            {!!draft.removed?.length && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setDraft({...draft,removed:[]})}><Undo2 className="h-3.5 w-3.5"/>全部恢复</Button>}
          </div>
          <div className="space-y-2">{draft.clips.map((clip, index) => {
            const removed = draft.removed?.includes(index) ?? false;
            const original = job.producedClips[index];
            const still = original?.kind === "image" || clip.stillAt != null;
            const label = clip.stillAt != null ? "定格" : still ? "图片" : "视频";
            const preview = original && videoMediaUrl(job, "clips/" + original.path.split(/[\/]/).pop());
            const last = !removed && revision.clips.length === 1;
            return <div key={index} className={cn("flex items-center gap-3 rounded-md border p-3",removed?"border-dashed bg-muted/40":"bg-background")}>
              {preview && !removed && <div className="w-20 shrink-0 overflow-hidden rounded bg-black">
                {still ? <img className="aspect-[9/16] w-full object-contain" loading="lazy" src={preview} alt={label+" "+(index+1)}/> :
                  <video className="aspect-[9/16] w-full object-contain" controls muted playsInline preload="metadata" src={preview} aria-label={"视频 "+(index+1)}/>}
              </div>}
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className={cn("font-medium",removed && "text-muted-foreground line-through")}>镜头 {index+1} · {label}</span>
                  <Button size="sm" variant="ghost" className={removed?"text-primary":"text-destructive"} disabled={busy || last}
                    aria-label={(removed?"恢复":"移除")+"镜头 "+(index+1)} title={last?"至少保留一个镜头":undefined}
                    onClick={()=>setDraft(current=>current && toggleRemovedClip(current,index))}>
                    {removed?<><Undo2 className="h-3.5 w-3.5"/>恢复</>:<><Trash2 className="h-3.5 w-3.5"/>移除</>}
                  </Button>
                </div>
                <p className="truncate text-muted-foreground" title={names.get(clip.assetId)}>{removed && "已移除 · "}{names.get(clip.assetId) ?? clip.assetId}</p>
                {!removed && (still ? <label className="block">停留时长（秒）<Input type="number" min={0.6} max={8} step={0.1} value={clip.endSeconds} onChange={e=>updateClip(index,{startSeconds:0,endSeconds:Number(e.target.value)})} onBlur={()=>updateClip(index,{endSeconds:Math.max(0.6,Math.min(8,clip.endSeconds))})}/></label> :
                  <div className="grid grid-cols-2 gap-2"><label>开始（秒）<Input type="number" min={0} step={0.1} value={clip.startSeconds} onChange={e => updateClip(index, { startSeconds: Number(e.target.value) })} /></label><label>结束（秒）<Input type="number" min={0.1} step={0.1} value={clip.endSeconds} onChange={e => updateClip(index, { endSeconds: Number(e.target.value) })} /></label></div>)}
                {last && <p className="text-muted-foreground">至少保留一个镜头</p>}
              </div>
            </div>;
          })}</div>
          <div className="flex flex-wrap items-center gap-2"><Button size="sm" disabled={busy || !revision.clips.length} onClick={() => { void onRevise(job, revision).then(ok => { if (ok) setDraft(null); }); }}><RefreshCw className="h-3.5 w-3.5" />重新导出成片</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消修改</Button><span className="text-muted-foreground">{revision.clips.length} 个镜头 · 约 {editDuration(revision.clips).toFixed(1)} 秒</span></div>
        </div>}
        {expanded && job.plan && <div className="mt-4 space-y-2 rounded-lg bg-muted/30 p-3 text-xs">
          <p className="font-medium">成片时间轴 · {job.plan.clips.length} 镜 · {editDuration(job.plan.clips).toFixed(2)} 秒</p>
          {clipTimeline(job.plan.clips).map(({clip, start, end, frames}, index) =>
            <button type="button" key={index} disabled={!job.outputPath || previewFailed || job.status !== "ready"}
              title={`原片 ${clip.startSeconds.toFixed(2)}–${clip.endSeconds.toFixed(2)} 秒，${frames} 帧`}
              className="flex w-full items-center gap-2 rounded px-1 text-left leading-6 enabled:hover:bg-primary/10"
              onClick={() => {
                const video = movie.current;
                if (video) { video.pause(); video.currentTime = start + 1 / 60; }
              }}>
              <span className="font-mono text-muted-foreground">{String(index+1).padStart(2,"0")}</span>
              <span className="shrink-0 font-mono">{start.toFixed(2)}–{end.toFixed(2)}</span>
              <span className="min-w-0 flex-1 truncate">{clip.stillAt != null ? "定格 · " : ""}{names.get(clip.assetId) ?? clip.assetId}</span>
              <span className="shrink-0 font-mono text-primary">{(frames/30).toFixed(2)}s</span>
            </button>)}
          {job.plan.visualReview && <p className="whitespace-pre-wrap leading-5">画面分析 · {job.plan.visualReview}</p>}
          {job.plan.bgmReason && <p className="border-t pt-2 leading-5 text-muted-foreground">剪辑时配乐 · {job.plan.bgmReason}</p>}
          {receipt && <p className="leading-5">上传音轨 · 《{receipt.name}》{receipt.author} · {receipt.tag}</p>}
          {!!job.plan.searchQueries.length && <p className="leading-5 text-muted-foreground">建议补充素材：{job.plan.searchQueries.join(" / ")}</p>}
        </div>}
      </div>
  </article>;
}
export default function VideoStudioPage() {
  const [mailCode,setMailCode] = useState("");
  const persisted = useRef<VideoConfig | null>(null);
  const [directors, setDirectors] = useState<import("@/types").Agent[]>([]);
  const [snapshot, setSnapshot] = useState<VideoSnapshot | null>(null);
  const [config, setConfig] = useState<VideoConfig>(EMPTY_CONFIG);
  const [selected, setSelected] = useState<string[]>([]);
  const [view,setView] = useState<StudioView>("works");
  const drafts = useRef(new Map<string,EditDraft>());
  const [activeId,setActiveId] = useState<string | null>(null);
  const [assetQuery,setAssetQuery] = useState("");
  const [page,setPage]=useState(0);
  const [scope,setScope]=useState("all");
  const [sort,setSort]=useState("latest");
  const [kind,setKind] = useState("all");
  useEffect(()=>setPage(0),[scope,kind,sort,assetQuery]);
  const scrollArea = useRef<HTMLDivElement>(null);
  function navigate(next:StudioView) {
    setMailCode("");
    setView(next);
    scrollArea.current?.scrollTo(0,0);
  }
  const [action, setAction] = useState("load");
  const [douyinAuthStatus, setDouyinAuthStatus] = useState("未检查");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("sky landscape travel");
  const [stock, setStock] = useState<StockAsset[]>([]);
  const [stockSearched, setStockSearched] = useState(false);
  async function load(silent = true) {
    if (!silent) setAction("load");
    try {
      const data = silent ? await videoStudioStatus() : await videoStudioScan();
      setSnapshot(data);
      setSelected(ids=>{
        const valid=ids.filter(id=>data.assets.some(a=>a.id===id && a.kind!=="audio"));
        return ids.length===valid.length ? ids : valid;
      });
      const previous = persisted.current;
      persisted.current = data.config;
      setConfig(current => !silent || !previous || JSON.stringify(previous) === JSON.stringify(current) ? data.config : current);
    } catch (e) { setError(errText(e)); }
    finally { if (!silent) setAction(""); }
  }
  useEffect(() => {
    void tauri.listAgents().then(items => setDirectors(items.filter(a => a.enabled && a.kind === "kimi"))).catch(e => setError(errText(e)));
    void load(false);
    const timer = window.setInterval(() => void load(true), 4000);
    return () => window.clearInterval(timer);
  }, []);
  const [group,setGroup]=useState("");
  const [editing,setEditing]=useState<{asset:VideoAsset;entry:CatalogEntry}|null>(null);
  const catalog=snapshot?.config.catalog??{};
  const raw=snapshot?.assets??[];
  const groups=Array.from(new Set(raw.map(a=>catalog[a.id]?.group).filter(Boolean)));
  const assets=useMemo(()=> (snapshot?.assets??[]).filter(a=>!snapshot?.config.catalog?.[a.id]?.removed).map(a=>({...a,name:snapshot?.config.catalog?.[a.id]?.alias||a.name})),[snapshot]);
  async function changeEntry(asset:VideoAsset,entry:CatalogEntry|null){
    if(!entry&&!window.confirm("确认将本地文件移入 Windows 回收站？\n"+asset.path+"\n旧作品可能无法重新剪辑。如果此路径由网盘同步，删除也可能同步到云端。若系统提示永久删除，请取消。"))return;
    setAction("catalog");setError("");
    try{
      const result=await editCatalog(asset,entry);
      setSnapshot(result);persisted.current=result.config;
      setConfig(current=>({...current,catalog:result.config.catalog}));
      if(!entry||entry.removed)setSelected(ids=>ids.filter(id=>id!==asset.id));
      setEditing(null);setGroup("");setPage(0);
      setMessage(!entry?"已请求 Windows 回收文件":entry.removed?"已移出素材库，可在「已移出」恢复":"素材目录已更新");
    }catch(e){setError(errText(e))}finally{setAction("")}
  }
  const jobs = useMemo(() => snapshot?.jobs ?? [], [snapshot]);
  const [idea, setIdea] = useState<[string, string]>();
  const recent = jobs.filter(job => job.status === "ready").slice(0, 7).map(job => job.id).join(",");
  const loaded = !!snapshot;
  useEffect(() => {
    if (!loaded) return;
    let active = true;
    const refresh = () => previewVideoTopic().then(value => {
      if (active) setIdea(value);
    }).catch(() => {
      if (active) setIdea(["动态选题暂不可用", "灵感仅供参考，不写入话题"]);
    });
    void refresh();
    const timer = window.setInterval(refresh, 600000);
    return () => { active = false; window.clearInterval(timer); };
  }, [loaded, recent]);
  const names = useMemo(() => new Map(assets.map(asset => [asset.id, asset.name])), [assets]);
  const visuals = assets.filter(asset => asset.kind !== "audio");
  const today = jobs.filter(job => isSameLocalDay(job.createdAt) && job.status === "ready").length;
  function apply(data: VideoSnapshot) {
    persisted.current = data.config;
    setSnapshot(data);
    setConfig(data.config);
    setSelected(current => current.filter(id => data.assets.some(asset => asset.id === id && asset.kind !== "audio")));
  }
  async function save(patch: Partial<VideoConfig> = {}) {
    setAction("config"); setError(""); setMessage("");
    try {
      const data = await videoStudioConfigure({ ...config, ...patch });
      apply(data);
      setMessage("创作设置已保存");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function authorizeMail() {
    const address = config.mailAddress?.trim().toLowerCase();
    if (!address || !mailCode.trim()) return;
    setAction("authorize"); setError(""); setMessage("");
    try {
      await authorizeVideoMail(address,mailCode.trim());
      const data = await videoStudioConfigure({...config,mailAddress:address,mailEnabled:true});
      apply(data);
      setMessage("授权已验证，定时成片将发送到 "+address);
    } catch(e) { setError(errText(e)); }
    finally { setMailCode("");setAction(""); }
  }

  async function retryMail(job:VideoJob) {
    const compact = oversize(job);
    const prompt = compact ? "将生成较小的邮件副本，画质可能降低，本地原片保持不变。确认发送至 " : "请先确认未收到这条成片。重新发送至 ";
    if (!window.confirm(prompt+job.mailTo+"？")) return;
    setAction("retry-mail"); setError(""); setMessage("");
    try {
      const result = await retryVideoMail(job.id, compact);
      await load(true);
      if (result.mailState === "sent") setMessage(result.mailNote ?? "邮件服务器已接收");
      else setError(result.mailNote ?? "投递未确认，请核对收件箱");
    }
    catch(e) {setError(errText(e));}
    finally {setAction("");}
  }

  async function sendMail(job: VideoJob) {
    if (job.mailState === "sent") {
      const shortPath = (job.outputPath ?? "").split(/[\\/]/).slice(-2).join("/");
      if (!window.confirm(`此前已向邮箱投递过这条作品。本次将把当前成品视频（${shortPath}）作为附件重新发送至 ${job.mailTo ?? config.mailAddress}，确认继续？`)) return;
    }
    setAction(`send-mail:${job.id}`); setError(""); setMessage("");
    try {
      const result = await sendVideoMail(job.id);
      await load(true);
      if (result.mailState === "sent") setMessage("原画质成片已交给邮件服务器，请查收 " + (result.mailTo ?? config.mailAddress));
      else setError(result.mailNote ?? "投递未确认，请核对收件箱");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }

  async function chooseSource() {
    try {
      const selected = await pickFile({ directory: true, multiple: false, title: "选择夸克同步/下载文件夹" });
      if (!selected || Array.isArray(selected)) return;
      await save({ sourceDir: selected });
    } catch (e) { setError(errText(e)); }
  }
  async function chooseExecutable(field: "ffmpegPath" | "douyinCliPath", title: string) {
    try {
      const extensions = field === "ffmpegPath" ? ["exe"] : ["exe", "cmd", "bat"];
      const selected = await pickFile({ multiple: false, title, filters: [{ name: "可执行文件", extensions }] });
      if (!selected || Array.isArray(selected)) return;
      await save({ [field]: selected });
    } catch (e) { setError(errText(e)); }
  }
  async function scan() {
    setAction("scan"); setError(""); setMessage("");
    try { apply(await videoStudioScan()); setMessage("已刷新本地素材索引，本次扫描未访问夸克云端"); }
    catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function deleteRecords(id: string | null) {
    if (!window.confirm((id ? "删除这条作品记录？" : "清空全部作品与发布记录？") + " 待发邮件将取消，原素材、成片文件和平台内容都会保留。")) return;
    setAction("delete"); setError(""); setMessage("");
    try {
      await videoStudioDeleteRecords(id);
      if(id) drafts.current.delete(id); else drafts.current.clear();
      await load(true);
      setMessage(id ? "记录已删除，文件已保留" : "作品记录已清空，文件已保留");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  const [series, setSeries] = useState<{asset:VideoAsset; parts:number; place:string} | null>(null);
  async function generate(batch: typeof series = null, trialStyle?: TrialStyle) {
    setAction("generate"); setError(""); setMessage("");
    try {
      const changed = JSON.stringify(config) !== JSON.stringify(persisted.current);
      const settings = trialStyle ? persisted.current : config;
      if (!settings?.sourceDir) { navigate("settings"); throw new Error("请先选择并保存素材目录"); }
      const data = !trialStyle && changed ? await videoStudioConfigure(config) : await videoStudioScan();
      if (trialStyle && changed) {
        persisted.current = data.config;
        setSnapshot(data);
      } else apply(data);
      if (!data.ffmpegReady) { navigate("settings"); throw new Error("请在创作设置中配置 FFmpeg"); }
      if (!data.assets.some(a => a.kind !== "audio")) throw new Error("目录里没有可用画面，请检查同步状态和 ffprobe");
      const validSelection=selected.filter(id=>data.assets.some(a=>a.id===id && a.kind!=="audio"));
      if(!batch && !data.config.autoSelectAssets && (!validSelection.length || validSelection.length!==selected.length)){
        navigate("assets");
        throw new Error("手动选材为空或已变化，请检查勾选后再制作。");
      }
      const created = await videoStudioGenerate(batch
        ? {assetIds:[batch.asset.id], parts:batch.parts, place:batch.place.trim()}
        : {assetIds:validSelection, trialStyle});
      setActiveId(created.id);
      navigate("works");
      setMessage("");
      await load(true);
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function searchStock() {
    setAction("stock"); setError(""); setStockSearched(true);
    try { setStock(await videoStudioStockSearch(query.trim())); }
    catch (e) { setError(errText(e)); setStock([]); }
    finally { setAction(""); }
  }
  async function download(pageId: number) {
    setAction(`download:${pageId}`); setError(""); setMessage("");
    try { apply(await videoStudioStockDownload(pageId)); setMessage("公开授权素材已下载到本地素材目录的 _online 子目录"); }
    catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function openUpload(path: string) {
    setAction("open-upload"); setError(""); setMessage("");
    try {
      await videoStudioOpenOutput(path);
      await tauri.openReader("https://creator.xiaohongshu.com/publish/publish", "小红书创作服务平台 · 上传视频");
      setMessage("已打开创作者页和成片目录。请选择对应 MP4，核对文案、授权和 AI 内容标识后自行发布。");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function uploadDouyin(job: VideoJob, keepOnce: boolean, song?: SongOption) {
    if (!snapshot?.config.douyinCliPath?.trim()) {
      navigate("settings");
      setError("请先在创作设置中填写并保存抖音 CLI 程序与参数模板");
      return false;
    }
    const { keyword: bgm, keep, supported, bundled } = uploadSound(snapshot.config, job, keepOnce, song);
    const warning = !keep && supported ? recentSongWarning(jobs, bgm, song) : "";
    const modeText = !supported ? "自定义 CLI 未使用配乐参数，请核对实际音轨"
      : keep ? "保留成片原声，请确认配乐使用权限"
      : bgm
        ? `优先选用「${bgm}」，音乐和卡点可能与预览不同`
        : bundled ? "自动避开最近 5 条有曲名的抖音回执，实际音乐和卡点可能与预览不同"
          : "按自定义 CLI 的设置选曲";
    const repeat = needsVerification(job) ? "上次提交结果待核对，请先到作品管理确认没有重复。\n"
      : job.publishStatus === "published" ? "该作品已标记为发布，本次会再次上传。\n" : "";
    const sources = new Set(job.plan?.clips.map(c => c.assetId));
    const unconfirmed = [...sources].filter(id => !visuals.some(a =>
      a.id === id && a.modified && catalog[id]?.filmed === a.modified)).length;
    const origin = !sources.size || unconfirmed
      ? "部分画面未确认本人实拍。请核对来源和授权，纯素材拼接可能被判原创性不足。\n" : "";
    if (!window.confirm(`${repeat}${warning}${origin}将通过 CLI 上传《${job.title}》到抖音，${modeText}。确认继续？`)) return false;
    setAction(`douyin:${job.id}`); setError(""); setMessage("");
    try {
      const result = await videoStudioUploadDouyin(job.id, bgm || undefined);
      await load(true);
      if (result.publishStatus === "published" || needsVerification(result)) setMessage(result.publishMessage ?? "抖音 CLI 上传完成");
      else setError(result.publishMessage ?? "抖音上传未完成，请检查作品卡片提示");
      return true;
    } catch (e) {
      await load(true).catch(() => undefined);
      setError(errText(e));
      return false;
    } finally { setAction(""); }
  }

  async function loginDouyin() {
    setAction("douyin-login"); setError(""); setMessage("");
    try {
      const text = await videoStudioDouyinLogin();
      setDouyinAuthStatus("登录有效");
      setMessage(text);
      await load(true);
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function checkDouyinAuth() {
    setAction("douyin-check"); setError(""); setDouyinAuthStatus("检查中…");
    try { setDouyinAuthStatus(await videoStudioDouyinAuthCheck() ? "登录有效" : "已失效或未登录"); }
    catch (e) { setDouyinAuthStatus("检查未完成"); setError(errText(e)); }
    finally { setAction(""); }
  }
  async function setupPublisherEnv() {
    setAction("publisher-setup"); setError(""); setMessage("");
    try {
      const status = await videoStudioPublisherSetup();
      await load(true);
      setMessage(`${status.message}（Python：${status.pythonPath}）`);
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function restorePublisherDefaults() {
    setAction("config"); setError(""); setMessage("");
    try {
      const data = await videoStudioConfigure({ ...config, douyinCliPath: "", douyinCliArgs: "", douyinBgm: "" });
      apply(data);
      setMessage("已恢复并保存内置默认 CLI 程序与参数模板");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }

  async function openOutput(path: string) {
    try { await videoStudioOpenOutput(path); } catch (e) { setError(errText(e)); }
  }
  async function publish(job: VideoJob) {
    setAction(`publish:${job.id}`); setError(""); setMessage("");
    try {
      await navigator.clipboard.writeText(await videoStudioReviewText(job.id));
      setMessage("已复制标题、正文和标签，请核对署名及 AI 内容标识后手动上传。");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function regenerateCopy(job: VideoJob) {
    setAction(`copy:${job.id}`); setError(""); setMessage("");
    try {
      await videoStudioRegenerateCopy(job.id);
      drafts.current.delete(job.id);
      await load(true);
      setMessage("文案已重新生成，视频文件和镜头顺序未改动");
    } catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  async function revise(job: VideoJob, plan: VideoPlan) {
    setAction(`revise:${job.id}`); setError(""); setMessage("");
    try {
      await videoStudioRevise(job.id, plan);
      await load(true);
      setMessage("修改版完整成片已重新导出，预览已更新。确认后再上传。");
      return true;
    } catch (e) { setError(errText(e)); return false; }
    finally { setAction(""); }
  }
  async function markPublished(job: VideoJob) {
    if (!window.confirm("请确认已在作品管理核对发布结果和可见范围。这里只记录本地状态。")) return;
    setAction(`published:${job.id}`); setError("");
    try { await videoStudioMarkPublished(job.id); await load(true); setMessage("已记录你的发布确认"); }
    catch (e) { setError(errText(e)); }
    finally { setAction(""); }
  }
  const verified=!!snapshot?.mailAuthorized && snapshot.config.mailAddress===config.mailAddress;
  const busy = !!action || !!snapshot?.running;
  const [h3Prompt, setH3Prompt] = useState("");
  const [portrait, setPortrait] = useState(true);
  const [seconds, setSeconds] = useState(2);
  const [useSelected, setUseSelected] = useState(false);
  const [h3Progress, setH3Progress] = useState("");
  const stopBatch = useRef(false);
  const fromAssets = useSelected && !config.autoSelectAssets;

  async function generateH3() {
    const sources = fromAssets ? [...selected] : [undefined];
    if (!sources.length) return;
    const prompt = h3Prompt.trim() || "保持原画面的主体、构图与风格，镜头缓慢推进，环境自然运动，配合现场环境音。";
    stopBatch.current = false;
    setAction("h3");
    setError("");
    setMessage("");
    const results: VideoAsset[] = [];
    try {
      for (const sourceId of sources) {
        if (stopBatch.current) break;
        setH3Progress(`正在生成 ${results.length + 1} / ${sources.length}`);
        results.push(await videoStudioH3(prompt, portrait, seconds, sourceId));
      }
      await load();
      setGroup("");
      setScope(fromAssets ? "selected" : "all");
      setKind("video");
      setPage(0);
      setAssetQuery(fromAssets ? "" : results[0].name);
      if (fromAssets) {
        setSelected(results.map(asset => asset.id));
        setUseSelected(false);
        setMessage(`已勾选 ${results.length} 条新视频，可按原流程制作成片。原素材仍在素材库。`);
      } else {
        setMessage("H3 视频已加入素材库。清空搜索框可查看全部视频。");
      }
    } catch (error) {
      if (fromAssets && results.length) {
        await load();
        setSelected(selected.slice(results.length));
        setMessage(`已入库 ${results.length} 条视频，保留未完成的勾选项，可继续生成。`);
      }
      setError(errText(error));
    } finally {
      setAction("");
    }
  }
  const job = jobs.find(j=>j.id===activeId) ?? jobs[0];
  const uploadChoice = snapshot && job ? uploadSound(snapshot.config, job) : null;
  const usage=useMemo(()=>usageByWork(jobs),[jobs]);
  const filtered=filterLibrary((scope==="removed"?raw.filter(a=>catalog[a.id]?.removed).map(a=>({...a,name:catalog[a.id].alias||a.name})):assets).filter(a=>!group||catalog[a.id]?.group===group),usage,selected,{kind,query:assetQuery,scope,sort},catalog);
  const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize));
  const currentPage=Math.min(page,pageCount-1);
  const visible=filtered.slice(currentPage*pageSize,(currentPage+1)*pageSize);
  const uniqueVisuals=visuals.filter(a=>!a.duplicateOf);
  const fresh=uniqueVisuals.filter(a=>!usage.has(a.id)).length;
  function movePage(next:number){
    setPage(next);
    scrollArea.current?.scrollTo(0,0);
  }
  const engine=directors.find(a=>a.id===config.visionAgentId)?.name;
  const h3Enabled = config.visionAgentId === "minimax-h3";
  const engineLabel = h3Enabled ? "MiniMax H3 本地生成"
    : config.visionAgentId === "minimax-m4" ? "MiniMax Code · M4"
    : config.visionAgentId ? "Kimi · " + (engine || "视频") : "本地分析";

  return <div className="studio-shell flex h-full min-w-0 flex-col overflow-hidden">
    <header className="shrink-0 border-b bg-card px-5">
      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-primary/10 p-2 text-primary"><Clapperboard className="h-5 w-5"/></span>
          <div><h1 className="text-lg font-semibold">视频创作</h1><p className="flex items-center gap-1.5 text-xs text-muted-foreground"><CalendarClock className="h-3 w-3"/>{config.autoDaily ? config.publishTimes.join(" / ")+" 自动制作" : "手动制作"} · 今日已完成 {today} 条</p></div>
        </div>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy || !config.sourceDir} onClick={() => void scan()}><Search className="h-3.5 w-3.5" />{action === "scan" ? "扫描中…" : "扫描素材"}</Button><Button size="sm" disabled={busy} onClick={() => void generate()}><Sparkles className="h-3.5 w-3.5" />{action === "generate" ? "准备素材中…" : snapshot?.running ? "正在制作" : "立即制作一条"}</Button></div>
      </div>
      <nav aria-label="创作工作区" className="flex gap-5 overflow-x-auto">
        {views.map(([id,name,Icon])=><PlainButton key={id} type="button" aria-current={view===id?"page":undefined} onClick={()=>navigate(id)} className={cn("flex shrink-0 items-center gap-1.5 border-b-2 px-1 py-3 text-sm font-medium",view===id?"border-primary text-primary":"border-transparent text-muted-foreground hover:text-foreground")}><Icon className="h-4 w-4"/>{name}{(id==="works" || id==="assets") && <span className="rounded-md bg-muted px-1.5 text-xs tabular-nums">{id==="works"?jobs.length:assets.length}</span>}</PlainButton>)}
      </nav>
    </header>
    <div ref={scrollArea} className="min-w-0 flex-1 overflow-y-auto bg-muted/20">
      <div className="mx-auto max-w-[1560px] space-y-4 p-4 lg:p-5">
      {error && <div role="alert" className="whitespace-pre-wrap break-words rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs leading-5 text-destructive">{error}</div>}
      {message && <div role="status" className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs leading-5 text-primary">{message}</div>}
      {action === "load" && <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground"><LoaderCircle className="mx-auto mb-3 h-6 w-6 animate-spin" />读取视频工作台并刷新本地素材…</div>}
      {view==="settings" && <section className="space-y-3 rounded-xl border bg-card p-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-semibold"><Mail className="h-4 w-4 text-primary"/>定时成片投递</h2>
          <Badge variant="secondary">{verified?"授权码已保存":"邮箱待验证"}</Badge>
        </div>
        <label className="flex items-center gap-2"><FieldInput type="checkbox" checked={!!config.mailEnabled} onChange={e=>setConfig({...config,mailEnabled:e.target.checked})}/>每条定时作品剪辑完成后自动发送 MP4</label>
        <div className="grid min-w-0 gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs">QQ / 163 / Gmail（自发自收）<Input type="email" value={config.mailAddress ?? ""} placeholder="例如 123456@qq.com" onChange={e=>{setMailCode("");setConfig({...config,mailAddress:e.target.value});}}/></label>
          <label className="space-y-1 text-xs">SMTP 授权码<Input type="password" autoComplete="new-password" placeholder="填写邮箱生成的授权码" value={mailCode} onChange={e=>setMailCode(e.target.value)}/></label>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">推荐 QQ 邮箱。在 QQ 或 163 邮箱网页版设置中开启 SMTP 服务，生成并填写授权码。Gmail 请用应用专用密码。请勿填写登录密码。验证成功后存入 Windows 凭据管理器。定时作品自动发送，也可在作品卡片手动发送。优先发送原片。附件超过 25 MB 时暂停投递，可在作品卡片确认后发送压缩副本。</p>
        <Button size="sm" disabled={busy || !mailCode.trim() || !config.mailAddress?.trim()} onClick={()=>void authorizeMail()}>{action==="authorize"?"验证中…":"验证并启用投递"}</Button>
      </section>}
      {view==="settings" && <section className="space-y-5 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">素材与工具</h2><PlainButton className="flex items-center gap-1 text-xs text-primary" onClick={()=>snapshot && void tauri.openReader(snapshot.referenceUrl,"参考作品")}>{snapshot?.referenceName}<ExternalLink className="h-3 w-3"/></PlainButton></div>
        <div className="grid gap-4 xl:grid-cols-2">
          <label className="space-y-2 text-xs font-medium">夸克同步 / 下载文件夹<div className="flex gap-2"><Input value={config.sourceDir} onChange={e => setConfig({ ...config, sourceDir: e.target.value })} placeholder="例如 D:\\Quark\\旅行素材" /><Button type="button" variant="outline" onClick={() => void chooseSource()}><FolderOpen className="h-4 w-4" /></Button></div></label>
          <label className="space-y-2 text-xs font-medium">夸克分享链接<Input value={config.quarkShare ?? ""} placeholder="https://pan.quark.cn/s/…" onChange={e=>setConfig({...config,quarkShare:e.target.value.trim()})}/><span className="block text-xs text-muted-foreground">用于素材库中的手动搜索，只读取分享清单。</span></label>
          <label className="space-y-2 text-xs font-medium">FFmpeg 可执行文件<div className="flex gap-2"><Input value={config.ffmpegPath} onChange={e => setConfig({ ...config, ffmpegPath: e.target.value })} placeholder="留空自动查找 PATH，或选择 ffmpeg.exe" /><Button type="button" variant="outline" onClick={() => void chooseExecutable("ffmpegPath", "选择 ffmpeg.exe")}><FolderOpen className="h-4 w-4" /></Button></div><span className={cn("block text-[11px]", snapshot?.ffmpegReady ? "text-emerald-600" : "text-amber-600")}>{snapshot?.ffmpegReady ? snapshot.ffmpegVersion : "未检测到 FFmpeg；请配置 FFmpeg 和 ffprobe。"}</span></label>
        </div>
        <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>上传默认环境（内置 Python CLI + Playwright + 固定浏览器档案）</strong>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={busy || action === "publisher-setup"} onClick={() => void setupPublisherEnv()}>{action === "publisher-setup" ? "初始化中…" : "一键初始化 / 修复默认环境"}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void restorePublisherDefaults()}>恢复内置默认配置</Button>
            </div>
          </div>
          <p className="text-[11px] leading-5 text-muted-foreground">默认程序路径与参数模板已由后端按当前电脑自动填充。在新电脑首次上传或扫码时，若当前 Python 缺少 Playwright 会自动创建应用内虚拟环境并安装；也可提前点上方按钮初始化（优先使用本机 Chrome / Edge）。登录档案保存在应用数据目录中，换机或换系统用户后只需重新扫码登录一次。</p>
        </div>
        <div className="space-y-3 rounded-lg border p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">抖音 CLI 自动上传</h3>
            <span className={cn("rounded-md px-2 py-1 text-[11px]", douyinAuthStatus === "登录有效" ? "bg-emerald-500/10 text-emerald-600" : douyinAuthStatus === "已失效或未登录" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>登录状态：{douyinAuthStatus}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy || action === "douyin-check"} onClick={() => void loginDouyin()}><LogIn className="h-3.5 w-3.5" />{action === "douyin-login" ? "登录窗口中…" : "扫码登录抖音"}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy || action === "douyin-check"} onClick={() => void checkDouyinAuth()}>{action === "douyin-check" ? "检查中…" : "检查登录状态"}</Button>
            <span className="text-[11px] text-muted-foreground">使用抖音账号 main 的专用持久化浏览器档案，上传与登录共用同一份登录态。</span>
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <label className="space-y-2 font-medium">CLI 程序（默认 Python，可改为自定义命令）<div className="flex gap-2"><Input value={config.douyinCliPath ?? ""} onChange={e => setConfig({ ...config, douyinCliPath: e.target.value })} placeholder="留空保存时自动恢复默认 Python" /><Button type="button" variant="outline" onClick={() => void chooseExecutable("douyinCliPath", "选择抖音 CLI 可执行文件")}><FolderOpen className="h-4 w-4" /></Button></div></label>
            <label className="space-y-2 font-medium">抖音 BGM<Input value={config.douyinBgm ?? ""} onChange={e => setConfig({ ...config, douyinBgm: e.target.value })} placeholder="留空自动去重，填「原声」保留成片声音" /><span className="block text-[11px] text-muted-foreground">内置自动选曲会避开最近 5 条有曲名的发布回执。可在作品卡预查曲名，或只为本次保留原声。填写关键词将优先按指定曲目匹配，可能改变剪辑节奏。自定义 CLI 以实际支持为准。</span></label>
            <label className="space-y-2 font-medium xl:col-span-2">参数模板<textarea rows={2} className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5" value={config.douyinCliArgs ?? ""} onChange={e => setConfig({ ...config, douyinCliArgs: e.target.value })} placeholder={'"...\\douyin_upload_cli.py" --account main --file "{video}" --title "{title}" --desc "{body}" --tags "{tags}" --bgm "{bgm}" --headed'} /></label>
          </div>
          <p className="text-[11px] leading-5 text-muted-foreground">说明：内置脚本不自动参加活动。作品标签逐个转成平台话题（候选无匹配时保留 #标签 文本）。清空程序或参数后点保存（或点「恢复内置默认配置」）会重新按本机路径生成默认值。脚本单次点击发布并核验结果（出现滑块/安全验证时保留窗口供手动完成，不会反复重试），仅在回执明确显示已发布时记录为已发布，其余成功提交需核对。占位符：{"{video}"} 成片 MP4、{"{title}"} 标题、{"{body}"} 纯正文、{"{bgm}"} 音乐关键词、{"{desc}"} 正文与标签、{"{caption}"} 标题加正文、{"{tags}"} 逗号分隔标签、{"{cover}"} 封面路径。命令不经过 shell 直接执行。</p>
        </div>
        <h3 className="border-t pt-4 text-sm font-semibold">排程与成片</h3>        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="space-y-2 text-xs font-medium">第一条（北京时间）<Input type="time" value={config.publishTimes[0]} onChange={e => setConfig({ ...config, publishTimes: [e.target.value, config.publishTimes[1]] })} /></label>
          <label className="space-y-2 text-xs font-medium">第二条（北京时间）<Input type="time" value={config.publishTimes[1]} onChange={e => setConfig({ ...config, publishTimes: [config.publishTimes[0], e.target.value] })} /></label>
          <div className="col-span-full space-y-2 text-xs">
            <strong>剪辑风格</strong>
            <p className="text-muted-foreground">点选作者风格会保存推荐时长，之后可自行调整。均衡保留当前时长。素材不足或目标过长时，单镜会延长或成片缩短。</p>
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(editStyles) as EditStyle[]).map(id => {
              const active = (config.editStyle ?? "balanced") === id;
              return <button type="button" key={id} disabled={busy} aria-pressed={active}
                onClick={() => void save(stylePreset(id))}
                className={cn("rounded-md border p-3 text-left", active && "border-primary bg-primary/5")}>
                <strong>{editStyles[id][0]}</strong>
                <span className="mt-1 block text-muted-foreground">{editStyles[id][1]}</span>
              </button>;
            })}
          </div>
          </div>
          <label className="space-y-2 text-xs font-medium">目标时长<FieldSelect className="h-9 w-full rounded-md border bg-background px-3 text-xs" value={config.durationSeconds} onChange={e => setConfig({ ...config, durationSeconds: Number(e.target.value) })}>{[7, 8, 9, 10, 12, 13, 15, 17, 20, 28, 35, 45, 60].map(value => <option key={value} value={value}>约 {value} 秒</option>)}</FieldSelect></label>
          <div className="space-y-2 text-xs">
            <label className="space-y-2 font-medium">本地成片配乐
              <FieldSelect className="h-9 w-full rounded-md border bg-background px-3 text-xs"
                value={config.autoBgm !== false && config.editStyle !== "sunset" ? "auto" : config.bgmAssetId || "builtin-valley-v1"}
                onChange={e => setConfig({ ...config, autoBgm: e.target.value === "auto", bgmAssetId: e.target.value === "auto" ? config.bgmAssetId : e.target.value })}>
                {config.editStyle !== "sunset" && <option value="auto">自动 · 优先换曲，再按节奏选段</option>}
                <option value="builtin-valley-v1">山间微光（内置）</option>
                {assets.filter(a => a.kind === "audio" && a.id !== "builtin-valley-v1").map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </FieldSelect>
            </label>
            <p className="text-muted-foreground">自动模式优先用近期没剪过的本地曲目。只有一首时尽量换个片段。日常切片和辽阔风景还会参考榜单曲名。请选择已获授权的音乐。</p>
          </div>
        </div>
        <fieldset className="space-y-3 rounded-lg border p-3 text-xs">
          <legend className="px-1 font-medium">剪辑方式</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {([["quick","快速","均衡穿插定格，作者风格保留动态"],["fine","精细","优先动态画面，按动作和音乐选切点"],["director","导演","比较三组本地剪辑方案，择优出片"]] as const).map(([id,name,note]) =>
              <PlainButton type="button" key={id} aria-pressed={config.editMode===id}
                onClick={()=>setConfig({...config,editMode:id})}
                className={cn("rounded-md border p-3 text-left",config.editMode===id && "border-primary bg-primary/5")}>
                <span className="font-medium">{name}</span><span className="mt-1 block leading-5 text-muted-foreground">{note}</span>
              </PlainButton>)}
          </div>
          <label className="flex items-center gap-2"><FieldInput type="checkbox" checked={config.colorMatch} onChange={e=>setConfig({...config,colorMatch:e.target.checked})}/>柔和调色与亮度匹配</label>
          <label className="flex items-center gap-2"><FieldInput type="checkbox" checked={config.naturalAudio} onChange={e=>setConfig({...config,naturalAudio:e.target.checked})}/>混入原片声音（可能含人声或音乐，请确认有权使用）</label>
        </fieldset>
        <label className="block space-y-2 text-xs font-medium">镜头分析与构图
          <FieldSelect value={config.visionAgentId ?? ""} onChange={e => setConfig({...config, visionAgentId:e.target.value || null})} className="h-9 w-full rounded-md border bg-background px-3">
            <option value="">仅本地分析</option>
            <option value="minimax-h3">MiniMax H3 本地生成</option>
            <option value="minimax-m4">MiniMax Code · M4（跟随所选剪辑风格）</option>
            {directors.map(a => <option key={a.id} value={a.id}>{a.name} · Kimi</option>)}
          </FieldSelect>
          <span className="block text-muted-foreground">{h3Enabled
            ? "一键制作和定时创作会按主题与配乐选镜，用照片或视频选段的起始画面逐条生成竖屏镜头，再剪辑配乐。每个镜头可能需要数分钟，请保持应用开启。生成的片段会保存到素材目录。"
            : config.visionAgentId
              ? "制作时会将候选镜头缩略图和主题发给所选模型服务，分析主体位置和叙事顺序。失败时自动使用本地方案。"
              : "在本机分析已有画面和配乐，按音乐节奏剪辑。"}
            手动扫描或制作时刷新本地索引。扫描只更新索引，不下载云端文件，也不会删除原片或历史成片。
          </span>
        </label>
        <label className="flex items-start gap-3 rounded-lg border p-3"><FieldInput type="checkbox" className="mt-1 accent-primary" checked={config.autoSelectAssets} onChange={e => setConfig({ ...config, autoSelectAssets: e.target.checked })} /><span><span className="block text-xs font-medium">自动选择素材</span><span className="mt-1 block text-[11px] leading-5 text-muted-foreground">按主题和使用记录筛选画面。关闭后只从手动勾选的素材中选镜。</span></span></label>
        <label className="flex items-start gap-3 rounded-lg border p-3">
          <FieldInput type="checkbox" className="mt-1 accent-primary" checked={!!config.ownFootageOnly} onChange={e=>setConfig({...config,ownFootageOnly:e.target.checked})}/>
          <span><span className="block text-xs font-medium">剪辑仅用本人实拍 · 已确认 {visuals.filter(a=>a.modified && catalog[a.id]?.filmed===a.modified).length} 项</span>
          <span className="mt-1 block text-[11px] leading-5 text-muted-foreground">在素材库点「编辑」确认来源。开启后，手动、自动和定时剪辑均排除未确认画面。授权素材不等于本人实拍。</span></span>
        </label>
        <div className="grid gap-3 rounded-lg border p-3 lg:grid-cols-[1fr_180px]">
          <label className="flex items-start gap-3"><FieldInput type="checkbox" className="mt-1 accent-primary" checked={config.autoManageAssets} onChange={e => setConfig({ ...config, autoManageAssets: e.target.checked })} /><span><span className="block text-xs font-medium">自定义自动选片范围</span><span className="mt-1 block text-[11px] leading-5 text-muted-foreground">在优先级最高的画面中轮换抽取最多 36 份做分析。完整索引仍可搜索、手动选片和重新剪辑。</span></span></label>
          <label className="space-y-2 text-xs font-medium">候选范围（份）<Input type="number" min={50} max={500} step={50} disabled={!config.autoManageAssets} value={config.assetPoolTarget} onChange={e => setConfig({ ...config, assetPoolTarget: Number(e.target.value) || 50 })} /><span className="block text-[11px] leading-5 text-muted-foreground">50–500，默认 500</span></label>
        </div>
        <label className="flex items-start gap-3 rounded-lg border p-3"><FieldInput type="checkbox" className="mt-1 accent-primary" checked={config.autoDaily} onChange={e => setConfig({ ...config, autoDaily: e.target.checked })} /><span><span className="block text-xs font-medium">每天自动制作两条</span><span className="mt-1 block text-[11px] leading-5 text-muted-foreground">保存后生效；每个时段每天最多制作一次，完成后等待人工审核。</span></span></label>
        <label className="block space-y-2 text-xs font-medium">基础主题（建议只写一个场景和一个动作）<Input value={config.topic} maxLength={120} onChange={e => setConfig({ ...config, topic: e.target.value })} /></label>
        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-card py-3"><Button size="sm" disabled={!!action} onClick={() => void save()}>{action === "config" ? "保存中…" : "保存创作设置"}</Button><span className="text-[11px] text-muted-foreground">成片仅保存到本机，请自行审核上传。</span></div>
      </section>}
      {view==="assets" && <>
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="font-semibold">本地生成视频 · MiniMax H3</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} variant={fromAssets ? "outline" : "default"}
              onClick={() => setUseSelected(false)}>文字生成</Button>
            <Button size="sm" disabled={busy} variant={fromAssets ? "default" : "outline"}
              onClick={async () => {
                if (config.autoSelectAssets) await save({autoSelectAssets: false});
                setUseSelected(true);
                setScope("all");
                setKind("all");
                setAssetQuery("");
              }}>{config.autoSelectAssets ? "切换为手动选材" : "用勾选素材生成"}</Button>
          </div>
          {fromAssets && <p className="text-xs text-muted-foreground">
            在下方勾选照片或视频，按勾选顺序逐条生成。视频取第一帧，画面居中裁剪。提示词留空时使用自然运镜。
          </p>}
          <textarea aria-label="视频提示词" rows={3} maxLength={2000}
            className="w-full resize-y rounded-md border bg-background px-3 py-2 text-sm"
            placeholder="描述画面、运镜和声音。例如，晨雾中的帆船缓缓驶过湖面，镜头向前推进，伴随水声和鸟鸣。"
            disabled={action === "h3"} value={h3Prompt} onChange={event => setH3Prompt(event.target.value)} />
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select className="h-9 rounded-md border bg-background px-2" aria-label="画面方向" disabled={action === "h3"}
              value={portrait ? "portrait" : "landscape"} onChange={event => setPortrait(event.target.value === "portrait")}>
              <option value="portrait">竖屏</option>
              <option value="landscape">横屏</option>
            </select>
            <select className="h-9 rounded-md border bg-background px-2" aria-label="视频时长" disabled={action === "h3"}
              value={seconds} onChange={event => setSeconds(Number(event.target.value))}>
              <option value={2}>约 2 秒 · 预览</option>
              <option value={5}>约 5 秒 · 标准</option>
            </select>
            {!snapshot?.config.sourceDir ? (
              <Button size="sm" disabled={busy} onClick={() => void chooseSource()}>选择素材目录</Button>
            ) : !snapshot.ffmpegReady || config.sourceDir !== snapshot.config.sourceDir ? (
              <Button size="sm" variant="outline" onClick={() => navigate("settings")}>配置 FFmpeg 并保存素材目录</Button>
            ) : (
              <Button size="sm" disabled={busy || (fromAssets ? !selected.length : !h3Prompt.trim())} onClick={() => void generateH3()}>
                {action === "h3" ? h3Progress : fromAssets ? `生成 ${selected.length} 条视频` : "生成视频素材"}
              </Button>
            )}
            {action === "h3" && fromAssets && selected.length > 1 &&
              <Button size="sm" variant="outline" onClick={() => {
                stopBatch.current = true;
                setH3Progress("当前片段完成后停止");
              }}>完成当前片段后停止</Button>}
            <span role="status" className="text-muted-foreground">
              {action === "h3" ? "本机推理可能需要几分钟，请保持应用开启。" : "自动启动 ComfyUI，生成后保存到下方素材目录。"}
            </span>
          </div>
        </section>
        {snapshot?.config.quarkShare ? <QuarkSearch key={snapshot.config.quarkShare}/> : <Button variant="outline" onClick={()=>navigate("settings")}>设置夸克分享链接以搜索风景素材</Button>}
        <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="font-semibold">本地素材目录</h2><p className="mt-1 break-all text-xs text-muted-foreground">{config.sourceDir || "尚未选择目录"}</p></div>
            <Button size="sm" variant="outline" disabled={busy} onClick={()=>void save({autoSelectAssets:!config.autoSelectAssets})}>{config.autoSelectAssets?"切换为手动选材":"恢复自动选材"}</Button>
          </div>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[
              ["all","已索引",assets.length+" 项 · "+formatBytes(assets.reduce((n,a)=>n+a.size,0))],
              ["fresh","未用画面",fresh+" 份"],
              ["used","已用画面",visuals.filter(a=>usage.has(a.id)).length+" 份"],
              ["copies","重复副本",(visuals.length-uniqueVisuals.length)+" 份"]
            ].map(([key,label,num])=><PlainButton key={key} aria-pressed={scope===key} className={cn("min-w-0 rounded-lg border p-3 text-left",scope===key?"border-primary/40 bg-primary/5":"hover:bg-muted")} onClick={()=>{setScope(key);setGroup("");setKind("all");setAssetQuery("");}}>
              <span className="text-xs text-muted-foreground">{label}</span><span className="mt-1 block text-sm font-semibold tabular-nums">{num}</span>
            </PlainButton>)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input className="min-w-36 flex-1" placeholder="搜索文件名、文件夹或画面标记" aria-label="搜索本地素材" value={assetQuery} onChange={e=>setAssetQuery(e.target.value)}/>
            {[["all","全部"],["image","照片"],["video","视频"],["audio","音频"]].map(([id,name])=><Button key={id} size="sm" variant={id===kind?"secondary":"ghost"} aria-pressed={id===kind} onClick={()=>{setKind(id);if(id==="audio"){setScope("all");setGroup("");setAssetQuery("");}}}>{id==="audio"?"音频 · "+assets.filter(a=>a.kind==="audio").length:name}</Button>)}
            <FieldSelect className="h-9 max-w-44 rounded-md border bg-background px-2 text-xs" aria-label="素材分组" value={group} onChange={e=>{setGroup(e.target.value);setPage(0)}}><option value="">全部分组</option>{groups.map(g=><option key={g}>{g}</option>)}</FieldSelect>
            <FieldSelect className="h-9 rounded-md border bg-background px-2 text-xs" aria-label="素材状态" value={scope} onChange={e=>setScope(e.target.value)}>
              <option value="all">全部状态</option><option value="marked">有画面标记</option><option value="action">开场动作</option><option value="removed">已移出</option><option value="fresh">未用画面</option><option value="used">已用画面</option><option value="copies">重复副本</option><option value="hd">短边 ≥ 1080</option><option value="selected">已勾选</option>
            </FieldSelect>
            <FieldSelect className="h-9 rounded-md border bg-background px-2 text-xs" aria-label="排序" value={sort} onChange={e=>setSort(e.target.value)}>
              <option value="latest">最近修改</option><option value="usage">使用少优先</option><option value="duration">时长优先</option><option value="size">体积优先</option>
            </FieldSelect>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">{snapshot?.syncStatus} · 按保留的已完成作品统计，重复文件保留原件。先看主题、画质和镜头衔接，条件接近时优先用引用少的素材。</p>
          {!config.autoSelectAssets && <div className="flex flex-wrap items-center gap-2 text-xs">
            <strong>已选 {selected.length} / 36</strong>
            <Button size="sm" variant="outline" disabled={action === "h3"} onClick={()=>setSelected(ids=>Array.from(new Set([...ids,...visible.filter(a=>!catalog[a.id]?.removed && a.kind!=="audio" && !a.duplicateOf).map(a=>a.id)])).slice(0,36))}>选择本页非重复画面</Button>
            <Button size="sm" variant="ghost" disabled={action === "h3"} onClick={()=>setSelected([])}>清空勾选</Button>
          </div>}
          {!config.sourceDir && <Button variant="outline" onClick={()=>navigate("settings")}>配置素材目录</Button>}
          {config.sourceDir && !filtered.length && <p className="py-8 text-center text-sm text-muted-foreground">{assets.length?"没有符合条件的素材":"等待扫描，检查本地素材目录与 FFmpeg 设置"}</p>}
          {editing && <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs">
            <strong>编辑素材目录</strong><p className="break-all text-muted-foreground">{editing.asset.path}</p>
            <label className="block">显示名称<Input maxLength={150} placeholder={editing.asset.name} value={editing.entry.alias} onChange={e=>setEditing({...editing,entry:{...editing.entry,alias:e.target.value}})}/></label>
            <label className="block">分组<Input list="asset-groups" maxLength={60} placeholder="输入新组名或选择已有分组" value={editing.entry.group} onChange={e=>setEditing({...editing,entry:{...editing.entry,group:e.target.value}})}/></label>
            <CueEditor asset={editing.asset} entry={editing.entry} onChange={cue=>setEditing({...editing,entry:{...editing.entry,cue}})}/>
            <label className="flex items-center gap-2">
              <FieldInput type="checkbox" className="accent-primary" checked={!!editing.asset.modified && editing.entry.filmed===editing.asset.modified}
                onChange={e=>setEditing({...editing,entry:{...editing.entry,filmed:e.target.checked?editing.asset.modified:""}})}/>
              我确认这是本人拍摄的画面（文件更新后需重新确认）
            </label>
            <datalist id="asset-groups">{groups.map(g=><option key={g} value={g}/>)}</datalist>
            <div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy || (!!editing.entry.cue && !currentCue(editing.asset, editing.entry))} onClick={()=>void changeEntry(editing.asset,editing.entry)}>保存</Button>
            <Button size="sm" variant="outline" onClick={()=>setEditing(null)}>取消</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={()=>void changeEntry(editing.asset,{...editing.entry,removed:true})}>仅移出素材库</Button>
            <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={()=>void changeEntry(editing.asset,null)}>删除本地文件</Button></div></div>}
          <Modal opened={!!series} onClose={() => setSeries(null)} centered title="长视频拆成多条" closeButtonProps={{ "aria-label": "关闭" }}>
            {series && <form className="space-y-4 text-sm" onSubmit={e=>{
              e.preventDefault();
              setSeries(null);
              void generate(series);
            }}>
              <p className="break-all text-xs text-muted-foreground">{series.asset.name} · {Math.floor(series.asset.duration??0)} 秒</p>
              <label className="block space-y-1">成片数量
                <FieldSelect className="block w-full rounded border bg-background p-2" value={series.parts} onChange={e=>setSeries({...series,parts:Number(e.target.value)})}>
                  {Array.from({length:Math.min(12,Math.floor((series.asset.duration??0)/12))-1},(_,i)=>i+2).map(n=><option key={n} value={n}>{n} 条 · 每条约 {Math.floor(Math.min(config.durationSeconds,(series.asset.duration??0)/n))} 秒</option>)}
                </FieldSelect>
              </label>
              <label className="block space-y-1">共同拍摄地点（选填）
                <Input maxLength={40} value={series.place} placeholder="例如 杭州西湖，跨地点请留空" onChange={e=>setSeries({...series,place:e.target.value})}/>
              </label>
              <p className="text-xs leading-5 text-muted-foreground">只用这条原片，按时间等分后分段取景，不混入其他素材。{h3Enabled ? "长视频拆条直接剪辑原片，使用地点和选段说明。" : config.visionAgentId?"每条分别发送镜头缩略图和所填地点给已选模型撰写文案。":"未启用镜头分析，只生成地点和选段说明。可先到创作设置启用镜头分析。"}</p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={()=>setSeries(null)}>取消</Button>
                <Button type="submit" disabled={busy}>制作 {series.parts} 条</Button>
              </div>
            </form>}
          </Modal>
          <div className="studio-assets grid gap-2">
            {visible.map(asset => <div key={asset.id} title={asset.path} className={cn("flex min-w-0 items-center gap-3 rounded-lg border p-2 text-xs",!config.autoSelectAssets && asset.kind!=="audio" && "cursor-pointer hover:border-primary/40",selected.includes(asset.id) && !config.autoSelectAssets && "border-primary bg-primary/5")}>
              <label className="flex min-w-0 flex-1 items-center gap-3">
              {scope!=="removed" && !config.autoSelectAssets && asset.kind!=="audio" && <FieldInput type="checkbox" aria-label={asset.name} className="accent-primary" disabled={action === "h3" || (selected.length>=36 && !selected.includes(asset.id))} checked={selected.includes(asset.id)} onChange={e=>{const checked=e.target.checked;setSelected(ids=>checked?[...ids,asset.id]:ids.filter(id=>id!==asset.id));}}/>}
              <AssetCover key={asset.modified+asset.size+"/"+currentCue(asset,catalog[asset.id])?.at} asset={asset}
                at={currentCue(asset,catalog[asset.id])?.at} focusX={currentCue(asset,catalog[asset.id])?.focusX}/>
              <span className="min-w-0 flex-1 space-y-1">
                <span className="line-clamp-2 break-all font-medium">{asset.name}</span>
                <span className="block text-muted-foreground">{asset.width && asset.height ? asset.width+" × "+asset.height : "音频"} · {formatBytes(asset.size)}{asset.duration ? " · "+formatDuration(asset.duration):""}</span>
                <span className="block truncate text-muted-foreground">{asset.modified.slice(0,10)} · {asset.source}{asset.license && " / "+asset.license}</span>
                {asset.kind!=="audio" && <span className={cn("block truncate",asset.duplicateOf?"text-amber-600":usage.has(asset.id)?"text-muted-foreground":"text-emerald-600")}>{asset.duplicateOf?"重复于 "+names.get(asset.duplicateOf):usage.has(asset.id)?"已用于 "+usage.get(asset.id)+" 条作品":"尚未使用"}</span>}
                {catalog[asset.id]?.group && <span className="block truncate text-primary">{catalog[asset.id].group}</span>}
                {currentCue(asset,catalog[asset.id]) && <span className="block truncate text-primary">
                  {catalog[asset.id].cue?.action ? "开场动作" : "关键画面"} · {catalog[asset.id].cue?.at.toFixed(2)} 秒 {catalog[asset.id].cue?.label}
                </span>}
              </span>
              </label>
              {asset.kind==="video" && scope!=="removed" && (asset.duration??0)>=24 &&
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{
                  setSeries({asset,parts:(asset.duration??0)>=36?3:2,place:""});
                }}>拆成多条</Button>}
              {asset.kind!=="audio" && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={e=>{
                e.preventDefault();e.stopPropagation();
                const entry={...(catalog[asset.id]??{alias:"",group:"",removed:false}),cue:currentCue(asset,catalog[asset.id])};
                if(entry.removed)void changeEntry(asset,{...entry,removed:false});
                else {setEditing({asset,entry});requestAnimationFrame(()=>document.getElementById("asset-groups")?.parentElement?.scrollIntoView({block:"nearest"}))}
              }}>{scope==="removed"?"恢复":"编辑"}</Button>}
            </div>)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>共 {filtered.length} 项 · 第 {currentPage+1} / {pageCount} 页</span>
            <div className="flex gap-2"><Button size="sm" variant="outline" disabled={!currentPage} onClick={()=>movePage(currentPage-1)}>上一页</Button><Button size="sm" variant="outline" disabled={currentPage+1>=pageCount} onClick={()=>movePage(currentPage+1)}>下一页</Button></div>
          </div>
        </section>
      </>}
      {view==="works" && <>
        <DouyinReview busy={busy || !snapshot} jobs={jobs} onTrial={style=>void generate(null,style)}
          onOpen={id=>{setActiveId(id);requestAnimationFrame(()=>document.getElementById("studio-selected-job")?.scrollIntoView({block:"start"}));}}/>
        <PlainButton className="flex w-full flex-wrap items-center gap-2 rounded-lg border bg-card px-4 py-3 text-left text-xs" onClick={()=>navigate("settings")}>
          <Mail className="h-4 w-4 text-primary"/>
          {config.mailEnabled ? (verified ? "完成即发至 "+config.mailAddress : "邮箱待授权 · 点击设置") : "邮件投递未启用"}
          <span className="ml-auto text-muted-foreground">{snapshot?.syncStatus}</span>
        </PlainButton>
        <PlainButton className="studio-summary w-full rounded-xl border bg-card text-left hover:border-primary/50" onClick={()=>navigate("settings")}>
          {[
            ["今日灵感参考",idea?.[0] ?? "正在获取天气和星座运势…"],["目标时长",config.durationSeconds+" 秒"],
            ["镜头分析",engineLabel],["背景音乐","本地离线配乐"]
          ].map(([label,value])=><span key={label} className="min-w-0"><span className="text-xs text-muted-foreground">{label}</span><span className="mt-1 block break-words text-sm font-medium" title={value}>{value}</span>{label==="今日灵感参考" && idea && <span className="mt-1 block text-xs leading-5 text-muted-foreground">{idea[1]}</span>}</span>)}
        </PlainButton>
        {!job && action!=="load" && <section className="rounded-xl border border-dashed bg-card px-4 py-16 text-center">
          <Clapperboard className="mx-auto mb-4 h-9 w-9 text-primary"/>
          <h2 className="font-medium">{visuals.length?"准备好制作第一条视频了":"先添加本地素材"}</h2>
          <p className="my-3 text-sm text-muted-foreground">{visuals.length?"已找到 "+visuals.length+" 份画面素材，点击右上角「立即制作一条」。":"选择夸克同步或下载到本机的文件夹。"}</p>
          <Button variant="outline" onClick={()=>navigate(visuals.length?"assets":"settings")}>{visuals.length?"查看素材":"配置素材目录"}</Button>
        </section>}
        {job && <div id="studio-selected-job" className="studio-layout">
          <JobCard onRetry={()=>void retryMail(job)} onSendMail={item => void sendMail(item)} key={job.id} drafts={drafts.current} job={job} names={names} busy={busy} canMail={verified && !!config.mailEnabled && !!job.outputPath}
            canKeepMix={!!uploadChoice?.supported && !uploadChoice.keep} douyinUploading={action === `douyin:${job.id}`}
            canCheckMusic={!!uploadChoice?.bundled && uploadChoice.supported && !uploadChoice.keyword}
            onUpload={path => void openUpload(path)} onUploadDouyin={uploadDouyin}
            onDelete={() => void deleteRecords(job.id)} onOpen={path => void openOutput(path)} onCopy={item => void publish(item)} onRegenerateCopy={item => void regenerateCopy(item)} onPublished={item => void markPublished(item)} onRevise={(item, plan) => revise(item, plan)} />
          <aside className="min-w-0 rounded-xl border bg-card p-3">
            <div className="mb-2 flex items-center justify-between pl-1"><h2 className="text-sm font-semibold">作品记录</h2><Button size="sm" variant="ghost" className="text-xs text-muted-foreground hover:text-destructive" disabled={busy} onClick={()=>void deleteRecords(null)}>清空记录</Button></div>
            <div className="studio-history space-y-2">
              {jobs.map(item=><PlainButton key={item.id} aria-pressed={item.id===job.id} onClick={()=>{setActiveId(item.id);scrollArea.current?.scrollTo(0,0)}} className={cn("flex w-full items-center gap-3 rounded-lg border p-2 text-left",item.id===job.id?"border-primary/50 bg-primary/10":"border-transparent hover:bg-muted")}>
                {item.coverPath ? <img className="h-16 w-12 shrink-0 rounded-md object-cover" loading="lazy" alt="" src={videoMediaUrl(item,"cover.jpg")}/> : <span className="grid h-16 w-12 shrink-0 place-items-center rounded-md bg-muted"><Film className="h-4 w-4"/></span>}
                <span className="min-w-0"><span className="line-clamp-2 break-words text-sm font-medium">{item.title}</span><span className="mt-1 block text-[11px] text-muted-foreground">{new Date(item.createdAt).toLocaleDateString("zh-CN")} · {jobStatusLabel(item)}</span></span>
              </PlainButton>)}
            </div>
          </aside>
        </div>}
      </>}
      {view==="online" && <section className="rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-end gap-3"><div className="min-w-56 flex-1"><h2 className="text-sm font-semibold">搜索公开授权补充素材</h2><p className="mt-1 text-[11px] leading-5 text-muted-foreground">来源为 Wikimedia Commons，仅列出能核验开放授权且格式可供 本地引擎 使用的图片 / MP4；下载后保留作者、授权和来源页。</p><div className="relative mt-3"><Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" /><Input aria-label="搜索公开视频和图片" className="pl-9" value={query} maxLength={120} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && query.trim()) void searchStock(); }} placeholder="英文结果通常更多，例如 iceland sky" /></div></div><Button disabled={!!action || !query.trim()} onClick={() => void searchStock()}>{action === "stock" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}搜索素材</Button></div>
        {!!stock.length && <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{stock.map(item => <article key={item.pageId} className="overflow-hidden rounded-lg border"><div className="aspect-video bg-muted">{item.kind === "image" ? <img src={item.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center"><Play className="h-7 w-7 text-muted-foreground/50" /></div>}</div><div className="p-3"><h3 className="line-clamp-2 min-h-8 text-xs font-medium leading-4">{item.title}</h3><p className="mt-2 text-[11px] text-muted-foreground">{item.license} · {formatBytes(item.size)}</p><p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{item.attribution || "作者见来源页"}</p><div className="mt-3 flex gap-2"><Button size="sm" className="flex-1" disabled={!!action || !config.sourceDir} onClick={() => void download(item.pageId)}>{action === `download:${item.pageId}` ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}下载</Button><Button size="sm" variant="outline" onClick={() => void tauri.openReader(item.pageUrl, item.title)}><ExternalLink className="h-3.5 w-3.5" /></Button></div></div></article>)}</div>}
        {stockSearched && !stock.length && action !== "stock" && !error && <p className="mt-4 rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">没有符合开放授权、格式和大小要求的结果，可换用更具体的英文关键词。</p>}
      </section>}
      <p className="pb-2 text-center text-[11px] leading-6 text-muted-foreground">请仅发布自己有权使用的素材与音乐。发布前请核对主题文案与实际画面；公开素材仍须遵守署名与授权条件，发布结果以平台作品管理为准。</p>
      </div>
    </div>
  </div>;
}
