import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { freshToken } from '../../api/client'

/**
 * Live calendar updates (protocol: backend/src/realtime.rs). Any change in
 * the branch refetches the appointment queries. Reconnects with backoff; a
 * 4001 close (token expired) reconnects at once with a refreshed token.
 * Returns 'connecting' | 'live' | 'offline'.
 */
export function useCalendarSocket(branchId) {
  const qc = useQueryClient()
  const [status, setStatus] = useState('connecting')

  useEffect(() => {
    if (!branchId) return
    let ws = null
    let stopped = false
    let timer = null
    let attempt = 0
    const refetch = () => qc.invalidateQueries({ queryKey: ['appointments'] })

    function schedule(delay) {
      clearTimeout(timer)
      timer = setTimeout(connect, delay)
    }

    async function connect() {
      let token
      try {
        token = await freshToken()
      } catch {
        attempt++
        return schedule(Math.min(1000 * 2 ** attempt, 15000))
      }
      if (stopped) return
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${proto}://${location.host}/v1/ws/calendar`)
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token, branch_id: branchId }))
      ws.onmessage = (m) => {
        const d = JSON.parse(m.data)
        if (d.type === 'ready') {
          attempt = 0
          setStatus('live')
          refetch() // catch up on anything missed while disconnected
        } else if (d.type === 'resync' || d.type.startsWith('appointment.')) {
          refetch()
        }
      }
      ws.onclose = (e) => {
        if (stopped) return
        setStatus('offline')
        attempt++
        schedule(e.code === 4001 ? 0 : Math.min(1000 * 2 ** attempt, 15000))
      }
    }

    connect()
    return () => {
      stopped = true
      clearTimeout(timer)
      ws?.close()
    }
  }, [branchId, qc])

  return status
}
