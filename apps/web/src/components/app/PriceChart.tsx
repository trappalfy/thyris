"use client";

import { TF_SECONDS, TIMEFRAMES, formatPrice, type Candle, type Timeframe } from "@thyris/core";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  TickMarkType,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useStream } from "@/lib/stream";
import { useSession } from "./AppProvider";

export interface ChartLine {
  /** SOL per token */
  priceSol: number;
  title: string;
  tone: "ice" | "long" | "short" | "warn";
}

const COLORS = { ice: "#c4e4e1", long: "#7fd9b8", short: "#e8968a", warn: "#e3c27a" };
type Style = "line" | "candles";
type AnySeries = ISeriesApi<"Area"> | ISeriesApi<"Candlestick">;

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function tick(time: Time, type: TickMarkType): string {
  const d = new Date((time as number) * 1000);
  if (type === TickMarkType.Year) return String(d.getFullYear());
  if (type === TickMarkType.Month) return MONTHS[d.getMonth()]!;
  if (type === TickMarkType.DayOfMonth) return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function minMoveFor(p: number): number {
  if (!(p > 0)) return 1e-12;
  return Math.max(1e-15, 10 ** (Math.floor(Math.log10(p)) - 4));
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-[4px] border border-line p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`rounded-[3px] px-2 py-0.5 text-[12.5px] transition-colors ${value === o.id ? "bg-panel-2 text-text" : "text-text-3 hover:text-text-2"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Live price chart (§8.1): 1m / 5m / 15m / 1h, line or candles, USD or SOL, with position levels. */
export function PriceChart({ mint, lines = [] }: { mint: string; lines?: ChartLine[] }) {
  const { unit, setUnit, solUsd } = useSession();
  const [tf, setTf] = useState<Timeframe>("15m");
  const [style, setStyle] = useState<Style>("line");
  const [state, setState] = useState<"loading" | "ready" | "empty" | "error">("loading");

  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<AnySeries | null>(null);
  const raw = useRef<Candle[]>([]);
  const k = useRef(1);
  const priceLines = useRef<IPriceLine[]>([]);

  const factor = unit === "usd" ? solUsd : 1;
  const ready = unit === "sol" || solUsd > 0;
  // series and position lines share one factor; it follows SOL/USD to the cent (the session polls it every 15 s)
  const factorKey = unit === "usd" ? (solUsd > 0 ? `usd:${solUsd.toFixed(2)}` : "usd-wait") : "sol";

  const toPoint = (c: Candle) => {
    const f = k.current;
    const t = c.t as UTCTimestamp;
    return style === "line" ? { time: t, value: c.c * f } : { time: t, open: c.o * f, high: c.h * f, low: c.l * f, close: c.c * f };
  };

  // chart instance
  useEffect(() => {
    if (!el.current) return;
    const mono = getComputedStyle(document.body).getPropertyValue("--font-geist-mono").trim() || "ui-monospace, monospace";
    const c = createChart(el.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#6b7d78", fontFamily: mono, fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { color: "rgba(27,42,39,0.55)" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.14, bottom: 0.08 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 3, tickMarkFormatter: tick },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#27403b", labelBackgroundColor: "#12201d", style: LineStyle.Solid, width: 1 },
        horzLine: { color: "#27403b", labelBackgroundColor: "#12201d", style: LineStyle.Solid, width: 1 },
      },
      localization: {
        priceFormatter: (p: number) => formatPrice(p),
        timeFormatter: (t: Time) => {
          const d = new Date((t as number) * 1000);
          return `${MONTHS[d.getMonth()]} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        },
      },
      handleScale: { axisPressedMouseMove: { time: true, price: false } },
    });
    chart.current = c;
    return () => {
      c.remove();
      chart.current = null;
      series.current = null;
      priceLines.current = [];
    };
  }, []);

  // series for the chosen style
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    if (series.current) {
      c.removeSeries(series.current);
      priceLines.current = [];
    }
    series.current =
      style === "line"
        ? c.addSeries(AreaSeries, {
            lineColor: COLORS.ice,
            lineWidth: 2,
            topColor: "rgba(196,228,225,0.12)",
            bottomColor: "rgba(196,228,225,0)",
            priceLineColor: "rgba(196,228,225,0.5)",
            priceLineStyle: LineStyle.Dotted,
            crosshairMarkerRadius: 3,
            crosshairMarkerBorderColor: COLORS.ice,
            crosshairMarkerBackgroundColor: "#070b0a",
          })
        : c.addSeries(CandlestickSeries, {
            upColor: COLORS.long,
            downColor: COLORS.short,
            borderVisible: false,
            wickUpColor: COLORS.long,
            wickDownColor: COLORS.short,
            priceLineColor: "rgba(196,228,225,0.5)",
            priceLineStyle: LineStyle.Dotted,
          });
    if (raw.current.length) {
      (series.current as ISeriesApi<"Area">).setData(raw.current.map(toPoint) as never);
      applyFormat();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style]);

  function applyFormat() {
    const last = raw.current[raw.current.length - 1];
    const p = last ? last.c * k.current : 0;
    series.current?.applyOptions({ priceFormat: { type: "custom", formatter: (v: number) => formatPrice(v), minMove: minMoveFor(p) } });
  }

  function render(fit: boolean) {
    if (!series.current) return;
    (series.current as ISeriesApi<"Area">).setData(raw.current.map(toPoint) as never);
    applyFormat();
    if (fit) chart.current?.timeScale().fitContent();
  }

  // history for mint + timeframe
  useEffect(() => {
    let live = true;
    setState("loading");
    raw.current = [];
    series.current && (series.current as ISeriesApi<"Area">).setData([]);
    api
      .candles(mint, tf, tf === "1m" ? 360 : 300)
      .then((r) => {
        if (!live) return;
        raw.current = r.candles.filter((c) => c.c > 0);
        setState(raw.current.length ? "ready" : "empty");
        render(true);
      })
      .catch(() => live && setState("error"));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mint, tf]);

  // unit switch
  useEffect(() => {
    if (!ready) return;
    k.current = factor || 1;
    if (raw.current.length) render(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [factorKey]);

  // live updates
  const upsert = (c: Candle) => {
    const arr = raw.current;
    const last = arr[arr.length - 1];
    if (last && c.t < last.t) return;
    if (last && c.t === last.t) arr[arr.length - 1] = c;
    else arr.push(c);
    if (arr.length > 1500) arr.shift();
    if (state !== "ready") setState("ready");
    if (!ready || !series.current) return;
    (series.current as ISeriesApi<"Area">).update(toPoint(c) as never);
  };
  useStream([`candles:${mint}:${tf}`, `price:${mint}`], (m) => {
    if (m.type === "candle" && m.mint === mint && m.tf === tf) upsert(m.candle);
    else if (m.type === "price" && m.mint === mint && m.priceSol > 0) {
      const step = TF_SECONDS[tf];
      const bucket = Math.floor(m.t / step) * step;
      const last = raw.current[raw.current.length - 1];
      if (last && bucket === last.t) upsert({ ...last, c: m.priceSol, h: Math.max(last.h, m.priceSol), l: Math.min(last.l, m.priceSol) });
      else if (!last || bucket > last.t) upsert({ t: bucket, o: last?.c ?? m.priceSol, h: m.priceSol, l: m.priceSol, c: m.priceSol, v: 0 });
    }
  });

  // position levels
  const linesKey = lines.map((l) => `${l.title}:${l.priceSol}:${l.tone}`).join("|");
  useEffect(() => {
    const s = series.current;
    if (!s || !ready) return;
    priceLines.current.forEach((pl) => s.removePriceLine(pl));
    priceLines.current = lines
      .filter((l) => l.priceSol > 0)
      .map((l) =>
        s.createPriceLine({
          price: l.priceSol * k.current,
          color: COLORS[l.tone],
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: l.title,
        }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, factorKey, style]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <p className="text-[12.5px] text-text-3">Live price, {tf} {style === "line" ? "closes" : "candles"}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Chart style" value={style} onChange={setStyle} options={[{ id: "line", label: "Line" }, { id: "candles", label: "Candles" }]} />
          <Segmented label="Price unit" value={unit} onChange={setUnit} options={[{ id: "usd", label: "USD" }, { id: "sol", label: "SOL" }]} />
          <Segmented label="Timeframe" value={tf} onChange={setTf} options={TIMEFRAMES.map((t) => ({ id: t, label: t }))} />
        </div>
      </div>
      <div className="relative min-h-[260px] flex-1">
        <div ref={el} className="absolute inset-0" />
        {state === "loading" && <div className="skeleton absolute inset-x-0 bottom-6 top-6 opacity-40" aria-hidden="true" />}
        {(state === "empty" || state === "error") && (
          <p className="absolute inset-0 flex items-center justify-center text-[13.5px] text-text-3">
            {state === "empty" ? "No price history for this timeframe yet." : "The price history did not load. It will retry when you switch timeframe."}
          </p>
        )}
      </div>
    </div>
  );
}
