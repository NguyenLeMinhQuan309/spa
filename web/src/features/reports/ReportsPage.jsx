import { useState } from 'react'
import { Card, DatePicker, Drawer, Segmented, Table, Tabs, Tag, Typography } from 'antd'
import { Banknote, Clock, Coins, Sparkles, TrendingUp, Wallet } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { BarList, EmptyState, Person, StatCard, Stagger, Toolbar } from '../../components/ui'
import { ChartTip } from '../../components/charts'
import { ACCENT, AXIS, compact, GRID } from '../../utils/chart'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { ITEM_TYPES, ROLE_LABEL, dayjs, fmtDateTime, fmtQty, fmtRate, formatVND, payLabel, toApi } from '../../utils/format'

const PRESETS = {
  today: 'Hôm nay',
  week: '7 ngày',
  month: 'Tháng này',
  last_month: 'Tháng trước',
}

function presetRange(key, tz) {
  const now = dayjs().tz(tz)
  switch (key) {
    case 'week':
      return [now.subtract(6, 'day'), now]
    case 'month':
      return [now.startOf('month'), now]
    case 'last_month': {
      const m = now.subtract(1, 'month')
      return [m.startOf('month'), m.endOf('month')]
    }
    default:
      return [now, now]
  }
}

const get = (url, params) => api.get(url, { params }).then((r) => r.data)

export default function ReportsPage() {
  const { branchId, tz } = useCurrentBranch()
  const [preset, setPreset] = useState('month')
  const [range, setRange] = useState(() => presetRange('month', tz))
  const [tab, setTab] = useState('summary')
  const [staffOpen, setStaffOpen] = useState(null)
  const from = dayjs.tz(range[0].format('YYYY-MM-DD'), tz)
  const to = dayjs.tz(range[1].format('YYYY-MM-DD'), tz).add(1, 'day')
  const params = { branch_id: branchId, from: toApi(from), to: toApi(to) }
  const key = [branchId, params.from, params.to]
  const summary = useQuery({ queryKey: ['report', 'summary', ...key], queryFn: () => get('/reports/summary', params), enabled: !!branchId && tab === 'summary' })
  const items = useQuery({ queryKey: ['report', 'items', ...key], queryFn: () => get('/reports/items', params), enabled: !!branchId && tab === 'items' })
  const staff = useQuery({ queryKey: ['report', 'staff', ...key], queryFn: () => get('/reports/staff', params), enabled: !!branchId && tab === 'staff' })
  const debts = useQuery({ queryKey: ['report', 'debts', branchId], queryFn: () => get('/reports/debts', { branch_id: branchId }), enabled: !!branchId && tab === 'debts' })

  return (
    <>
      <Toolbar>
        <Segmented
          value={preset}
          onChange={(k) => {
            setPreset(k)
            setRange(presetRange(k, tz))
          }}
          options={Object.entries(PRESETS).map(([value, label]) => ({ value, label }))}
        />
        <DatePicker.RangePicker
          value={range}
          onChange={(v) => {
            if (v) {
              setRange(v)
              setPreset(null)
            }
          }}
          format="DD/MM/YYYY"
          allowClear={false}
        />
      </Toolbar>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'summary', label: 'Tổng quan', children: <Summary q={summary} /> },
          { key: 'items', label: 'Dịch vụ & sản phẩm', children: <Items q={items} /> },
          { key: 'staff', label: 'Nhân viên & hoa hồng', children: <Staff q={staff} onOpen={setStaffOpen} /> },
          { key: 'debts', label: 'Công nợ', children: <Debts q={debts} tz={tz} /> },
        ]}
      />
      {staffOpen && <CommissionDrawer staff={staffOpen} params={params} tz={tz} onClose={() => setStaffOpen(null)} />}
    </>
  )
}

