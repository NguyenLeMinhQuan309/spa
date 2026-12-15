import { useState } from 'react'
import { Card, Segmented, Skeleton } from 'antd'
import { HeartHandshake, TrendingUp, UserPlus, Wallet } from 'lucide-react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { Avatar, BarList, Delta, EmptyState, StatCard, Stagger } from '../../components/ui'
import { ChartTip } from '../../components/charts'
import { ACCENT, AXIS, compact, GRID, MUTED } from '../../utils/chart'
import MySummary from './MySummary'
import { dayjs, fmtQty, formatVND } from '../../utils/format'

const get = (url, params) => api.get(url, { params }).then((r) => r.data)

const RANGES = [
  { value: 'today', label: 'Hôm nay' },
  { value: 'yesterday', label: 'Hôm qua' },
  { value: 'last7', label: '7 ngày' },
  { value: 'this_month', label: 'Tháng này' },
  { value: 'last_month', label: 'Tháng trước' },
]
const GROUPS = [
  { value: 'hour', label: 'Giờ' },
  { value: 'day', label: 'Ngày' },
  { value: 'weekday', label: 'Thứ' },
]
const WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']

const pct = ({ current, previous }) => (previous ? ((current - previous) / Math.abs(previous)) * 100 : current ? 100 : 0)

/** Dashboard (§10.2, §12). The tiles come in one call; each chart loads on its own. */
export default function DashboardPage() {
  const can = useAuth((s) => s.can)
  return can('report.view') ? <ShopDashboard /> : <MySummary />
}

