import { useMemo, useState } from 'react'
import { App, Button, Checkbox, DatePicker, Flex, Form, Input, InputNumber, Modal, Select, Table, Tabs, Typography } from 'antd'
import { Boxes, Coins, Package, TriangleAlert } from 'lucide-react'
import { IconChip, StatCard, Stagger, Toolbar } from '../../components/ui'
import { DeleteOutlined, ImportOutlined, PlusOutlined, AuditOutlined, SearchOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useProducts } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import { STOCK_REASONS, dayjs, fmtDateTime, fmtQty, formatVND, toApi } from '../../utils/format'

export default function InventoryPage() {
  const manage = useAuth((s) => s.can)('inventory.manage')
  const { branchId, tz } = useCurrentBranch()
  const [tab, setTab] = useState('levels')
  const [receiving, setReceiving] = useState(false)
  const [counting, setCounting] = useState(false)
  const { data: levels = [], isFetching } = useQuery({
    queryKey: ['stock', 'levels', branchId],
    queryFn: () => api.get('/inventory/levels', { params: { branch_id: branchId } }).then((r) => r.data),
    enabled: !!branchId,
  })
  const [q, setQ] = useState('')
  const text = q.trim().toLowerCase()
  const shown = levels.filter((l) => !text || l.name.toLowerCase().includes(text) || l.sku.toLowerCase().startsWith(text))
  const value = levels.reduce((s, l) => s + Math.max(0, l.value), 0)

  return (
    <>
      <Flex gap={8} wrap align="center" style={{ marginBottom: 12 }}>
        <Tabs activeKey={tab} onChange={setTab} items={[{ key: 'levels', label: 'Tồn kho' }, { key: 'moves', label: 'Lịch sử xuất nhập' }]} style={{ marginBottom: -16 }} />
        <div style={{ flex: 1 }} />
        {manage && (
          <>
            <Button icon={<AuditOutlined />} onClick={() => setCounting(true)}>
              Kiểm kho
            </Button>
            <Button type="primary" icon={<ImportOutlined />} onClick={() => setReceiving(true)}>
              Nhập hàng
            </Button>
          </>
        )}
      </Flex>
      {tab === 'levels' ? (
        <>
          <Stagger className="ui-stats three">
            <StatCard icon={Boxes} tone="sky" label="Số mặt hàng" value={levels.length} />
            <StatCard icon={Coins} tone="violet" label="Giá trị tồn (giá vốn)" value={formatVND(value)} />
            <StatCard icon={TriangleAlert} tone="amber" label="Hết hàng / âm" value={levels.filter((l) => l.qty <= 0).length} foot="Cần nhập thêm" />
          </Stagger>
          <Toolbar>
            <Input prefix={<SearchOutlined />} placeholder="Tìm sản phẩm" value={q} onChange={(e) => setQ(e.target.value)} allowClear style={{ maxWidth: 300 }} />
          </Toolbar>
          <Table
            rowKey="product_id"
            loading={isFetching}
            dataSource={shown}
            pagination={{ pageSize: 50, hideOnSinglePage: true }}
            scroll={{ x: 700 }}
            columns={[
              {
                title: 'Sản phẩm',
                render: (_, l) => (
                  <span className="ui-person">
                    <IconChip icon={Package} tone={l.is_retail ? 'teal' : 'sky'} size={34} />
                    <span className="ui-person-text">
                      <b>
                        {l.name} {!l.is_retail && <span className="ui-pill neutral no-dot">Nội bộ</span>}
                      </b>
                      {l.sku && <small>{l.sku}</small>}
                    </span>
                  </span>
                ),
              },
              {
                title: 'Tồn',
                dataIndex: 'qty',
                align: 'right',
                sorter: (a, b) => a.qty - b.qty,
                render: (v, l) => <span className={`ui-pill ${v <= 0 ? 'danger' : v < 5 ? 'warning' : 'success'}`}>{fmtQty(v)} {l.unit ?? ''}</span>,
              },
              { title: 'Giá vốn', dataIndex: 'cost_price', align: 'right', render: formatVND },
              { title: 'Giá trị', dataIndex: 'value', align: 'right', render: (v) => <span className="ui-money">{formatVND(v)}</span>, sorter: (a, b) => a.value - b.value },
            ]}
          />
        </>
      ) : (
        <Movements branchId={branchId} tz={tz} />
      )}
      {receiving && <ReceiptModal branchId={branchId} onClose={() => setReceiving(false)} />}
      {counting && <StocktakeModal branchId={branchId} levels={levels} onClose={() => setCounting(false)} />}
    </>
  )
}

