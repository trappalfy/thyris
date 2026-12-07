"use client";

import { TF_SECONDS, TIMEFRAMES, type Candle, type Timeframe } from "@thyris/core";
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
import { priceText } from "@/lib/numbers";
import { useSession } from "@/lib/session";
import { useStream } from "@/lib/stream";
import { Button } from "@/ui/Button";
import { useLate } from "../markets/bits";

export interface ChartLine {
  /** SOL per token */
  priceSol: number;
  title: string;
  tone: "ice" | "long" | "short" | "warn";
}

const COLORS = { ice: "#c4e4e1", long: "#7fd9b8", short: "#e8968a", warn: "#e2c08d" };
const RETRY_MS = [5_000, 15_000, 45_000];
type Style = "line" | "candles";
type State = "loading" | "ready" | "empty" | "error";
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

/**
 * Live price chart (§4.5).
 *
 * Why the old chart showed "The price history did not load": the candles endpoint, CORS and the time format
 * were all fine (unix seconds, as Lightweight Charts expects, and the configured origins pass). It fetched
 * the history once with an 8 s timeout and stayed on the error for good after any failure: an indexer
 * restart, a leader change, a slow answer, or a site origin missing from INDEXER_CORS_ORIGINS. Now it
 * retries on its own after 5, 15 and 45 s, has a Try again button, and an empty market draws the pool's
 * current price as a line that grows from live price ticks.
 */
