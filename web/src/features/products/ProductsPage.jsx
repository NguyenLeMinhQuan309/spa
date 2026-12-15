import { useState } from 'react'
import { App, Button, Checkbox, Flex, Form, Input, Modal, Select, Switch, Table } from 'antd'
import { Package as PackageIcon } from 'lucide-react'
import { IconChip } from '../../components/ui'
import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCategories, useCurrentBranch, useProducts } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import CommissionInput from '../../components/CommissionInput'
import { commFrom, commTo } from '../../utils/commission'
import { fmtQty, fmtRate, formatVND } from '../../utils/format'

export default function ProductsPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const manage = useAuth((s) => s.can)('service.manage')
  const { branchId } = useCurrentBranch()
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState(null)
  const [catOpen, setCatOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const [catForm] = Form.useForm()
  const { data: products = [], isFetching } = useProducts(branchId, { includeInactive: true })
  const { data: categories = [] } = useCategories('product')
  const catName = (id) => categories.find((c) => c.id === id)?.name
  const text = q.trim().toLowerCase()
  const shown = products.filter((p) => !text || p.name.toLowerCase().includes(text) || p.sku.toLowerCase().startsWith(text))

  function open(p) {
    setEditing(p)
    form.resetFields()
    form.setFieldsValue(p.id ? { ...p, sell: commFrom(p, 'sell') } : { is_retail: true, cost_price: 0, sale_price: 0 })
  }

  async function save(v) {
    setSaving(true)
    try {
      const { sell, ...rest } = v
      const body = { ...rest, ...commTo('sell', sell), category_id: v.category_id ?? null, unit: v.unit || null, sku: v.sku?.trim() || undefined }
      if (editing.id) await api.patch(`/products/${editing.id}`, body)
      else await api.post('/products', body)
      qc.invalidateQueries({ queryKey: ['products'] })
      qc.invalidateQueries({ queryKey: ['stock'] })
      setEditing(null)
      message.success('Đã lưu sản phẩm')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function toggle(p, is_active) {
    try {
      await api.patch(`/products/${p.id}`, { is_active })
      qc.invalidateQueries({ queryKey: ['products'] })
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  async function addCategory(v) {
    try {
      await api.post('/categories', { kind: 'product', name: v.name })
      qc.invalidateQueries({ queryKey: ['categories'] })
      setCatOpen(false)
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <>
      <Flex gap={8} style={{ marginBottom: 12 }} wrap>
        <Input prefix={<SearchOutlined />} placeholder="Tìm theo tên hoặc mã" value={q} onChange={(e) => setQ(e.target.value)} allowClear style={{ maxWidth: 280 }} />
        <div style={{ flex: 1 }} />
        {manage && (
          <>
            <Button onClick={() => { catForm.resetFields(); setCatOpen(true) }}>Thêm danh mục</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => open({})}>
              Thêm sản phẩm
            </Button>
          </>
        )}
      </Flex>
      <Table
        rowKey="id"
        loading={isFetching}
        dataSource={shown}
        pagination={{ pageSize: 50, hideOnSinglePage: true }}
        scroll={{ x: 900 }}
        onRow={(p) => ({ onClick: () => manage && open(p), style: { cursor: manage ? 'pointer' : undefined, opacity: p.is_active ? 1 : 0.5 } })}
        columns={[
          {
            title: 'Sản phẩm',
            render: (_, p) => (
              <span className="ui-person">
                <IconChip icon={PackageIcon} tone={p.is_retail ? 'teal' : 'sky'} size={36} />
                <span className="ui-person-text">
                  <b>
                    {p.name} {!p.is_retail && <span className="ui-pill neutral no-dot">Nội bộ</span>}
                  </b>
                  <small>{[p.sku, catName(p.category_id)].filter(Boolean).join(' · ') || 'Chưa có mã'}</small>
                </span>
              </span>
            ),
          },
          { title: 'Giá vốn', dataIndex: 'cost_price', align: 'right', render: formatVND },
          { title: 'Giá bán', dataIndex: 'sale_price', align: 'right', render: (v, p) => (p.is_retail ? <span className="ui-money">{formatVND(v)}</span> : '') },
          {
            title: 'Tồn kho',
            dataIndex: 'stock',
            align: 'right',
            render: (v, p) => <span className={`ui-pill ${v <= 0 ? 'danger' : v < 5 ? 'warning' : 'success'}`}>{fmtQty(v)} {p.unit ?? ''}</span>,
          },
          {
            title: 'Hoa hồng',
            align: 'right',
            render: (_, p) => (p.sell_comm_value ? fmtRate(p.sell_comm_type, p.sell_comm_value) : ''),
          },
          {
            title: 'Đang dùng',
            dataIndex: 'is_active',
            width: 90,
            render: (v, p) => <Switch size="small" checked={v} disabled={!manage} onClick={(checked, e) => { e.stopPropagation(); toggle(p, checked) }} />,
          },
        ]}
      />
      <Modal title={editing?.id ? 'Sửa sản phẩm' : 'Thêm sản phẩm'} open={!!editing} onCancel={() => setEditing(null)} onOk={() => form.submit()} confirmLoading={saving} okText="Lưu" destroyOnHidden width={560}>
        <Form form={form} layout="vertical" onFinish={save}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
            <Form.Item name="name" label="Tên sản phẩm" rules={[{ required: true, whitespace: true, message: 'Nhập tên sản phẩm' }]}>
              <Input autoFocus />
            </Form.Item>
            <Form.Item name="sku" label="Mã (để trống tự sinh)">
              <Input />
            </Form.Item>
            <Form.Item name="category_id" label="Danh mục">
              <Select allowClear options={categories.map((c) => ({ value: c.id, label: c.name }))} />
            </Form.Item>
            <Form.Item name="unit" label="Đơn vị tính">
              <Input placeholder="chai, hộp, ml, …" />
            </Form.Item>
            <Form.Item name="cost_price" label="Giá vốn">
              <MoneyInput />
            </Form.Item>
            <Form.Item name="sale_price" label="Giá bán">
              <MoneyInput />
            </Form.Item>
            <Form.Item name="sell" label="Hoa hồng bán" tooltip="% trên tiền thực thu, hoặc số tiền cho mỗi sản phẩm">
              <CommissionInput />
            </Form.Item>
          </div>
          <Form.Item name="is_retail" valuePropName="checked" extra="Bỏ chọn với vật tư chỉ dùng trong dịch vụ (không bán cho khách).">
            <Checkbox>Bán lẻ cho khách</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
      <Modal title="Thêm danh mục sản phẩm" open={catOpen} onCancel={() => setCatOpen(false)} onOk={() => catForm.submit()} okText="Thêm" destroyOnHidden>
        <Form form={catForm} layout="vertical" onFinish={addCategory}>
          <Form.Item name="name" label="Tên danh mục" rules={[{ required: true, whitespace: true, message: 'Nhập tên danh mục' }]}>
            <Input autoFocus placeholder="Mỹ phẩm, Vật tư, …" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
