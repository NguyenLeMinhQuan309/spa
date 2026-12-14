import { useState } from 'react'
import { App, Button, Empty, Flex, Modal, Select, Table, Typography } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useStaff } from '../../api/hooks'
import CommissionInput from '../../components/CommissionInput'
import { commFrom, commTo } from '../../utils/commission'
import { fmtRate } from '../../utils/format'
import { uuid } from '../../utils/uuid'

/**
 * Per-staff commission overrides for one service (§11). An empty rate
 * falls back to the service's own rate.
 */
export default function StaffCommissionsModal({ service, editable, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const { branchId } = useCurrentBranch()
  const { data: staff = [] } = useStaff(branchId)
  const [rows, setRows] = useState(null) // null = not edited yet
  const [saving, setSaving] = useState(false)
  const { data: current = [], isLoading } = useQuery({
    queryKey: ['staff-commissions', service.id],
    queryFn: () => api.get(`/services/${service.id}/staff-commissions`).then((r) => r.data),
  })
  const list =
    rows ??
    current.map((o) => ({ key: o.staff_id, staff_id: o.staff_id, staff_name: o.staff_name, perform: commFrom(o, 'perform'), sell: commFrom(o, 'sell') }))
  const edit = (fn) => setRows(fn(list))
  const taken = new Set(list.map((r) => r.staff_id))
  const nameOf = (r) => staff.find((s) => s.id === r.staff_id)?.full_name ?? r.staff_name

  async function save() {
    const body = list
      .filter((r) => r.staff_id && (r.perform || r.sell))
      .map((r) => ({ staff_id: r.staff_id, ...commTo('perform', r.perform, { nullable: true }), ...commTo('sell', r.sell, { nullable: true }) }))
    setSaving(true)
    try {
      await api.put(`/services/${service.id}/staff-commissions`, body)
      qc.invalidateQueries({ queryKey: ['staff-commissions'] })
      message.success('Đã lưu hoa hồng riêng')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={`Hoa hồng riêng · ${service.name}`}
      open
      onCancel={onClose}
      onOk={save}
      okText="Lưu"
      okButtonProps={{ disabled: !editable }}
      confirmLoading={saving}
      loading={isLoading}
      width={760}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        Mặc định: làm {fmtRate(service.perform_comm_type, service.perform_comm_value)}, tư vấn {fmtRate(service.sell_comm_type, service.sell_comm_value)}.
        Để trống một ô thì nhân viên đó hưởng mức mặc định.
      </Typography.Paragraph>
      {list.length === 0 ? (
        <Empty description="Chưa có mức riêng" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      ) : (
        <Table
          size="small"
          rowKey="key"
          pagination={false}
          dataSource={list}
          columns={[
            {
              title: 'Nhân viên',
              width: 200,
              render: (_, r) =>
                r.staff_id && !rows ? (
                  nameOf(r)
                ) : (
                  <Select
                    style={{ width: '100%' }}
                    size="small"
                    value={r.staff_id}
                    placeholder="Chọn nhân viên"
                    disabled={!editable}
                    showSearch={{ optionFilterProp: 'label' }}
                    options={staff.filter((s) => s.id === r.staff_id || !taken.has(s.id)).map((s) => ({ value: s.id, label: s.full_name }))}
                    onChange={(v) => edit((l) => l.map((x) => (x.key === r.key ? { ...x, staff_id: v } : x)))}
                  />
                ),
            },
            {
              title: 'Làm dịch vụ',
              render: (_, r) => (
                <CommissionInput size="small" allowEmpty placeholder="mặc định" value={r.perform} onChange={(v) => edit((l) => l.map((x) => (x.key === r.key ? { ...x, perform: v } : x)))} />
              ),
            },
            {
              title: 'Tư vấn bán',
              render: (_, r) => (
                <CommissionInput size="small" allowEmpty placeholder="mặc định" value={r.sell} onChange={(v) => edit((l) => l.map((x) => (x.key === r.key ? { ...x, sell: v } : x)))} />
              ),
            },
            {
              width: 36,
              render: (_, r) =>
                editable && <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => edit((l) => l.filter((x) => x.key !== r.key))} />,
            },
          ]}
        />
      )}
      {editable && (
        <Flex style={{ marginTop: 8 }}>
          <Button icon={<PlusOutlined />} onClick={() => edit((l) => [...l, { key: uuid(), staff_id: undefined, perform: null, sell: null }])}>
            Thêm nhân viên
          </Button>
        </Flex>
      )}
    </Modal>
  )
}
