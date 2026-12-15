import { useState } from 'react'
import { App, Button, Flex, Form, Input, Modal, Switch, Table } from 'antd'
import { Person } from '../../components/ui'
import { PlusOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import { formatVND } from '../../utils/format'

export default function StaffPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const manage = useAuth((s) => s.can)('staff.manage')
  const { branchId } = useCurrentBranch()
  const [editing, setEditing] = useState(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const { data = [], isFetching } = useStaff(branchId, { includeInactive: true })

  function open(s) {
    setEditing(s)
    form.resetFields()
    form.setFieldsValue(s.id ? s : { base_salary: 0 })
  }

  async function save(v) {
    setSaving(true)
    try {
      if (editing.id) await api.patch(`/staff/${editing.id}`, v)
      else await api.post('/staff', { ...v, branch_id: branchId })
      qc.invalidateQueries({ queryKey: ['staff'] })
      setEditing(null)
      message.success('Đã lưu nhân viên')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function toggle(s, is_active) {
    try {
      await api.patch(`/staff/${s.id}`, { is_active })
      qc.invalidateQueries({ queryKey: ['staff'] })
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
            Thêm nhân viên
          </Button>
        )}
      </Flex>
      <Table
        rowKey="id"
        loading={isFetching}
        dataSource={data}
        pagination={false}
        onRow={(s) => ({ onClick: () => manage && open(s), style: { cursor: manage ? 'pointer' : undefined, opacity: s.is_active ? 1 : 0.5 } })}
        columns={[
          { title: 'Nhân viên', dataIndex: 'full_name', render: (n, x) => <Person name={n} sub={x.position || 'Chưa có chức vụ'} /> },
          { title: 'SĐT', dataIndex: 'phone' },
          ...(manage ? [{ title: 'Lương cơ bản', dataIndex: 'base_salary', align: 'right', render: (v) => (v != null ? <span className="ui-money">{formatVND(v)}</span> : '') }] : []),
          {
            title: 'Đang làm',
            dataIndex: 'is_active',
            width: 90,
            render: (v, s) => <Switch size="small" checked={v} disabled={!manage} onClick={(checked, e) => { e.stopPropagation(); toggle(s, checked) }} />,
          },
        ]}
      />
      <Modal title={editing?.id ? 'Sửa nhân viên' : 'Thêm nhân viên'} open={!!editing} onCancel={() => setEditing(null)} onOk={() => form.submit()} confirmLoading={saving} okText="Lưu" destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="full_name" label="Họ tên" rules={[{ required: true, whitespace: true, message: 'Nhập họ tên' }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="position" label="Chức vụ">
            <Input placeholder="Kỹ thuật viên, lễ tân, …" />
          </Form.Item>
          <Form.Item name="phone" label="Số điện thoại">
            <Input />
          </Form.Item>
          <Form.Item name="base_salary" label="Lương cơ bản">
            <MoneyInput step={500000} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
