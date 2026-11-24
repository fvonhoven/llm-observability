// Nearest-rank percentiles. For p in (0, 100] and n sorted values, the result
// is the value at rank ceil(p / 100 * n), 1-based. This is the definition most
// monitoring systems use and it always returns an observed value, never an
// interpolated one. Returns 0 for an empty input.

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  if (p <= 0 || p > 100) throw new Error(`percentile out of range: ${p}`);
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[rank - 1]!;
}

export function percentiles(values: number[], ps: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return ps.map((p) => percentile(sorted, p));
}
