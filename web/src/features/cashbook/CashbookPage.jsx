import { useState } from 'react'
import { App, Button, DatePicker, Flex, Form, Input, Modal, Radio, Select, Statistic, Table, Tag } from 'antd'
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
      <Flex wrap gap={32} style={{ marginBottom: 12, background: '#fff', padding: '12px 16px', borderRadius: 8 }}>
        <Statistic title="Tồn đầu kỳ" value={data?.opening ?? 0} formatter={formatVND} />
        <Statistic title="Tổng thu" value={data?.total_in ?? 0} formatter={formatVND} styles={{ content: { color: '#389e0d' } }} />
        <Statistic title="Tổng chi" value={data?.total_out ?? 0} formatter={formatVND} styles={{ content: { color: '#cf1322' } }} />
        <Statistic title="Tồn cuối kỳ" value={data?.closing ?? 0} formatter={formatVND} />
      </Flex>
      {!method && data?.by_method?.length > 1 && (
        <Flex wrap gap={8} style={{ marginBottom: 12 }}>
          {data.by_method.map((m) => (
            <Tag key={m.method} style={{ padding: '4px 8px', cursor: 'pointer' }} onClick={() => setMethod(m.method)}>
              <b>{payLabel(m.method)}</b>: <span style={{ color: '#389e0d' }}>+{formatVND(m.total_in)}</span>
              {m.total_out > 0 && <span style={{ color: '#cf1322' }}> −{formatVND(m.total_out)}</span>}
            </Tag>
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
          { title: 'Loại', dataIndex: 'kind', width: 80, render: (k) => (k === 'in' ? <Tag color="green">Thu</Tag> : <Tag color="red">Chi</Tag>) },
          { title: 'Hình thức', dataIndex: 'method', width: 120, render: (m) => payLabel(m ?? 'cash') },
          { title: 'Khoản mục', dataIndex: 'category', render: cashCategory },
          { title: 'Diễn giải', dataIndex: 'note' },
          {
            title: 'Số tiền',
            dataIndex: 'amount',
            align: 'right',
            render: (v, e) => <b style={{ color: e.kind === 'in' ? '#389e0d' : '#cf1322' }}>{e.kind === 'in' ? '+' : '−'}{formatVND(v)}</b>,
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