function Movements({ branchId, tz }) {
  const [range, setRange] = useState(() => [dayjs().tz(tz).subtract(6, 'day'), dayjs().tz(tz)])
  const [productId, setProductId] = useState(null)
  const { data: products = [] } = useProducts(null, { includeInactive: true })
  const from = dayjs.tz(range[0].format('YYYY-MM-DD'), tz)
  const to = dayjs.tz(range[1].format('YYYY-MM-DD'), tz).add(1, 'day')
  const { data = [], isFetching } = useQuery({
    queryKey: ['stock', 'moves', branchId, toApi(from), toApi(to), productId],
    queryFn: () =>
      api.get('/inventory/movements', { params: { branch_id: branchId, from: toApi(from), to: toApi(to), product_id: productId ?? undefined } }).then((r) => r.data),
    enabled: !!branchId,
  })
  const refLabel = (m) =>
    ({ invoice: `Hóa đơn ${m.ref_code ?? ''}`, invoice_void: `Hủy ${m.ref_code ?? ''}`, receipt: 'Phiếu nhập', stocktake: 'Kiểm kho' })[m.ref_type] ?? ''
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <DatePicker.RangePicker value={range} onChange={(v) => v && setRange(v)} format="DD/MM/YYYY" allowClear={false} />
        <Select
          style={{ minWidth: 240 }}
          placeholder="Mọi sản phẩm"
          allowClear
          value={productId}
          onChange={setProductId}
          showSearch={{ optionFilterProp: 'label' }}
          options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
        />
      </Flex>
      <Table
        rowKey="id"
        size="middle"
        loading={isFetching}
        dataSource={data}
        pagination={{ pageSize: 100, hideOnSinglePage: true }}
        scroll={{ x: 760 }}
        columns={[
          { title: 'Thời gian', dataIndex: 'created_at', width: 150, render: (v) => fmtDateTime(v, tz) },
          { title: 'Sản phẩm', dataIndex: 'product_name' },
          {
            title: 'Số lượng',
            dataIndex: 'qty',
            align: 'right',
            render: (v, m) => <b style={{ color: v < 0 ? '#cf1322' : '#389e0d' }}>{v > 0 ? '+' : ''}{fmtQty(v)} {m.unit ?? ''}</b>,
          },
          { title: 'Lý do', dataIndex: 'reason', render: (r) => STOCK_REASONS[r] ?? r },
          { title: 'Chứng từ', render: (_, m) => refLabel(m) },
          { title: 'Đơn giá', dataIndex: 'unit_cost', align: 'right', render: (v) => (v != null ? formatVND(v) : '') },
          { title: 'Người tạo', dataIndex: 'created_by_name' },
        ]}
      />
    </>
  )
}

