import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldSelect } from "@/components/ui/select";
import {
  comparableWork, compareReadings, DouyinReading, douyinReadings, douyinReport, DouyinReport, DouyinSummary, DouyinWork, editStyles,
  localWork, recentMusic, reviewAdvice, TrialStyle, VideoJob,
} from "@/lib/videoStudio";
import { errText } from "@/lib/errors";

function rate(value: number | null) {
  return value == null ? "—" : (value * 100).toFixed(2) + "%";
}

const baselineKey = "goldEarth.douyin.reading.v1";
const readingLimit = 12;
function savedReadings(): DouyinReading[] {
  try {
    return douyinReadings(JSON.parse(localStorage.getItem(baselineKey) ?? "null"));
  } catch { return []; }
}
function change(value: number | null, unit: "points" | "seconds" | "count" = "count") {
  if (value == null) return "—";
  const n = unit === "points" ? 100 * value : value;
  if (Math.abs(n) < 0.005) return "0";
  return (n > 0 ? "+" : "") + (unit === "count" ? String(n) : n.toFixed(2));
}
function Compare({ report, disabled }: { report: DouyinReport; disabled: boolean }) {
  const [saved, setSaved] = useState(savedReadings);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [error, setError] = useState("");
  const current = report.collectedAt;
  if (!current) return null;
  const previous = saved.find(r => r.collectedAt === from) ?? saved.find(r => r.collectedAt < current) ?? saved[0];
  const later = previous ? saved.filter(r => r.collectedAt > previous.collectedAt && r.collectedAt < current) : [];
  const end = later.find(r => r.collectedAt === until);
  const changes = previous ? compareReadings(end ?? report, previous) : [];
  const recorded = saved.some(r => r.collectedAt === current);
  const full = saved.length >= readingLimit;
  function store(readings: DouyinReading[]) {
    try {
      if (readings.length) localStorage.setItem(baselineKey, JSON.stringify(readings));
      else localStorage.removeItem(baselineKey);
      setSaved(readings);
      setUntil("");
      setError("");
    } catch { setError("无法修改本机对照记录，请检查存储空间。"); }
  }
  const works = report.works.filter(w => comparableWork(w));
  return <details>
    <summary className="cursor-pointer font-medium">同一作品前后对比 · {saved.length ? "本机已记 " + saved.length + " 次" : "可手动记录"}</summary>
    <div className="mt-2 space-y-2">
      <p className="text-muted-foreground">在各条作品发布约 24 和 72 小时时分别记录，再选择两个时间比较。仅在本机保存公开且有播放的作品标题、时间和指标，最多 {readingLimit} 次。</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={disabled || !works.length || recorded || full}
          onClick={() => store(douyinReadings([...saved, { collectedAt: current, works }]))}>{recorded ? "本次读数已保存" : "记下本次读数"}</Button>
        {full && !recorded && <span>本机记录已满，请先移除不需要的读数。</span>}
        {error && <span role="alert" className="text-destructive">{error}</span>}
      </div>
      {previous && <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">从
          <FieldSelect aria-label="起始读数" className="w-auto text-xs" value={previous.collectedAt}
            onValueChange={value => {setFrom(value); setUntil("");}}>
            {saved.map(r => <option key={r.collectedAt}>{r.collectedAt}</option>)}
          </FieldSelect>
        </label>
        <label className="flex items-center gap-2">至
          <FieldSelect aria-label="结束读数" className="w-auto text-xs" value={end?.collectedAt ?? ""} onValueChange={setUntil}>
            <option value="">本次 · {current}</option>
            {later.map(r => <option key={r.collectedAt}>{r.collectedAt}</option>)}
          </FieldSelect>
        </label>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => {
          if (window.confirm("从本机移除 " + previous.collectedAt + " 的读数？")) {
            store(saved.filter(r => r !== previous));
          }
        }}>移除起始读数</Button>
      </div>}
      {previous && !changes.length && <p role="status">{previous.collectedAt >= current ? "请选择更早的起始读数，或稍后更新数据再比较。" : "没有可唯一匹配的同名、同发布时间的公开作品。"}</p>}
      {!!changes.length && <>
        <p>显示两次累计读数的差值。跳出、完播和封面点击的单位是百分点。封面曝光、播放与留存的统计口径可能不同，请分开看。</p>
        <div className="max-h-60 overflow-auto">
          <table className="w-full whitespace-nowrap text-left tabular-nums">
            <thead className="sticky top-0 bg-card"><tr>{["作品", "发布后时数", "播放", "2 秒跳出", "5 秒完播", "完播", "均看秒数", "分享", "收藏", "封面点击", "评论", "主页访问", "粉丝增量"].map(h => <th key={h} className="pr-3">{h}</th>)}</tr></thead>
            <tbody>{changes.map(c => <tr key={c.time + c.title} className="border-t">
              <td title={c.title} className="max-w-48 truncate py-1.5 pr-3">{c.title}</td>
              <td className="pr-3">{c.from ?? "—"} → {c.to ?? "—"}</td>
              <td className="pr-3">{change(c.views)}</td>
              {[c.jump,c.five,c.finish].map((v,i) => <td key={i} className="pr-3">{change(v,"points")}</td>)}
              <td className="pr-3">{change(c.seconds,"seconds")}</td>
              <td className="pr-3">{change(c.shares)}</td><td>{change(c.saves)}</td>
              <td className="px-3">{change(c.cover, "points")}</td>
              {[c.comments,c.profile,c.followers].map((v,i) => <td key={i} className="pr-3">{change(v)}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </div>
  </details>;
}

function Summary({ data }: { data: DouyinSummary }) {
  const m = data.metrics;
  const cards = [
    ["views", "播放量", m.views ?? "—"], ["jump", "2 秒跳出", rate(m.jump)],
    ["five", "5 秒完播", rate(m.five)], ["finish", "完播率", rate(m.finish)],
    ["seconds", "平均观看", m.seconds == null ? "—" : m.seconds.toFixed(2) + " 秒"],
    ["cover", "封面点击率", rate(m.cover ?? null)],
    ["shares", "分享合计", data.totals?.shares ?? "—"], ["saves", "收藏合计", data.totals?.saves ?? "—"],
    ["comments", "评论合计", data.totals?.comments ?? "—"],
    ["profile", "主页访问合计", data.totals?.profile ?? "—"],
    ["followers", "粉丝增量合计", data.totals?.followers ?? "—"],
  ] as const;
  if (!data.count) return <p>当前没有符合条件的视频。可查看逐条数据，先核对发布时间、审核和可见性。</p>;
  return <>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-6">
      {cards.map(([key, label, value]) => <div key={key} className="rounded-lg bg-muted/50 p-2">
        <span className="text-muted-foreground">{label}</span>
        <strong className="block text-base tabular-nums">{value}</strong>
        {data.samples?.[key] != null && data.samples[key] < data.count &&
          <span className="text-muted-foreground">{data.samples[key]} 条有数据</span>}
      </div>)}
    </div>
    <p className="text-muted-foreground">共 {data.count} 条公开且有播放的视频。标注合计的指标按作品加总，其余取中位数。缺失值显示为 — 并跳过统计。数据为导出时累计值，主页访问次数可能包含同一人。</p>
  </>;
}

function WorkRow({ work, base, mature, job, onOpen }: {
  work: DouyinWork; base: DouyinSummary; mature: boolean; job?: VideoJob; onOpen: (id: string) => void;
}) {
  const valid = comparableWork(work);
  const style = job?.plan?.editStyle;
  return <tr className="border-t">
    <td className="max-w-48 truncate py-2 pr-3" title={work.title}>{work.title}</td>
    <td className="pr-3">{work.time || "—"}</td>
    <td className="pr-3">{work.status || "未知"}</td>
    <td className="pr-3">{work.views ?? "—"}</td>
    {[work.jump, work.five, work.finish].map((value, i) =>
      <td key={i} className="pr-3">{valid ? rate(value) : "—"}</td>)}
    <td className="pr-3">{work.seconds == null ? "—" : work.seconds.toFixed(2)}</td>
    <td className="pr-3">{work.shares ?? "—"} / {work.saves ?? "—"}</td>
    <td className="pr-3">{valid ? rate(work.cover ?? null) : "—"}</td>
    <td className="pr-3">{work.comments ?? "—"}</td>
    <td className="pr-3">{work.profile ?? "—"}</td>
    <td className="pr-3">{work.followers ?? "—"}</td>
    <td className="pr-3">{reviewAdvice(work, base, mature)}</td>
    <td>{job ? <Button variant="outline" size="sm" onClick={() => onOpen(job.id)}>
      查看{style && editStyles[style] ? editStyles[style][0].split(" · ")[0] : "成片"}
    </Button> : "—"}</td>
  </tr>;
}

export function DouyinReview({ busy, jobs, onTrial, onOpen }: {
  busy: boolean; jobs: VideoJob[]; onTrial: (style: TrialStyle) => void; onOpen: (id: string) => void;
}) {
  const [report, setReport] = useState<DouyinReport | null>(null);
  const [matureOnly, setMatureOnly] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setLoading(true);
    setError("");
    try { setReport(await douyinReport()); }
    catch (e) { setError(errText(e)); }
    finally { setLoading(false); }
  }
  const mature = matureOnly && !!report?.mature;
  const data = mature ? report?.mature : report;
  const ranked = report?.works.filter(w => comparableWork(w, mature) && w.five != null)
    .sort((a, b) => b.five! - a.five! || (b.views ?? 0) - (a.views ?? 0)) ?? [];
  const best = ranked[0];
  const history = recentMusic(jobs);
  const repeated = history.filter(entry => entry.repeated);
  return <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-xs leading-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="text-sm font-medium">抖音作品复盘</h3>
        <p className="text-muted-foreground">从已登录账号导出作品数据，仅在本机分析。图文不参与计算。</p></div>
      <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => void refresh()}>
        {loading ? "正在读取作品数据…" : report ? "更新数据" : "读取抖音数据"}
      </Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}{report && " · 下方保留上次成功读取的数据"}</p>}
    {!!history.length && <details className="rounded-lg bg-muted/40 px-3 py-2">
      <summary className="cursor-pointer font-medium">近期上传配乐 · {history.length} 条有曲名的回执
        {repeated.length > 0 && <span className="ml-2 text-amber-700 dark:text-amber-400">有重复 · 《{repeated[0].name}》</span>}
      </summary>
      <p className="mt-1 text-muted-foreground">按本机确认发布的时间倒序排列。曲名来自上传回执，平台是否显示音乐标签需查看作品。相同曲名无法单独解释流量变化。</p>
      {history.map(item => <div key={item.job.id} className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2">
        <div className="min-w-0 flex-1 basis-56">
          <strong className="break-words font-medium">《{item.name}》{item.author}</strong>
          <p className="text-muted-foreground">{item.time.slice(0,16).replace("T"," ")} · {item.job.title} · {item.tag}</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => onOpen(item.job.id)}>查看作品</Button>
      </div>)}
    </details>}
    {report && data && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>{report.collectedAt && report.collectedAt + " 北京时间 · "}共 {report.total} 条视频 · 公开零播放 {report.zeros} 条 · 需核对状态 {report.flagged} 条</p>
        {report.mature && <div role="group" aria-label="统计范围" className="flex gap-1">
          <Button size="sm" variant={mature ? "secondary" : "ghost"} aria-pressed={mature} onClick={() => setMatureOnly(true)}>已满 24 小时</Button>
          <Button size="sm" variant={mature ? "ghost" : "secondary"} aria-pressed={!mature} onClick={() => setMatureOnly(false)}>全部时长</Button>
        </div>}
      </div>
      <Summary data={data} />
      {ranked.length >= 3 && best && data.metrics.five != null && best.five! > data.metrics.five &&
        <p>最近 {ranked.length} 条可比较的作品中，《{best.title.split(" ")[0]}》的 5 秒完播率最高，达到 {rate(best.five)}（{best.views} 次播放）。可回看前两镜如何衔接，再用同题材新素材验证。小样本只看趋势。</p>}
      {report.flagged > 0 && <p>请在作品管理里查看非公开或需优化作品的具体通知。</p>}
      {report.zeros > 0 && <p>零播放请核对权限和审核。若已有互动或观看时长，稍后再查统计，避免重复上传。</p>}
      <Compare report={report} disabled={loading || !!error} />
      <details><summary className="cursor-pointer font-medium">逐条复查 · 最近 {report.works.length} 条（含未计入统计的作品）</summary>
        <p className="my-1 text-muted-foreground">本地预览仅关联标题相符、确认发布时间相差 1 小时以内且唯一匹配的作品。</p>
        <div className="max-h-80 overflow-auto">
          <table className="w-full whitespace-nowrap text-left tabular-nums">
            <thead className="sticky top-0 bg-card"><tr>{["作品", "发布时间", "状态", "播放", "2 秒跳出", "5 秒完播", "完播", "均看秒数", "分享 / 收藏", "封面点击", "评论", "主页访问", "粉丝增量", "优先复查", "本地预览"].map(h=><th key={h} className="pr-3">{h}</th>)}</tr></thead>
            <tbody>{report.works.map((w,i) =>
              <WorkRow key={i} work={w} base={data} mature={mature} job={localWork(w, jobs)} onOpen={onOpen} />)}</tbody>
          </table>
        </div>
      </details>
    </>}
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
      <div><h4 className="font-medium">本地试剪一条</h4>
        <p className="text-muted-foreground">沿用已保存的选材和配乐设置。仅本次使用本地精剪，不改排程，不发邮件，不上传。</p></div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => onTrial("moments")}>13 秒 · 动作快切</Button>
        <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => onTrial("vista")}>17 秒 · 风景衔接</Button>
      </div>
    </div>
  </section>;
}
