"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Candle, OhlcvTimeframe } from "@/lib/coingecko";

interface Props {
  candles: Candle[];
  timeframe: OhlcvTimeframe;
  onTimeframeChange: (tf: OhlcvTimeframe) => void;
  loading: boolean;
  fetchedAt: string | null;
}

const TIMEFRAMES: { id: OhlcvTimeframe; label: string }[] = [
  { id: "minute", label: "1m" },
  { id: "hour", label: "1h" },
  { id: "day", label: "1D" },
];

export default function PriceChart({
  candles,
  timeframe,
  onTimeframeChange,
  loading,
  fetchedAt,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);

  // Create the chart once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = createChart(el, {
      width: el.clientWidth,
      height: 360,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#a1a1aa",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "#27272a" },
        horzLines: { color: "#27272a" },
      },
      rightPriceScale: {
        borderColor: "#3f3f46",
        scaleMargins: { top: 0.08, bottom: 0.22 },
      },
      timeScale: {
        borderColor: "#3f3f46",
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        vertLine: { color: "#52525b", labelBackgroundColor: "#3f3f46" },
        horzLine: { color: "#52525b", labelBackgroundColor: "#3f3f46" },
      },
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#34d399",
      downColor: "#fb7185",
      borderVisible: false,
      wickUpColor: "#34d399",
      wickDownColor: "#fb7185",
    });
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
    });
    chart.priceScale("volume").applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
  }, []);

  // Push new candle data into the chart.
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!candleSeries || !volumeSeries) return;
    if (candles.length === 0) {
      candleSeries.setData([]);
      volumeSeries.setData([]);
      return;
    }
    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color:
          c.close >= c.open
            ? "rgba(52, 211, 153, 0.45)"
            : "rgba(251, 113, 133, 0.45)",
      })),
    );
    chartRef.current?.timeScale().scrollToRealTime();
  }, [candles]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-zinc-700 bg-zinc-900 p-1">
          {TIMEFRAMES.map((t) => (
            <button
              key={t.id}
              onClick={() => onTimeframeChange(t.id)}
              disabled={loading}
              className={`rounded-md px-3 py-1 text-xs font-semibold ${
                timeframe === t.id
                  ? "bg-indigo-600 text-white"
                  : "text-zinc-300 hover:text-white"
              } disabled:opacity-50`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-zinc-500">
          {loading
            ? "Loading candles…"
            : candles.length > 0
              ? `${candles.length} candles · data as of ${fetchedAt ? new Date(fetchedAt).toLocaleTimeString("en-GB", { hour12: false }) : "—"}`
              : "No candles for this timeframe yet"}
        </span>
      </div>
      <div
        ref={containerRef}
        className="mt-3 h-[360px] w-full"
        aria-label="Price chart"
      />
    </div>
  );
}
