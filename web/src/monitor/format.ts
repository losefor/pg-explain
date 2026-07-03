/** Small number/time formatters shared by the monitor views. */
export const ms = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n.toFixed(n < 10 ? 2 : 0)} ms`;

export const count = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;

export const pct = (r: number | null): string => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
