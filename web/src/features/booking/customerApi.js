import axios from 'axios'

/**
 * The online booking site needs no sign-in: a booking takes a name and a
 * phone, and the server answers with a `manage_token` that lets this browser
 * view and cancel that booking. Tokens are kept in localStorage per shop.
 */
export const capi = axios.create({ baseURL: '/v1' })

const bookingsKey = (tenantId) => `spa.bookings.${tenantId}`
const CONTACT_KEY = 'spa.booking.contact'
const MAX_KEPT = 30

function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}

/** `[{ id, token }]`, newest first. */
export const savedBookings = (tenantId) => read(bookingsKey(tenantId), [])

export function saveBooking(tenantId, id, token) {
  const list = savedBookings(tenantId).filter((b) => b.id !== id)
  localStorage.setItem(bookingsKey(tenantId), JSON.stringify([{ id, token }, ...list].slice(0, MAX_KEPT)))
}

export function forgetBooking(tenantId, id) {
  localStorage.setItem(bookingsKey(tenantId), JSON.stringify(savedBookings(tenantId).filter((b) => b.id !== id)))
}

/** Name and phone typed last time, to prefill the form. */
export const savedContact = () => read(CONTACT_KEY, { full_name: '', phone: '' })
export const saveContact = (c) => localStorage.setItem(CONTACT_KEY, JSON.stringify(c))
