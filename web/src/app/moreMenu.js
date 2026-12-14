/**
 * The "Nhiều hơn" tab (§10.1), as configuration: add an entry here to add a
 * screen, no layout change needed. `perm` hides an entry (or a whole group)
 * from roles without it; a child may carry its own `perm`. `perm: null`
 * shows it to everyone (e.g. one's own commissions).
 */
export const moreMenu = [
  { key: 'pos', label: 'Thu ngân', path: '/admin/pos', perm: 'invoice.create' },
  { key: 'orders', label: 'Đơn hàng', path: '/admin/invoices', perm: 'invoice.view' },
  { key: 'customers', label: 'Khách hàng', path: '/admin/customers', perm: 'customer.view' },
  {
    key: 'reports',
    label: 'Báo cáo',
    children: [
      { label: 'Báo cáo', path: '/admin/reports', perm: 'report.view' },
      { label: 'Sổ quỹ', path: '/admin/cashbook', perm: 'cashbook.view' },
    ],
  },
  {
    key: 'staff',
    label: 'Nhân viên',
    children: [
      { label: 'Nhân viên', path: '/admin/staff', perm: 'staff.view' },
      { label: 'Ca làm', path: '/admin/shifts', perm: null },
      { label: 'Hoa hồng', path: '/admin/commissions', perm: null },
      { label: 'Bảng lương', path: '/admin/payroll', perm: 'payroll.view' },
      { label: 'Tài khoản đăng nhập', path: '/admin/accounts', perm: 'staff.manage' },
      { label: 'Vai trò & quyền', path: '/admin/roles', perm: 'staff.manage' },
    ],
  },
  {
    key: 'catalog',
    label: 'Danh mục',
    children: [
      { label: 'Dịch vụ', path: '/admin/services', perm: 'service.view' },
      { label: 'Liệu trình', path: '/admin/packages', perm: 'service.view' },
      { label: 'Sản phẩm', path: '/admin/products', perm: 'service.view' },
      { label: 'Kho', path: '/admin/inventory', perm: 'inventory.view' },
      { label: 'Phòng / giường', path: '/admin/rooms', perm: 'branch.manage' },
      { label: 'Đặt lịch online', path: '/admin/online-booking', perm: 'branch.manage' },
    ],
  },
  { key: 'calendar', label: 'Lịch dạng lưới (máy tính)', path: '/admin/calendar', perm: 'appointment.view' },
]

/** The menu filtered for a role: groups keep only the children it may open. */
export function visibleMenu(can) {
  const ok = (perm) => perm == null || can(perm)
  return moreMenu
    .filter((m) => ok(m.perm))
    .map((m) => (m.children ? { ...m, children: m.children.filter((c) => ok(c.perm)) } : m))
    .filter((m) => !m.children || m.children.length > 0)
}
