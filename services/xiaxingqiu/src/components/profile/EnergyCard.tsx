import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useEnergyKline, ENERGY_RANGES, type EnergyRange } from '../../api/queries/energy';
import { fmtNum } from '../../api/normalize';
import { Empty, ErrorBox, Spinner } from '../ui/Feedback';

const VIEW_W = 320;
const VIEW_H = 96;
const PAD_Y = 10;

/**
 * 平滑曲线路径（App 的 buildSmoothPath）：相邻点取中点 x 做水平控制点的三次贝塞尔，
 * 数据点处一阶连续，观感是柔和 S 形过渡而非折线硬拐。
 */
function buildSmoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const midX = (p0.x + p1.x) / 2;
    d += ` C ${midX.toFixed(1)} ${p0.y.toFixed(1)}, ${midX.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

/**
 * 能量曲线。对照 App 的 EnergyPerformanceChart：
 * 点阵背景 + 面积渐变（energy_area_）+ 平滑曲线 + 三层低透明度发光描边
 * （strokeWidth 20/12/6 × opacity .07/.12/.18）+ 2.5 主线；无坐标轴。
 * 用 viewBox + preserveAspectRatio="none" 铺满宽度，non-scaling-stroke 保证描边不被拉伸。
 */
function Chart({ values }: { values: number[] }) {
  const ids = useRef({
    grad: `energyArea${Math.random().toString(36).slice(2, 8)}`,
    grid: `energyGrid${Math.random().toString(36).slice(2, 8)}`,
  }).current;
  const { linePath, areaPath, dots } = useMemo(() => {
    if (values.length < 2) return { linePath: '', areaPath: '', dots: [] as { x: number; y: number }[] };
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const innerH = VIEW_H - PAD_Y * 2;
    const step = VIEW_W / (values.length - 1);
    const pts = values.map((v, i) => ({
      x: i * step,
      y: PAD_Y + innerH - ((v - min) / span) * innerH,
    }));
    const linePath = buildSmoothPath(pts);
    const areaPath = `${linePath} L ${VIEW_W} ${VIEW_H} L0 ${VIEW_H} Z`;
    return { linePath, areaPath, dots: pts };
  }, [values]);

  if (!linePath) return null;

  return (
    <svg className="energy-chart" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" role="img" aria-label="能量走势">
      <defs>
        <linearGradient id={ids.grad} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
        {/* 点阵背景（App buildDotGrid：细密圆点网格） */}
        <pattern id={ids.grid} width="10" height="10" patternUnits="userSpaceOnUse">
          <circle cx="1.2" cy="1.2" r="0.9" fill="currentColor" opacity="0.16" />
        </pattern>
      </defs>
      <rect width={VIEW_W} height={VIEW_H} fill={`url(#${ids.grid})`} className="energy-chart-grid" />
      <path d={areaPath} fill={`url(#${ids.grad})`} stroke="none" />
      {/* 发光描边三层 + 主线（App 同参数） */}
      <path d={linePath} fill="none" stroke="var(--accent)" strokeWidth={20} opacity={0.07} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d={linePath} fill="none" stroke="var(--accent)" strokeWidth={12} opacity={0.12} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d={linePath} fill="none" stroke="var(--accent)" strokeWidth={6} opacity={0.18} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path
        d={linePath}
        fill="none"
        stroke="var(--accent)"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      {/* 只在首尾打点，避免区间大时糊成一片 */}
      {[dots[0], dots[dots.length - 1]].map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={2.6} fill="var(--accent)" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

function Delta({ deltaE, deltaPct }: { deltaE: number | null; deltaPct: number | null }) {
  if (deltaE === null && deltaPct === null) return null;
  const v = deltaE ?? 0;
  const up = v >= 0;
  const pct = deltaPct === null ? null : Math.abs(deltaPct) <= 1 ? deltaPct * 100 : deltaPct;
  return (
    <span className={`energy-delta${up ? ' up' : ''}`}>
      {up ? '+' : ''}
      {fmtNum(v)}
      {pct === null ? '' : ` (${up ? '+' : '-'}${Math.abs(Number(pct)).toFixed(1)}%)`}
    </span>
  );
}

export interface EnergyCardProps {
  userId?: string;
  /** 默认区间：迷你卡片用 7d，完整页用 30d */
  defaultRange?: EnergyRange;
  headerRight?: ReactNode;
}

/** 能量走势卡片：标题行（标题 + 当前能量/区间变化）+ 曲线 + 区间切换。 */
export function EnergyCard({ userId, defaultRange = '30d', headerRight }: EnergyCardProps) {
  const [range, setRange] = useState<EnergyRange>(defaultRange);
  const q = useEnergyKline(userId, range);

  const points = q.data?.points ?? [];
  const current = q.data?.currentE ?? null;

  return (
    <div className="energy-card">
      <div className="energy-card-head">
        <div className="energy-card-title">
          <span>能量走势</span>
          <span className="energy-range-label">{ENERGY_RANGES.find((r) => r.key === range)?.label}</span>
        </div>
        {/* 当前能量 + 区间变化放右上角与标题同行（App headerRow 的 deltaRow + 数值同排，压缩卡片高度） */}
        <div className="energy-card-value">
          {/* 只显示数字：上游字段名里的 _e / currentE 只是「能量」的记法，不该出现在界面上 */}
          <span className="energy-num">{current === null ? '—' : fmtNum(current)}</span>
          {q.data ? <Delta deltaE={q.data.deltaE} deltaPct={q.data.deltaPct} /> : null}
        </div>
        {headerRight}
      </div>

      <div className="energy-chart-wrap">
        {q.isLoading ? <Spinner /> : null}
        {q.isError ? <ErrorBox message="能量走势加载失败" error={q.error} onRetry={() => void q.refetch()} /> : null}
        {!q.isLoading && !q.isError && points.length < 2 ? <Empty text="暂无能量走势数据" /> : null}
        {points.length >= 2 ? <Chart values={points.map((p) => p.value)} /> : null}
      </div>

      {points.length >= 2 ? (
        <div className="energy-axis">
          <span>{points[0].label}</span>
          <span>{points[points.length - 1].label}</span>
        </div>
      ) : null}

      <div className="seg energy-seg">
        {ENERGY_RANGES.map((r) => (
          <button key={r.key} className={`seg-item${r.key === range ? ' active' : ''}`} onClick={() => setRange(r.key)}>
            {r.label}
          </button>
        ))}
      </div>
    </div>
  );
}
