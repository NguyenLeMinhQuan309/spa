import { useSearchParams } from 'react-router-dom'
import { dayjs } from '../../utils/format'

const csv = (v) => (v ? v.split(',').filter(Boolean) : [])
const D = 'YYYY-MM-DD'

/**
 * Schedule filters (§10.3), kept in the query string so a filtered view can
 * be shared and survives a reload: from, to (branch-local dates), staff,
 * status, pay (comma lists), view (list|time|staff), day (time/staff views).
 */
export function useScheduleFilters(tz) {
  const [params, setParams] = useSearchParams()
  const today = dayjs().tz(tz).format(D)
  const from = params.get('from') || today
  const to = params.get('to') || from
  const f = {
    from,
    to: to < from ? from : to,
    staff: csv(params.get('staff')),
    status: csv(params.get('status')),
    pay: csv(params.get('pay')),
    view: params.get('view') || 'list',
  }
  const day = params.get('day')
  f.day = day && day >= f.from && day <= f.to ? day : f.from

  const set = (patch) =>
    setParams(
      (cur) => {
        const next = new URLSearchParams(cur)
        for (const [k, v] of Object.entries(patch)) {
          const s = Array.isArray(v) ? v.join(',') : (v ?? '')
          if (s) next.set(k, s)
          else next.delete(k)
        }
        return next
      },
      { replace: true },
    )
  return [f, set]
}

/** API params for /appointments from the filters and a branch-local date range. */
export function apiParams(f, branchId, tz, from = f.from, to = f.to) {
  return {
    branch_id: branchId,
    from: dayjs.tz(from, tz).toISOString(),
    to: dayjs.tz(to, tz).add(1, 'day').toISOString(),
    staff_ids: f.staff.length ? f.staff.join(',') : undefined,
    status: f.status.length ? f.status.join(',') : undefined,
    payment_status: f.pay.length ? f.pay.join(',') : undefined,
  }
}

/** Every date from `from` to `to` (at most 62). */
export function daysBetween(from, to) {
  const out = []
  let d = dayjs(from)
  const end = dayjs(to)
  while (!d.isAfter(end) && out.length < 62) {
    out.push(d.format(D))
    d = d.add(1, 'day')
  }
  return out
}
