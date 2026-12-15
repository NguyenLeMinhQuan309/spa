import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { App, Button, Descriptions, Drawer, Flex, List } from 'antd'
import { Avatar, Pill } from '../../components/ui'
import { DollarOutlined, EditOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useAuth } from '../../app/auth'
import { APPT_NEXT, APPT_STATUS, PAY_STATUS, fmtTime, formatVND, inTz } from '../../utils/format'

const ACTION_LABEL = {
  confirmed: 'Xác nhận',
  arrived: 'Khách đã đến',
  in_service: 'Bắt đầu làm',
  cancelled: 'Hủy lịch',
  no_show: 'Khách không đến',
}

export default function AppointmentDrawer({ appt, tz, onClose, onEdit }) {
  const { message, modal } = App.useApp()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const [busy, setBusy] = useState(null)

  if (!appt) return <Drawer open={false} />
  const st = APPT_STATUS[appt.status]
  const closed = ['done', 'cancelled', 'no_show'].includes(appt.status)
  const pay = PAY_STATUS[appt.payment_status] ?? PAY_STATUS.unpaid

  async function setStatus(status) {
    const run = async () => {
      setBusy(status)
      try {
        await api.patch(`/appointments/${appt.id}`, { status })
        qc.invalidateQueries({ queryKey: ['appointments'] })
        message.success(`Đã chuyển: ${APPT_STATUS[status].label}`)
        if (status === 'cancelled' || status === 'no_show') onClose()
      } catch (e) {
        message.error(errorMessage(e))
      } finally {
        setBusy(null)
      }
    }
    if (status === 'cancelled' || status === 'no_show') {
      modal.confirm({ title: `${ACTION_LABEL[status]}?`, okText: 'Đồng ý', okButtonProps: { danger: true }, cancelText: 'Không', onOk: run })
    } else run()
  }

  return (
    <Drawer
      open
      onClose={onClose}
      size={420}
      title={
        <Flex align="center" gap={8}>
          Lịch hẹn <Pill color={st.color}>{st.label}</Pill>
          <Pill color={pay.color}>{pay.label}</Pill>
        </Flex>
      }
      footer={
        <Flex wrap gap={8}>
          {can('appointment.update') &&
            (APPT_NEXT[appt.status] ?? []).map((s) => (
              <Button key={s} danger={s === 'cancelled' || s === 'no_show'} loading={busy === s} onClick={() => setStatus(s)}>
                {ACTION_LABEL[s]}
              </Button>
            ))}
          {!closed && can('appointment.update') && (
            <Button icon={<EditOutlined />} onClick={onEdit}>
              Sửa
            </Button>
          )}
          {!closed && can('invoice.create') && (
            <Button type="primary" icon={<DollarOutlined />} onClick={() => navigate(`/admin/pos?appointment=${appt.id}`)}>
              Thanh toán
            </Button>
          )}
          {appt.invoice_id && can('invoice.view') && (
            <Button onClick={() => navigate(appt.invoice_id ? `/admin/invoices?id=${appt.invoice_id}` : '/admin/invoices')}>Xem hóa đơn</Button>
          )}
        </Flex>
      }
    >
      <Descriptions
        column={1}
        size="small"
        bordered
        items={[
          {
            key: 'time',
            label: 'Giờ',
            children: `${inTz(appt.starts_at, tz).format('DD/MM/YYYY')} · ${fmtTime(appt.starts_at, tz)} – ${fmtTime(appt.ends_at, tz)}`,
          },
          {
            key: 'customer',
            label: 'Khách',
            children: appt.customer_name ? `${appt.customer_name}${appt.customer_phone ? ' · ' + appt.customer_phone : ''}` : '—',
          },
          ...(appt.source ? [{ key: 'source', label: 'Nguồn', children: appt.source }] : []),
          ...(appt.note ? [{ key: 'note', label: 'Ghi chú', children: appt.note }] : []),
        ]}
      />
      <List
        style={{ marginTop: 16 }}
        size="small"
        header={<b>Dịch vụ</b>}
        dataSource={appt.items}
        locale={{ emptyText: 'Chưa chọn dịch vụ' }}
        renderItem={(it) => (
          <List.Item extra={<b>{formatVND(it.price)}</b>}>
            <List.Item.Meta
              avatar={<Avatar name={it.staff_name ?? '?'} size={34} />}
              title={it.service_name}
              description={
                <>
                  {fmtTime(it.starts_at, tz)}–{fmtTime(it.ends_at, tz)} · {it.staff_name ?? 'Chưa xếp nhân viên'}
                  {it.room_name && ` · ${it.room_name}`}
                  {it.seller_name && <div>Tư vấn: {it.seller_name}</div>}
                </>
              }
            />
          </List.Item>
        )}
        footer={appt.items.length > 0 && <Flex justify="space-between" align="center"><b>Tổng</b><b className="ui-grad-text">{formatVND(appt.total)}</b></Flex>}
      />
    </Drawer>
  )
}
