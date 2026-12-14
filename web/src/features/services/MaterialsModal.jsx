import { useState } from 'react'
import { App, Button, Empty, Flex, InputNumber, Modal, Select, Typography } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useProducts } from '../../api/hooks'
import { uuid } from '../../utils/uuid'

/** Bill of materials (định mức vật tư) used up by one session of a service. */
export default function MaterialsModal({ service, editable, onClose }) {
  const { message } = App.useApp()
  const [rows, setRows] = useState(null) // null = not edited yet: show the server's list
  const [saving, setSaving] = useState(false)
  const { data: products = [] } = useProducts(null)
  const { data: current = [], isLoading } = useQuery({
    queryKey: ['materials', service.id],
    queryFn: () => api.get(`/services/${service.id}/materials`).then((r) => r.data),
  })
  const list = rows ?? current.map((m) => ({ key: m.product_id, product_id: m.product_id, quantity: m.quantity }))
  const unit = (id) => products.find((p) => p.id === id)?.unit ?? ''
  const edit = (fn) => setRows(fn(list))

  async function save() {
    const items = list.filter((r) => r.product_id && r.quantity > 0).map(({ product_id, quantity }) => ({ product_id, quantity }))
    setSaving(true)
    try {
      await api.put(`/services/${service.id}/materials`, items)
      message.success('Đã lưu định mức')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={`Định mức vật tư · ${service.name}`}
      open
      onCancel={onClose}
      onOk={save}
      okText="Lưu"
      okButtonProps={{ disabled: !editable }}
      confirmLoading={saving}
      loading={isLoading}
      width={560}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">Mỗi lần làm dịch vụ, kho tự trừ số vật tư này khi thanh toán.</Typography.Paragraph>
      {list.length === 0 && <Empty description="Chưa có vật tư" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      <Flex vertical gap={8}>
        {list.map((r) => (
          <Flex key={r.key} gap={8}>
            <Select
              style={{ flex: 1 }}
              placeholder="Vật tư / sản phẩm"
              disabled={!editable}
              value={r.product_id ?? undefined}
              showSearch={{ optionFilterProp: 'label' }}
              options={products.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))}
              onChange={(v) => edit((l) => l.map((x) => (x.key === r.key ? { ...x, product_id: v } : x)))}
            />
            <InputNumber
              style={{ width: 140 }}
              min={0.001}
              step={0.1}
              disabled={!editable}
              value={r.quantity}
              suffix={unit(r.product_id)}
              onChange={(v) => edit((l) => l.map((x) => (x.key === r.key ? { ...x, quantity: v } : x)))}
            />
            {editable && <Button icon={<DeleteOutlined />} onClick={() => edit((l) => l.filter((x) => x.key !== r.key))} />}
          </Flex>
        ))}
        {editable && (
          <Button icon={<PlusOutlined />} onClick={() => edit((l) => [...l, { key: uuid(), product_id: null, quantity: 1 }])}>
            Thêm vật tư
          </Button>
        )}
      </Flex>
    </Modal>
  )
}
