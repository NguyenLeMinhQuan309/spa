import { useState } from 'react'
import { App } from 'antd'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { APPT_STATUS } from '../../utils/format'

export const ACTION_LABEL = {
  confirmed: 'Xác nhận',
  arrived: 'Đã đến',
  in_service: 'Bắt đầu làm',
  cancelled: 'Hủy lịch',
  no_show: 'Không đến',
}
export const CLOSED = ['done', 'cancelled', 'no_show']

/** Status changes with a confirmation for the destructive ones. */
export function useApptActions() {
  const { message, modal } = App.useApp()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(null)

  function setStatus(appt, status, after) {
    const run = async () => {
      setBusy(status)
      try {
        await api.patch(`/appointments/${appt.id}`, { status })
        qc.invalidateQueries({ queryKey: ['appointments'] })
        qc.invalidateQueries({ queryKey: ['appointment', appt.id] })
        message.success(`Đã chuyển: ${APPT_STATUS[status].label}`)
        after?.()
      } catch (e) {
        message.error(errorMessage(e))
      } finally {
        setBusy(null)
      }
    }
    if (status === 'cancelled' || status === 'no_show') {
      modal.confirm({
        title: `${ACTION_LABEL[status]}?`,
        content: appt.customer_name ? `${appt.customer_name} · lịch các dịch vụ sẽ được nhả giờ` : undefined,
        okText: 'Đồng ý',
        okButtonProps: { danger: true },
        cancelText: 'Không',
        onOk: run,
      })
    } else run()
  }
  return { setStatus, busy }
}

/**
 * Side-by-side lanes for overlapping blocks in one column:
 * `[{id, starts_at, ends_at}]` → Map id → { lane, of }.
 */
export function lanesOf(blocks) {
  const sorted = [...blocks].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
  const out = new Map()
  // Overlapping runs share a lane count, so a lone block keeps the full width.
  let run = []
  let runEnd = -Infinity
  let laneEnds = []
  const flush = () => {
    for (const [id, lane] of run) out.set(id, { lane, of: laneEnds.length })
    run = []
    laneEnds = []
  }
  for (const b of sorted) {
    const s = Date.parse(b.starts_at)
    const e = Date.parse(b.ends_at)
    if (s >= runEnd) flush()
    let lane = laneEnds.findIndex((end) => end <= s)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = e
    run.push([b.id, lane])
    runEnd = Math.max(runEnd === -Infinity ? e : runEnd, e)
  }
  flush()
  return out
}
