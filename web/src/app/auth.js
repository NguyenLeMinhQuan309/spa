import { create } from 'zustand'

const LS_TENANT = 'spa.tenant_id'
const LS_BRANCH = 'spa.branch_id'

/**
 * Session state. The access token is kept in memory only; on reload the app
 * calls /auth/refresh (cookie) to get a new one.
 */
export const useAuth = create((set, get) => ({
  token: null,
  me: null, // { user_id, tenant_id, permissions }
  ready: false, // bootstrap finished (logged in or not)
  tenantId: localStorage.getItem(LS_TENANT) || import.meta.env.VITE_TENANT_ID || '',
  branchId: localStorage.getItem(LS_BRANCH) || null,

  setToken: (token) => set({ token }),
  setMe: (me) => set({ me }),
  setReady: () => set({ ready: true }),
  setTenantId: (tenantId) => {
    localStorage.setItem(LS_TENANT, tenantId)
    set({ tenantId })
  },
  setBranchId: (branchId) => {
    localStorage.setItem(LS_BRANCH, branchId)
    set({ branchId })
  },
  clear: () => set({ token: null, me: null }),

  can: (perm) => {
    const perms = get().me?.permissions ?? []
    const mod = perm.split('.')[0]
    return perms.includes('*') || perms.includes(perm) || perms.includes(`${mod}.*`)
  },
}))
