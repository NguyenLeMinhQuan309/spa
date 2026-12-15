import { useState } from 'react'
import { App, Button, DatePicker, Flex, Form, Input, Modal, Radio, Select, Table } from 'antd'
import { ArrowDownToLine, ArrowUpFromLine, Landmark, Wallet } from 'lucide-react'
import { StatCard, Stagger } from '../../components/ui'
import { MinusOutlined, PlusOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import { PAY_METHODS, cashCategory, dayjs, fmtDateTime, formatVND, payLabel, toApi } from '../../utils/format'

const OUT_CATEGORIES = ['salary', 'rent', 'utilities', 'purchase', 'other']
const METHODS = PAY_METHODS.filter((m) => m.value !== 'wallet')

/** Cash book (sổ quỹ) of the current branch: every non-wallet payment, by method. */
export default function CashbookPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const manage = useAuth((s) => s.can)('cashbook.manage')
  const { branchId, tz } = useCurrentBranch()
  const [range, setRange] = useState(() => [dayjs().tz(tz), dayjs().tz(tz)])
  const [adding, setAdding] = useState(null) // 'in' | 'out'
  const [method, setMethod] = useState(null) // null = every method
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const from = dayjs.tz(range[0].format('YYYY-MM-DD'), tz)
  const to = dayjs.tz(range[1].format('YYYY-MM-DD'), tz).add(1, 'day')
  const { data, isFetching } = useQuery({
    queryKey: ['cashbook', branchId, toApi(from), toApi(to), method],
    queryFn: () =>
      api.get('/cashbook', { params: { branch_id: branchId, from: toApi(from), to: toApi(to), method: method ?? undefined } }).then((r) => r.data),
    enabled: !!branchId,
  })

  function open(kind) {
    setAdding(kind)
    form.resetFields()
    form.setFieldsValue({ kind, method: method ?? 'cash', category: kind === 'in' ? 'Thu khác' : 'other' })
  }

  async function save(v) {
    setSaving(true)
    try {
      await api.post('/cashbook', { ...v, branch_id: branchId })
      qc.invalidateQueries({ queryKey: ['cashbook'] })
      setAdding(null)
      message.success('Đã ghi sổ quỹ')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const kind = Form.useWatch('kind', form)
  const categoryOptions = (kind === 'in' ? ['Thu khác'] : OUT_CATEGORIES).map((c) => ({ value: c, label: cashCategory(c) }))

  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <DatePicker.RangePicker value={range} onChange={(v) => v && setRange(v)} format="DD/MM/YYYY" allowClear={false} />
        <Select style={{ width: 170 }} allowClear placeholder="Mọi hình thức" value={method} onChange={(v) => setMethod(v ?? null)} options={METHODS} />
        <div style={{ flex: 1 }} />
        {manage && (
          <>
            <Button icon={<PlusOutlined />} onClick={() => open('in')}>
              Phiếu thu
            </Button>
            <Button icon={<MinusOutlined />} danger onClick={() => open('out')}>
              Phiếu chi
            </Button>
          </>
        )}
      </Flex>
      <Stagger className="ui-stats cus-stats">
        <StatCard icon={Landmark} tone="sky" label="Tồn đầu kỳ" value={formatVND(data?.opening ?? 0)} />
        <StatCard icon={ArrowDownToLine} tone="green" label="Tổng thu" value={<span className="ui-money pos">{formatVND(data?.total_in ?? 0)}</span>} />
        <StatCard icon={ArrowUpFromLine} tone="rose" label="Tổng chi" value={<span className="ui-money neg">{formatVND(data?.total_out ?? 0)}</span>} />
        <StatCard icon={Wallet} tone="violet" label="Tồn cuối kỳ" value={formatVND(data?.closing ?? 0)} />
      </Stagger>
      {!method && data?.by_method?.length > 1 && (
        <Flex wrap gap={8} style={{ marginBottom: 12 }}>
          {data.by_method.map((m) => (
            <button type="button" key={m.method} className="cb-method" onClick={() => setMethod(m.method)}>
              <b>{payLabel(m.method)}</b>
              <span className="ui-money pos">+{formatVND(m.total_in)}</span>
              {m.total_out > 0 && <span className="ui-money neg">−{formatVND(m.total_out)}</span>}
            </button>
          ))}
        </Flex>
      )}
      <Table
        rowKey="id"
        size="middle"
        loading={isFetching}
        dataSource={data?.entries ?? []}
        pagination={{ pageSize: 100, hideOnSinglePage: true }}
        scroll={{ x: 760 }}
        columns={[
          { title: 'Thời gian', dataIndex: 'created_at', width: 150, render: (v) => fmtDateTime(v, tz) },
          { title: 'Loại', dataIndex: 'kind', width: 80, render: (k) => (k === 'in' ? <span className="ui-pill success">Thu</span> : <span className="ui-pill danger">Chi</span>) },
          { title: 'Hình thức', dataIndex: 'method', width: 120, render: (m) => payLabel(m ?? 'cash') },
          { title: 'Khoản mục', dataIndex: 'category', render: cashCategory },
          { title: 'Diễn giải', dataIndex: 'note' },
          {
            title: 'Số tiền',
            dataIndex: 'amount',
            align: 'right',
            render: (v, e) => <span className={`ui-money ${e.kind === 'in' ? 'pos' : 'neg'}`}>{e.kind === 'in' ? '+' : '−'}{formatVND(v)}</span>,
          },
          { title: 'Người lập', dataIndex: 'created_by_name' },
        ]}
      />
      <Modal title={adding === 'in' ? 'Phiếu thu' : 'Phiếu chi'} open={!!adding} onCancel={() => setAdding(null)} onOk={() => form.submit()} confirmLoading={saving} okText="Ghi sổ" destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="kind" label="Loại">
            <Radio.Group options={[{ value: 'in', label: 'Thu' }, { value: 'out', label: 'Chi' }]} optionType="button" />
          </Form.Item>
          <Form.Item name="amount" label="Số tiền" rules={[{ required: true, message: 'Nhập số tiền' }]}>
            <MoneyInput autoFocus min={1} />
          </Form.Item>
          <Form.Item name="method" label="Hình thức">
            <Select options={METHODS} />
          </Form.Item>
          <Form.Item name="category" label="Khoản mục" rules={[{ required: true, message: 'Chọn khoản mục' }]}>
            <Select options={categoryOptions} />
          </Form.Item>
          <Form.Item name="note" label="Diễn giải">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
