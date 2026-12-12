import { useEffect, useState } from 'react'
import { App, Button, Form, Input, Modal, Select, Space } from 'antd'
import { UserAddOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../api/client'
import { useCustomers } from '../api/hooks'

const label = (c) => `${c.full_name}${c.phone ? ' · ' + c.phone : ''}`

/**
 * Select a customer by phone or name, or create one on the spot.
 * `onChange(id, customer)`; `selected` is the current customer object (for its label).
 */
export default function CustomerPicker({ value, onChange, selected, allowClear = true, style }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [form] = Form.useForm()
  const { data = [], isFetching } = useCustomers(q)

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250)
    return () => clearTimeout(t)
  }, [text])

  const list = selected && !data.some((c) => c.id === selected.id) ? [selected, ...data] : data
  const options = list.map((c) => ({ value: c.id, label: label(c), customer: c }))

  async function create(v) {
    try {
      const r = await api.post('/customers', v)
      qc.invalidateQueries({ queryKey: ['customers'] })
      onChange?.(r.data.id, r.data)
      setAdding(false)
      form.resetFields()
      message.success('Đã thêm khách hàng')
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <>
      <Space.Compact style={{ width: '100%', ...style }}>
        <Select
          style={{ width: '100%' }}
          placeholder="Tìm khách theo SĐT hoặc tên"
          value={value ?? undefined}
          allowClear={allowClear}
          loading={isFetching}
          showSearch={{ filterOption: false, onSearch: setText }}
          options={options}
          onChange={(id, opt) => onChange?.(id ?? null, opt?.customer ?? null)}
          notFoundContent={q ? 'Không tìm thấy — bấm nút bên cạnh để thêm' : null}
        />
        <Button
          icon={<UserAddOutlined />}
          title="Thêm khách mới"
          onClick={() => {
            const digits = /^[\d\s.+-]+$/.test(text)
            form.setFieldsValue(digits ? { phone: text, full_name: '' } : { full_name: text, phone: '' })
            setAdding(true)
          }}
        />
      </Space.Compact>
      <Modal title="Thêm khách hàng" open={adding} onCancel={() => setAdding(false)} onOk={() => form.submit()} okText="Thêm" destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={create}>
          <Form.Item name="full_name" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="phone" label="Số điện thoại">
            <Input />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
