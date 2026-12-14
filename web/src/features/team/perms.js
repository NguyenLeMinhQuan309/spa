/**
 * Vietnamese labels for the permission strings the API checks
 * (`GET /permissions`, account.rs `PERMISSIONS`). A permission missing here
 * still shows, under its raw name.
 */
export const MODULES = {
  appointment: {
    label: 'Lịch hẹn',
    actions: { view: 'Xem lịch', create: 'Đặt lịch', update: 'Sửa, đổi trạng thái', price: 'Đổi giá khi đặt' },
  },
  invoice: { label: 'Hóa đơn', actions: { view: 'Xem', create: 'Bán hàng, thu tiền', void: 'Hủy hóa đơn' } },
  customer: { label: 'Khách hàng', actions: { view: 'Xem', create: 'Thêm', update: 'Sửa', delete: 'Xóa' } },
  service: { label: 'Dịch vụ, sản phẩm, liệu trình', actions: { view: 'Xem', manage: 'Thêm, sửa, giá, hoa hồng' } },
  staff: { label: 'Nhân viên', actions: { view: 'Xem, xem ca làm', manage: 'Lương, tài khoản, vai trò, xếp ca' } },
  inventory: { label: 'Kho', actions: { view: 'Xem tồn', manage: 'Nhập kho, kiểm kho' } },
  cashbook: { label: 'Sổ quỹ', actions: { view: 'Xem', manage: 'Ghi thu chi' } },
  report: { label: 'Báo cáo', actions: { view: 'Xem báo cáo, tổng quan' } },
  payroll: { label: 'Bảng lương', actions: { view: 'Xem, xuất Excel bảng lương' } },
  branch: { label: 'Chi nhánh', actions: { manage: 'Chi nhánh, phòng / giường' } },
}

/** `['appointment.view', …]` → `[{ module, label, actions: [{ perm, label }] }]` in API order. */
export function groupPerms(all) {
  const out = []
  for (const p of all) {
    const [mod, act] = p.split('.')
    let g = out.find((x) => x.module === mod)
    if (!g) {
      g = { module: mod, label: MODULES[mod]?.label ?? mod, actions: [] }
      out.push(g)
    }
    g.actions.push({ perm: p, label: MODULES[mod]?.actions?.[act] ?? act })
  }
  return out
}

/** Short summary of a role's permissions, one entry per module. */
export function summarize(perms) {
  if (perms.includes('*')) return ['Toàn quyền']
  const byMod = {}
  for (const p of perms) {
    const [mod, act] = p.split('.')
    ;(byMod[mod] ??= []).push(act)
  }
  return Object.entries(byMod).map(([mod, acts]) => {
    const m = MODULES[mod]
    const label = m?.label ?? mod
    if (acts.includes('*')) return `${label}: tất cả`
    return `${label}: ${acts.map((a) => (m?.actions?.[a] ?? a).toLowerCase()).join(', ')}`
  })
}

/** Starting points for a new role. */
export const PRESETS = [
  {
    name: 'Lễ tân',
    permissions: ['appointment.view', 'appointment.create', 'appointment.update', 'customer.view', 'customer.create', 'customer.update', 'invoice.view', 'invoice.create', 'service.view'],
  },
  { name: 'Kỹ thuật viên', permissions: ['appointment.view', 'appointment.update', 'customer.view'] },
  {
    name: 'Quản lý',
    permissions: ['appointment.*', 'invoice.*', 'customer.*', 'service.*', 'staff.*', 'inventory.*', 'cashbook.*', 'report.view', 'payroll.view'],
  },
]

/** Form rules matching the server's password check (at least 8 characters). */
export const PASSWORD_RULES = [
  { required: true, message: 'Nhập mật khẩu' },
  { min: 8, message: 'Ít nhất 8 ký tự' },
]
