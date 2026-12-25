export interface SplitBounds {
  /** Length of the whole split, in pixels. */
  size: number;
  minFirst: number;
  minSecond: number;
}

/** The share of the first pane, kept where neither pane is below its minimum. */
export function clampRatio(ratio: number, { size, minFirst, minSecond }: SplitBounds): number {
  if (size <= 0) return ratio;
  const least = minFirst / size;
  const most = 1 - minSecond / size;
  // Too small for both: share it in proportion to what each needs.
  if (least > most) return minFirst / (minFirst + minSecond);
  return Math.min(most, Math.max(least, ratio));
}