export function Chart({ mint, priceSol, lines = [] }: { mint: string; priceSol: number | null; lines?: ChartLine[] }) {
  const { unit, setUnit, solUsd } = useSession();
  const [tf, setTf] = useState<Timeframe>("15m");
  const [style, setStyle] = useState<Style>("line");
  const [state, setState] = useState<State>("loading");
  const [attempt, setAttempt] = useState(0);
  const [legend, setLegend] = useState<Candle | null>(null);
  const late = useLate(state === "loading");

  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<AnySeries | null>(null);
  const raw = useRef<Candle[]>([]);
  const k = useRef(1);
  const priceLines = useRef<IPriceLine[]>([]);
  const fails = useRef(0);
  const stateRef = useRef<State>("loading");
  stateRef.current = state;

  const factor = unit === "usd" ? solUsd : 1;
  const ready = unit === "sol" || solUsd > 0;
  const factorKey = unit === "usd" ? (solUsd > 0 ? `usd:${solUsd.toFixed(2)}` : "usd-wait") : "sol";

  const toPoint = (c: Candle) => {
    const f = k.current;
    const t = c.t as UTCTimestamp;
    return style === "line" ? { time: t, value: c.c * f } : { time: t, open: c.o * f, high: c.h * f, low: c.l * f, close: c.c * f };
  };

  // chart instance
  useEffect(() => {
    if (!el.current) return;
    const mono = getComputedStyle(document.documentElement).getPropertyValue("--ff-mono").trim() || "ui-monospace, monospace";
    const c = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#6f857f",
        fontFamily: mono,
        fontSize: 11,
        attributionLogo: false, // credited in the chart's foot line instead (Apache-2.0 NOTICE)
      },
      grid: { vertLines: { visible: false }, horzLines: { color: "rgba(27,42,39,0.55)" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.16, bottom: 0.1 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4, tickMarkFormatter: tick },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#263935", labelBackgroundColor: "#101917", style: LineStyle.Solid, width: 1 },
        horzLine: { color: "#263935", labelBackgroundColor: "#101917", style: LineStyle.Solid, width: 1 },
      },
      localization: {
        priceFormatter: (p: number) => priceText(p),
        timeFormatter: (t: Time) => {
          const d = new Date((t as number) * 1000);
          return `${MONTHS[d.getMonth()]} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        },
      },
      handleScale: { axisPressedMouseMove: { time: true, price: false } },
    });
    chart.current = c;
    c.subscribeCrosshairMove((p) => {
      if (!p.time) return setLegend(null);
      const hit = raw.current.find((x) => x.t === (p.time as number));
      setLegend(hit ?? null);
    });
    return () => {
      c.remove();
      chart.current = null;
      series.current = null;
      priceLines.current = [];
    };
  }, []);

  function applyFormat() {
    const last = raw.current[raw.current.length - 1];
    const p = last ? last.c * k.current : 0;
    series.current?.applyOptions({ priceFormat: { type: "custom", formatter: (v: number) => priceText(v), minMove: minMoveFor(p) } });
  }

  function render(fit: boolean) {
    if (!series.current) return;
    (series.current as ISeriesApi<"Area">).setData(raw.current.map(toPoint) as never);
    applyFormat();
    if (fit) chart.current?.timeScale().fitContent();
  }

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
            topColor: "rgba(196,228,225,0.10)",
            bottomColor: "rgba(196,228,225,0)",
            priceLineColor: "rgba(196,228,225,0.45)",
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
            priceLineColor: "rgba(196,228,225,0.45)",
            priceLineStyle: LineStyle.Dotted,
          });
    if (raw.current.length) render(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style]);

  /** No candles yet: a flat line at the pool's current price, which live ticks then extend. */
  function seedFromPrice(): boolean {
    if (!(priceSol && priceSol > 0)) return false;
    const step = TF_SECONDS[tf];
    const now = Math.floor(Date.now() / 1000 / step) * step;
    raw.current = [
      { t: now - step, o: priceSol, h: priceSol, l: priceSol, c: priceSol, v: 0 },
      { t: now, o: priceSol, h: priceSol, l: priceSol, c: priceSol, v: 0 },
    ];
    return true;
  }

  // history for mint + timeframe, with automatic retries
  const loadKey = useRef("");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const key = `${mint}:${tf}`;
    const fresh = loadKey.current !== key;
    loadKey.current = key;
    // a new market or timeframe gets a fresh retry budget
    if (fresh) fails.current = 0;
    setState("loading");
    raw.current = [];
    series.current && (series.current as ISeriesApi<"Area">).setData([]);
    api
      .candles(mint, tf, tf === "1m" ? 360 : 300)
      .then((r) => {
        if (!live) return;
        fails.current = 0;
        raw.current = r.candles.filter((c) => c.c > 0);
        if (raw.current.length >= 2) {
          setState("ready");
        } else {
          if (raw.current.length === 0) seedFromPrice();
          setState("empty");
        }
        render(true);
      })
      .catch(() => {
        if (!live) return;
        setState("error");
        const d = RETRY_MS[fails.current++];
        if (d) timer = setTimeout(() => setAttempt((a) => a + 1), d);
      });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mint, tf, attempt]);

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
    if (stateRef.current === "empty" && arr.length >= 3) setState("ready");
    if (!ready || !series.current || stateRef.current === "error" || stateRef.current === "loading") return;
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
  }, [linesKey, factorKey, style, state]);

  const f = unit === "usd" && solUsd > 0 ? solUsd : 1;
  const pre = unit === "usd" && solUsd > 0 ? "$" : "";
  return (
    <section className="t-chart" aria-label="Price chart">
      <div className="t-chart-bar">
        <div role="group" aria-label="Timeframe" className="t-tf">
          {TIMEFRAMES.map((t) => (
            <button key={t} type="button" aria-pressed={tf === t} onClick={() => setTf(t)}>
              {t}
            </button>
          ))}
        </div>
        <span className="t-chart-div" aria-hidden="true" />
        <div role="group" aria-label="Chart style" className="t-tf">
          {(["line", "candles"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={style === s} onClick={() => setStyle(s)}>
              {s === "line" ? "Line" : "Candles"}
            </button>
          ))}
        </div>
        <div className="t-chart-legend num" aria-live="off">
          {legend && (
            <>
              <span>O {priceText(legend.o * f, pre)}</span>
              <span>H {priceText(legend.h * f, pre)}</span>
              <span>L {priceText(legend.l * f, pre)}</span>
              <span>C {priceText(legend.c * f, pre)}</span>
            </>
          )}
        </div>
        <div role="radiogroup" aria-label="Price unit" className="t-tf">
          {(["usd", "sol"] as const).map((u) => (
            <button key={u} type="button" role="radio" aria-checked={unit === u} aria-pressed={unit === u} onClick={() => setUnit(u)}>
              {u.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <div className="t-chart-body">
        <div ref={el} className="t-chart-canvas" />
        {state === "loading" && (late ? <p className="t-chart-msg">Loading price history…</p> : <div className="t-chart-skel skel" aria-hidden="true" />)}
        {state === "empty" && <p className="t-chart-msg t-chart-msg-low">No trades in this market yet. The line shows the pool&apos;s current price.</p>}
        {state === "error" && (
          <div className="t-chart-msg" role="status">
            <p>Couldn&apos;t load the price history.</p>
            <small className="t-muted">{fails.current <= RETRY_MS.length ? "Trying again on its own in a moment." : "The price server is not answering."}</small>
            <Button variant="quiet" size="sm" onClick={() => setAttempt((a) => a + 1)}>
              Try again
            </Button>
          </div>
        )}
      </div>
      <div className="t-chart-foot">
        <span>
          {tf} {style === "line" ? "closes" : "candles"} from the pool, live
        </span>
        <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener noreferrer">
          Chart by TradingView
        </a>
      </div>
    </section>
  );
}
