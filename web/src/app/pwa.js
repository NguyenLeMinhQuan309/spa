import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { registerSW } from 'virtual:pwa-register'
import { create } from 'zustand'
import { api } from '../api/client'
import { useAuth } from './auth'
import { API_CACHE } from './pwaShared'

/**
 * PWA (§7) on the page side: service worker registration and updates, the
 * install prompt, Web Push subscription, and logout cleanup.
 */
export const usePwa = create(() => ({
  needRefresh: false,
  update: null, // reloads into the new version
  installEvent: null, // Chrome/Edge `beforeinstallprompt`
}))

export function registerPwa() {
  if (!('serviceWorker' in navigator)) return
  const update = registerSW({
    onNeedRefresh: () => usePwa.setState({ needRefresh: true }),
  })
  usePwa.setState({ update: () => update(true) })
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    usePwa.setState({ installEvent: e })
  })
  window.addEventListener('appinstalled', () => usePwa.setState({ installEvent: null }))
}

/** Running as the installed app (home screen), not in a browser tab. */
export const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true

export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent)

/** Follows "open this page" messages from a clicked notification (sw.js). */
export function useSwNavigation() {
  const navigate = useNavigate()
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMsg = (e) => {
      if (e.data?.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) navigate(e.data.url)
    }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
  }, [navigate])
}

// ---- Web Push --------------------------------------------------------------

/** Why push cannot work in this browser, or null when it can. */
export function pushUnsupported() {
  if (!window.isSecureContext) return 'Cần mở ứng dụng qua HTTPS để nhận thông báo.'
  if (!('serviceWorker' in navigator)) return 'Trình duyệt này không hỗ trợ thông báo.'
  if (!('PushManager' in window) || !('Notification' in window)) {
    return isIos() && !isStandalone()
      ? 'Trên iPhone: bấm Chia sẻ → "Thêm vào MH chính", rồi mở app từ màn hình chính để bật thông báo.'
      : 'Trình duyệt này không hỗ trợ thông báo.'
  }
  return null
}

async function registration() {
  // `ready` never settles without a worker (e.g. an old dev server).
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Service worker chưa sẵn sàng')), 8000)),
  ])
}

async function currentSubscription() {
  if (pushUnsupported()) return null
  const reg = await registration()
  return reg.pushManager.getSubscription()
}

function keyBytes(b64url) {
  const b64 = (b64url + '='.repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

const sameKey = (sub, key) => {
  const a = sub.options?.applicationServerKey
  if (!a) return true
  const b = keyBytes(key)
  const x = new Uint8Array(a)
  return x.length === b.length && x.every((v, i) => v === b[i])
}

function sendSubscription(sub) {
  const { endpoint, keys } = sub.toJSON()
  return api.post('/devices', { subscription: { endpoint, keys } })
}

/**
 * This browser's push state for the signed-in user:
 * `{ unsupported, permission, serverKey, subscribed, loading }`.
 */
export function usePush() {
  const unsupported = pushUnsupported()
  const key = useQuery({
    queryKey: ['push-key'],
    queryFn: () => api.get('/push/public-key').then((r) => r.data.public_key),
    enabled: !unsupported,
    staleTime: Infinity,
  })
  const sub = useQuery({
    queryKey: ['push-sub'],
    queryFn: () => currentSubscription().then((s) => s?.endpoint ?? null),
    enabled: !unsupported,
    staleTime: Infinity,
  })
  return {
    unsupported,
    permission: unsupported ? 'unsupported' : Notification.permission,
    serverKey: key.data ?? null,
    subscribed: !!sub.data,
    loading: key.isLoading || sub.isLoading,
  }
}

/** Asks for permission (must follow a tap), subscribes and registers the device. */
export async function enablePush(serverKey) {
  const why = pushUnsupported()
  if (why) throw new Error(why)
  if (!serverKey) throw new Error('Máy chủ chưa cấu hình thông báo đẩy (VAPID).')
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') throw new Error('Bạn đã chặn thông báo. Hãy cho phép trong cài đặt trình duyệt.')
  const reg = await registration()
  let sub = await reg.pushManager.getSubscription()
  if (sub && !sameKey(sub, serverKey)) {
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(serverKey) })
  await sendSubscription(sub)
}

/** Stops push on this browser and forgets the device on the server. */
export async function disablePush() {
  const sub = await currentSubscription().catch(() => null)
  if (!sub) return
  const { endpoint } = sub
  await sub.unsubscribe().catch(() => {})
  await api.delete('/devices', { data: { endpoint } }).catch(() => {})
}

/**
 * After sign-in: re-registers an existing subscription for the current user,
 * so a shared phone notifies whoever is signed in and a renewed endpoint
 * reaches the server.
 */
export function usePushSync() {
  const userId = useAuth((s) => s.me?.user_id)
  const qc = useQueryClient()
  useEffect(() => {
    if (!userId || pushUnsupported() || Notification.permission !== 'granted') return
    currentSubscription()
      .then((sub) => sub && sendSubscription(sub))
      .then(() => qc.invalidateQueries({ queryKey: ['push-sub'] }))
      .catch(() => {})
  }, [userId, qc])
}

/**
 * Logout: first tells the server to stop pushing to this device (the token
 * is still valid; the browser keeps its subscription, and the next sign-in
 * re-registers it for that user), then ends the session and drops every
 * cached read, so the next person on a shared phone sees nothing of this
 * one's data.
 */
export async function logout(qc) {
  try {
    const sub = await currentSubscription().catch(() => null)
    if (sub) await api.delete('/devices', { data: { endpoint: sub.endpoint } }).catch(() => {})
    await api.post('/auth/logout')
  } finally {
    if ('caches' in window) await caches.delete(API_CACHE).catch(() => {})
    qc.clear()
    useAuth.getState().clear()
  }
}
