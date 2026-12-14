import axios from 'axios'
import { useAuth } from '../app/auth'

/**
 * Axios instance for the Rust API. The access token lives in memory
 * (zustand); the refresh token is an HttpOnly cookie the browser sends to
 * /v1/auth/refresh. A 401 triggers one refresh and a retry.
 */
export const api = axios.create({ baseURL: '/v1', withCredentials: true })

api.interceptors.request.use((config) => {
  const token = useAuth.getState().token
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

let refreshing = null

/** Gets a new access token from the refresh cookie (one call at a time). */
export function refreshToken() {
  if (!refreshing) {
    refreshing = axios
      .post('/v1/auth/refresh', null, { withCredentials: true })
      .then((r) => {
        useAuth.getState().setToken(r.data.access_token)
        return r.data.access_token
      })
      .finally(() => {
        refreshing = null
      })
  }
  return refreshing
}

/** Access token valid for at least 30 more seconds (for the WebSocket). */
export async function freshToken() {
  const token = useAuth.getState().token
  if (token && tokenExp(token) - Date.now() / 1000 > 30) return token
  return refreshToken()
}

function tokenExp(token) {
  try {
    return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp
  } catch {
    return 0
  }
}

api.interceptors.response.use(
  (r) => r,
  async (error) => {
    const original = error.config
    const isAuthCall = original?.url?.startsWith('/auth/')
    if (error.response?.status === 401 && !original._retried && !isAuthCall) {
      original._retried = true
      try {
        await refreshToken()
        return api(original)
      } catch {
        useAuth.getState().clear()
      }
    }
    return Promise.reject(error)
  },
)

/** Server messages are English; show the common ones in Vietnamese. */
const VI = {
  'the staff member is already booked at this time': 'Nhân viên đã có lịch trong khung giờ này',
  'the room is already booked at this time': 'Phòng/giường đã có lịch trong khung giờ này',
  'time slot overlaps an existing booking': 'Trùng với một lịch hẹn khác',
  unauthorized: 'Sai thông tin đăng nhập hoặc phiên đã hết hạn',
  forbidden: 'Bạn không có quyền thực hiện thao tác này',
  'not found': 'Không tìm thấy dữ liệu',
  'payments exceed the invoice total': 'Số tiền thanh toán vượt quá tổng hóa đơn',
  'appointment already has an invoice': 'Lịch hẹn này đã có hóa đơn',
  'ends_at must be after starts_at': 'Giờ kết thúc phải sau giờ bắt đầu',
  'ends_at is required when there are no items': 'Chọn dịch vụ hoặc nhập thời lượng',
  'discount must be between 0 and the subtotal': 'Giảm giá không được lớn hơn tạm tính',
  'line discount must be between 0 and the line amount': 'Giảm giá dòng không được lớn hơn thành tiền',
  'invoice is already void': 'Hóa đơn đã bị hủy trước đó',
  'insufficient wallet balance': 'Số dư thẻ trả trước không đủ',
  'wallet payment needs a customer': 'Thanh toán bằng thẻ trả trước cần chọn khách hàng',
  'selling a package needs a customer': 'Bán liệu trình cần chọn khách hàng',
  'using a package needs a customer': 'Trừ buổi liệu trình cần chọn khách hàng',
  'a wallet top-up needs a customer': 'Nạp thẻ cần chọn khách hàng',
  'an invoice with a wallet top-up must be paid in full': 'Hóa đơn có nạp thẻ phải thanh toán đủ',
  'a wallet top-up cannot be paid from the wallet': 'Không thể nạp thẻ bằng chính thẻ trả trước',
  "the package has no sessions left for this service, has expired, or is not this customer's":
    'Liệu trình đã hết buổi, hết hạn hoặc không phải của khách này',
  'sessions of a package sold on this invoice were already used': 'Liệu trình bán trong hóa đơn này đã được dùng, không thể hủy',
  'the topped-up wallet balance was already spent': 'Tiền nạp thẻ đã được tiêu, không thể hủy',
  'a product appears twice': 'Một sản phẩm bị chọn hai lần',
  'a service appears twice': 'Một dịch vụ bị chọn hai lần',
  'a package needs between 1 and 30 services': 'Liệu trình cần từ 1 đến 30 dịch vụ',
  'the range may span at most 400 days': 'Chỉ xem được tối đa 400 ngày',
  'an appointment needs between 1 and 20 services': 'Lịch hẹn cần từ 1 đến 20 dịch vụ',
  'starts_at is required for the first service': 'Chọn giờ bắt đầu',
  'an appointment may not span more than 12 hours': 'Một lịch hẹn không được kéo dài quá 12 giờ',
  'an appointment may not be longer than 12 hours': 'Một dịch vụ không được dài quá 12 giờ',
  'discount must be between 0 and the subtotal (top-ups excluded)': 'Giảm giá không được lớn hơn tạm tính (không tính nạp thẻ)',
  'percent commission must be between 0 and 10000 (0.01 % units)': 'Hoa hồng phần trăm phải từ 0 đến 100%',
  'appointment_item_id does not belong to this invoice\'s appointment': 'Dòng dịch vụ không thuộc lịch hẹn này',
  'staff_id not found in this branch or inactive': 'Nhân viên không thuộc chi nhánh này hoặc đã nghỉ',
  'seller_staff_id not found in this branch or inactive': 'Người tư vấn không thuộc chi nhánh này hoặc đã nghỉ',
  'room_id not found in this branch or inactive': 'Phòng không thuộc chi nhánh này hoặc đã ngừng',
  'commission type and value must be given together': 'Nhập đủ loại và mức hoa hồng',
  'a staff member appears twice': 'Một nhân viên bị chọn hai lần',
  'method must be cash, bank, card, momo or zalopay': 'Hình thức không hợp lệ',
  'this account is not linked to a staff profile': 'Tài khoản chưa gắn với hồ sơ nhân viên',
  'the current password is wrong': 'Mật khẩu hiện tại không đúng',
  'password must be at least 8 characters': 'Mật khẩu phải có ít nhất 8 ký tự',
  'the role is still assigned to accounts': 'Vai trò đang được gán cho tài khoản, chưa xóa được',
  'the owner role cannot be changed': 'Không sửa được vai trò chủ cửa hàng',
  'this staff member already has an account': 'Nhân viên này đã có tài khoản',
  "username may use only letters, digits, '.', '_' and '-'": 'Tên đăng nhập chỉ dùng chữ không dấu, số, dấu . _ -',
  'you cannot lock your own account or change your own role': 'Không tự khóa hoặc tự đổi vai trò của mình được',
  'the staff member already has a shift at this time': 'Nhân viên đã có ca trùng giờ này',
  'a shift with a check-in cannot be deleted': 'Ca đã chấm công vào thì không xóa được',
  'a shift must end after it starts, within 24 hours': 'Ca phải kết thúc sau giờ bắt đầu và dài không quá 24 giờ',
  'check-out must come after check-in': 'Giờ ra phải sau giờ vào',
  'already checked in': 'Bạn đang trong ca rồi',
  'not checked in': 'Bạn chưa vào ca',
  'a request with this Idempotency-Key is still in progress': 'Yêu cầu đang được xử lý, vui lòng đợi',
  'enter a valid mobile number': 'Số điện thoại không hợp lệ',
  'too many codes requested; try again later': 'Bạn đã lấy mã quá nhiều lần, vui lòng thử lại sau',
  'could not send the code; try again later': 'Chưa gửi được mã, vui lòng thử lại sau',
  'full_name is required for a new customer': 'Vui lòng nhập họ tên',
  'the code has expired; ask for a new one': 'Mã đã hết hạn, vui lòng lấy mã mới',
  'the code is wrong': 'Mã xác nhận không đúng',
  'this time is no longer available': 'Khung giờ này vừa có người đặt, vui lòng chọn giờ khác',
  'this phone already has 3 upcoming online bookings': 'Số điện thoại này đã có 3 lịch hẹn sắp tới. Vui lòng liên hệ cửa hàng để đặt thêm',
  'choose between 1 and 5 services': 'Chọn từ 1 đến 5 dịch vụ',
  'a service cannot be booked online': 'Có dịch vụ không đặt online được',
  'this branch does not take online bookings': 'Chi nhánh này chưa nhận đặt lịch online',
  'this staff member does not take online bookings': 'Nhân viên này không nhận lịch online',
  'pick a date within the next 30 days': 'Chỉ đặt được trong 30 ngày tới',
  'this appointment can no longer be cancelled': 'Lịch hẹn này không hủy được nữa',
  'it is too late to cancel online; please call the shop': 'Đã quá hạn hủy online, vui lòng gọi cho cửa hàng',
  'the note may be at most 500 characters': 'Ghi chú tối đa 500 ký tự',
  'times must be HH:MM': 'Giờ không hợp lệ',
  'closing time must be after opening time': 'Giờ đóng cửa phải sau giờ mở cửa',
}

/** Machine-readable details of an error (e.g. `{ item_index, suggested_starts_at }`). */
export const errorDetails = (err) => err?.response?.data?.error?.details ?? null

export function errorMessage(err) {
  const msg = err?.response?.data?.error?.message
  if (msg) {
    if (VI[msg]) return VI[msg]
    if (msg.startsWith('duplicate value')) return 'Dữ liệu bị trùng (mã hoặc tên đã tồn tại)'
    if (msg.includes('not found, inactive or not for sale')) return 'Sản phẩm không tồn tại, ngừng bán hoặc chỉ dùng nội bộ'
    const wait = msg.match(/^wait (\d+) seconds/)
    if (wait) return `Vui lòng đợi ${wait[1]} giây rồi lấy mã mới`
    if (msg.startsWith('cannot change status')) return 'Không thể chuyển sang trạng thái này'
    if (msg.includes('can no longer be rescheduled')) return 'Lịch hẹn đã đóng, không thể đổi lịch'
    if (msg.startsWith('only ')) return msg.replace(/only (\d+) VND is still owed/, (_, n) => `Chỉ còn nợ ${Number(n).toLocaleString('vi-VN')} ₫`)
    return msg
  }
  if (err?.response) return `Lỗi máy chủ (${err.response.status})`
  return 'Không kết nối được máy chủ'
}
