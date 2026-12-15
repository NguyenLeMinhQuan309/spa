import { useEffect, useMemo, useRef, useState } from 'react'
import { App, Button, DatePicker, Space, Tag, Typography } from 'antd'
import { LeftOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { APPT_COLORS, APPT_STATUS, PAY_STATUS, dayjs, fmtTime, inTz, toApi } from '../../utils/format'
import AppointmentModal from './AppointmentModal'
import AppointmentDrawer from './AppointmentDrawer'
import { useLive } from '../../app/live'
import { Avatar, StatusPill, Toolbar } from '../../components/ui'

const START_HOUR = 7
const END_HOUR = 22
const PX_PER_MIN = 1.2 // 72 px per hour
const SNAP_MIN = 15
const BODY_H = (END_HOUR - START_HOUR) * 60 * PX_PER_MIN

const COLORS = APPT_COLORS
const CLOSED = ['done', 'cancelled', 'no_show']

export default function CalendarPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const { branchId, tz } = useCurrentBranch()
  const can = useAuth((s) => s.can)
  const [day, setDay] = useState(() => dayjs().tz(tz).startOf('day'))
  const [modal, setModal] = useState(null) // { appt } | { defaults }
  const [openId, setOpenId] = useState(null)
  const [dropCol, setDropCol] = useState(undefined)
  const drag = useRef(null) // { id, itemId, grabOffsetPx }
  const live = useLive((s) => s.status)

  const dayStr = day.format('YYYY-MM-DD')
  const from = dayjs.tz(dayStr, tz)
  const gridStart = from.hour(START_HOUR)

  const { data: staff = [] } = useStaff(branchId)
  const { data: appts = [], isFetching } = useQuery({
    queryKey: ['appointments', branchId, dayStr],
    queryFn: () =>
      api
        .get('/appointments', { params: { branch_id: branchId, from: toApi(from), to: toApi(from.add(1, 'day')) } })
        .then((r) => r.data),
    enabled: !!branchId,
  })

  const columns = useMemo(() => {
    const cols = staff.map((s) => ({ id: s.id, name: s.full_name }))
    cols.push({ id: null, name: 'Chưa xếp nhân viên' })
    return cols
  }, [staff])

  // One block per appointment item, in its performer's column. Unassigned
  // items (and parallel ones) may overlap, so each gets a lane:
  // lanes.get(itemId) = { lane, of }.
  const { byCol, lanes } = useMemo(() => {
    const byCol = new Map(columns.map((c) => [c.id, []]))
    const lanes = new Map()
    for (const a of appts)
      for (const it of a.items) byCol.get(byCol.has(it.staff_id) ? it.staff_id : null).push({ a, it })
    for (const list of byCol.values()) {
      list.sort((x, y) => Date.parse(x.it.starts_at) - Date.parse(y.it.starts_at))
      const laneEnds = []
      const assigned = list.map(({ it }) => {
        let lane = laneEnds.findIndex((end) => end <= Date.parse(it.starts_at))
        if (lane === -1) lane = laneEnds.length
        laneEnds[lane] = Date.parse(it.ends_at)
        return [it.id, lane]
      })
      for (const [id, lane] of assigned) lanes.set(id, { lane, of: laneEnds.length })
    }
    return { byCol, lanes }
  }, [appts, columns])

  const openAppt = appts.find((a) => a.id === openId) ?? null
  const isToday = day.isSame(dayjs().tz(tz), 'day')
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])
  const nowTop = dayjs().tz(tz).diff(gridStart, 'minute') * PX_PER_MIN

  /** Minutes since the grid start at a y offset, snapped. */
  const snap = (y) => Math.max(0, Math.round(y / PX_PER_MIN / SNAP_MIN) * SNAP_MIN)

  function onBodyClick(e, col) {
    if (!can('appointment.create')) return
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top
    const start = gridStart.add(Math.floor(y / PX_PER_MIN / SNAP_MIN) * SNAP_MIN, 'minute')
    setModal({ defaults: { staff_id: col.id, start } })
  }

  async function onDrop(e, col) {
    e.preventDefault()
    setDropCol(undefined)
    const d = drag.current
    drag.current = null
    const a = appts.find((x) => x.id === d?.id)
    const it = a?.items.find((x) => x.id === d.itemId)
    if (!it) return
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top - d.grabOffsetPx
    const start = gridStart.add(snap(y), 'minute')
    const sameTime = start.valueOf() === Date.parse(it.starts_at)
    if (sameTime && it.staff_id === col.id) return
    try {
      await api.patch(`/appointments/${a.id}/items/${it.id}`, { starts_at: toApi(start), staff_id: col.id })
      message.success(`Đã chuyển ${it.service_name} sang ${start.format('HH:mm')}${col.id !== it.staff_id ? ` · ${col.name}` : ''}`)
    } catch (err) {
      message.error(errorMessage(err))
    } finally {
      qc.invalidateQueries({ queryKey: ['appointments'] })
    }
  }

  const hours = []
  for (let h = START_HOUR; h <= END_HOUR; h++) hours.push(h)

  return (
    <>
      <Toolbar
        extra={
          can('appointment.create') && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setModal({ defaults: { start: dayjs.tz(`${dayStr} ${dayjs().tz(tz).add(1, 'hour').format('HH')}:00`, tz) } })}>
              Đặt lịch
            </Button>
          )
        }
      >
        <Space.Compact>
          <Button icon={<LeftOutlined />} onClick={() => setDay(day.subtract(1, 'day'))} />
          <Button onClick={() => setDay(dayjs().tz(tz).startOf('day'))}>Hôm nay</Button>
          <Button icon={<RightOutlined />} onClick={() => setDay(day.add(1, 'day'))} />
        </Space.Compact>
        <DatePicker value={day} onChange={(d) => d && setDay(d.startOf('day'))} format="dddd, DD/MM/YYYY" allowClear={false} />
        <StatusPill tone="brand">{appts.filter((a) => a.status !== 'cancelled').length} lịch hẹn</StatusPill>
        <StatusPill tone={live === 'live' ? 'success' : live === 'connecting' ? 'warning' : 'danger'}>
          {live === 'live' ? 'Trực tiếp' : live === 'connecting' ? 'Đang kết nối' : 'Mất kết nối'}
        </StatusPill>
        {isFetching && <Typography.Text type="secondary">Đang tải…</Typography.Text>}
      </Toolbar>

      <div className="cal-wrap">
        <div className="cal-grid">
          <div className="cal-times">
            <div className="cal-head" />
            <div style={{ position: 'relative', height: BODY_H }}>
              {hours.map((h) => (
                <div key={h} className="cal-hour-label" style={{ top: (h - START_HOUR) * 60 * PX_PER_MIN }}>
                  {h < END_HOUR ? `${String(h).padStart(2, '0')}:00` : ''}
                </div>
              ))}
            </div>
          </div>

          {columns.map((col) => (
            <div className="cal-col" key={col.id ?? 'none'}>
              <div className={`cal-head${col.id ? '' : ' none'}`} title={col.name}>
                {col.id && <Avatar name={col.name} size={28} />}
                <span className="cal-head-text">
                  <b>{col.name}</b>
                  <small>{appts.filter((a) => a.status !== 'cancelled' && a.items.some((i) => (i.staff_id ?? null) === col.id)).length} lịch</small>
                </span>
              </div>
              <div
                className={`cal-body${dropCol === col.id ? ' cal-drop' : ''}`}
                style={{ height: BODY_H }}
                onClick={(e) => onBodyClick(e, col)}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (dropCol !== col.id) setDropCol(col.id)
                }}
                onDragLeave={() => setDropCol(undefined)}
                onDrop={(e) => onDrop(e, col)}
              >
                {hours.slice(0, -1).map((h) => (
                  <div key={h}>
                    <div className="cal-line" style={{ top: (h - START_HOUR) * 60 * PX_PER_MIN }} />
                    <div className="cal-line half" style={{ top: ((h - START_HOUR) * 60 + 30) * PX_PER_MIN }} />
                  </div>
                ))}
                {isToday && nowTop > 0 && nowTop < BODY_H && <div className="cal-now" style={{ top: nowTop }} />}
                {(byCol.get(col.id) ?? []).map(({ a, it }) => {
                  const s = inTz(it.starts_at, tz)
                  const top = Math.max(0, s.diff(gridStart, 'minute') * PX_PER_MIN)
                  const bottom = Math.min(BODY_H, inTz(it.ends_at, tz).diff(gridStart, 'minute') * PX_PER_MIN)
                  if (bottom <= 0 || top >= BODY_H) return null
                  const [bg, border] = COLORS[a.status]
                  const { lane, of } = lanes.get(it.id)
                  const width = 100 / of
                  const movable = !CLOSED.includes(a.status) && can('appointment.update')
                  return (
                    <div
                      key={it.id}
                      className={`cal-appt${CLOSED.includes(a.status) && a.status !== 'done' ? ' faded' : ''}`}
                      style={{
                        top,
                        height: Math.max(18, bottom - top - 2),
                        background: bg,
                        borderLeftColor: border,
                        ...(of > 1 && { left: `calc(${lane * width}% + 3px)`, right: 'auto', width: `calc(${width}% - 6px)` }),
                      }}
                      draggable={movable}
                      onDragStart={(e) => {
                        drag.current = { id: a.id, itemId: it.id, grabOffsetPx: e.clientY - e.currentTarget.getBoundingClientRect().top }
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        setOpenId(a.id)
                      }}
                      title={`${fmtTime(it.starts_at, tz)}–${fmtTime(it.ends_at, tz)} ${a.customer_name ?? ''} · ${it.service_name}`}
                    >
                      <b>
                        {fmtTime(it.starts_at, tz)} {a.customer_name ?? 'Khách lẻ'}
                      </b>
                      <div className="sub">{it.service_name}</div>
                      {it.room_name && <div className="sub">{it.room_name}</div>}
                      {(a.status !== 'booked' || a.payment_status !== 'unpaid') && (
                        <div>
                          {a.status !== 'booked' && (
                            <Tag color={APPT_STATUS[a.status].color} style={{ fontSize: 10, lineHeight: '16px', marginTop: 2 }}>
                              {APPT_STATUS[a.status].label}
                            </Tag>
                          )}
                          {a.payment_status !== 'unpaid' && (
                            <Tag color={PAY_STATUS[a.payment_status].color} style={{ fontSize: 10, lineHeight: '16px', marginTop: 2 }}>
                              {PAY_STATUS[a.payment_status].label}
                            </Tag>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      <AppointmentDrawer
        appt={openAppt}
        tz={tz}
        onClose={() => setOpenId(null)}
        onEdit={() => {
          setModal({ appt: openAppt })
          setOpenId(null)
        }}
      />
      <AppointmentModal
        open={!!modal}
        appt={modal?.appt}
        defaults={modal?.defaults}
        branchId={branchId}
        tz={tz}
        onClose={() => setModal(null)}
      />
    </>
  )
}
