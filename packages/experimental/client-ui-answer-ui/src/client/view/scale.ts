/** Axis arithmetic for the line and bar charts. */

/**
 * Choose round axis values that cover a range, starting at zero unless every value is far from it.
 * @param values - plotted numbers.
 * @param fromZero - whether the axis must include zero, as bars do.
 * @param count - approximate number of steps.
 * @returns ascending axis values.
 */
export function axisTicks(values: readonly number[], fromZero: boolean, count = 4): readonly number[] {
  const low = Math.min(...values)
  const high = Math.max(...values)
  const includeZero = fromZero || low >= 0 && low < high * 0.5 || low < 0 && high > 0
  const bottom = includeZero ? Math.min(0, low) : low
  const top = includeZero ? Math.max(0, high) : high
  const span = top - bottom || Math.abs(top) || 1
  const rough = span / count
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = magnitude * ([1, 2, 2.5, 5].find(factor => factor * magnitude >= rough) ?? 10)
  const first = Math.floor(bottom / step)
  const last = Math.max(first + 1, Math.ceil(top / step - 1e-9))
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)))
}

/**
 * Pick which category labels fit under an axis.
 * @param count - number of categories.
 * @param width - plot width in pixels.
 * @param labelWidth - widest label in pixels.
 * @returns the interval between drawn labels.
 */
export function labelInterval(count: number, width: number, labelWidth: number): number {
  return Math.max(1, Math.ceil(count * (labelWidth + 12) / Math.max(1, width)))
}

/**
 * Estimate rendered text width at the charts' 11px size; full-width characters count double.
 * @param text - label text.
 * @returns width in pixels.
 */
export function textWidth(text: string): number {
  let width = 0
  for (const character of text) width += character.charCodeAt(0) > 0x2e7f ? 11 : 6.2
  return width
}
