import {
  BedDouble,
  BookOpenText,
  CalendarClock,
  CalendarDays,
  ChartColumn,
  Contact,
  Gift,
  Globe,
  IdCard,
  Package,
  Percent,
  ReceiptText,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Users,
  Wallet,
  Warehouse,
} from 'lucide-react'

/**
 * The "Nhiều hơn" tab (§10.1), as configuration: add an entry here to add a
 * screen, no layout change needed. `perm` hides an entry (or a whole group)
 * from roles without it; a child may carry its own `perm`. `perm: null`
 * shows it to everyone (e.g. one's own commissions). `icon` (lucide) and
 * `tone` draw the tile in front of the label.
 */
export const moreMenu = [
  { key: 'pos', icon: ShoppingBag, tone: 'rose', label: 'Thu ngân', path: '/admin/pos', perm: 'invoice.create' },
  { key: 'orders', icon: ReceiptText, tone: 'violet', label: 'Đơn hàng', path: '/admin/invoices', perm: 'invoice.view' },
  { key: 'customers', icon: Users, tone: 'teal', label: 'Khách hàng', path: '/admin/customers', perm: 'customer.view' },
  {
    key: 'reports',
    label: 'Báo cáo',
    children: [
      { icon: ChartColumn, tone: 'rose', label: 'Báo cáo', path: '/admin/reports', perm: 'report.view' },
      { icon: BookOpenText, tone: 'green', label: 'Sổ quỹ', path: '/admin/cashbook', perm: 'cashbook.view' },
    ],
  },
  {
    key: 'staff',
    label: 'Nhân viên',
    children: [
      { icon: Contact, tone: 'violet', label: 'Nhân viên', path: '/admin/staff', perm: 'staff.view' },
      { icon: CalendarClock, tone: 'sky', label: 'Ca làm', path: '/admin/shifts', perm: null },
      { icon: Percent, tone: 'amber', label: 'Hoa hồng', path: '/admin/commissions', perm: null },
      { icon: Wallet, tone: 'green', label: 'Bảng lương', path: '/admin/payroll', perm: 'payroll.view' },
      { icon: IdCard, tone: 'sky', label: 'Tài khoản đăng nhập', path: '/admin/accounts', perm: 'staff.manage' },
      { icon: ShieldCheck, tone: 'violet', label: 'Vai trò & quyền', path: '/admin/roles', perm: 'staff.manage' },
    ],
  },
  {
    key: 'catalog',
    label: 'Danh mục',
    children: [
      { icon: Sparkles, tone: 'rose', label: 'Dịch vụ', path: '/admin/services', perm: 'service.view' },
      { icon: Gift, tone: 'violet', label: 'Liệu trình', path: '/admin/packages', perm: 'service.view' },
      { icon: Package, tone: 'teal', label: 'Sản phẩm', path: '/admin/products', perm: 'service.view' },
      { icon: Warehouse, tone: 'amber', label: 'Kho', path: '/admin/inventory', perm: 'inventory.view' },
      { icon: BedDouble, tone: 'sky', label: 'Phòng / giường', path: '/admin/rooms', perm: 'branch.manage' },
      { icon: Globe, tone: 'green', label: 'Đặt lịch online', path: '/admin/online-booking', perm: 'branch.manage' },
    ],
  },
  { key: 'calendar', icon: CalendarDays, tone: 'sky', label: 'Lịch dạng lưới (máy tính)', path: '/admin/calendar', perm: 'appointment.view' },
]

/** The menu filtered for a role: groups keep only the children it may open. */
export function visibleMenu(can) {
  const ok = (perm) => perm == null || can(perm)
  return moreMenu
    .filter((m) => ok(m.perm))
    .map((m) => (m.children ? { ...m, children: m.children.filter((c) => ok(c.perm)) } : m))
    .filter((m) => !m.children || m.children.length > 0)
}