function ShopDashboard() {
  const { branchId, tz } = useCurrentBranch()
  const [range, setRange] = useState('today')
  const params = { range, branch_id: branchId }
  const { data: d, isLoading } = useQuery({
    queryKey: ['dashboard', branchId, range],
    queryFn: () => get('/dashboard', params),
    enabled: !!branchId,
    placeholderData: keepPreviousData,
  })
  const sparkGroup = range === 'today' || range === 'yesterday' ? 'hour' : 'day'
  const revenue = useChart('/dashboard/revenue', params, sparkGroup)
  const traffic = useChart('/dashboard/traffic', params, sparkGroup)
  const series = (q) => (q.data ? (q.data.group === 'hour' ? trimHours(q.data.points) : q.data.points).map((p) => p.current) : undefined)

  return (
    <div className="dash">
      <div className="dash-range">
        <Segmented options={RANGES} value={range} onChange={setRange} />
      </div>
      {isLoading || !d ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <>
          <Stagger className="ui-stats dash-stats">
            <StatCard icon={TrendingUp} tone="rose" label="Doanh thu thuần" value={formatVND(d.net_revenue.current)} delta={pct(d.net_revenue)} spark={series(revenue)} />
            <StatCard
              icon={Wallet}
              tone="teal"
              label="Thu chi"
              value={formatVND(d.cash_in.current - d.cash_out.current)}
              foot={
                <span>
                  Thu <b className="ui-money pos">{compact(d.cash_in.current)}</b> · Chi <b className="ui-money neg">{compact(d.cash_out.current)}</b>
                </span>
              }
            />
            <StatCard icon={UserPlus} tone="violet" label="Khách mới" value={d.new_customers.current.toLocaleString('vi-VN')} delta={pct(d.new_customers)} spark={series(traffic)} />
            <StatCard icon={HeartHandshake} tone="amber" label="Khách cũ quay lại" value={d.returning_customers.current.toLocaleString('vi-VN')} delta={pct(d.returning_customers)} />
          </Stagger>

          <div className="ui-grid-2 dash-row">
            <AnalysisCard params={params} period={d.period} tz={tz} />
            <TopStaffCard params={params} />
          </div>
          <div className="ui-grid-2 dash-row even">
            <ChartCard title="Doanh thu thuần" path="/dashboard/revenue" params={params} period={d.period} tz={tz} kind="money" />
            <ChartCard title="Lượng khách" path="/dashboard/traffic" params={params} period={d.period} tz={tz} kind="count" />
          </div>
          <div className="ui-grid-2 dash-row even">
            <StaffCard d={d} />
            <Card title="Dịch vụ bán chạy" className="dash-card">
              {d.top_services.length === 0 ? (
                <EmptyState title="Chưa có dịch vụ nào được bán" text="Số liệu sẽ hiện khi có hóa đơn trong kỳ." />
              ) : (
                <BarList
                  rows={d.top_services.map((s) => ({ key: s.service_id, label: `${s.name} · ${fmtQty(s.count)} lượt`, value: s.revenue }))}
                  format={formatVND}
                />
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  )
}

function StaffCard({ d }) {
  const [role, setRole] = useState('perform')
  const rows = role === 'perform' ? d.staff_perform : d.staff_sell
  const top = Math.max(1, ...rows.map((r) => r.revenue))
  return (
    <Card
      className="dash-card"
      title="Doanh thu theo nhân viên"
      extra={
        <Segmented
          size="small"
          value={role}
          onChange={setRole}
          options={[
            { value: 'perform', label: 'Làm dịch vụ' },
            { value: 'sell', label: 'Tư vấn bán' },
          ]}
        />
      }
    >
      {rows.length === 0 ? (
        <EmptyState title="Chưa có dữ liệu" />
      ) : (
        <ul className="dash-people">
          {rows.map((r) => (
            <li key={r.staff_id}>
              <Avatar name={r.full_name} size={36} />
              <div className="dash-people-main">
                <div className="dash-people-head">
                  <b>{r.full_name}</b>
                  <span className="ui-money">{formatVND(r.revenue)}</span>
                </div>
                <div className="dash-people-bar">
                  <span style={{ width: `${Math.max(3, (r.revenue / top) * 100)}%` }} />
                </div>
                <small>
                  {fmtQty(r.count)} {role === 'perform' ? 'dịch vụ' : 'lượt bán'}
                </small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** Label of a chart point: hour 0–23, ISO weekday 1–7, or day offset from the period start. */
function pointLabel(group, key, period, tz) {
  if (group === 'hour') return `${key}h`
  if (group === 'weekday') return WEEKDAYS[key - 1] ?? key
  return dayjs(period.from).tz(tz).add(key, 'day').format('DD/MM')
}

/** Opening hours (08–20), widened to any hour with activity; the dead of night is dropped. */
function trimHours(points) {
  const busy = points.filter((p) => p.current || p.previous).map((p) => p.key)
  const lo = Math.min(8, ...busy)
  const hi = Math.max(20, ...busy)
  return points.filter((p) => p.key >= lo && p.key <= hi)
}

function useChart(path, params, group) {
  return useQuery({
    queryKey: ['dashboard', path, params.branch_id, params.range, group],
    queryFn: () => get(path, { ...params, group }),
    enabled: !!params.branch_id,
    placeholderData: keepPreviousData,
  })
}

function chartRows(data, period, tz) {
  if (!data) return []
  const pts = data.group === 'hour' ? trimHours(data.points) : data.points
  return pts.map((p) => ({ ...p, label: pointLabel(data.group, p.key, period, tz) }))
}

function ChartCard({ title, path, params, period, tz, kind }) {
  const [group, setGroup] = useState(params.range === 'today' || params.range === 'yesterday' ? 'hour' : 'day')
  const { data, isFetching } = useChart(path, params, group)
  const rows = chartRows(data, period, tz)
  const fmt = kind === 'money' ? formatVND : (v) => `${v} khách`
  const total = rows.reduce((s, r) => s + r.current, 0)
  return (
    <Card className="dash-card" title={title} extra={<Segmented size="small" options={GROUPS} value={group} onChange={setGroup} />}>
      <div className="dash-total">
        <span>Tổng kỳ này</span>
        <b>{fmt(total)}</b>
      </div>
      <div style={{ opacity: isFetching ? 0.5 : 1, transition: 'opacity .2s' }}>
        <ResponsiveContainer width="100%" height={200}>
          <BarChart data={rows} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barCategoryGap="22%">
            <defs>
              <linearGradient id={`bar-${kind}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#e5508a" />
                <stop offset="1" stopColor={ACCENT} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 4" />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={kind === 'money' ? 40 : 28} tickFormatter={kind === 'money' ? compact : undefined} allowDecimals={false} />
            <Tooltip cursor={{ fill: 'rgba(194,24,91,0.06)', radius: 6 }} content={<ChartTip fmt={fmt} />} />
            <Bar dataKey="current" name="Kỳ này" fill={`url(#bar-${kind})`} radius={[4, 4, 0, 0]} maxBarSize={24} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

/** This period against the previous one of equal length (§10.2 "Phân tích kinh doanh"). */
function AnalysisCard({ params, period, tz }) {
  const [what, setWhat] = useState('revenue')
  const group = params.range === 'today' || params.range === 'yesterday' ? 'hour' : 'day'
  const { data, isFetching } = useChart(`/dashboard/${what}`, params, group)
  const rows = chartRows(data, period, tz)
  const money = what === 'revenue'
  const fmt = money ? formatVND : (v) => `${v} khách`
  const cur = rows.reduce((s, r) => s + r.current, 0)
  const prev = rows.reduce((s, r) => s + r.previous, 0)
  return (
    <Card
      className="dash-card"
      title="Phân tích kinh doanh"
      extra={
        <Segmented
          size="small"
          value={what}
          onChange={setWhat}
          options={[
            { value: 'revenue', label: 'Doanh thu' },
            { value: 'traffic', label: 'Lượng khách' },
          ]}
        />
      }
    >
      <div className="dash-compare">
        <div>
          <span className="ui-legend">
            <span>
              <i style={{ background: ACCENT }} />
              Kỳ này
            </span>
          </span>
          <b>{fmt(cur)}</b>
        </div>
        <div className="prev">
          <span className="ui-legend">
            <span>
              <i style={{ background: MUTED }} />
              Kỳ trước
            </span>
          </span>
          <b>{fmt(prev)}</b>
        </div>
        <Delta value={prev ? ((cur - prev) / prev) * 100 : cur ? 100 : 0} />
      </div>
      <div style={{ opacity: isFetching ? 0.5 : 1, transition: 'opacity .2s' }}>
        <ResponsiveContainer width="100%" height={250}>
          <AreaChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="dash-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={ACCENT} stopOpacity={0.28} />
                <stop offset="1" stopColor={ACCENT} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 4" />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={10} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={money ? 40 : 28} tickFormatter={money ? compact : undefined} allowDecimals={false} />
            <Tooltip cursor={{ stroke: '#e0d6d9', strokeDasharray: '3 3' }} content={<ChartTip fmt={fmt} />} />
            <Area type="monotone" dataKey="previous" name="Kỳ trước" stroke={MUTED} strokeWidth={2} strokeDasharray="5 4" fill="none" dot={false} activeDot={{ r: 4 }} />
            <Area
              type="monotone"
              dataKey="current"
              name="Kỳ này"
              stroke={ACCENT}
              strokeWidth={2.5}
              fill="url(#dash-area)"
              dot={false}
              activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2, fill: ACCENT }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

const MEDALS = ['#f5b301', '#a7b1bd', '#d58a4b']

function TopStaffCard({ params }) {
  const [by, setBy] = useState('revenue')
  const { data = [] } = useQuery({
    queryKey: ['dashboard', 'top-staff', params.branch_id, params.range, by],
    queryFn: () => get('/dashboard/top-staff', { ...params, by }),
    enabled: !!params.branch_id,
    placeholderData: keepPreviousData,
  })
  const value = (r) => (by === 'count' ? `${fmtQty(r.count)} lượt` : formatVND(by === 'commission' ? r.commission : r.revenue))
  return (
    <Card
      className="dash-card"
      title="Top nhân viên"
      extra={
        <Segmented
          size="small"
          value={by}
          onChange={setBy}
          options={[
            { value: 'revenue', label: 'Doanh thu' },
            { value: 'count', label: 'Lượt' },
            { value: 'commission', label: 'Hoa hồng' },
          ]}
        />
      }
    >
      {data.length === 0 ? (
        <EmptyState title="Chưa có dữ liệu" />
      ) : (
        <ol className="dash-top">
          {data.map((r, i) => (
            <li key={r.staff_id}>
              <span className="dash-top-rank" style={i < 3 ? { background: MEDALS[i], color: '#fff' } : undefined}>
                {i + 1}
              </span>
              <Avatar name={r.full_name} size={34} />
              <b className="dash-top-name">{r.full_name}</b>
              <span className="ui-money">{value(r)}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}
