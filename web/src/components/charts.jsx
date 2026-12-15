import { ACCENT, MUTED } from '../utils/chart'

/** Dark tooltip: title plus one row per series (`previous` is gray). */
export function ChartTip({ active, payload, label, fmt = (v) => v }) {
  if (!active || !payload?.length) return null
  return (
    <div className="ui-chart-tip">
      <b>{label}</b>
      {payload.map((p) => (
        <div key={p.dataKey}>
          <span>
            <i style={{ background: p.dataKey === 'previous' ? MUTED : ACCENT }} />
            {p.name}
          </span>
          <span>{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  )
}