function Summary({ q }) {
  const s = q.data
  if (!s) return <Card loading />
  const t = s.totals
  const days = s.by_day.map((d) => ({ label: dayjs(d.day).format('DD/MM'), current: d.total }))
  const rate = s.customers.served ? Math.round((s.customers.returning / s.customers.served) * 100) : 0
  return (
    <div style={{ opacity: q.isFetching ? 0.6 : 1, transition: 'opacity .2s' }}>
      <Stagger className="ui-stats rep-stats">
        <StatCard icon={TrendingUp} tone="rose" label="Doanh thu" value={formatVND(t.total)} foot={`${t.invoices} hóa đơn`} spark={s.by_day.map((d) => d.total)} />
        <StatCard icon={Sparkles} tone="violet" label="Doanh thu thuần" value={formatVND(t.net_revenue)} foot={t.discount ? `Giảm giá ${formatVND(t.discount)}` : 'Không có giảm giá'} />
        <StatCard icon={Banknote} tone="green" label="Thực thu" value={formatVND(t.collected)} foot="Tính theo thời điểm thanh toán" />
        <StatCard icon={Clock} tone="amber" label="Công nợ phát sinh" value={formatVND(t.debt)} foot={t.debt ? 'Cần thu thêm' : 'Đã thu đủ'} />
      </Stagger>
      <Card title="Doanh thu theo ngày" style={{ marginBottom: 16 }}>
        {days.length === 0 ? (
          <EmptyState title="Chưa có doanh thu trong khoảng này" />
        ) : (
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={days} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="rep-area" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={ACCENT} stopOpacity={0.26} />
                  <stop offset="1" stopColor={ACCENT} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 4" />
              <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={12} />
              <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} tickFormatter={compact} />
              <Tooltip cursor={{ stroke: '#e0d6d9', strokeDasharray: '3 3' }} content={<ChartTip fmt={formatVND} />} />
              <Area
                type="monotone"
                dataKey="current"
                name="Doanh thu"
                stroke={ACCENT}
                strokeWidth={2.5}
                fill="url(#rep-area)"
                dot={days.length <= 31 ? { r: 3, fill: '#fff', stroke: ACCENT, strokeWidth: 2 } : false}
                activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2, fill: ACCENT }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </Card>
      <div className="ui-grid-3">
        <Card title="Thực thu theo hình thức">
          {s.by_method.length ? (
            <BarList rows={s.by_method.map((m) => ({ key: m.key, label: payLabel(m.key), value: m.amount }))} format={formatVND} />
          ) : (
            <EmptyState title="Chưa có thanh toán" />
          )}
        </Card>
        <Card title="Doanh số theo loại">
          {s.by_type.length ? (
            <BarList rows={s.by_type.map((m) => ({ key: m.key, label: ITEM_TYPES[m.key]?.label ?? m.key, value: m.amount }))} format={formatVND} />
          ) : (
            <EmptyState title="Chưa có doanh số" />
          )}
        </Card>
        <Card title="Khách hàng">
          <div className="rep-cus">
            <div className="rep-ring" style={{ '--p': rate }}>
              <b>{rate}%</b>
              <small>quay lại</small>
            </div>
            <ul>
              <li>
                <span>Được phục vụ</span>
                <b>{s.customers.served}</b>
              </li>
              <li>
                <span>Khách mới</span>
                <b>{s.customers.new}</b>
              </li>
              <li>
                <span>Khách quay lại</span>
                <b>{s.customers.returning}</b>
              </li>
            </ul>
          </div>
        </Card>
      </div>
    </div>
  )
}

function Items({ q }) {
  const [type, setType] = useState('all')
  const rows = (q.data ?? []).filter((r) => type === 'all' || r.item_type === type)
  return (
    <>
      <Segmented
        style={{ marginBottom: 12 }}
        value={type}
        onChange={setType}
        options={[{ value: 'all', label: 'Tất cả' }, ...['service', 'product', 'package'].map((k) => ({ value: k, label: ITEM_TYPES[k].label }))]}
      />
      <Table
        rowKey={(r) => r.item_type + r.ref_id}
        loading={q.isFetching}
        dataSource={rows}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        columns={[
          { title: 'Loại', dataIndex: 'item_type', width: 110, render: (t) => <Tag color={ITEM_TYPES[t].color}>{ITEM_TYPES[t].label}</Tag> },
          { title: 'Tên', dataIndex: 'name' },
          { title: 'Số lượng', dataIndex: 'qty', align: 'right', render: fmtQty, sorter: (a, b) => a.qty - b.qty },
          { title: 'Doanh số', dataIndex: 'amount', align: 'right', render: formatVND, sorter: (a, b) => a.amount - b.amount },
        ]}
      />
    </>
  )
}

