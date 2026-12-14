import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
import 'dayjs/locale/vi'

dayjs.extend(utc)
dayjs.extend(timezone)
dayjs.locale('vi')

export { dayjs }

export const DEFAULT_TZ = 'Asia/Ho_Chi_Minh'

/** 350000 → "350.000 ₫" */
export function formatVND(n) {
  return `${Number(n || 0).toLocaleString('vi-VN')} ₫`
}

/** An API timestamp shown in the branch's timezone. */
export function inTz(iso, tz = DEFAULT_TZ) {
  return dayjs(iso).tz(tz)
}

export function fmtDateTime(iso, tz) {
  return inTz(iso, tz).format('DD/MM/YYYY HH:mm')
}

export function fmtTime(iso, tz) {
  return inTz(iso, tz).format('HH:mm')
}

/** Sends a dayjs value to the API (RFC 3339 with offset). */
export function toApi(d) {
  return d.format()
}

export const APPT_STATUS = {
  booked: { label: 'Đã đặt', color: 'blue' },
  confirmed: { label: 'Đã xác nhận', color: 'geekblue' },
  arrived: { label: 'Khách đã đến', color: 'gold' },
  in_service: { label: 'Đang làm', color: 'orange' },
  done: { label: 'Hoàn thành', color: 'green' },
  cancelled: { label: 'Đã hủy', color: 'default' },
  no_show: { label: 'Không đến', color: 'red' },
}

/** Calendar block colors per status: [background, border]. */
export const APPT_COLORS = {
  booked: ['#e6f4ff', '#1677ff'],
  confirmed: ['#f0f5ff', '#2f54eb'],
  arrived: ['#fffbe6', '#faad14'],
  in_service: ['#fff7e6', '#fa8c16'],
  done: ['#f6ffed', '#52c41a'],
  cancelled: ['#fafafa', '#bfbfbf'],
  no_show: ['#fff1f0', '#ff4d4f'],
}

/** Mirrors check_transition in the backend. */
export const APPT_NEXT = {
  booked: ['confirmed', 'arrived', 'cancelled', 'no_show'],
  confirmed: ['arrived', 'cancelled', 'no_show'],
  arrived: ['in_service', 'cancelled'],
  in_service: [],
}

/** Appointment payment status (§3: lọc "trạng thái thanh toán"). */
export const PAY_STATUS = {
  unpaid: { label: 'Chưa thanh toán', color: 'default' },
  partial: { label: 'Thanh toán một phần', color: 'orange' },
  paid: { label: 'Đã thanh toán', color: 'green' },
}

export const APPT_SOURCES = ['Gọi điện', 'Zalo', 'Facebook', 'Tại quầy', 'Website', 'Khác']

export const INVOICE_STATUS = {
  open: { label: 'Chưa thu', color: 'red' },
  partial: { label: 'Còn nợ', color: 'orange' },
  paid: { label: 'Đã thanh toán', color: 'green' },
  void: { label: 'Đã hủy', color: 'default' },
}

export const PAY_METHODS = [
  { value: 'cash', label: 'Tiền mặt' },
  { value: 'bank', label: 'Chuyển khoản' },
  { value: 'card', label: 'Thẻ' },
  { value: 'momo', label: 'MoMo' },
  { value: 'zalopay', label: 'ZaloPay' },
  { value: 'wallet', label: 'Thẻ trả trước' },
]
export const payLabel = (m) => PAY_METHODS.find((p) => p.value === m)?.label ?? m

export const ITEM_TYPES = {
  service: { label: 'Dịch vụ', color: 'magenta' },
  product: { label: 'Sản phẩm', color: 'blue' },
  package: { label: 'Liệu trình', color: 'purple' },
  topup: { label: 'Nạp thẻ', color: 'gold' },
}

export const PKG_STATUS = {
  active: { label: 'Đang dùng', color: 'green' },
  used_up: { label: 'Đã dùng hết', color: 'default' },
  expired: { label: 'Hết hạn', color: 'orange' },
  void: { label: 'Đã hủy', color: 'red' },
}

export const WALLET_REASONS = { topup: 'Nạp tiền', payment: 'Thanh toán', refund: 'Hoàn tiền', void: 'Hủy nạp' }

export const STOCK_REASONS = {
  purchase: 'Nhập hàng',
  sale: 'Bán',
  service_use: 'Dùng cho dịch vụ',
  adjust: 'Điều chỉnh',
  transfer: 'Chuyển kho',
}

export const CASH_CATEGORIES = {
  sale: 'Thu bán hàng',
  refund: 'Hoàn tiền hủy đơn',
  purchase: 'Nhập hàng',
  salary: 'Lương',
  rent: 'Mặt bằng',
  utilities: 'Điện nước',
  other: 'Khác',
}
export const cashCategory = (c) => CASH_CATEGORIES[c] ?? c

/** 1.5 → "1,5"; up to 3 decimals. */
export function fmtQty(n) {
  return Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 3 })
}

/**
 * Commission rates: percent values are in 0.01 % units (1500 = 15 %).
 * `fmtRate('percent', 1500)` → "15%", `fmtRate('fixed', 20000)` → "20.000 ₫".
 */
export function fmtRate(type, value) {
  if (value == null) return '—'
  return type === 'percent' ? `${(value / 100).toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%` : formatVND(value)
}
/** Percent shown in the UI (15) ↔ API units (1500). */
export const pctToApi = (pct) => Math.round((pct || 0) * 100)
export const pctFromApi = (v) => (v || 0) / 100

export const ROLE_LABEL = { perform: 'Làm dịch vụ', sell: 'Tư vấn bán' }
