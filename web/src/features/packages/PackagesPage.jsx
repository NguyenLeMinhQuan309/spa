import { useState } from 'react'
import { App, Button, Flex, Form, Input, InputNumber, Modal, Select, Switch, Table, Tag } from 'antd'
import { Gift } from 'lucide-react'
import { IconChip } from '../../components/ui'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { usePackages, useServices } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import CommissionInput from '../../components/CommissionInput'
import { commFrom, commTo } from '../../utils/commission'
import { fmtRate, formatVND } from '../../utils/format'

/** Package templates (gói liệu trình) sold at the POS. */
export default function PackagesPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const manage = useAuth((s) => s.can)('service.manage')
  const [editing, setEditing] = useState(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const { data: packages = [], isFetching } = usePackages({ includeInactive: true })
  const { data: services = [] } = useServices()
  const items = Form.useWatch('items', form) ?? []
  const listValue = items.reduce((s, it) => s + (services.find((x) => x.id === it?.service_id)?.price ?? 0) * (it?.sessions || 0), 0)

  function open(p) {
    setEditing(p)
    form.resetFields()
    form.setFieldsValue(
      p.id
        ? { ...p, sell: commFrom(p, 'sell'), items: p.items.map(({ service_id, sessions }) => ({ service_id, sessions })) }
        : { items: [{ sessions: 10 }], validity_days: 180 },
    )
  }

  async function save(v) {
    setSaving(true)
    try {
      const { sell, ...rest } = v
      const body = { ...rest, ...commTo('sell', sell), validity_days: v.validity_days || null }
      if (editing.id) await api.patch(`/packages/${editing.id}`, body)
      else await api.post('/packages', body)
      qc.invalidateQueries({ queryKey: ['packages'] })
      setEditing(null)
      message.success('Đã lưu liệu trình')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function toggle(p, is_active) {
    try {
      await api.patch(`/packages/${p.id}`, { is_active })
      qc.invalidateQueries({ queryKey: ['packages'] })
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <>
      <Flex style={{ marginBottom: 12 }}>
        <div style={{ flex: 1 }} />
        {manage && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => open({})}>
            Thêm liệu trình
          </Button>
        )}
      </Flex>
      <Table
        rowKey="id"
        loading={isFetching}
        dataSource={packages}
        pagination={false}
        scroll={{ x: 700 }}
        onRow={(p) => ({ onClick: () => manage && open(p), style: { cursor: manage ? 'pointer' : undefined, opacity: p.is_active ? 1 : 0.5 } })}
        columns={[
          {
            title: 'Liệu trình',
            dataIndex: 'name',
            render: (n, p) => (
              <span className="ui-person">
                <IconChip icon={Gift} tone="violet" size={36} />
                <span className="ui-person-text">
                  <b>{n}</b>
                  <small>{p.items.reduce((a, i) => a + i.sessions, 0)} buổi</small>
                </span>
              </span>
            ),
          },
          {
            title: 'Gồm',
            render: (_, p) => (
              <Flex wrap gap={4}>
                {p.items.map((i) => (
                  <span key={i.service_id} className="ui-pill violet no-dot">
                    {i.sessions} × {i.service_name}
                  </span>
                ))}
              </Flex>
            ),
          },
          { title: 'Giá bán', dataIndex: 'price', align: 'right', render: (v) => <span className="ui-money">{formatVND(v)}</span> },
          { title: 'HH bán', align: 'right', render: (_, p) => (p.sell_comm_value ? fmtRate(p.sell_comm_type, p.sell_comm_value) : '') },
          { title: 'Hạn dùng', dataIndex: 'validity_days', render: (v) => (v ? `${v} ngày` : 'Không giới hạn') },
          {
            title: 'Đang bán',
            dataIndex: 'is_active',
            width: 90,
            render: (v, p) => <Switch size="small" checked={v} disabled={!manage} onClick={(checked, e) => { e.stopPropagation(); toggle(p, checked) }} />,
          },
        ]}
      />
      <Modal title={editing?.id ? 'Sửa liệu trình' : 'Thêm liệu trình'} open={!!editing} onCancel={() => setEditing(null)} onOk={() => form.submit()} confirmLoading={saving} okText="Lưu" destroyOnHidden width={600}>
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="name" label="Tên liệu trình" rules={[{ required: true, whitespace: true, message: 'Nhập tên' }]}>
            <Input autoFocus placeholder="Liệu trình 10 buổi chăm sóc da" />
          </Form.Item>
          <Form.List name="items">
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name }) => (
                  <Flex key={key} gap={8} align="start">
                    <Form.Item name={[name, 'service_id']} rules={[{ required: true, message: 'Chọn dịch vụ' }]} style={{ flex: 1 }}>
                      <Select placeholder="Dịch vụ" showSearch={{ optionFilterProp: 'label' }} options={services.map((s) => ({ value: s.id, label: s.name }))} />
                    </Form.Item>
                    <Form.Item name={[name, 'sessions']} rules={[{ required: true, message: 'Số buổi' }]} style={{ width: 130 }}>
                      <InputNumber min={1} max={1000} suffix="buổi" style={{ width: '100%' }} />
                    </Form.Item>
                    <Button icon={<DeleteOutlined />} onClick={() => remove(name)} disabled={fields.length === 1} />
                  </Flex>
                ))}
                <Button icon={<PlusOutlined />} onClick={() => add({ sessions: 1 })} style={{ marginBottom: 16 }}>
                  Thêm dịch vụ
                </Button>
              </>
            )}
          </Form.List>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="price" label="Giá bán" rules={[{ required: true, message: 'Nhập giá' }]} extra={listValue ? `Giá lẻ: ${formatVND(listValue)}` : null}>
              <MoneyInput />
            </Form.Item>
            <Form.Item name="validity_days" label="Hạn dùng (ngày)" extra="Để trống nếu không giới hạn">
              <InputNumber min={1} max={3650} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="sell" label="Hoa hồng bán" tooltip="Trả một lần khi bán gói. Người làm từng buổi hưởng hoa hồng làm dịch vụ trên giá trị buổi (giá gói ÷ số buổi).">
              <CommissionInput />
            </Form.Item>
          </div>
          {editing?.id && <Tag color="blue">Thay đổi chỉ áp dụng cho các lần bán sau; khách đã mua giữ nguyên số buổi.</Tag>}
        </Form>
      </Modal>
    </>
  )
}
