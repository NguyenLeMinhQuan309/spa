import { useState } from 'react'
import { App, Button, Flex, Form, Input, InputNumber, Modal, Segmented, Select, Switch, Table } from 'antd'
import { Clock, Sparkles } from 'lucide-react'
import { IconChip, Toolbar } from '../../components/ui'

const CHIP_TONES = ['rose', 'violet', 'teal', 'amber', 'sky', 'green']
import { ExperimentOutlined, PercentageOutlined, PlusOutlined } from '@ant-design/icons'
import MaterialsModal from './MaterialsModal'
import StaffCommissionsModal from './StaffCommissionsModal'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCategories, useServices } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import MoneyInput from '../../components/MoneyInput'
import CommissionInput from '../../components/CommissionInput'
import { commFrom, commTo } from '../../utils/commission'
import { fmtRate, formatVND } from '../../utils/format'

export default function ServicesPage() {
  const [catFilter, setCatFilter] = useState('all')
  const { message } = App.useApp()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const manage = can('service.manage')
  const [editing, setEditing] = useState(null)
  const [catOpen, setCatOpen] = useState(false)
  const [materialsOf, setMaterialsOf] = useState(null)
  const [ratesOf, setRatesOf] = useState(null)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const [catForm] = Form.useForm()
  const { data: services = [], isFetching } = useServices({ includeInactive: true })
  const { data: categories = [] } = useCategories('service')
  const catName = (id) => categories.find((c) => c.id === id)?.name

  function open(s) {
    setEditing(s)
    form.resetFields()
    form.setFieldsValue(s.id ? { ...s, perform: commFrom(s, 'perform'), sell: commFrom(s, 'sell') } : { duration_min: 60 })
  }

  async function save(v) {
    setSaving(true)
    try {
      const { perform, sell, ...rest } = v
      const body = { ...rest, category_id: v.category_id ?? null, ...commTo('perform', perform), ...commTo('sell', sell) }
      if (editing.id) await api.patch(`/services/${editing.id}`, body)
      else await api.post('/services', body)
      qc.invalidateQueries({ queryKey: ['services'] })
      setEditing(null)
      message.success('Đã lưu dịch vụ')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function toggle(s, is_active) {
    try {
      await api.patch(`/services/${s.id}`, { is_active })
      qc.invalidateQueries({ queryKey: ['services'] })
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  async function addCategory(v) {
    try {
      await api.post('/categories', { kind: 'service', name: v.name })
      qc.invalidateQueries({ queryKey: ['categories'] })
      setCatOpen(false)
      message.success('Đã thêm danh mục')
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <>
      <Toolbar
        extra={
          manage && (
            <>
              <Button onClick={() => { catForm.resetFields(); setCatOpen(true) }}>Thêm danh mục</Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={() => open({})}>
                Thêm dịch vụ
              </Button>
            </>
          )
        }
      >
        {categories.length > 0 && (
          <Segmented
            value={catFilter}
            onChange={setCatFilter}
            options={[{ value: 'all', label: `Tất cả (${services.length})` }, ...categories.map((c) => ({ value: c.id, label: `${c.name} (${services.filter((x) => x.category_id === c.id).length})` }))]}
            style={{ maxWidth: '100%', overflowX: 'auto' }}
          />
        )}
      </Toolbar>
      <Table
        rowKey="id"
        loading={isFetching}
        dataSource={catFilter === 'all' ? services : services.filter((x) => x.category_id === catFilter)}
        pagination={false}
        scroll={{ x: 700 }}
        onRow={(s) => ({ onClick: () => manage && open(s), style: { cursor: manage ? 'pointer' : undefined, opacity: s.is_active ? 1 : 0.5 } })}
        columns={[
          {
            title: 'Dịch vụ',
            dataIndex: 'name',
            render: (n, x) => (
              <span className="ui-person">
                <IconChip icon={Sparkles} tone={CHIP_TONES[(categories.findIndex((c) => c.id === x.category_id) + 1) % CHIP_TONES.length]} size={36} />
                <span className="ui-person-text">
                  <b>{n}</b>
                  <small>{catName(x.category_id) || 'Chưa phân loại'}</small>
                </span>
              </span>
            ),
          },
          { title: 'Giá', dataIndex: 'price', align: 'right', render: (v) => <span className="ui-money">{formatVND(v)}</span> },
          { title: 'Thời lượng', dataIndex: 'duration_min', align: 'right', render: (v) => <span className="ui-pill neutral no-dot"><Clock size={12} /> {v} phút</span> },
          { title: 'HH làm', align: 'right', render: (_, s) => fmtRate(s.perform_comm_type, s.perform_comm_value) },
          { title: 'HH tư vấn', align: 'right', render: (_, s) => fmtRate(s.sell_comm_type, s.sell_comm_value) },
          {
            title: 'Đang bán',
            dataIndex: 'is_active',
            width: 90,
            render: (v, s) => <Switch size="small" checked={v} disabled={!manage} onClick={(checked, e) => { e.stopPropagation(); toggle(s, checked) }} />,
          },
          {
            title: 'Thiết lập',
            width: 200,
            render: (_, s) => (
              <Flex gap={4}>
                <Button size="small" icon={<ExperimentOutlined />} onClick={(e) => { e.stopPropagation(); setMaterialsOf(s) }}>
                  Vật tư
                </Button>
                <Button size="small" icon={<PercentageOutlined />} onClick={(e) => { e.stopPropagation(); setRatesOf(s) }}>
                  HH riêng
                </Button>
              </Flex>
            ),
          },
        ]}
      />
      <Modal title={editing?.id ? 'Sửa dịch vụ' : 'Thêm dịch vụ'} open={!!editing} onCancel={() => setEditing(null)} onOk={() => form.submit()} confirmLoading={saving} okText="Lưu" destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="name" label="Tên dịch vụ" rules={[{ required: true, whitespace: true, message: 'Nhập tên dịch vụ' }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="category_id" label="Danh mục">
            <Select allowClear options={categories.map((c) => ({ value: c.id, label: c.name }))} />
          </Form.Item>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="price" label="Giá" rules={[{ required: true, message: 'Nhập giá' }]}>
              <MoneyInput />
            </Form.Item>
            <Form.Item name="duration_min" label="Thời lượng (phút)" rules={[{ required: true, message: 'Nhập thời lượng' }]}>
              <InputNumber min={5} max={720} step={5} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="perform" label="Hoa hồng làm dịch vụ" tooltip="Cho nhân viên thực hiện; % tính trên tiền thực thu của dòng">
              <CommissionInput />
            </Form.Item>
            <Form.Item name="sell" label="Hoa hồng tư vấn bán" tooltip="Cho nhân viên tư vấn / bán dịch vụ">
              <CommissionInput />
            </Form.Item>
          </div>
        </Form>
      </Modal>
      {ratesOf && <StaffCommissionsModal service={ratesOf} editable={manage} onClose={() => setRatesOf(null)} />}
      {materialsOf && <MaterialsModal service={materialsOf} editable={manage} onClose={() => setMaterialsOf(null)} />}
      <Modal title="Thêm danh mục dịch vụ" open={catOpen} onCancel={() => setCatOpen(false)} onOk={() => catForm.submit()} okText="Thêm" destroyOnHidden>
        <Form form={catForm} layout="vertical" onFinish={addCategory}>
          <Form.Item name="name" label="Tên danh mục" rules={[{ required: true, whitespace: true, message: 'Nhập tên danh mục' }]}>
            <Input autoFocus placeholder="Chăm sóc da, Massage, Nail, …" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
