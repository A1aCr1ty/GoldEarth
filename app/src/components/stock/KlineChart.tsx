/**
 * K 线图：主图（蜡烛 + 均线 + BBI + BOLL）+ 成交量 + 技术指标副图。
 *
 * 用 `echarts/core` 按需引入，避免把整个 ECharts 打进包里。
 * 指标序列由 `lib/indicators` 计算后喂进来——不交给 ECharts 自己算，
 * 是为了让图上的线和右侧「指标读数」面板永远是同一组数字。
 */

import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { CandlestickChart, BarChart, LineChart } from "echarts/charts";
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import { computeAll, toPairs } from "@/lib/indicators";
import { scalePx, useUiScaleValue } from "@/lib/uiScale";
import { useIsDark } from "@/lib/useIsDark";
import { DOWN, UP, fixed, volumeText } from "@/lib/format";
import type { Candle } from "@/types";

echarts.use([
  CandlestickChart,
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  DataZoomComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  CanvasRenderer,
]);

/** 副图指标 */
export type SubIndicator = "macd" | "kdj" | "rsi";

const SUB_TITLE: Record<SubIndicator, string> = { macd: "MACD(12,26,9)", kdj: "KDJ(9,3,3)", rsi: "RSI(6,12,24)" };

export const MA_COLORS = ["#e8b339", "#4a9eff", "#c05be0", "#37c2d0"];

export interface TradeMarker {
  date: string;
  side: "buy" | "sell";
  price: number;
  shares?: number;
  fee?: number;
  profit?: number | null;
}

interface Props {
  candles: Candle[];
  sub: SubIndicator;
  showBoll: boolean;
  showBbi?: boolean;
  showMa?: boolean;
  tradeMarkers?: TradeMarker[];
  costPrice?: number;
}

