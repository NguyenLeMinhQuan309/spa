import { useState } from 'react'
import { Card, Col, DatePicker, Drawer, Empty, Flex, Row, Segmented, Statistic, Table, Tabs, Tag, Typography } from 'antd'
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
      <Flex gap={8} wrap align="center" style={{ marginBottom: 12 }}>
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
      </Flex>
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
  if (!s) return <Card loading={q.isFetching} />
  const max = Math.max(1, ...s.by_day.map((d) => d.total))
  return (
    <Flex vertical gap={16}>
      <Flex wrap gap={32} style={{ background: '#fff', padding: '12px 16px', borderRadius: 8 }}>
        <Statistic title="Doanh thu" value={s.totals.total} formatter={formatVND} />
        <Statistic title="Doanh thu thuần" value={s.totals.net_revenue} formatter={formatVND} />
        <Statistic title="Thực thu" value={s.totals.collected} formatter={formatVND} styles={{ content: { color: '#389e0d' } }} />
        <Statistic title="Giảm giá" value={s.totals.discount} formatter={formatVND} />
        <Statistic title="Công nợ phát sinh" value={s.totals.debt} formatter={formatVND} styles={{ content: { color: s.totals.debt ? '#d46b08' : undefined } }} />
        <Statistic title="Số hóa đơn" value={s.totals.invoices} />
      </Flex>
      <Card size="small" title="Doanh thu theo ngày">
        {s.by_day.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div className="bars">
            {s.by_day.map((d) => (
              <div className="bar" key={d.day} title={`${dayjs(d.day).format('DD/MM')}: ${formatVND(d.total)}`}>
                <div style={{ height: `${(d.total / max) * 150}px` }} />
                {dayjs(d.day).format('DD/MM')}
              </div>
            ))}
          </div>
        )}
      </Card>
      <Row gutter={[16, 16]}>
        <Col xs={24} md={8}>
          <Card size="small" title="Thực thu theo hình thức">
            {s.by_method.map((m) => (
              <Flex key={m.key} justify="space-between">
                <span>{payLabel(m.key)}</span>
                <b>{formatVND(m.amount)}</b>
              </Flex>
            ))}
            {s.by_method.length === 0 && <Typography.Text type="secondary">Chưa có</Typography.Text>}
          </Card>
        </Col>
        <Col xs={24} md={8}>
          <Card size="small" title="Doanh số theo loại">
            {s.by_type.map((m) => (
              <Flex key={m.key} justify="space-between">
                <Tag color={ITEM_TYPES[m.key]?.color}>{ITEM_TYPES[m.key]?.label ?? m.key}</Tag>
                <b>{formatVND(m.amount)}</b>
              </Flex>
            ))}
            {s.by_type.length === 0 && <Typography.Text type="secondary">Chưa có</Typography.Text>}
          </Card>
        </Col>
        <Col xs={24} md={8}>
          <Card size="small" title="Khách hàng">
            <Flex justify="space-between">
              <span>Khách được phục vụ</span>
              <b>{s.customers.served}</b>
            </Flex>
            <Flex justify="space-between">
              <span>Khách mới</span>
              <b>{s.customers.new}</b>
            </Flex>
            <Flex justify="space-between">
              <span>Khách quay lại</span>
              <b>{s.customers.returning}</b>
            </Flex>
            {s.customers.served > 0 && (
              <Typography.Text type="secondary">Tỷ lệ quay lại: {Math.round((s.customers.returning / s.customers.served) * 100)}%</Typography.Text>
            )}
          </Card>
        </Col>
      </Row>
    </Flex>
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
        { title: 'Nhân viên', dataIndex: 'full_name', fixed: 'left' },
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
      <Flex gap={32} style={{ marginBottom: 12 }}>
        <Statistic title="Làm dịch vụ" value={data?.perform ?? 0} formatter={formatVND} />
        <Statistic title="Tư vấn bán" value={data?.sell ?? 0} formatter={formatVND} />
        <Statistic title="Tổng hoa hồng" value={data?.total ?? 0} formatter={formatVND} />
      </Flex>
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
      <Statistic title="Tổng công nợ khách hàng" value={rows.reduce((s, r) => s + r.owed, 0)} formatter={formatVND} style={{ marginBottom: 12 }} />
      <Table
        rowKey="id"
        loading={q.isFetching}
        dataSource={rows}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        columns={[
          { title: 'Hóa đơn', dataIndex: 'code' },
          { title: 'Ngày', dataIndex: 'created_at', render: (v) => fmtDateTime(v, tz) },
          { title: 'Khách hàng', render: (_, r) => (r.customer_name ? `${r.customer_name}${r.customer_phone ? ' · ' + r.customer_phone : ''}` : 'Khách lẻ') },
          { title: 'Tổng', dataIndex: 'total', align: 'right', render: formatVND },
          { title: 'Đã trả', dataIndex: 'paid', align: 'right', render: formatVND },
          { title: 'Còn nợ', dataIndex: 'owed', align: 'right', render: (v) => <b style={{ color: '#d46b08' }}>{formatVND(v)}</b> },
        ]}
      />
      <Typography.Text type="secondary">Thu nợ ở trang Hóa đơn → mở hóa đơn → "Thu thêm".</Typography.Text>
    </>
  )
}
