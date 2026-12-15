import { useId } from 'react'
import { motion } from 'motion/react'
import { Area, AreaChart, ResponsiveContainer } from 'recharts'
import { ArrowDownRight, ArrowUpRight, Inbox, Minus } from 'lucide-react'
import { hueOf, initialsOf, PILL_TONE, staggerItem } from '../utils/ui'

/**
 * Shared building blocks of the modern look. Styles are the `.ui-*` rules in
 * ui.css. Icons come from lucide-react (`<Icon size strokeWidth>`).
 */

/** Fades and lifts the page in; keyed by the caller (pathname) to replay. */
export function PageMotion({ children, className }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  )
}

/** Children appear one after another (cards, rows). */
export function Stagger({ children, className, gap = 0.05, as = 'div' }) {
  const Tag = motion[as]
  return (
    <Tag className={className} initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: gap } } }}>
      {children}
    </Tag>
  )
}

/** A child of `Stagger`. */
export function StaggerItem({ children, className, ...rest }) {
  return (
    <motion.div className={className} variants={staggerItem} {...rest}>
      {children}
    </motion.div>
  )
}

/** Rounded icon tile. */
export function IconChip({ icon: Icon, tone = 'rose', size = 40 }) {
  return (
    <span className={`ui-chip tone-${tone}`} style={{ width: size, height: size }}>
      <Icon size={Math.round(size * 0.48)} strokeWidth={2} />
    </span>
  )
}

/**
 * KPI card: label, big value, optional change vs. the previous period and a
 * sparkline of the series (`spark`: numbers, oldest first).
 */
export function StatCard({ icon, tone = 'rose', label, value, delta, deltaLabel = 'so kỳ trước', spark, foot, onClick }) {
  return (
    <motion.div
      className={`ui-stat${onClick ? ' clickable' : ''}`}
      variants={staggerItem}
      whileHover={onClick ? { y: -2 } : undefined}
      onClick={onClick}
    >
      <div className="ui-stat-top">
        {icon && <IconChip icon={icon} tone={tone} size={38} />}
        <span className="ui-stat-label">{label}</span>
      </div>
      <div className="ui-stat-value">{value}</div>
      <div className="ui-stat-foot">
        {delta !== undefined && delta !== null && <Delta value={delta} label={deltaLabel} />}
        {foot}
      </div>
      {spark?.filter(Boolean).length >= 3 && <Sparkline data={spark} />}
    </motion.div>
  )
}

/** Change in percent: arrow, value and label; `null` = nothing to compare. */
export function Delta({ value, label }) {
  const flat = !value || Math.abs(value) < 0.5
  const Icon = flat ? Minus : value > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={`ui-delta ${flat ? 'flat' : value > 0 ? 'up' : 'down'}`}>
      <Icon size={14} strokeWidth={2.4} />
      {flat ? 'Không đổi' : `${Math.abs(value).toFixed(0)}%`}
      {label && <span className="ui-delta-label">{label}</span>}
    </span>
  )
}

/** Small trend line in the brand color, no axes (shape only). */
export function Sparkline({ data, height = 44 }) {
  const rows = data.map((v, i) => ({ i, v }))
  const id = `spark${useId().replace(/:/g, '')}`
  return (
    <div className="ui-spark" aria-hidden="true">
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={rows} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--brand)" stopOpacity={0.22} />
              <stop offset="1" stopColor="var(--brand)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area type="monotone" dataKey="v" stroke="var(--brand)" strokeWidth={2} fill={`url(#${id})`} isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Round avatar with initials on a soft tint of a per-name hue. */
export function Avatar({ name, size = 32 }) {
  const h = hueOf(name)
  return (
    <span
      className="ui-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.38)),
        background: `linear-gradient(135deg, hsl(${h} 80% 94%), hsl(${h} 70% 88%))`,
        color: `hsl(${h} 55% 32%)`,
      }}
    >
      {initialsOf(name)}
    </span>
  )
}

/** Avatar, name and a muted second line: the "who" cell of tables. */
export function Person({ name, sub, size = 34, onClick }) {
  return (
    <span className={`ui-person${onClick ? ' link' : ''}`} onClick={onClick}>
      <Avatar name={name} size={size} />
      <span className="ui-person-text">
        <b>{name}</b>
        {sub && <small>{sub}</small>}
      </span>
    </span>
  )
}

/** Toolbar row above a table or grid: filters left, actions right. */
export function Toolbar({ children, extra }) {
  return (
    <div className="ui-toolbar">
      <div className="ui-toolbar-main">{children}</div>
      {extra && <div className="ui-toolbar-extra">{extra}</div>}
    </div>
  )
}

/** Friendly empty state with a soft illustration. */
export function EmptyState({ icon: Icon = Inbox, title = 'Chưa có dữ liệu', text, action }) {
  return (
    <div className="ui-empty">
      <div className="ui-empty-art">
        <Icon size={30} strokeWidth={1.6} />
      </div>
      <b>{title}</b>
      {text && <p>{text}</p>}
      {action}
    </div>
  )
}

/** Dot plus label status pill. `tone`: success, warning, danger, info, neutral, brand. */
export function StatusPill({ tone = 'neutral', children }) {
  return <span className={`ui-pill ${tone}`}>{children}</span>
}

/** Pill colored like an antd Tag `color` (status maps in utils/format). */
export function Pill({ color, children }) {
  return <span className={`ui-pill ${PILL_TONE[color] ?? 'neutral'}`}>{children}</span>
}

/** Horizontal bars with values, one hue (comparing magnitudes). */
export function BarList({ rows, format = (v) => v, max }) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value))
  return (
    <ul className="ui-barlist">
      {rows.map((r) => (
        <li key={r.key ?? r.label}>
          <div className="ui-barlist-head">
            <span>{r.label}</span>
            <b>{format(r.value)}</b>
          </div>
          <div className="ui-barlist-track">
            <motion.div
              className="ui-barlist-fill"
              initial={{ width: 0 }}
              animate={{ width: `${Math.max(2, (r.value / top) * 100)}%` }}
              transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}
