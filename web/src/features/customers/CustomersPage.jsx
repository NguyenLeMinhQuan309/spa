import { useEffect, useState } from 'react'
import { App, Button, Checkbox, DatePicker, Flex, Form, Input, Modal, Popconfirm, Select, Table } from 'antd'
import { DeleteOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCustomers } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { dayjs, formatVND } from '../../utils/format'
import CustomerDrawer from './CustomerDrawer'

export default function CustomersPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState(null) // {} = new, customer = edit
  const [viewing, setViewing] = useState(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const { data = [], isFetching } = useCustomers(q, { limit: 200 })

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300)
    return () => clearTimeout(t)
  }, [text])

  function open(c) {
    setEditing(c)
    form.resetFields()
    if (c.id) form.setFieldsValue({ ...c, birthday: c.birthday ? dayjs(c.birthday) : null, photo_consent: !!c.photo_consent_at })
  }

  async function save(v) {
    const body = { ...v, birthday: v.birthday ? v.birthday.format('YYYY-MM-DD') : null }
    setSaving(true)
    try {
      if (editing.id) await api.patch(`/customers/${editing.id}`, body)
      else await api.post('/customers', { ...body, photo_consent: !!v.photo_consent })
      qc.invalidateQueries({ queryKey: ['customers'] })
      setEditing(null)
      message.success('Đã lưu')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function remove(c) {
    try {
      await api.delete(`/customers/${c.id}`)
      qc.invalidateQueries({ queryKey: ['customers'] })
      message.success('Đã xóa khách hàng')
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <>
      <Flex gap={8} style={{ marginBottom: 12 }} wrap>
        <Input prefix={<SearchOutlined />} placeholder="Tìm theo tên, SĐT hoặc mã" value={text} onChange={(e) => setText(e.target.value)} allowClear style={{ maxWidth: 320 }} />
        <div style={{ flex: 1 }} />
        {can('customer.create') && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => open({})}>
            Thêm khách hàng
          </Button>
        )}
      </Flex>
      <Table
        rowKey="id"
        loading={isFetching}
        dataSource={data}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        scroll={{ x: 800 }}
        onRow={(c) => ({ onClick: () => setViewing(c.id), style: { cursor: 'pointer' } })}
        columns={[
          { title: 'Mã', dataIndex: 'code', width: 110 },
          { title: 'Họ tên', dataIndex: 'full_name' },
          { title: 'SĐT', dataIndex: 'phone', width: 130 },
          { title: 'Sinh nhật', dataIndex: 'birthday', width: 110, render: (v) => (v ? dayjs(v).format('DD/MM/YYYY') : '') },
          { title: 'Điểm', dataIndex: 'points', width: 80, align: 'right' },
          { title: 'Số dư thẻ', dataIndex: 'wallet_balance', width: 120, align: 'right', render: (v) => (v ? formatVND(v) : '') },
          { title: 'Ghi chú da', dataIndex: 'skin_note', ellipsis: true },
          {
            width: 48,
            render: (_, c) =>
              can('customer.delete') && (
                <Popconfirm title="Xóa khách hàng này?" okText="Xóa" cancelText="Không" okButtonProps={{ danger: true }} onConfirm={(e) => { e?.stopPropagation(); remove(c) }} onCancel={(e) => e?.stopPropagation()}>
                  <Button type="text" danger icon={<DeleteOutlined />} onClick={(e) => e.stopPropagation()} />
                </Popconfirm>
              ),
          },
        ]}
      />
      {viewing && (
        <CustomerDrawer
          customer={data.find((c) => c.id === viewing)}
          onEdit={can('customer.update') ? open : null}
          onClose={() => setViewing(null)}
        />
      )}
      <Modal title={editing?.id ? `Khách hàng ${editing.code}` : 'Thêm khách hàng'} open={!!editing} onCancel={() => setEditing(null)} onOk={() => form.submit()} confirmLoading={saving} okText="Lưu" destroyOnHidden width={560}>
        <Form form={form} layout="vertical" onFinish={save}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="full_name" label="Họ tên" rules={[{ required: true, whitespace: true, message: 'Nhập họ tên' }]}>
              <Input autoFocus />
            </Form.Item>
            <Form.Item name="phone" label="Số điện thoại">
              <Input />
            </Form.Item>
            <Form.Item name="birthday" label="Ngày sinh">
              <DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="gender" label="Giới tính">
              <Select allowClear options={[{ value: 'Nữ', label: 'Nữ' }, { value: 'Nam', label: 'Nam' }, { value: 'Khác', label: 'Khác' }]} />
            </Form.Item>
            <Form.Item name="source" label="Nguồn khách">
              <Input placeholder="Facebook, giới thiệu, …" />
            </Form.Item>
          </div>
          <Form.Item name="skin_note" label="Tình trạng da / dị ứng / lưu ý">
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item name="photo_consent" valuePropName="checked">
            <Checkbox>Khách đồng ý cho chụp và lưu ảnh</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
