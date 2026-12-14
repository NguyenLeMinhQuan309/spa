import { matchPath } from 'react-router-dom'

/** Titles of the routes shown in the top bar; `back` = a page under a tab. */
export const TITLES = [
  ['/admin/dashboard', 'Tổng quan'],
  ['/admin/schedule', 'Lịch dịch vụ'],
  ['/admin/notifications', 'Thông báo'],
  ['/admin/more', 'Nhiều hơn'],
  ['/admin/appointments/new', 'Thêm lịch hẹn', true],
  ['/admin/appointments/:id/edit', 'Sửa lịch hẹn', true],
  ['/admin/appointments/:id', 'Chi tiết lịch hẹn', true],
  ['/admin/pos', 'Thêm hóa đơn', true],
  ['/admin/invoices', 'Đơn hàng', true],
  ['/admin/customers', 'Khách hàng', true],
  ['/admin/reports', 'Báo cáo', true],
  ['/admin/cashbook', 'Sổ quỹ', true],
  ['/admin/staff', 'Nhân viên', true],
  ['/admin/commissions', 'Hoa hồng', true],
  ['/admin/payroll', 'Bảng lương', true],
  ['/admin/shifts', 'Ca làm', true],
  ['/admin/accounts', 'Tài khoản', true],
  ['/admin/roles', 'Vai trò & quyền', true],
  ['/admin/services', 'Dịch vụ', true],
  ['/admin/packages', 'Liệu trình', true],
  ['/admin/products', 'Sản phẩm', true],
  ['/admin/inventory', 'Kho', true],
  ['/admin/rooms', 'Phòng / giường', true],
  ['/admin/online-booking', 'Đặt lịch online', true],
  ['/admin/calendar', 'Lịch dạng lưới', true],
]

/** `[pattern, title, back]` for a path (mobile top bar). */
export function routeInfo(pathname) {
  return TITLES.find(([p]) => matchPath(p, pathname)) ?? [null, 'Spa', false]
}

/** Page title for the desktop header (the grid calendar is "Lịch hẹn" there). */
export function pageTitle(pathname) {
  if (matchPath('/admin/calendar', pathname)) return 'Lịch hẹn'
  if (matchPath('/admin/invoices', pathname)) return 'Hóa đơn'
  if (matchPath('/admin/pos', pathname)) return 'Thu ngân'
  return routeInfo(pathname)[1]
}
