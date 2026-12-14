import { useMemo } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Button, Card, Empty, Flex, Result, Skeleton, Tag, Typography } from 'antd'
import { DollarOutlined, EditOutlined, PhoneOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { APPT_NEXT, APPT_STATUS, PAY_STATUS, dayjs, fmtTime, formatVND, inTz } from '../../utils/format'
import AppointmentForm from '../calendar/AppointmentForm'
import { ACTION_LABEL, CLOSED, useApptActions } from './shared'

function useAppointment(id) {
  return useQuery({
    queryKey: ['appointment', id],
    queryFn: () => api.get(`/appointments/${id}`).then((r) => r.data),
    enabled: !!id,
    retry: (n, e) => e?.response?.status !== 404 && n < 1,
  })
}

/** /admin/appointments/:id — the deep link target of notifications (§10.3, §10.7). */
export function AppointmentDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { tz } = useCurrentBranch()
  const can = useAuth((s) => s.can)
  const { data: a, isLoading, error } = useAppointment(id)
  const { setStatus, busy } = useApptActions()

  if (isLoading) return <Skeleton active style={{ padding: 16 }} />
  if (error || !a) return <Result status="404" title="Không tìm thấy lịch hẹn" extra={<Button onClick={() => navigate('/admin/schedule')}>Về lịch dịch vụ</Button>} />

  const st = APPT_STATUS[a.status]
  const pay = PAY_STATUS[a.payment_status] ?? PAY_STATUS.unpaid
  const closed = CLOSED.includes(a.status)
  const next = can('appointment.update') ? (APPT_NEXT[a.status] ?? []) : []

  return (
    <div className="appt-detail">
      <Card size="small">
        <Flex justify="space-between" align="start" gap={8}>
          <div>
            <Typography.Title level={5} style={{ margin: 0 }}>
              {a.customer_name ?? 'Khách lẻ'}
            </Typography.Title>
            {a.customer_phone && (
              <a href={`tel:${a.customer_phone}`}>
                <PhoneOutlined /> {a.customer_phone}
              </a>
            )}
          </div>
          <Flex vertical gap={4} align="end">
            <Tag color={st.color} style={{ marginInlineEnd: 0 }}>
              {st.label}
            </Tag>
            <Tag color={pay.color} style={{ marginInlineEnd: 0 }}>
              {pay.label}
            </Tag>
          </Flex>
        </Flex>
        <div className="appt-detail-when">
          {inTz(a.starts_at, tz).format('dddd, DD/MM/YYYY')} · {fmtTime(a.starts_at, tz)} – {fmtTime(a.ends_at, tz)}
        </div>
        {a.source && <Typography.Text type="secondary">Nguồn: {a.source}</Typography.Text>}
        {a.note && <div className="appt-detail-note">{a.note}</div>}
      </Card>

      <Card size="small" title="Dịch vụ" style={{ marginTop: 12 }}>
        {a.items.map((i) => (
          <div key={i.id} className="appt-detail-item">
            <Flex justify="space-between">
              <b>{i.service_name}</b>
              <span>{formatVND(i.price)}</span>
            </Flex>
            <div className="sub">
              {fmtTime(i.starts_at, tz)}–{fmtTime(i.ends_at, tz)} · {i.staff_name ?? 'Chưa xếp nhân viên'}
              {i.room_name && ` · ${i.room_name}`}
            </div>
            {i.seller_name && <div className="sub">Tư vấn: {i.seller_name}</div>}
          </div>
        ))}
        <Flex justify="space-between" style={{ marginTop: 8 }}>
          <b>Tổng</b>
          <b>{formatVND(a.total)}</b>
        </Flex>
      </Card>

      <div className="appt-detail-actions">
        {!closed && can('invoice.create') && (
          <Button type="primary" size="large" block icon={<DollarOutlined />} onClick={() => navigate(`/admin/pos?appointment=${a.id}`)}>
            Thanh toán
          </Button>
        )}
        {a.invoice_id && can('invoice.view') && (
          <Button size="large" block onClick={() => navigate(`/admin/invoices?id=${a.invoice_id}`)}>
            Xem hóa đơn
          </Button>
        )}
        {!closed && can('appointment.update') && (
          <Button size="large" block icon={<EditOutlined />} onClick={() => navigate(`/admin/appointments/${a.id}/edit`)}>
            Đổi giờ / sửa
          </Button>
        )}
        <Flex gap={8} wrap>
          {next.map((s) => (
            <Button
              key={s}
              style={{ flex: '1 1 40%' }}
              danger={s === 'cancelled' || s === 'no_show'}
              loading={busy === s}
              onClick={() => setStatus(a, s)}
            >
              {ACTION_LABEL[s]}
            </Button>
          ))}
        </Flex>
      </div>
    </div>
  )
}

/** /admin/appointments/new?start=&staff_id= and /admin/appointments/:id/edit (§10.5). */
export function AppointmentFormPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { branchId, tz } = useCurrentBranch()
  const { data: appt, isLoading } = useAppointment(id)
  const startParam = params.get('start')
  const staffParam = params.get('staff_id')
  const defaults = useMemo(
    () => (startParam ? { start: dayjs(startParam).tz(tz), staff_id: staffParam ?? undefined } : staffParam ? { staff_id: staffParam } : undefined),
    [startParam, staffParam, tz],
  )

  if (id && isLoading) return <Skeleton active style={{ padding: 16 }} />
  if (id && !appt) return <Empty description="Không tìm thấy lịch hẹn" />
  return (
    <div className="appt-form-page">
      <AppointmentForm
        appt={appt}
        defaults={defaults}
        branchId={branchId}
        tz={tz}
        onDone={(saved) => navigate(`/admin/appointments/${saved?.id ?? id}`, { replace: true })}
        onCancel={() => navigate(-1)}
      />
    </div>
  )
}
