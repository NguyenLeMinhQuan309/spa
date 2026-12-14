import { useQuery } from '@tanstack/react-query'
import { api } from './client'
import { useAuth } from '../app/auth'
import { DEFAULT_TZ } from '../utils/format'

const get = (url, params) => api.get(url, { params }).then((r) => r.data)

export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => get('/branches'), staleTime: 5 * 60_000 })
}

/** The branch picked in the header, with its timezone. */
export function useCurrentBranch() {
  const branchId = useAuth((s) => s.branchId)
  const { data: branches = [] } = useBranches()
  const branch = branches.find((b) => b.id === branchId) ?? branches[0] ?? null
  return { branch, branchId: branch?.id ?? null, tz: branch?.timezone ?? DEFAULT_TZ }
}

export function useStaff(branchId, { includeInactive = false } = {}) {
  return useQuery({
    queryKey: ['staff', branchId, includeInactive],
    queryFn: () => get('/staff', { branch_id: branchId, include_inactive: includeInactive }),
    enabled: !!branchId,
  })
}

export function useRooms(branchId, { includeInactive = false } = {}) {
  return useQuery({
    queryKey: ['rooms', branchId, includeInactive],
    queryFn: () => get('/rooms', { branch_id: branchId, include_inactive: includeInactive }),
    enabled: !!branchId,
  })
}

export function useServices({ includeInactive = false } = {}) {
  return useQuery({
    queryKey: ['services', includeInactive],
    queryFn: () => get('/services', { include_inactive: includeInactive }),
  })
}

export function useCategories(kind = 'service') {
  return useQuery({ queryKey: ['categories', kind], queryFn: () => get('/categories', { kind }) })
}

export function useCustomers(q, { limit = 20 } = {}) {
  return useQuery({
    queryKey: ['customers', q, limit],
    queryFn: () => get('/customers', { q: q || undefined, limit }),
    placeholderData: (prev) => prev,
  })
}

/** Products; with a branch, each carries `stock` there. */
export function useProducts(branchId, { includeInactive = false, retailOnly = false } = {}) {
  return useQuery({
    queryKey: ['products', branchId, includeInactive, retailOnly],
    queryFn: () => get('/products', { branch_id: branchId ?? undefined, include_inactive: includeInactive, retail_only: retailOnly }),
  })
}

export function usePackages({ includeInactive = false } = {}) {
  return useQuery({
    queryKey: ['packages', includeInactive],
    queryFn: () => get('/packages', { include_inactive: includeInactive }),
  })
}

export function useCustomerPackages(customerId, { activeOnly = false } = {}) {
  return useQuery({
    queryKey: ['customer-packages', customerId, activeOnly],
    queryFn: () => get(`/customers/${customerId}/packages`, { active_only: activeOnly }),
    enabled: !!customerId,
  })
}

export function useWallet(customerId) {
  return useQuery({
    queryKey: ['wallet', customerId],
    queryFn: () => get(`/customers/${customerId}/wallet`),
    enabled: !!customerId,
  })
}

/** Staff of a branch with free / busy for a time window (null window = disabled). */
export function useAvailability(branchId, startsAt, endsAt, excludeId) {
  return useQuery({
    queryKey: ['availability', branchId, startsAt, endsAt, excludeId ?? null],
    queryFn: () => get('/staff/availability', { branch_id: branchId, starts_at: startsAt, ends_at: endsAt, exclude_appointment_id: excludeId ?? undefined }),
    enabled: !!branchId && !!startsAt && !!endsAt,
    staleTime: 15_000,
  })
}

/** The signed-in user's staff overview ({ staff, open_shift, next_shift }), or null if the account has none. */
export function useMyOverview() {
  return useQuery({
    queryKey: ['me-staff'],
    queryFn: () => get('/me/staff').catch(() => null),
    staleTime: 5 * 60_000,
  })
}

/** The signed-in user's staff profile ({ id, full_name, … }), or null. */
export function useMyStaff() {
  const q = useMyOverview()
  return { ...q, data: q.data?.staff ?? null }
}

export function useUnreadCount() {
  return useQuery({ queryKey: ['notifications', 'unread'], queryFn: () => get('/notifications/unread-count'), refetchInterval: 120_000 })
}

/** Roles with their permissions and account counts (staff.manage). */
export function useRoles(enabled = true) {
  return useQuery({ queryKey: ['roles'], queryFn: () => get('/roles'), enabled })
}
