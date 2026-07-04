import { useEffect, useRef, useState } from "react";

export interface Series {
  label: string;
  color: string;
  /** [timestampMs, value] points, ascending by time. */
  points: [number, number][];
}

export interface Annotation {
  t: number;
  color: string;
  label: string;
}

/** Measure a container's pixel width (charts render 1:1 so mouse math is exact). */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const cw = entries[0]?.contentRect.width;
      if (cw && cw > 0) setW(Math.floor(cw));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const PAD = { left: 48, right: 12, top: 10, bottom: 20 };

/**
 * Dependency-free time-series line chart with a shared x-domain, event annotations
 * (vertical markers), a synced crosshair, and click-drag zoom. The building block of
 * the incident-navigation dashboard: land on a spike, see what fired around it.
 */
export function TimeSeriesChart({
  title,
  series,
  domain,
  annotations = [],
  hoverT,
  onHover,
  onZoom,
  height = 140,
  format = (v) => `${v}`,
}: {
  title: string;
  series: Series[];
  domain: [number, number];
  annotations?: Annotation[];
  hoverT: number | null;
  onHover: (t: number | null) => void;
  onZoom: (from: number, to: number) => void;
  height?: number;
  format?: (v: number) => string;
}) {
  const [ref, width] = useWidth();
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);

  const [t0, t1] = domain;
  const span = t1 - t0 || 1;
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;

  const allV = series.flatMap((s) => s.points.filter(([t]) => t >= t0 && t <= t1).map(([, v]) => v));
  const maxV = Math.max(1, ...allV);
  const x = (t: number): number => PAD.left + ((t - t0) / span) * plotW;
  const y = (v: number): number => PAD.top + plotH - (v / maxV) * plotH;
  const invX = (px: number): number => t0 + ((px - PAD.left) / plotW) * span;

  const line = (pts: [number, number][]): string =>
    pts
      .filter(([t]) => t >= t0 && t <= t1)
      .map(([t, v], i) => `${i === 0 ? "M" : "L"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`)
      .join(" ");

  const localX = (e: React.MouseEvent): number => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    return e.clientX - rect.left;
  };

  const onMove = (e: React.MouseEvent): void => {
    const px = localX(e);
    if (drag) setDrag({ ...drag, x1: px });
    onHover(invX(px));
  };
  const onUp = (): void => {
    if (drag && Math.abs(drag.x1 - drag.x0) > 4) {
      const a = invX(Math.min(drag.x0, drag.x1));
      const b = invX(Math.max(drag.x0, drag.x1));
      onZoom(a, b);
    }
    setDrag(null);
  };

  const hoverX = hoverT != null && hoverT >= t0 && hoverT <= t1 ? x(hoverT) : null;
  const nearest = (pts: [number, number][]): [number, number] | null => {
    if (hoverT == null) return null;
    let best: [number, number] | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const p of pts) {
      const d = Math.abs(p[0] - hoverT);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  };

  return (
    <div className="rounded-lg border p-3" style={{ background: "var(--card)" }} ref={ref}>
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs font-medium">{title}</span>
        <span className="flex gap-2 text-[10px] text-muted-foreground">
          {series.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1">
              <span className="inline-block size-2 rounded-full" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </span>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: chart canvas, keyboard nav not applicable */}
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={title}
        onMouseDown={(e) => setDrag({ x0: localX(e), x1: localX(e) })}
        onMouseMove={onMove}
        onMouseUp={onUp}
        onMouseLeave={() => {
          setDrag(null);
          onHover(null);
        }}
      >
        <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + plotH} stroke="var(--border)" />
        <line x1={PAD.left} y1={PAD.top + plotH} x2={width - PAD.right} y2={PAD.top + plotH} stroke="var(--border)" />
        <text x={PAD.left - 4} y={PAD.top + 8} textAnchor="end" fontSize="9" fill="var(--muted-foreground)">
          {format(maxV)}
        </text>

        {annotations
          .filter((a) => a.t >= t0 && a.t <= t1)
          .map((a, i) => (
            <line
              key={`${a.t}-${i}`}
              x1={x(a.t)}
              y1={PAD.top}
              x2={x(a.t)}
              y2={PAD.top + plotH}
              stroke={a.color}
              strokeWidth="1"
              strokeDasharray="3 2"
            >
              <title>{a.label}</title>
            </line>
          ))}

        {series.map((s) => (
          <path key={s.label} d={line(s.points)} fill="none" stroke={s.color} strokeWidth="1.5" />
        ))}

        {hoverX != null && (
          <>
            <line x1={hoverX} y1={PAD.top} x2={hoverX} y2={PAD.top + plotH} stroke="var(--muted-foreground)" strokeWidth="0.5" />
            {series.map((s) => {
              const n = nearest(s.points);
              return n ? <circle key={s.label} cx={x(n[0])} cy={y(n[1])} r="2.5" fill={s.color} /> : null;
            })}
          </>
        )}

        {drag && Math.abs(drag.x1 - drag.x0) > 1 && (
          <rect
            x={Math.min(drag.x0, drag.x1)}
            y={PAD.top}
            width={Math.abs(drag.x1 - drag.x0)}
            height={plotH}
            fill="var(--sev-info)"
            opacity="0.15"
          />
        )}
      </svg>
      {hoverT != null && (
        <div className="text-[10px] text-muted-foreground tabular-nums">
          {new Date(hoverT).toLocaleString()} ·{" "}
          {series
            .map((s) => {
              const n = nearest(s.points);
              return n ? `${s.label} ${format(n[1])}` : null;
            })
            .filter(Boolean)
            .join("  ·  ")}
        </div>
      )}
    </div>
  );
}
