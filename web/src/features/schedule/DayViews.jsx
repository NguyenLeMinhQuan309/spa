import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Empty, Spin } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { useAuth } from '../../app/auth'
import { APPT_COLORS, dayjs, fmtTime, inTz } from '../../utils/format'
import { apiParams, daysBetween } from './filters'
import { CLOSED, lanesOf } from './shared'
import { Avatar } from '../../components/ui'

const PX = 1.2 // px per minute: 72 px an hour
const SNAP = 15
const HOLD_MS = 500

/** All appointments of one branch-local day, with the list filters. */
function useDay(f, branchId, tz) {
  const params = apiParams(f, branchId, tz, f.day, f.day)
  return useQuery({
    queryKey: ['appointments', 'day', params],
    queryFn: () => api.get('/appointments', { params }).then((r) => r.data),
    enabled: !!branchId,
    staleTime: 30_000,
  })
}

/** Hours shown: 07–22, widened to fit anything booked outside. */
function hoursFor(blocks, tz) {
  let lo = 7
  let hi = 22
  for (const b of blocks) {
    lo = Math.min(lo, inTz(b.starts_at, tz).hour())
    const e = inTz(b.ends_at, tz)
    hi = Math.max(hi, e.hour() + (e.minute() ? 1 : 0))
  }
  return [lo, Math.min(24, hi)]
}

/** Every item of the day as a block: { id, appt, item, starts_at, ends_at }. */
function blocksOf(appts) {
  return appts.flatMap((a) => a.items.map((it) => ({ id: it.id, appt: a, item: it, starts_at: it.starts_at, ends_at: it.ends_at })))
}

/** A row of day chips when the range is longer than one day (§10.3). */
function DayStrip({ f, set }) {
  const days = daysBetween(f.from, f.to)
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [f.day])
  if (days.length < 2) return <div className="sched-day">{dayjs(f.day).format('dddd, DD/MM/YYYY')}</div>
  return (
    <div className="day-strip" ref={ref}>
      {days.map((d) => (
        <button key={d} type="button" className={d === f.day ? 'on' : ''} onClick={() => set({ day: d })}>
          <span>{dayjs(d).format('dd')}</span>
          <b>{dayjs(d).format('DD')}</b>
        </button>
      ))}
    </div>
  )
}

