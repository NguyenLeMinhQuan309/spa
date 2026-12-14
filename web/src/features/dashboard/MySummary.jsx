import { useNavigate } from 'react-router-dom'
import { Button, Card, Empty, Skeleton, Tag } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { useCurrentBranch, useMyOverview } from '../../api/hooks'
import { APPT_STATUS, dayjs, fmtTime, formatVND } from '../../utils/format'

const get = (url, params) => api.get(url, { params }).then((r) => r.data)

/**
 * "Tổng quan" for staff without report access: their own day (services
 * they perform today) and this month's commission, instead of shop figures.
 */
export default function MySummary() {
  const navigate = useNavigate()
  const { tz } = useCurrentBranch()
  const { data: o, isLoading } = useMyOverview()
  const staffId = o?.staff?.id
  const today = dayjs().tz(tz).startOf('day')
  const { data: appts = [] } = useQuery({
    queryKey: ['appointments', 'mine', today.format('YYYY-MM-DD')],
    queryFn: () => get('/me/appointments', { from: today.toISOString(), to: today.add(1, 'day').toISOString() }),
    enabled: !!staffId,
  })
  const month = today.format('YYYY-MM')
  const { data: comm } = useQuery({
    queryKey: ['commissions', 'me', month],
    queryFn: () => get('/me/commissions', { month }),
    enabled: !!staffId,
  })

  if (isLoading) return <Skeleton active />
  if (!o?.staff)
    return (
      <Empty description="Tài khoản này chưa gắn với hồ sơ nhân viên">
        <Button onClick={() => navigate('/admin/schedule')}>Xem lịch dịch vụ</Button>
      </Empty>
    )

  // Only the services this staff member performs.
  const mine = appts
    .flatMap((a) => a.items.filter((i) => i.staff_id === staffId).map((i) => ({ a, i })))
    .sort((x, y) => Date.parse(x.i.starts_at) - Date.parse(y.i.starts_at))
  const left = mine.filter(({ a }) => ['booked', 'confirmed', 'arrived'].includes(a.status))

  return (
    <div className="dash">
      <div className="dash-tiles">
        <div className="dash-tile">
          <div className="dash-tile-label">Dịch vụ hôm nay</div>
          <div className="dash-tile-value">{mine.length}</div>
          <div className="dash-delta">Còn {left.length} chưa làm</div>
        </div>
        <div className="dash-tile" onClick={() => navigate('/admin/commissions')} style={{ cursor: 'pointer' }}>
          <div className="dash-tile-label">Hoa hồng tháng này</div>
          <div className="dash-tile-value">{formatVND(comm?.total ?? 0)}</div>
          <div className="dash-delta">
            Làm {formatVND(comm?.perform ?? 0)} · Tư vấn {formatVND(comm?.sell ?? 0)}
          </div>
        </div>
      </div>
      <Card size="small" className="dash-card" title={`Lịch của ${o.staff.full_name} hôm nay`}>
        {mine.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Hôm nay chưa có lịch" />
        ) : (
          <ul className="dash-rank plain">
            {mine.map(({ a, i }) => (
              <li key={i.id} onClick={() => navigate(`/admin/appointments/${a.id}`)} style={{ cursor: 'pointer' }}>
                <b style={{ minWidth: 44 }}>{fmtTime(i.starts_at, tz)}</b>
                <span className="name">
                  {a.customer_name ?? 'Khách lẻ'} · {i.service_name}
                </span>
                <Tag color={APPT_STATUS[a.status].color} style={{ marginInlineEnd: 0 }}>
                  {APPT_STATUS[a.status].label}
                </Tag>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
