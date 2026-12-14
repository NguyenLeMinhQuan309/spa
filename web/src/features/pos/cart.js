import { create } from 'zustand'
import { uuid } from '../../utils/uuid'

const newKey = () => uuid()

const empty = () => ({
  appointment: null, // { id, starts_at } when checking out an appointment
  customer: null, // { id, full_name, phone }
  // { key, item_type: service|product|package|topup, ref_id, name, price, qty, discount,
  //   staff_id (performer; for products/packages the seller when seller_staff_id is empty),
  //   seller_staff_id (consultant, earns the sell commission),
  //   customer_package_id (service paid by a package session),
  //   appointment_item_id (the booked service this line bills) }
  lines: [],
  discount: 0,
  payments: null, // null = "pay everything in cash"; else [{ key, method, amount }]
  // One Idempotency-Key per checkout: a double click or retry cannot bill twice.
  checkoutKey: newKey(),
})

const line = (patch, s) => ({
  key: newKey(),
  staff_id: null,
  seller_staff_id: s?.defaultSeller ?? null,
  qty: 1,
  discount: 0,
  customer_package_id: null,
  appointment_item_id: null,
  ...patch,
})

/** POS cart. Lives outside the page so navigating away keeps it. */
export const useCart = create((set) => ({
  ...empty(),
  defaultSeller: null, // the signed-in staff member: new lines credit them as seller
  reset: (init = {}) => set({ ...empty(), ...init }),
  setDefaultSeller: (defaultSeller) => set({ defaultSeller }),
  // Packages and wallet belong to a customer: changing customer drops the lines that used theirs.
  setCustomer: (customer) =>
    set((s) => ({
      customer,
      lines: s.customer?.id === customer?.id ? s.lines : s.lines.filter((l) => !l.customer_package_id && l.item_type !== 'topup'),
      payments: s.payments?.filter((p) => p.method !== 'wallet') ?? null,
    })),
  setDiscount: (discount) => set({ discount: discount || 0 }),
  addService: (svc, staff_id = null) =>
    set((s) => ({ lines: [...s.lines, line({ item_type: 'service', ref_id: svc.id, name: svc.name, price: svc.price, staff_id }, s)] })),
  addProduct: (p) =>
    set((s) => {
      const same = s.lines.find((l) => l.item_type === 'product' && l.ref_id === p.id)
      if (same) return { lines: s.lines.map((l) => (l === same ? { ...l, qty: l.qty + 1 } : l)) }
      return { lines: [...s.lines, line({ item_type: 'product', ref_id: p.id, name: p.name, price: p.sale_price }, s)] }
    }),
  addPackage: (p) => set((s) => ({ lines: [...s.lines, line({ item_type: 'package', ref_id: p.id, name: p.name, price: p.price }, s)] })),
  addTopup: (amount) => set((s) => ({ lines: [...s.lines, line({ item_type: 'topup', ref_id: null, name: 'Nạp thẻ trả trước', price: amount, seller_staff_id: null })] })),
  /** One session of `service_id` from customer package `cp`. */
  addPackageSession: (cp, balance, staff_id = null) =>
    set((s) => ({
      lines: [
        ...s.lines,
        line({
          item_type: 'service',
          ref_id: balance.service_id,
          name: `${balance.service_name} (trừ ${cp.package_name})`,
          price: 0,
          staff_id,
          customer_package_id: cp.id,
          seller_staff_id: null, // the sell commission was paid when the package was sold
        }, s),
      ],
    })),
  updateLine: (key, patch) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) })),
  removeLine: (key) => set((s) => ({ lines: s.lines.filter((l) => l.key !== key) })),
  setPayments: (payments) => set({ payments }),
}))

export const lineTotal = (l) => Math.max(0, l.price * (l.qty || 0) - (l.discount || 0))

/** Sessions of (package, service) already in the cart. */
export const sessionsInCart = (lines, cpId, serviceId) =>
  lines.filter((l) => l.customer_package_id === cpId && l.ref_id === serviceId).reduce((s, l) => s + (l.qty || 0), 0)

export function totals(state) {
  const subtotal = state.lines.reduce((s, l) => s + lineTotal(l), 0)
  const total = Math.max(0, subtotal - (state.discount || 0))
  const payments = state.payments ?? (total > 0 ? [{ key: 'auto', method: 'cash', amount: total }] : [])
  const paid = payments.reduce((s, p) => s + (p.amount || 0), 0)
  return { subtotal, total, payments, paid, owed: total - paid }
}

/** The API body's `items`. */
export const toItems = (lines) =>
  lines.map((l) =>
    l.item_type === 'topup'
      ? { item_type: 'topup', amount: l.price, staff_id: l.staff_id }
      : {
          item_type: l.item_type,
          ref_id: l.ref_id,
          staff_id: l.staff_id,
          seller_staff_id: l.customer_package_id ? null : l.seller_staff_id,
          appointment_item_id: l.appointment_item_id ?? undefined,
          qty: l.qty,
          discount: l.customer_package_id ? 0 : l.discount || 0,
          customer_package_id: l.customer_package_id ?? undefined,
        },
  )