/** Press and hold an empty slot to book it (calls `onHold(minutesFromTop)`). */
function useHold(onHold) {
  const t = useRef(null)
  const cancel = () => clearTimeout(t.current)
  return {
    onPointerDown: (e) => {
      if (e.target !== e.currentTarget && !e.target.classList.contains('dv-line')) return
      const y = e.clientY - e.currentTarget.getBoundingClientRect().top
      cancel()
      t.current = setTimeout(() => onHold(y), HOLD_MS)
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerMove: (e) => {
      if (Math.abs(e.movementY) + Math.abs(e.movementX) > 2) cancel()
    },
    onContextMenu: (e) => e.preventDefault(),
  }
}

function Grid({ lo, hi, children, ...rest }) {
  const lines = []
  for (let h = lo; h < hi; h++) {
    lines.push(<div key={h} className="dv-line" style={{ top: (h - lo) * 60 * PX }} />)
    lines.push(<div key={`${h}h`} className="dv-line half" style={{ top: ((h - lo) * 60 + 30) * PX }} />)
  }
  return (
    <div className="dv-body" style={{ height: (hi - lo) * 60 * PX }} {...rest}>
      {lines}
      {children}
    </div>
  )
}

function HourLabels({ lo, hi }) {
  const out = []
  for (let h = lo; h < hi; h++)
    out.push(
      <div key={h} className="dv-hour" style={{ top: (h - lo) * 60 * PX }}>
        {String(h).padStart(2, '0')}:00
      </div>,
    )
  return (
    <div className="dv-hours" style={{ height: (hi - lo) * 60 * PX }}>
      {out}
    </div>
  )
}

function Block({ b, lo, day, lane, tz, showStaff }) {
  const navigate = useNavigate()
  const start = dayjs.tz(`${day} ${String(lo).padStart(2, '0')}:00`, tz)
  const top = inTz(b.starts_at, tz).diff(start, 'minute') * PX
  const h = Math.max(22, inTz(b.ends_at, tz).diff(inTz(b.starts_at, tz), 'minute') * PX - 2)
  const [bg, border] = APPT_COLORS[b.appt.status]
  const w = 100 / lane.of
  return (
    <div
      className={`dv-block${CLOSED.includes(b.appt.status) && b.appt.status !== 'done' ? ' faded' : ''}`}
      style={{ top, height: h, background: bg, borderLeftColor: border, left: `calc(${lane.lane * w}% + 2px)`, width: `calc(${w}% - 4px)` }}
      onClick={() => navigate(`/admin/appointments/${b.appt.id}`)}
    >
      <b>
        {fmtTime(b.starts_at, tz)} {b.appt.customer_name ?? 'Khách lẻ'}
      </b>
      <div>
        {b.item.service_name}
        {showStaff && b.item.staff_name && ` · ${b.item.staff_name}`}
      </div>
    </div>
  )
}

/** Thời gian tab: one day on an hour axis, each booked service a block. */
export function TimeView({ f, set, branchId, tz }) {
  const navigate = useNavigate()
  const can = useAuth((s) => s.can)
  const { data: appts = [], isLoading } = useDay(f, branchId, tz)
  const blocks = useMemo(() => blocksOf(appts), [appts])
  const lanes = useMemo(() => lanesOf(blocks), [blocks])
  const [lo, hi] = hoursFor(blocks, tz)
  const hold = useHold((y) => {
    if (!can('appointment.create')) return
    const min = Math.floor(y / PX / SNAP) * SNAP
    const start = dayjs.tz(`${f.day} ${String(lo).padStart(2, '0')}:00`, tz).add(min, 'minute')
    navigate(`/admin/appointments/new?start=${encodeURIComponent(start.format())}`)
  })
  return (
    <>
      <DayStrip f={f} set={set} />
      <Spin spinning={isLoading}>
        <div className="dv-scroll">
          <div className="dv-time">
            <HourLabels lo={lo} hi={hi} />
            <Grid lo={lo} hi={hi} {...hold}>
              <NowLine day={f.day} lo={lo} hi={hi} tz={tz} />
              {blocks.map((b) => (
                <Block key={b.id} b={b} lo={lo} day={f.day} lane={lanes.get(b.id)} tz={tz} showStaff />
              ))}
            </Grid>
          </div>
        </div>
      </Spin>
      {!isLoading && blocks.length === 0 && <div className="sched-hint">Chưa có lịch. Nhấn giữ vào một ô giờ để đặt lịch.</div>}
    </>
  )
}

/** Nhân viên tab: one column per staff member, sticky names and hours, scrolls both ways. */
export function StaffView({ f, set, branchId, tz, staff }) {
  const navigate = useNavigate()
  const can = useAuth((s) => s.can)
  const { data: appts = [], isLoading } = useDay(f, branchId, tz)
  const blocks = useMemo(() => blocksOf(appts), [appts])
  const [lo, hi] = hoursFor(blocks, tz)
  const cols = useMemo(() => {
    const shown = f.staff.length ? staff.filter((s) => f.staff.includes(s.id)) : staff
    const list = shown.map((s) => ({ id: s.id, name: s.full_name, blocks: blocks.filter((b) => b.item.staff_id === s.id) }))
    const none = blocks.filter((b) => !b.item.staff_id)
    if (none.length) list.push({ id: null, name: 'Chưa xếp', blocks: none })
    return list.map((c) => ({ ...c, lanes: lanesOf(c.blocks) }))
  }, [blocks, staff, f.staff])
  const holdCol = useRef(null) // the column pressed: read when the hold fires
  const hold = useHold((y) => {
    if (!can('appointment.create')) return
    const min = Math.floor(y / PX / SNAP) * SNAP
    const start = dayjs.tz(`${f.day} ${String(lo).padStart(2, '0')}:00`, tz).add(min, 'minute')
    navigate(`/admin/appointments/new?start=${encodeURIComponent(start.format())}${holdCol.current ? `&staff_id=${holdCol.current}` : ''}`)
  })

  if (!isLoading && cols.length === 0) return <Empty style={{ marginTop: 48 }} description="Chưa có nhân viên" />
  return (
    <>
      <DayStrip f={f} set={set} />
      <Spin spinning={isLoading}>
        <div className="dv-scroll both">
          <div className="dv-staff" style={{ gridTemplateColumns: `44px repeat(${cols.length}, minmax(120px, 1fr))` }}>
            <div className="dv-corner" />
            {cols.map((c) => (
              <div key={c.id ?? 'none'} className={`dv-head${c.id ? '' : ' none'}`} title={c.name}>
                {c.id && <Avatar name={c.name} size={22} />}
                <span>{c.name}</span>
              </div>
            ))}
            <div className="dv-sticky-hours">
              <HourLabels lo={lo} hi={hi} />
            </div>
            {cols.map((c) => (
              <Grid key={c.id ?? 'none'} lo={lo} hi={hi} {...hold} onPointerDownCapture={() => (holdCol.current = c.id)}>
                <NowLine day={f.day} lo={lo} hi={hi} tz={tz} />
                {c.blocks.map((b) => (
                  <Block key={b.id} b={b} lo={lo} day={f.day} lane={c.lanes.get(b.id)} tz={tz} />
                ))}
              </Grid>
            ))}
          </div>
        </div>
      </Spin>
    </>
  )
}

function NowLine({ day, lo, hi, tz }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])
  const now = dayjs().tz(tz)
  if (now.format('YYYY-MM-DD') !== day) return null
  const top = now.diff(dayjs.tz(`${day} ${String(lo).padStart(2, '0')}:00`, tz), 'minute') * PX
  if (top < 0 || top > (hi - lo) * 60 * PX) return null
  return <div className="dv-now" style={{ top }} />
}
