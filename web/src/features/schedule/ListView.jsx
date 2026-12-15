import { useNavigate } from 'react-router-dom'
import { Empty } from 'antd'
import { InfiniteScroll, SwipeAction } from 'antd-mobile'
import { Phone } from 'lucide-react'
import { Avatar, Pill } from '../../components/ui'
import { useInfiniteQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { useAuth } from '../../app/auth'
import { APPT_COLORS, APPT_NEXT, APPT_STATUS, PAY_STATUS, dayjs, fmtTime, formatVND, inTz } from '../../utils/format'
import { apiParams } from './filters'
import { CLOSED, useApptActions } from './shared'

const PAGE = 20

/** List tab: cards grouped by day, swipe for quick actions, infinite scroll by cursor. */
export default function ListView({ f, branchId, tz }) {
  const params = apiParams(f, branchId, tz)
  const q = useInfiniteQuery({
    queryKey: ['appointments', 'list', params],
    queryFn: ({ pageParam }) => api.get('/appointments', { params: { ...params, limit: PAGE, after: pageParam ?? undefined } }).then((r) => r.data),
    initialPageParam: null,
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
    enabled: !!branchId,
    staleTime: 30_000,
  })
  const rows = q.data?.pages.flat() ?? []

  // Group by branch-local day.
  const groups = []
  for (const a of rows) {
    const d = inTz(a.starts_at, tz).format('YYYY-MM-DD')
    if (groups.at(-1)?.day !== d) groups.push({ day: d, items: [] })
    groups.at(-1).items.push(a)
  }

  if (q.isSuccess && rows.length === 0) return <Empty style={{ marginTop: 48 }} description="Không có lịch hẹn" />

  return (
    <div className="sched-list">
      {groups.map((g) => (
        <section key={g.day}>
          <div className="sched-day">
            {dayjs(g.day).format('dddd, DD/MM')} · {g.items.length} lịch
          </div>
          {g.items.map((a) => (
            <ApptCard key={a.id} a={a} tz={tz} />
          ))}
        </section>
      ))}
      <InfiniteScroll loadMore={() => q.fetchNextPage()} hasMore={q.hasNextPage !== false && !q.isError}>
        {q.hasNextPage === false ? <span className="sched-end">{rows.length ? 'Đã hiển thị hết' : ''}</span> : undefined}
      </InfiniteScroll>
    </div>
  )
}

function ApptCard({ a, tz }) {
  const navigate = useNavigate()
  const can = useAuth((s) => s.can)
  const { setStatus } = useApptActions()
  const next = APPT_NEXT[a.status] ?? []
  const st = APPT_STATUS[a.status]
  const pay = PAY_STATUS[a.payment_status] ?? PAY_STATUS.unpaid

  const actions = []
  if (can('appointment.update')) {
    if (next.includes('confirmed')) actions.push({ key: 'confirmed', text: 'Xác nhận', color: 'primary' })
    if (next.includes('arrived')) actions.push({ key: 'arrived', text: 'Đã đến', color: 'warning' })
  }
  if (!CLOSED.includes(a.status) && can('invoice.create')) actions.push({ key: 'pay', text: 'Thanh toán', color: 'success' })
  if (can('appointment.update') && next.includes('cancelled')) actions.push({ key: 'cancelled', text: 'Hủy', color: 'danger' })

  return (
    <SwipeAction
      className="sched-swipe"
      rightActions={actions}
      onAction={(act) => (act.key === 'pay' ? navigate(`/admin/pos?appointment=${a.id}`) : setStatus(a, act.key))}
    >
      <div
        className={`sched-card${CLOSED.includes(a.status) && a.status !== 'done' ? ' faded' : ''}`}
        style={{ '--st': (APPT_COLORS[a.status] ?? APPT_COLORS.booked)[1] }}
        onClick={() => navigate(`/admin/appointments/${a.id}`)}
      >
        <div className="sched-card-time">
          <b>{fmtTime(a.starts_at, tz)}</b>
          <span>{fmtTime(a.ends_at, tz)}</span>
        </div>
        <div className="sched-card-body">
          <div className="sched-card-head">
            <b>{a.customer_name ?? 'Khách lẻ'}</b>
            {a.customer_phone && (
              <a href={`tel:${a.customer_phone}`} onClick={(e) => e.stopPropagation()} className="sched-phone">
                <Phone size={13} /> {a.customer_phone}
              </a>
            )}
          </div>
          {a.items.map((i) => (
            <div key={i.id} className="sched-card-item">
              <Avatar name={i.staff_name ?? '?'} size={20} />
              <span className="sched-svc">{i.service_name}</span>
              <span className="sched-staff">{i.staff_name ?? 'Chưa xếp'}</span>
            </div>
          ))}
          <div className="sched-card-foot">
            <span className="sched-pills">
              <Pill color={st.color}>{st.label}</Pill>
              <Pill color={pay.color}>{pay.label}</Pill>
            </span>
            <b className="ui-money">{formatVND(a.total)}</b>
          </div>
        </div>
      </div>
    </SwipeAction>
  )
}