function ReceiptModal({ branchId, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const { data: products = [] } = useProducts(null)
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const items = Form.useWatch('items', form) ?? []
  const total = items.reduce((s, it) => s + Math.round((it?.qty || 0) * (it?.unit_cost || 0)), 0)

  async function save(v) {
    if (!v.items?.length) return message.warning('Chưa có dòng hàng nào')
    setSaving(true)
    try {
      await api.post('/inventory/receipts', { branch_id: branchId, note: v.note, pay_cash: !!v.pay_cash, items: v.items })
      qc.invalidateQueries({ queryKey: ['stock'] })
      qc.invalidateQueries({ queryKey: ['products'] })
      qc.invalidateQueries({ queryKey: ['cashbook'] })
      message.success('Đã nhập kho')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="Phiếu nhập hàng" open onCancel={onClose} onOk={() => form.submit()} confirmLoading={saving} okText="Nhập kho" width={720} destroyOnHidden>
      <Form form={form} layout="vertical" onFinish={save} initialValues={{ items: [{}] }}>
        <Form.List name="items">
          {(fields, { add, remove }) => (
            <>
              {fields.map(({ key, name }) => (
                <Flex key={key} gap={8} align="start">
                  <Form.Item name={[name, 'product_id']} rules={[{ required: true, message: 'Chọn sản phẩm' }]} style={{ flex: 1 }}>
                    <Select
                      placeholder="Sản phẩm"
                      showSearch={{ optionFilterProp: 'label' }}
                      options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
                      onChange={(id) => form.setFieldValue(['items', name, 'unit_cost'], byId.get(id)?.cost_price ?? 0)}
                    />
                  </Form.Item>
                  <Form.Item name={[name, 'qty']} rules={[{ required: true, message: 'SL' }]} style={{ width: 110 }}>
                    <InputNumber min={0.001} step={1} placeholder="SL" style={{ width: '100%' }} />
                  </Form.Item>
                  <Form.Item name={[name, 'unit_cost']} style={{ width: 160 }}>
                    <MoneyInput placeholder="Đơn giá" />
                  </Form.Item>
                  <Button icon={<DeleteOutlined />} onClick={() => remove(name)} />
                </Flex>
              ))}
              <Button icon={<PlusOutlined />} onClick={() => add({})} style={{ marginBottom: 16 }}>
                Thêm dòng
              </Button>
            </>
          )}
        </Form.List>
        <Typography.Paragraph>
          Tổng tiền hàng: <b>{formatVND(total)}</b>
        </Typography.Paragraph>
        <Form.Item name="note" label="Ghi chú">
          <Input placeholder="Nhà cung cấp, số hóa đơn, …" />
        </Form.Item>
        <Form.Item name="pay_cash" valuePropName="checked" style={{ marginBottom: 0 }}>
          <Checkbox>Trả tiền nhà cung cấp bằng tiền mặt (ghi chi vào sổ quỹ)</Checkbox>
        </Form.Item>
      </Form>
    </Modal>
  )
}

function StocktakeModal({ branchId, levels, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [counts, setCounts] = useState({})
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const changed = levels.filter((l) => counts[l.product_id] != null && counts[l.product_id] !== l.qty)

  async function save() {
    if (!changed.length) return message.info('Không có chênh lệch nào')
    setSaving(true)
    try {
      const r = await api.post('/inventory/adjust', {
        branch_id: branchId,
        note,
        items: changed.map((l) => ({ product_id: l.product_id, actual_qty: counts[l.product_id] })),
      })
      qc.invalidateQueries({ queryKey: ['stock'] })
      qc.invalidateQueries({ queryKey: ['products'] })
      message.success(`Đã cân bằng ${r.data.movements} mặt hàng`)
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="Kiểm kho" open onCancel={onClose} onOk={save} confirmLoading={saving} okText={`Cân bằng kho (${changed.length})`} width={720} destroyOnHidden>
      <Typography.Paragraph type="secondary">Nhập số lượng đếm thực tế. Chỉ các dòng có chênh lệch được ghi nhận.</Typography.Paragraph>
      <Table
        rowKey="product_id"
        size="small"
        dataSource={levels}
        pagination={false}
        scroll={{ y: 420 }}
        columns={[
          { title: 'Sản phẩm', dataIndex: 'name' },
          { title: 'Hệ thống', dataIndex: 'qty', align: 'right', width: 100, render: (v, l) => `${fmtQty(v)} ${l.unit ?? ''}` },
          {
            title: 'Thực tế',
            width: 130,
            render: (_, l) => (
              <InputNumber
                size="small"
                min={0}
                placeholder={fmtQty(l.qty)}
                value={counts[l.product_id]}
                onChange={(v) => setCounts((c) => ({ ...c, [l.product_id]: v }))}
                style={{ width: '100%' }}
              />
            ),
          },
          {
            title: 'Lệch',
            width: 90,
            align: 'right',
            render: (_, l) => {
              const c = counts[l.product_id]
              if (c == null) return ''
              const d = Math.round((c - l.qty) * 1000) / 1000
              return <span style={{ color: d < 0 ? '#cf1322' : d > 0 ? '#389e0d' : undefined }}>{d > 0 ? '+' : ''}{fmtQty(d)}</span>
            },
          },
        ]}
      />
      <Input style={{ marginTop: 12 }} placeholder="Ghi chú" value={note} onChange={(e) => setNote(e.target.value)} />
    </Modal>
  )
}
