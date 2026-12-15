import { useState } from 'react'
import { App, Button, Flex, Form, Input, Modal, Switch, Table } from 'antd'
import { BedDouble } from 'lucide-react'
import { IconChip } from '../../components/ui'
import { PlusOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useRooms } from '../../api/hooks'

export default function RoomsPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const { branchId } = useCurrentBranch()
  const [editing, setEditing] = useState(null)
  const [form] = Form.useForm()
  const { data = [], isFetching } = useRooms(branchId, { includeInactive: true })

  async function save(v) {
    try {
      if (editing.id) await api.patch(`/rooms/${editing.id}`, { name: v.name })
      else await api.post('/rooms', { branch_id: branchId, name: v.name })
      qc.invalidateQueries({ queryKey: ['rooms'] })
      setEditing(null)
      message.success('Đã lưu')
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  async function toggle(r, is_active) {
    try {
      await api.patch(`/rooms/${r.id}`, { is_active })
      qc.invalidateQueries({ queryKey: ['rooms'] })
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <>
      <Flex style={{ marginBottom: 12 }}>
        <div style={{ flex: 1 }} />
        <Button type="primary" icon={<PlusOutlined />} onClick={() => { setEditing({}); form.resetFields() }}>
          Thêm phòng / giường
        </Button>
      </Flex>
      <Table
        rowKey="id"
        loading={isFetching}
        dataSource={data}
        pagination={false}
        onRow={(r) => ({ onClick: () => { setEditing(r); form.setFieldsValue(r) }, style: { cursor: 'pointer', opacity: r.is_active ? 1 : 0.5 } })}
        columns={[
          { title: 'Phòng / giường', dataIndex: 'name', render: (n) => <span className="ui-person"><IconChip icon={BedDouble} tone="sky" size={36} /><b>{n}</b></span> },
          {
            title: 'Đang dùng',
            dataIndex: 'is_active',
            width: 100,
            render: (v, r) => <Switch size="small" checked={v} onClick={(checked, e) => { e.stopPropagation(); toggle(r, checked) }} />,
          },
        ]}
      />
      <Modal title={editing?.id ? 'Sửa phòng / giường' : 'Thêm phòng / giường'} open={!!editing} onCancel={() => setEditing(null)} onOk={() => form.submit()} okText="Lưu" destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="name" label="Tên" rules={[{ required: true, whitespace: true, message: 'Nhập tên' }]}>
            <Input autoFocus placeholder="Phòng VIP 1, Giường 3, …" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
