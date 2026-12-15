import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { App, Button, Card, Popconfirm, Skeleton } from 'antd'
import { CalendarHeart } from 'lucide-react'
import { EmptyState, Pill } from '../../components/ui'
import { MapPin } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../api/client'
import { APPT_STATUS, formatVND, inTz } from '../../utils/format'
import { capi, forgetBooking, savedBookings } from './customerApi'
import { useShop } from './shop'

const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

/** Bookings made from this device, read with their manage tokens. */
export default function MyPage() {
  const { tenantId, info } = useShop()
  const navigate = useNavigate()
  const [now] = useState(() => Date.now())
  const { data = [], isLoading } = useQuery({
    queryKey: ['my-bookings', tenantId],
    queryFn: async () => {
      const saved = savedBookings(tenantId)
      const rows = await Promise.all(
        saved.map(({ id, token }) =>
          capi
            .get(`/public/${tenantId}/appointments/${id}`, { headers: { 'X-Booking-Token': token } })
            .then((r) => ({ ...r.data, token }))
            .catch((e) => {
              // Gone (or token no longer valid): stop asking for it.
              if (e?.response?.status === 404) forgetBooking(tenantId, id)
              return null
            }),
        ),
      )
      return rows.filter(Boolean).sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at))
    },
  })

  if (isLoading) return <Skeleton active />
  if (!data.length)
    return (
      <EmptyState
        icon={CalendarHeart}
        title="Chưa có lịch hẹn"
        text="Lịch bạn đặt từ máy này sẽ hiện ở đây."
        action={
          <Button type="primary" onClick={() => navigate(`/book/${tenantId}`)}>
            Đặt lịch ngay
          </Button>
        }
      />
    )

  const open = (a) => ['booked', 'confirmed', 'arrived', 'in_service'].includes(a.status)
  const upcoming = data.filter((a) => open(a) && new Date(a.ends_at).getTime() > now).reverse()
  const past = data.filter((a) => !upcoming.includes(a))
  const card = (a) => <Booking key={a.id} a={a} info={info} tenantId={tenantId} now={now} open={open(a)} />

  return (
    <div className="bk-me">
      {upcoming.length > 0 && <h3 className="bk-h">Sắp tới</h3>}
      {upcoming.map(card)}
      {past.length > 0 && <h3 className="bk-h">Trước đây</h3>}
      {past.map(card)}
      <p className="bk-muted" style={{ textAlign: 'center', marginTop: 16 }}>
        Chỉ hiện các lịch đặt online từ máy này. Lịch khác vui lòng liên hệ cửa hàng.
      </p>
    </div>
  )
}

function Booking({ a, info, tenantId, now, open }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const tz = info.branches.find((b) => b.id === a.branch_id)?.timezone
  const start = inTz(a.starts_at, tz)
  const st = APPT_STATUS[a.status] ?? { label: a.status }

  async function cancel() {
    try {
      await capi.post(`/public/${tenantId}/appointments/${a.id}/cancel`, null, { headers: { 'X-Booking-Token': a.token } })
      message.success('Đã hủy lịch hẹn')
      qc.invalidateQueries({ queryKey: ['my-bookings'] })
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <Card size="small" className="bk-appt">
      <div className="bk-appt-head">
        <div className="bk-when">
          {start.format('HH:mm')} · {WEEKDAY[start.day()]} {start.format('DD/MM/YYYY')}
        </div>
        <Pill color={st.color}>{st.label}</Pill>
      </div>
      <div className="bk-muted">
        <MapPin size={14} /> {a.branch_name}
      </div>
      <ul>
        {a.items.map((it, i) => (
          <li key={i}>
            <span>
              {it.service_name}
              {it.staff_name ? <span className="bk-muted"> · {it.staff_name}</span> : null}
            </span>
            <span>{formatVND(it.price)}</span>
          </li>
        ))}
      </ul>
      {a.note && <div className="bk-muted">Ghi chú: {a.note}</div>}
      {open && new Date(a.starts_at).getTime() > now && (
        <div className="bk-appt-foot">
          {a.can_cancel ? (
            <Popconfirm title="Hủy lịch hẹn này?" okText="Hủy lịch" cancelText="Không" onConfirm={cancel}>
              <Button danger size="small">
                Hủy lịch
              </Button>
            </Popconfirm>
          ) : (
            <span className="bk-muted">
              Cần đổi hoặc hủy? Gọi {a.branch_phone ? <a href={`tel:${a.branch_phone}`}>{a.branch_phone}</a> : 'cửa hàng'}
            </span>
          )}
        </div>
      )}
    </Card>
  )
}