function Staff({ q, onOpen }) {
  const rows = q.data ?? []
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0)
  const cols = [
    ['services', 'Lượt làm', fmtQty],
    ['perform_revenue', 'Doanh số làm', formatVND],
    ['perform_commission', 'HH làm', formatVND],
    ['sold', 'Lượt tư vấn', fmtQty],
    ['sell_revenue', 'Doanh số tư vấn', formatVND],
    ['sell_commission', 'HH tư vấn', formatVND],
  ]
  return (
    <Table
      rowKey="staff_id"
      loading={q.isFetching}
      dataSource={rows}
      pagination={false}
      scroll={{ x: 900 }}
      onRow={(r) => ({ onClick: () => onOpen(r), style: { cursor: 'pointer' } })}
      summary={() =>
        rows.length > 0 && (
          <Table.Summary.Row>
            <Table.Summary.Cell index={0}>
              <b>Tổng</b>
            </Table.Summary.Cell>
            {cols.map(([k, , f], i) => (
              <Table.Summary.Cell key={k} index={i + 1} align="right">
                {f(sum(k))}
              </Table.Summary.Cell>
            ))}
            <Table.Summary.Cell index={cols.length + 1} align="right">
              <b>{formatVND(sum('commission'))}</b>
            </Table.Summary.Cell>
          </Table.Summary.Row>
        )
      }
      columns={[
        { title: 'Nhân viên', dataIndex: 'full_name', fixed: 'left', render: (n) => <Person name={n} size={30} /> },
        ...cols.map(([k, title, f]) => ({ title, dataIndex: k, align: 'right', render: f, sorter: (a, b) => a[k] - b[k] })),
        { title: 'Tổng hoa hồng', dataIndex: 'commission', align: 'right', render: (v) => <b>{formatVND(v)}</b>, sorter: (a, b) => a.commission - b.commission },
      ]}
    />
  )
}

function CommissionDrawer({ staff, params, tz, onClose }) {
  const { data, isFetching } = useQuery({
    queryKey: ['report', 'commissions', staff.staff_id, params.from, params.to],
    queryFn: () => get(`/staff/${staff.staff_id}/commissions`, { from: params.from, to: params.to }),
  })
  return (
    <Drawer open title={`Hoa hồng · ${staff.full_name}`} onClose={onClose} size={760}>
      <Stagger className="ui-stats three">
        <StatCard icon={Sparkles} tone="violet" label="Làm dịch vụ" value={formatVND(data?.perform ?? 0)} />
        <StatCard icon={Coins} tone="amber" label="Tư vấn bán" value={formatVND(data?.sell ?? 0)} />
        <StatCard icon={Wallet} tone="rose" label="Tổng hoa hồng" value={formatVND(data?.total ?? 0)} />
      </Stagger>
      <Table
        rowKey="id"
        size="small"
        loading={isFetching}
        dataSource={data?.lines ?? []}
        pagination={{ pageSize: 100, hideOnSinglePage: true }}
        scroll={{ x: 680 }}
        columns={[
          { title: 'Thời gian', dataIndex: 'created_at', render: (v) => fmtDateTime(v, tz) },
          { title: 'Hóa đơn', dataIndex: 'invoice_code' },
          { title: 'Mặt hàng', dataIndex: 'item_name' },
          { title: 'Vai trò', dataIndex: 'role', render: (r) => <Tag color={r === 'sell' ? 'purple' : 'blue'}>{ROLE_LABEL[r] ?? r}</Tag> },
          { title: 'Tính trên', dataIndex: 'base_amount', align: 'right', render: formatVND },
          { title: 'Mức', align: 'right', render: (_, r) => fmtRate(r.rate_type, r.rate_value) },
          { title: 'Hoa hồng', dataIndex: 'amount', align: 'right', render: (v) => <span style={{ color: v < 0 ? '#cf1322' : undefined }}>{formatVND(v)}</span> },
        ]}
      />
    </Drawer>
  )
}

function Debts({ q, tz }) {
  const rows = q.data ?? []
  return (
    <>
      <Stagger className="ui-stats">
        <StatCard icon={Clock} tone="amber" label="Tổng công nợ khách hàng" value={formatVND(rows.reduce((s, r) => s + r.owed, 0))} foot={`${rows.length} hóa đơn còn nợ`} />
      </Stagger>
      <Table
        rowKey="id"
        loading={q.isFetching}
        dataSource={rows}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        columns={[
          { title: 'Hóa đơn', dataIndex: 'code', render: (c) => <span className="ui-code">{c}</span> },
          { title: 'Ngày', dataIndex: 'created_at', render: (v) => fmtDateTime(v, tz) },
          { title: 'Khách hàng', render: (_, r) => <Person name={r.customer_name ?? 'Khách lẻ'} sub={r.customer_phone} size={30} /> },
          { title: 'Tổng', dataIndex: 'total', align: 'right', render: formatVND },
          { title: 'Đã trả', dataIndex: 'paid', align: 'right', render: formatVND },
          { title: 'Còn nợ', dataIndex: 'owed', align: 'right', render: (v) => <b style={{ color: '#d46b08' }}>{formatVND(v)}</b> },
        ]}
      />
      <Typography.Text type="secondary">Thu nợ ở trang Hóa đơn → mở hóa đơn → "Thu thêm".</Typography.Text>
    </>
  )
}
