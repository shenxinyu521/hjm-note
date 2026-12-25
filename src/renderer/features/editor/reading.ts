/** Chinese long-form reading pace, rounded up to a whole minute. */
export function estimateReadingMinutes(wordCount: number): number {
  return Number.isFinite(wordCount) ? Math.max(1, Math.ceil(wordCount / 350)) : 1
}
