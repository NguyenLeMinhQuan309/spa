import { useState } from 'react'
import { Card, Empty, Flex, Segmented, Skeleton, Typography } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, HeartOutlined, RiseOutlined, UserAddOutlined, WalletOutlined } from '@ant-design/icons'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MySummary from './MySummary'
import { dayjs, fmtQty, formatVND } from '../../utils/format'

const get = (url, params) => api.get(url, { params }).then((r) => r.data)

// Emphasis form: the current period in the brand accent, the previous one in
// the de-emphasis gray (always with a legend and tooltip, never color alone).
const ACCENT = '#c2185b'
const MUTED = '#9e9e9e'
const GRID = '#f0f0f0'
const AXIS = { fontSize: 11, fill: '#8c8c8c' }

const RANGES = [
  { value: 'today', label: 'Hôm nay' },
  { value: 'yesterday', label: 'Hôm qua' },
  { value: 'last7', label: '7 ngày' },
  { value: 'this_month', label: 'Tháng này' },
  { value: 'last_month', label: 'Tháng trước' },
]
const GROUPS = [
  { value: 'hour', label: 'Theo giờ' },
  { value: 'day', label: 'Theo ngày' },
  { value: 'weekday', label: 'Theo thứ' },
]
const WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']

/** 1 250 000 → "1,3tr"; 45 000 → "45k". */
const compact = (v) =>
  Math.abs(v) >= 1e6
    ? `${(v / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}tr`
    : Math.abs(v) >= 1e3
      ? `${Math.round(v / 1e3)}k`
      : `${v}`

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

  return (
    <div className="dash">
      <div className="dash-range">
        <Segmented options={RANGES} value={range} onChange={setRange} />
      </div>
      {isLoading || !d ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <>
          <div className="dash-tiles">
            <Tile label="Doanh thu thuần" c={d.net_revenue} money icon={<RiseOutlined />} tone="pink" />
            <div className="dash-tile">
              <div className="dash-tile-label">
                <span className="dash-ico green">
                  <WalletOutlined />
                </span>
                Thu chi
              </div>
              <div className="dash-cash">
                <span>Thu</span> <b>{formatVND(d.cash_in.current)}</b>
              </div>
              <div className="dash-cash">
                <span>Chi</span> <b>{formatVND(d.cash_out.current)}</b>
              </div>
            </div>
            <Tile label="Khách mới" c={d.new_customers} icon={<UserAddOutlined />} tone="violet" />
            <Tile label="Khách cũ quay lại" c={d.returning_customers} icon={<HeartOutlined />} tone="amber" />
          </div>

          <StaffCard d={d} />
          <ChartCard title="Lượng khách" path="/dashboard/traffic" params={params} period={d.period} tz={tz} kind="count" />
          <ChartCard title="Doanh thu thuần" path="/dashboard/revenue" params={params} period={d.period} tz={tz} kind="money" />
          <AnalysisCard params={params} period={d.period} tz={tz} />
          <TopStaffCard params={params} />

          <Card size="small" title="Top dịch vụ bán nhiều" className="dash-card">
            {d.top_services.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có dữ liệu" />
            ) : (
              <ol className="dash-rank">
                {d.top_services.map((s, i) => (
                  <li key={s.service_id}>
                    <span className="rank">{i + 1}</span>
                    <span className="name">{s.name}</span>
                    <span className="sub">{fmtQty(s.count)} lượt</span>
                    <b>{formatVND(s.revenue)}</b>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </>
      )}
    </div>
  )
}

/** A number with its change against the previous period of equal length. */
function Tile({ label, c, money, icon, tone }) {
  const { current, previous } = c
  const pct = previous ? Math.round(((current - previous) / Math.abs(previous)) * 100) : null
  const up = current >= previous
  return (
    <div className="dash-tile">
      <div className="dash-tile-label">
        <span className={`dash-ico ${tone}`}>{icon}</span>
        {label}
      </div>
      <div className="dash-tile-value">{money ? formatVND(current) : current.toLocaleString('vi-VN')}</div>
      <div className={`dash-delta ${current === previous ? '' : up ? 'up' : 'down'}`}>
        {current === previous ? (
          'Không đổi so kỳ trước'
        ) : (
          <>
            {up ? <ArrowUpOutlined /> : <ArrowDownOutlined />} {pct === null ? 'mới' : `${Math.abs(pct)}%`} so kỳ trước
          </>
        )}
      </div>
    </div>
  )
}

function StaffCard({ d }) {
  const [role, setRole] = useState('perform')
  const rows = role === 'perform' ? d.staff_perform : d.staff_sell
  return (
    <Card
      size="small"
      className="dash-card"
      title="Nhân viên"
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
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có dữ liệu" />
      ) : (
        <ul className="dash-rank plain">
          {rows.map((r) => (
            <li key={r.staff_id}>
              <span className="name">{r.full_name}</span>
              <span className="sub">
                {fmtQty(r.count)} {role === 'perform' ? 'dịch vụ' : 'lượt bán'}
              </span>
              <b>{formatVND(r.revenue)}</b>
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
    <Card size="small" className="dash-card" title={title} extra={<Segmented size="small" options={GROUPS} value={group} onChange={setGroup} />}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        Tổng kỳ này: <b>{fmt(total)}</b>
      </Typography.Text>
      <div style={{ opacity: isFetching ? 0.5 : 1, transition: 'opacity .2s' }}>
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={rows} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={kind === 'money' ? 40 : 28} tickFormatter={kind === 'money' ? compact : undefined} allowDecimals={false} />
            <Tooltip cursor={{ fill: 'rgba(0,0,0,0.04)' }} formatter={(v) => [fmt(v), 'Kỳ này']} />
            <Bar dataKey="current" name="Kỳ này" fill={ACCENT} radius={[4, 4, 0, 0]} maxBarSize={22} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

/** This period against the previous one of equal length (§10.2 "Phân tích kinh doanh"). */
function AnalysisCard({ params, period, tz }) {
  const [what, setWhat] = useState('traffic')
  const group = params.range === 'today' || params.range === 'yesterday' ? 'hour' : 'day'
  const { data, isFetching } = useChart(`/dashboard/${what}`, params, group)
  const rows = chartRows(data, period, tz)
  const money = what === 'revenue'
  const fmt = money ? formatVND : (v) => `${v} khách`
  const cur = rows.reduce((s, r) => s + r.current, 0)
  const prev = rows.reduce((s, r) => s + r.previous, 0)
  const pct = prev ? Math.round(((cur - prev) / prev) * 100) : null
  return (
    <Card
      size="small"
      className="dash-card"
      title="Phân tích kinh doanh"
      extra={
        <Segmented
          size="small"
          value={what}
          onChange={setWhat}
          options={[
            { value: 'traffic', label: 'Lượng khách' },
            { value: 'revenue', label: 'Doanh thu' },
          ]}
        />
      }
    >
      <Flex gap={16} wrap style={{ fontSize: 12 }}>
        <span>
          Kỳ này: <b>{fmt(cur)}</b>
        </span>
        <span style={{ color: '#8c8c8c' }}>Kỳ trước: {fmt(prev)}</span>
        {pct !== null && cur !== prev && (
          <span className={`dash-delta ${cur > prev ? 'up' : 'down'}`}>
            {cur > prev ? <ArrowUpOutlined /> : <ArrowDownOutlined />} {Math.abs(pct)}%
          </span>
        )}
      </Flex>
      <div style={{ opacity: isFetching ? 0.5 : 1, transition: 'opacity .2s' }}>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={money ? 40 : 28} tickFormatter={money ? compact : undefined} allowDecimals={false} />
            <Tooltip formatter={(v, name) => [fmt(v), name]} />
            <Legend iconType="plainline" wrapperStyle={{ fontSize: 12 }} />
            <Line type="monotone" dataKey="previous" name="Kỳ trước" stroke={MUTED} strokeWidth={2} strokeDasharray="4 3" dot={false} activeDot={{ r: 4 }} />
            <Line type="monotone" dataKey="current" name="Kỳ này" stroke={ACCENT} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}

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
      size="small"
      className="dash-card"
      title="Top nhân viên"
      extra={
        <Segmented
          size="small"
          value={by}
          onChange={setBy}
          options={[
            { value: 'revenue', label: 'Doanh thu' },
            { value: 'count', label: 'Số lượng' },
            { value: 'commission', label: 'Hoa hồng' },
          ]}
        />
      }
    >
      {data.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có dữ liệu" />
      ) : (
        <ol className="dash-rank">
          {data.map((r, i) => (
            <li key={r.staff_id}>
              <span className="rank">{i + 1}</span>
              <span className="name">{r.full_name}</span>
              <b>{value(r)}</b>
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}
