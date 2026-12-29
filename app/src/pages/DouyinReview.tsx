import { useState } from "react";
import { Button } from "@/components/ui/button";
import { douyinReport, DouyinReport } from "@/lib/videoStudio";
import { errText } from "@/lib/errors";

function rate(value: number | null) {
  return value == null ? "—" : (value * 100).toFixed(2) + "%";
}

export function DouyinReview({ busy }: { busy: boolean }) {
  const [report, setReport] = useState<DouyinReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setLoading(true);
    setError("");
    setReport(null);
    try { setReport(await douyinReport()); }
    catch (e) { setError(errText(e)); }
    finally { setLoading(false); }
  }
  const m = report?.metrics;
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-xs leading-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="text-sm font-medium">抖音作品复盘</h3>
        <p className="text-muted-foreground">通过已登录账号导出作品数据，仅在本机分析。图文不参与计算。</p></div>
      <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => void refresh()}>
        {loading ? "正在读取作品数据…" : report ? "更新数据" : "读取抖音数据"}
      </Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {report && m && <>
      <p>共 {report.total} 条视频 · 公开零播放 {report.zeros} 条 · 需核对状态 {report.flagged} 条</p>
      {report.count > 0 && <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {[["播放量", m.views], ["2 秒跳出", rate(m.jump)], ["5 秒完播", rate(m.five)],
            ["完整播放", rate(m.finish)], ["平均观看", m.seconds == null ? "—" : m.seconds.toFixed(2) + " 秒"]]
            .map(([label, value]) => <div key={label} className="rounded-lg bg-muted/50 p-2">
              <span className="text-muted-foreground">{label}</span><strong className="block text-base tabular-nums">{value}</strong>
            </div>)}
        </div>
        <p className="text-muted-foreground">以上为 {report.count} 条公开且有播放视频的中位数，忽略缺失值。按相同发布时长复查，小样本只看趋势。</p>
      </>}
      {report.flagged > 0 && <p>先到作品管理核对非公开或需优化的作品，查看具体通知。</p>}
      {report.zeros > 0 && <p>零播放请核对权限和审核。若已有点赞或观看时长，稍后再查数据，避免重复上传。</p>}
      <details><summary className="cursor-pointer font-medium">逐条查看与改进建议 · 最近 {report.works.length} 条</summary>
        <div className="mt-2 max-h-80 overflow-auto">
          <table className="w-full whitespace-nowrap text-left tabular-nums">
            <thead className="sticky top-0 bg-card"><tr>{["作品", "发布时间", "状态", "播放", "2 秒跳出", "5 秒完播", "完播", "优先复查"].map(h=><th key={h} className="pr-3">{h}</th>)}</tr></thead>
            <tbody>{report.works.map((w,i) => {
              const valid = w.status === "公开" && !!w.views;
              const advice = w.status !== "公开" ? "平台通知与权限" : w.views === null ? "数据缺失"
                : !w.views ? (w.likes || w.seconds ? "有互动或时长，复查统计" : "可见性与审核")
                : w.jump != null && m.jump != null && w.jump > m.jump ? "首镜提前呈现动作"
                : w.five != null && m.five != null && w.five < m.five ? "第 2 至 5 秒是否跑题"
                : w.finish != null && m.finish != null && w.finish < m.finish ? "压缩重复镜头"
                : "保留结构，换新素材验证";
              return <tr key={i} className="border-t">
                <td className="max-w-44 truncate py-2 pr-3" title={w.title}>{w.title}</td>
                <td className="pr-3">{w.time}</td><td className="pr-3">{w.status}</td><td>{w.views ?? "—"}</td>
                {[w.jump, w.five, w.finish].map((v,k)=><td key={k} className="pr-3">{valid ? rate(v) : "—"}</td>)}
                <td>{advice}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </details>
    </>}
  </section>;
}
