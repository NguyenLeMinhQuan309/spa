/**
 * Chart conventions (Recharts). Emphasis form: the current period in the brand
 * accent, the previous one in gray and dashed, always with a legend or labels
 * and a tooltip; never color alone. Magnitudes across categories use one hue.
 */
export const ACCENT = '#c2185b'
export const MUTED = '#a59ca3'
export const GRID = '#f1ecec'
export const AXIS = { fontSize: 11, fill: '#9d949f' }

/** 1 250 000 → "1,3tr"; 45 000 → "45k". */
export const compact = (v) =>
  Math.abs(v) >= 1e6
    ? `${(v / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}tr`
    : Math.abs(v) >= 1e3
      ? `${Math.round(v / 1e3)}k`
      : `${v}`