export function KlineChart({ candles, sub, showBoll, showBbi = false, showMa = true, tradeMarkers = [], costPrice }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  // 图表里的字号和边距是 px，得跟着全局缩放自己换算
  const scale = useUiScaleValue();
  const dark = useIsDark();

  useEffect(() => {
    if (!ref.current) return;
    chart.current = echarts.init(ref.current, undefined, { renderer: "canvas" });
    const ro = new ResizeObserver(() => chart.current?.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    if (!chart.current || candles.length === 0) {
      chart.current?.clear();
      return;
    }
    chart.current.setOption(buildOption(candles, sub, showBoll, showBbi, showMa, tradeMarkers, costPrice, scale, dark), true);
  }, [candles, sub, showBoll, showBbi, showMa, tradeMarkers, costPrice, scale, dark]);

  return <div ref={ref} className="h-full w-full" />;
}

function buildOption(
  candles: Candle[],
  sub: SubIndicator,
  showBoll: boolean,
  showBbi: boolean,
  showMa: boolean,
  tradeMarkers: TradeMarker[],
  costPrice: number | undefined,
  scale: number,
  dark: boolean
): EChartsOption {
  const s = (px: number) => scalePx(px, scale);
  const axisColor = dark ? "#8b93a7" : "#6b7280";
  const lineColor = dark ? "#3b4152" : "#d1d5db";
  const splitColor = dark ? "#262b38" : "#eceef2";
  const dates = candles.map((c) => c.date);
  // ECharts 蜡烛图的数据顺序是 [开, 收, 低, 高]
  const ohlc = candles.map((c) => [c.open, c.close, c.low, c.high]);
  const tech = computeAll(candles);
  const volumes = candles.map((c, i) => ({
    value: c.volume,
    itemStyle: { color: c.close >= c.open ? UP : DOWN },
  }));

  const candleByDate = new Map(candles.map((candle) => [candle.date, candle]));
  const series: Record<string, unknown>[] = [];
  // 主图
  series.push({
    name: "K线",
    type: "candlestick",
    data: ohlc,
    itemStyle: {
      // 红涨绿跌
      color: UP,
      color0: DOWN,
      borderColor: UP,
      borderColor0: DOWN,
    },
    markPoint: tradeMarkers.length ? {
      animation: false,
      tooltip: { show: true },
      data: tradeMarkers.map((trade, index) => {
        const candle = candleByDate.get(trade.date);
        const gap = candle ? Math.max(candle.high - candle.low, candle.close * 0.01) * 0.55 : 0;
        const latest = index === tradeMarkers.length - 1;
        const label = trade.side === "buy" ? "B" : "S";
        const color = trade.side === "buy" ? UP : DOWN;
        return {
          name: trade.side === "buy" ? "买入成交" : "卖出成交",
          coord: [trade.date, trade.side === "buy" ? (candle?.low ?? trade.price) - gap : (candle?.high ?? trade.price) + gap],
          symbol: latest ? "roundRect" : "triangle",
          symbolRotate: latest ? 0 : trade.side === "sell" ? 180 : 0,
          symbolSize: latest && trade.shares ? [s(54), s(22)] : s(22),
          itemStyle: { color, borderColor: "rgba(255,255,255,0.75)", borderWidth: 1, shadowBlur: s(6), shadowColor: `${color}66` },
          label: {
            show: true,
            formatter: latest && trade.shares ? `${label} ${trade.shares.toLocaleString()}` : label,
            color: "#fff",
            fontSize: s(latest ? 9 : 10),
            fontWeight: 600,
          },
          trade,
        };
      }),
    } : undefined,
    markLine: costPrice && costPrice > 0 ? {
      silent: true,
      animation: false,
      symbol: ["none", "none"],
      lineStyle: { color: "#f0b35e", type: "dashed", width: 1 },
      label: {
        show: true,
        formatter: `持仓成本 ${fixed(costPrice)}`,
        position: "insideEndTop",
        color: dark ? "#f7c873" : "#b45309",
        backgroundColor: dark ? "rgba(22,26,35,0.88)" : "rgba(255,255,255,0.94)",
        padding: [s(2), s(4)],
        fontSize: s(10),
      },
      data: [{ yAxis: costPrice }],
    } : undefined,
    xAxisIndex: 0,
    yAxisIndex: 0,
  });
  if (showMa) {
    series.push(
      { name: "MA5", type: "line", data: toPairs(dates, tech.ma5), smooth: true, showSymbol: false, lineStyle: { width: 1, color: MA_COLORS[0] }, xAxisIndex: 0, yAxisIndex: 0 },
      { name: "MA10", type: "line", data: toPairs(dates, tech.ma10), smooth: true, showSymbol: false, lineStyle: { width: 1, color: MA_COLORS[1] }, xAxisIndex: 0, yAxisIndex: 0 },
      { name: "MA20", type: "line", data: toPairs(dates, tech.ma20), smooth: true, showSymbol: false, lineStyle: { width: 1, color: MA_COLORS[2] }, xAxisIndex: 0, yAxisIndex: 0 },
      { name: "MA60", type: "line", data: toPairs(dates, tech.ma60), smooth: true, showSymbol: false, lineStyle: { width: 1, color: MA_COLORS[3] }, xAxisIndex: 0, yAxisIndex: 0 }
    );
  }
  if (showBbi) {
    series.push(
      { name: "BBI", type: "line", data: toPairs(dates, tech.bbi), showSymbol: false, lineStyle: { width: 1.5, color: "#f28c45" }, xAxisIndex: 0, yAxisIndex: 0 }
    );
  }
  if (showBoll) {
    series.push(
      { name: "BOLL上轨", type: "line", data: toPairs(dates, tech.boll.upper), showSymbol: false, lineStyle: { width: 1, color: "#e0715f" }, xAxisIndex: 0, yAxisIndex: 0 },
      { name: "BOLL下轨", type: "line", data: toPairs(dates, tech.boll.lower), showSymbol: false, lineStyle: { width: 1, color: "#3fae8f" }, xAxisIndex: 0, yAxisIndex: 0 }
    );
  }

  // 成交量
  series.push({
    name: "成交量",
    type: "bar",
    data: volumes,
    xAxisIndex: 1,
    yAxisIndex: 1,
  });

  // 副图
  if (sub === "macd") {
    series.push(
      { name: "MACD柱", type: "bar", data: tech.macd.hist, xAxisIndex: 2, yAxisIndex: 2, itemStyle: { color: (p: { data: number }) => (p.data >= 0 ? UP : DOWN) } },
      { name: "DIF", type: "line", data: tech.macd.dif, showSymbol: false, lineStyle: { width: 1, color: "#e8b339" }, xAxisIndex: 2, yAxisIndex: 2 },
      { name: "DEA", type: "line", data: tech.macd.dea, showSymbol: false, lineStyle: { width: 1, color: "#4a9eff" }, xAxisIndex: 2, yAxisIndex: 2 }
    );
  } else if (sub === "kdj") {
    series.push(
      { name: "K", type: "line", data: tech.kdj.k, showSymbol: false, lineStyle: { width: 1, color: "#e8b339" }, xAxisIndex: 2, yAxisIndex: 2 },
      { name: "D", type: "line", data: tech.kdj.d, showSymbol: false, lineStyle: { width: 1, color: "#4a9eff" }, xAxisIndex: 2, yAxisIndex: 2 },
      { name: "J", type: "line", data: tech.kdj.j, showSymbol: false, lineStyle: { width: 1, color: "#c05be0" }, xAxisIndex: 2, yAxisIndex: 2 }
    );
  } else {
    series.push(
      { name: "RSI6", type: "line", data: tech.rsi6, showSymbol: false, lineStyle: { width: 1, color: "#e8b339" }, xAxisIndex: 2, yAxisIndex: 2 },
      { name: "RSI12", type: "line", data: tech.rsi12, showSymbol: false, lineStyle: { width: 1, color: "#4a9eff" }, xAxisIndex: 2, yAxisIndex: 2 },
      { name: "RSI24", type: "line", data: tech.rsi24, showSymbol: false, lineStyle: { width: 1, color: "#c05be0" }, xAxisIndex: 2, yAxisIndex: 2 }
    );
  }

  const gridBase = { left: s(52), right: s(58), containLabel: false };
  return {
    animation: false,
    // K 线、成交量、副图共享一条十字光标
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { backgroundColor: "#3b4152" } },
    legend: {
      show: showMa || showBbi,
      top: s(2),
      left: s(60),
      itemWidth: s(14),
      itemHeight: s(2),
      textStyle: { color: axisColor, fontSize: s(11) },
      data: [
        ...(showMa ? ["MA5", "MA10", "MA20", "MA60"] : []),
        ...(showBbi ? ["BBI"] : []),
        ...(showBoll ? ["BOLL上轨", "BOLL下轨"] : []),
      ],
    },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "cross" },
      backgroundColor: dark ? "rgba(22,26,35,0.94)" : "rgba(255,255,255,0.96)",
      borderColor: lineColor,
      textStyle: { color: dark ? "#e6e9f0" : "#1f2937", fontSize: s(12) },
      formatter: (params: unknown) => {
        if (!Array.isArray(params)) {
          const trade = (params as { data?: { trade?: TradeMarker } }).data?.trade;
          if (!trade) return "";
          const buy = trade.side === "buy";
          const lines = [
            `<div style="font-weight:600;color:${buy ? UP : DOWN};margin-bottom:${s(3)}px">${buy ? "买入成交" : "卖出成交"}</div>`,
            `${trade.date}`,
            `成交价 <b>${fixed(trade.price)}</b>　数量 <b>${trade.shares?.toLocaleString() ?? "--"} 股</b>`,
            `手续费 ${fixed(trade.fee)} 元`,
          ];
          if (trade.profit !== undefined && trade.profit !== null) {
            lines.push(`本次盈亏 <b style="color:${trade.profit >= 0 ? UP : DOWN}">${trade.profit >= 0 ? "+" : ""}${fixed(trade.profit)} 元</b>`);
          }
          return lines.join("<br/>");
        }
        const arr = params as { dataIndex: number }[];
        if (!arr.length) return "";
        const i = arr[0].dataIndex;
        const c = candles[i];
        if (!c) return "";
        const rise = c.close >= c.open;
        const color = rise ? UP : DOWN;
        const lines = [
          `<div style="font-weight:600;margin-bottom:${s(2)}px">${c.date}</div>`,
          `开 <b style="color:${color}">${fixed(c.open)}</b>　高 <b style="color:${color}">${fixed(c.high)}</b>`,
          `收 <b style="color:${color}">${fixed(c.close)}</b>　低 <b style="color:${color}">${fixed(c.low)}</b>`,
          `涨跌 <b style="color:${color}">${c.change >= 0 ? "+" : ""}${fixed(c.change)}（${c.change >= 0 ? "+" : ""}${fixed(c.changePct)}%）</b>`,
          `振幅 ${fixed(c.amplitude)}%　换手 ${fixed(c.turnover)}%`,
          `成交量 ${volumeText(c.volume)}`,
        ];
        const t = computeAll(candles.slice(0, i + 1));
        const last = (a: (number | null)[]) => {
          for (let k = a.length - 1; k >= 0; k--) if (a[k] !== null) return a[k];
          return null;
        };
        lines.push(
          `MA5 ${fixed(last(t.ma5))}　MA10 ${fixed(last(t.ma10))}　MA20 ${fixed(last(t.ma20))}　MA60 ${fixed(last(t.ma60))}`,
          `BBI(3,6,12,24) ${fixed(last(t.bbi))}`
        );
        lines.push(`DIF ${fixed(last(t.macd.dif), 3)}　DEA ${fixed(last(t.macd.dea), 3)}`);
        lines.push(`K ${fixed(last(t.kdj.k))}　D ${fixed(last(t.kdj.d))}　J ${fixed(last(t.kdj.j))}`);
        lines.push(`RSI6 ${fixed(last(t.rsi6))}　RSI12 ${fixed(last(t.rsi12))}　RSI24 ${fixed(last(t.rsi24))}`);
        for (const trade of tradeMarkers.filter((item) => item.date === c.date)) {
          const buy = trade.side === "buy";
          lines.push(
            `<div style="margin-top:${s(4)}px;padding-top:${s(4)}px;border-top:1px solid #3b4152;color:${buy ? UP : DOWN};font-weight:600">${buy ? "买入" : "卖出"} ${trade.shares?.toLocaleString() ?? "--"} 股 @ ${fixed(trade.price)}</div>`,
            `手续费 ${fixed(trade.fee)} 元${trade.profit !== undefined && trade.profit !== null ? `　本次盈亏 <b style="color:${trade.profit >= 0 ? UP : DOWN}">${trade.profit >= 0 ? "+" : ""}${fixed(trade.profit)} 元</b>` : ""}`
          );
        }
        return lines.join("<br/>");
      },
    },
    grid: [
      { ...gridBase, top: s(28), height: "49%" },
      { ...gridBase, top: "60%", height: "13%" },
      { ...gridBase, top: "76%", height: "17%" },
    ],
    xAxis: [
      { type: "category", data: dates, gridIndex: 0, axisLine: { lineStyle: { color: lineColor } }, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false } },
      { type: "category", data: dates, gridIndex: 1, axisLine: { lineStyle: { color: lineColor } }, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false } },
      { type: "category", data: dates, gridIndex: 2, axisLine: { lineStyle: { color: lineColor } }, axisLabel: { color: axisColor, fontSize: s(10) }, axisTick: { show: false }, splitLine: { show: false } },
    ],
    yAxis: [
      { scale: true, gridIndex: 0, position: "right", axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: axisColor, fontSize: s(10) }, splitLine: { lineStyle: { color: splitColor } } },
      { scale: true, gridIndex: 1, position: "right", splitNumber: 2, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { color: axisColor, fontSize: s(10), formatter: (v: number) => (v >= 1e4 ? `${(v / 1e4).toFixed(0)}万` : String(v)) } },
      { scale: true, gridIndex: 2, position: "right", splitNumber: 2, axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor, fontSize: s(10) }, name: SUB_TITLE[sub], nameGap: s(6), nameTextStyle: { color: axisColor, fontSize: s(10), align: "right", verticalAlign: "top" } },
    ],
    dataZoom: [
      { type: "inside", xAxisIndex: [0, 1, 2], start: 72, end: 100 },
      {
        type: "slider",
        xAxisIndex: [0, 1, 2],
        bottom: s(4),
        height: s(16),
        start: 72,
        end: 100,
        borderColor: lineColor,
        backgroundColor: "transparent",
        fillerColor: "rgba(74,158,255,0.12)",
        handleStyle: { color: "#4a9eff" },
        textStyle: { color: axisColor, fontSize: s(10) },
      },
    ],
    series,
  } as EChartsOption;
}