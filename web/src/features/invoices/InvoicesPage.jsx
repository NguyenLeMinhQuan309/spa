import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { App, Button, DatePicker, Descriptions, Drawer, Flex, Form, Input, Modal, Select, Table, Tag, Typography } from 'antd'
import { DollarOutlined, PrinterOutlined, StopOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import { printReceipt } from '../../components/printReceipt'
import { INVOICE_STATUS, ITEM_TYPES, PAY_METHODS, dayjs, fmtDateTime, formatVND, payLabel, toApi } from '../../utils/format'
import { uuid } from '../../utils/uuid'
import { Banknote, CircleAlert, ReceiptText, TrendingUp } from 'lucide-react'
import { Person, Pill, StatCard, Stagger, Toolbar } from '../../components/ui'

export default function InvoicesPage() {
  const { branch, branchId, tz } = useCurrentBranch()
  const [range, setRange] = useState(() => [dayjs().tz(tz).startOf('day'), dayjs().tz(tz).startOf('day')])
  const [status, setStatus] = useState(null)
  // ?id=<invoice> (link from an appointment) opens that invoice.
  const [params, setParams] = useSearchParams()
  const [openId, setOpenId] = useState(() => params.get('id'))
  useEffect(() => {
    if (params.get('id')) setParams({}, { replace: true })
  }, [params, setParams])

  const from = dayjs.tz(range[0].format('YYYY-MM-DD'), tz)
  const to = dayjs.tz(range[1].format('YYYY-MM-DD'), tz).add(1, 'day')
  const { data = [], isFetching } = useQuery({
    queryKey: ['invoices', branchId, toApi(from), toApi(to), status],
    queryFn: () =>
      api.get('/invoices', { params: { branch_id: branchId, from: toApi(from), to: toApi(to), status: status ?? undefined } }).then((r) => r.data),
    enabled: !!branchId,
  })

  const live = data.filter((i) => i.status !== 'void')
  const revenue = live.reduce((s, i) => s + i.total, 0)
  const collected = live.reduce((s, i) => s + i.paid, 0)

  return (
    <>
      <Toolbar>
        <DatePicker.RangePicker value={range} onChange={(v) => v && setRange(v)} format="DD/MM/YYYY" allowClear={false} />
        <Select
          style={{ width: 170 }}
          placeholder="Mọi trạng thái"
          allowClear
          value={status}
          onChange={setStatus}
          options={Object.entries(INVOICE_STATUS).map(([value, s]) => ({ value, label: s.label }))}
        />
      </Toolbar>
      <Stagger className="ui-stats cus-stats">
        <StatCard icon={ReceiptText} tone="violet" label="Số hóa đơn" value={live.length} foot={data.length > live.length ? `${data.length - live.length} hóa đơn đã hủy` : 'Không có hóa đơn hủy'} />
        <StatCard icon={TrendingUp} tone="rose" label="Doanh thu" value={formatVND(revenue)} />
        <StatCard icon={Banknote} tone="green" label="Đã thu" value={formatVND(collected)} />
        <StatCard icon={CircleAlert} tone="amber" label="Còn nợ" value={formatVND(revenue - collected)} />
      </Stagger>
      <Table
        rowKey="id"
        size="middle"
        loading={isFetching}
        dataSource={data}
        onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        scroll={{ x: 760 }}
        columns={[
          { title: 'Mã', dataIndex: 'code', width: 120, render: (c) => <span className="ui-code">{c}</span> },
          { title: 'Thời gian', dataIndex: 'created_at', width: 150, render: (v) => fmtDateTime(v, tz) },
          { title: 'Khách hàng', render: (_, r) => <Person name={r.customer_name ?? 'Khách lẻ'} sub={r.customer_phone} size={30} /> },
          { title: 'Tổng tiền', dataIndex: 'total', align: 'right', render: (v) => <span className="ui-money">{formatVND(v)}</span> },
          { title: 'Đã thu', dataIndex: 'paid', align: 'right', render: formatVND },
          { title: 'Trạng thái', dataIndex: 'status', render: (s) => <Pill color={INVOICE_STATUS[s].color}>{INVOICE_STATUS[s].label}</Pill> },
          { title: 'Thu ngân', dataIndex: 'created_by_name' },
        ]}
      />
      {openId && <InvoiceDrawer id={openId} branch={branch} tz={tz} onClose={() => setOpenId(null)} />}
    </>
  )
}

function InvoiceDrawer({ id, branch, tz, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const [payOpen, setPayOpen] = useState(false)
  const [voidOpen, setVoidOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [payForm] = Form.useForm()
  const [voidForm] = Form.useForm()
  const { data: inv } = useQuery({ queryKey: ['invoice', id], queryFn: () => api.get(`/invoices/${id}`).then((r) => r.data) })

  const refresh = (data) => {
    qc.setQueryData(['invoice', id], data)
    qc.invalidateQueries({ queryKey: ['invoices'] })
    qc.invalidateQueries({ queryKey: ['appointments'] })
    for (const k of ['customers', 'customer-packages', 'wallet', 'products', 'stock', 'cashbook', 'report']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function pay(v) {
    setBusy(true)
    try {
      const r = await api.post(`/invoices/${id}/payments`, { payments: [{ method: v.method, amount: v.amount }] }, { headers: { 'Idempotency-Key': uuid() } })
      refresh(r.data)
      setPayOpen(false)
      message.success('Đã thu tiền')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function voidIt(v) {
    setBusy(true)
    try {
      const r = await api.post(`/invoices/${id}/void`, { reason: v.reason })
      refresh(r.data)
      setVoidOpen(false)
      message.success('Đã hủy hóa đơn')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const owed = inv ? inv.total - inv.paid : 0
  return (
    <Drawer
      open
      onClose={onClose}
      size={480}
      title={inv ? <Flex gap={8} align="center">Hóa đơn {inv.code} <Tag color={INVOICE_STATUS[inv.status].color}>{INVOICE_STATUS[inv.status].label}</Tag></Flex> : 'Hóa đơn'}
      loading={!inv}
      footer={
        inv && (
          <Flex gap={8} wrap>
            <Button icon={<PrinterOutlined />} onClick={() => printReceipt({ invoice: inv, branch, tz })}>
              In
            </Button>
            {owed > 0 && inv.status !== 'void' && can('invoice.create') && (
              <Button type="primary" icon={<DollarOutlined />} onClick={() => { payForm.setFieldsValue({ method: 'cash', amount: owed }); setPayOpen(true) }}>
                Thu thêm
              </Button>
            )}
            {inv.status !== 'void' && can('invoice.void') && (
              <Button danger icon={<StopOutlined />} onClick={() => { voidForm.resetFields(); setVoidOpen(true) }}>
                Hủy hóa đơn
              </Button>
            )}
          </Flex>
        )
      }
    >
      {inv && (
        <>
          <Descriptions
            column={1}
            size="small"
            bordered
            items={[
              { key: 't', label: 'Thời gian', children: fmtDateTime(inv.created_at, tz) },
              { key: 'c', label: 'Khách hàng', children: inv.customer_name ? `${inv.customer_name}${inv.customer_phone ? ' · ' + inv.customer_phone : ''}` : 'Khách lẻ' },
              { key: 'u', label: 'Thu ngân', children: inv.created_by_name ?? '—' },
            ]}
          />
          <Table
            style={{ marginTop: 16 }}
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={inv.items}
            columns={[
              {
                title: 'Mặt hàng',
                render: (_, it) => (
                  <>
                    {it.item_type !== 'service' && <Tag color={ITEM_TYPES[it.item_type]?.color}>{ITEM_TYPES[it.item_type]?.label}</Tag>}
                    {it.name}
                    {(it.staff_name || it.seller_name) && (
                      <div style={{ color: '#999', fontSize: 12 }}>
                        {[it.staff_name && (it.item_type === 'service' ? `Làm: ${it.staff_name}` : it.staff_name), it.seller_name && `Tư vấn: ${it.seller_name}`].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </>
                ),
              },
              { title: 'SL', dataIndex: 'qty', width: 48 },
              { title: 'Giảm', dataIndex: 'discount', align: 'right', render: (v) => (v ? formatVND(v) : '') },
              {
                title: 'Thành tiền',
                align: 'right',
                // line_total is net of the share of the invoice discount; show it before that share.
                render: (_, it) => (
                  <>
                    {formatVND(it.line_total + (it.order_discount ?? 0))}
                    {it.order_discount > 0 && <div style={{ color: '#999', fontSize: 12 }}>giảm chung -{formatVND(it.order_discount)}</div>}
                  </>
                ),
              },
            ]}
          />
          <Flex vertical gap={4} style={{ marginTop: 12 }}>
            <Flex justify="space-between"><span>Tạm tính</span><span>{formatVND(inv.subtotal)}</span></Flex>
            {inv.discount > 0 && <Flex justify="space-between"><span>Giảm giá</span><span>-{formatVND(inv.discount)}</span></Flex>}
            <Flex justify="space-between"><b>Tổng cộng</b><b>{formatVND(inv.total)}</b></Flex>
            {inv.payments.map((p) => (
              <Flex key={p.id} justify="space-between" style={{ color: '#666' }}>
                <span>{payLabel(p.method)} · {fmtDateTime(p.created_at, tz)}</span>
                <span>{formatVND(p.amount)}</span>
              </Flex>
            ))}
            {owed > 0 && inv.status !== 'void' && <Flex justify="space-between"><b>Còn nợ</b><b style={{ color: '#d46b08' }}>{formatVND(owed)}</b></Flex>}
          </Flex>
        </>
      )}

      <Modal title="Thu thêm tiền" open={payOpen} onCancel={() => setPayOpen(false)} onOk={() => payForm.submit()} confirmLoading={busy} okText="Thu tiền" destroyOnHidden>
        <Form form={payForm} layout="vertical" onFinish={pay}>
          <Form.Item name="method" label="Hình thức">
            <Select options={PAY_METHODS} />
          </Form.Item>
          <Form.Item name="amount" label="Số tiền" rules={[{ required: true, message: 'Nhập số tiền' }]}>
            <MoneyInput min={1} max={owed} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="Hủy hóa đơn"
        open={voidOpen}
        onCancel={() => setVoidOpen(false)}
        onOk={() => voidForm.submit()}
        confirmLoading={busy}
        okText="Hủy hóa đơn"
        okButtonProps={{ danger: true }}
        cancelText="Đóng"
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">
          Hóa đơn sẽ được đánh dấu đã hủy. Hoa hồng và điểm tích lũy được trừ lại, tiền mặt đã thu được ghi chi ra sổ quỹ, lịch hẹn mở lại để lập hóa đơn mới.
        </Typography.Paragraph>
        <Form form={voidForm} layout="vertical" onFinish={voidIt}>
          <Form.Item name="reason" label="Lý do" rules={[{ required: true, whitespace: true, message: 'Nhập lý do hủy' }]}>
            <Input.TextArea rows={2} autoFocus />
          </Form.Item>
        </Form>
      </Modal>
    </Drawer>
  )
}
