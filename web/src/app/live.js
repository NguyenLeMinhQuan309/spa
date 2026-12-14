import { useEffect } from 'react'
import { create } from 'zustand'
import { useQueryClient } from '@tanstack/react-query'
import { freshToken } from '../api/client'

/** Connection state of the realtime socket: 'connecting' | 'live' | 'offline'. */
export const useLive = create(() => ({ status: 'connecting' }))

/**
 * The app's one realtime socket (protocol: backend/src/realtime.rs), mounted
 * by the layout. Appointment events of the branch refetch the appointment
 * queries; `notification` events (sent to this user only) refresh the
 * notification list and badge and call `onNotification(n)`.
 * Reconnects with backoff; a 4001 close (token expired) reconnects at once
 * with a refreshed token.
 */
export function useLiveSocket(branchId, onNotification) {
  const qc = useQueryClient()

  useEffect(() => {
    if (!branchId) return
    let ws = null
    let stopped = false
    let timer = null
    let attempt = 0
    const set = (status) => useLive.setState({ status })
    const refetch = () => {
      qc.invalidateQueries({ queryKey: ['appointments'] })
      qc.invalidateQueries({ queryKey: ['appointment'] })
    }

    function schedule(delay) {
      clearTimeout(timer)
      timer = setTimeout(connect, delay)
    }

    async function connect() {
      set('connecting')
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
          set('live')
          refetch() // catch up on anything missed while disconnected
          qc.invalidateQueries({ queryKey: ['notifications'] })
        } else if (d.type === 'resync' || d.type.startsWith('appointment.')) {
          refetch()
        } else if (d.type === 'notification') {
          qc.invalidateQueries({ queryKey: ['notifications'] })
          onNotificationRef.current?.(d.notification)
        }
      }
      ws.onclose = (e) => {
        if (stopped) return
        set('offline')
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

  // Latest callback without reconnecting when it changes.
  useEffect(() => {
    onNotificationRef.current = onNotification
  })
}

const onNotificationRef = { current: null }
