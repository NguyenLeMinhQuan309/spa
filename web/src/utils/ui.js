/** Helpers for components/ui.jsx (kept apart for fast refresh). */

export const staggerItem = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] } },
}

const AVATAR_HUES = [340, 280, 200, 160, 25, 250, 310, 190]

/** Stable hue per name, for avatar backgrounds. */
export function hueOf(name = '') {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return AVATAR_HUES[h % AVATAR_HUES.length]
}

/** Initials from the last two words ("Ngọc Anh" → "NA"). */
export function initialsOf(name = '') {
  const w = name.trim().split(/\s+/).filter(Boolean)
  if (!w.length) return '?'
  return (w.length > 1 ? w[w.length - 2][0] + w[w.length - 1][0] : w[0].slice(0, 2)).toUpperCase()
}


/** antd Tag color → `.ui-pill` tone. */
export const PILL_TONE = {
  green: 'success',
  success: 'success',
  orange: 'warning',
  gold: 'warning',
  warning: 'warning',
  volcano: 'danger',
  red: 'danger',
  error: 'danger',
  blue: 'info',
  geekblue: 'info',
  cyan: 'info',
  processing: 'info',
  purple: 'violet',
  magenta: 'brand',
  pink: 'brand',
}
