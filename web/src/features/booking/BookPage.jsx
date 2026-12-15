import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { App, Button, Card, Checkbox, DatePicker, Empty, Form, Input, Result, Segmented, Skeleton, Tag } from 'antd'
import { ArrowLeftOutlined } from '@ant-design/icons'
import { Clock3, MapPin } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../api/client'
import { dayjs, formatVND, inTz } from '../../utils/format'
import { uuid } from '../../utils/uuid'
import { capi, saveBooking, saveContact, savedContact } from './customerApi'
import { useShop } from './shop'

const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
const STRIP_DAYS = 14

/**
 * Online booking in three steps: services → time → confirm (name and phone,
 * no verification). Free times come from /public/{tenant}/slots; the booking
 * token the server returns is kept on this device for "Lịch của tôi".
 */
export default function BookPage() {
  const { tenantId, info } = useShop()
  const { message } = App.useApp()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [form] = Form.useForm()

  const [step, setStep] = useState('services')
  const [branchId, setBranchId] = useState(info.branches[0]?.id)
  const [picked, setPicked] = useState([])
  const [staffId, setStaffId] = useState(null)
  const [date, setDate] = useState(null)
  const [slot, setSlot] = useState(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)
  const idemKey = useRef(uuid())

  const branch = info.branches.find((b) => b.id === branchId) ?? info.branches[0]
  const tz = branch.timezone
  const today = dayjs().tz(tz).startOf('day')
  const day = date ?? today.format('YYYY-MM-DD')
  const chosen = picked.map((id) => info.services.find((s) => s.id === id)).filter(Boolean)
  const total = chosen.reduce((a, s) => a + s.price, 0)
  const minutes = chosen.reduce((a, s) => a + s.duration_min, 0)
  const staff = info.staff.filter((s) => s.branch_id === branch.id)
  const staffName = staffId ? staff.find((s) => s.id === staffId)?.full_name : null

  const groups = useMemo(() => {
    const out = []
    for (const s of info.services) {
      const name = s.category ?? 'Dịch vụ khác'
      let g = out.find((x) => x.name === name)
      if (!g) out.push((g = { name, items: [] }))
      g.items.push(s)
    }
    return out
  }, [info.services])

  const slots = useQuery({
    queryKey: ['book-slots', tenantId, branch.id, day, picked.join(','), staffId],
    queryFn: () =>
      capi
        .get(`/public/${tenantId}/slots`, { params: { branch_id: branch.id, date: day, service_ids: picked.join(','), staff_id: staffId ?? undefined } })
        .then((r) => r.data),
    enabled: step === 'time' && picked.length > 0,
  })

  const toggle = (id) => {
    setSlot(null)
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 5 ? p : [...p, id]))
  }

  async function book({ full_name, phone, note }) {
    setBusy(true)
    try {
      const contact = { full_name: full_name.trim(), phone: phone.trim() }
      const r = await capi.post(
        `/public/${tenantId}/appointments`,
        { branch_id: branch.id, service_ids: picked, starts_at: slot, staff_id: staffId, note: note?.trim() || null, ...contact },
        { headers: { 'Idempotency-Key': idemKey.current } },
      )
      idemKey.current = uuid()
      if (r.data.manage_token) saveBooking(tenantId, r.data.id, r.data.manage_token)
      saveContact(contact)
      setDone(r.data)
      qc.invalidateQueries({ queryKey: ['my-bookings'] })
    } catch (e) {
      message.error(errorMessage(e))
      if (e?.response?.status === 409) {
        setSlot(null)
        setStep('time')
        slots.refetch()
      }
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    const start = inTz(done.starts_at, tz)
    return (
      <Result
        status="success"
        title="Đặt lịch thành công"
        subTitle={`${start.format('HH:mm')} ${WEEKDAY[start.day()]} ${start.format('DD/MM/YYYY')} tại ${branch.name}. Cửa hàng sẽ nhắn tin nhắc lịch trước giờ hẹn.`}
        extra={[
          <Button key="me" type="primary" onClick={() => navigate(`/book/${tenantId}/me`)}>
            Xem lịch của tôi
          </Button>,
          <Button
            key="again"
            onClick={() => {
              setDone(null)
              setPicked([])
              setSlot(null)
              form.setFieldValue('note', '')
              setStep('services')
            }}
          >
            Đặt thêm lịch
          </Button>,
        ]}
      />
    )
  }

  const back = (to) => (
    <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => setStep(to)} className="bk-back">
      Quay lại
    </Button>
  )

  return (
    <div className="bk-book">
      <ol className="bk-steps">
        {[
          ['services', 'Dịch vụ'],
          ['time', 'Thời gian'],
          ['confirm', 'Xác nhận'],
        ].map(([k, label], i) => (
          <li key={k} className={step === k ? 'on' : ['services', 'time', 'confirm'].indexOf(step) > i ? 'past' : ''}>
            <span>{i + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      {step === 'services' && (
        <>
          {info.branches.length > 1 && (
            <Segmented
              block
              value={branch.id}
              onChange={(v) => {
                setBranchId(v)
                setStaffId(null)
                setSlot(null)
              }}
              options={info.branches.map((b) => ({ value: b.id, label: b.name }))}
              style={{ marginBottom: 12 }}
            />
          )}
          <div className="bk-hero">
            <div className="bk-hero-title">Chào mừng bạn 👋</div>
            <div className="bk-hero-text">Chọn dịch vụ, giờ phù hợp và giữ chỗ chỉ trong một phút.</div>
            <div className="bk-branch">
              <MapPin size={14} /> {branch.name}
              {branch.address ? ` · ${branch.address}` : ''}
            </div>
            <div className="bk-branch">
              <Clock3 size={14} /> Mở cửa {branch.open_time}–{branch.close_time}
            </div>
          </div>
          {groups.length === 0 && <Empty description="Cửa hàng chưa có dịch vụ đặt online" />}
          {groups.map((g) => (
            <section key={g.name} className="bk-group">
              <h3>{g.name}</h3>
              {g.items.map((s) => {
                const on = picked.includes(s.id)
                return (
                  <label key={s.id} className={`bk-svc${on ? ' on' : ''}`}>
                    <Checkbox checked={on} onChange={() => toggle(s.id)} />
                    <div className="bk-svc-main">
                      <div className="bk-svc-name">{s.name}</div>
                      <div className="bk-muted">
                        <Clock3 size={12} /> {s.duration_min} phút
                      </div>
                    </div>
                    <div className="bk-price">{formatVND(s.price)}</div>
                  </label>
                )
              })}
            </section>
          ))}
          <div className="bk-bar">
            <div>
              <b>{picked.length ? formatVND(total) : 'Chọn dịch vụ'}</b>
              {picked.length > 0 && (
                <div className="bk-muted">
                  {picked.length} dịch vụ · {minutes} phút
                </div>
              )}
            </div>
            <Button type="primary" size="large" disabled={!picked.length} onClick={() => setStep('time')}>
              Chọn giờ
            </Button>
          </div>
        </>
      )}

      {step === 'time' && (
        <>
          {back('services')}
          {staff.length > 0 && (
            <>
              <h3 className="bk-h">Nhân viên</h3>
              <div className="bk-chips">
                <button type="button" className={!staffId ? 'on' : ''} onClick={() => (setStaffId(null), setSlot(null))}>
                  Bất kỳ
                </button>
                {staff.map((s) => (
                  <button type="button" key={s.id} className={staffId === s.id ? 'on' : ''} onClick={() => (setStaffId(s.id), setSlot(null))}>
                    {s.full_name}
                  </button>
                ))}
              </div>
            </>
          )}
          <h3 className="bk-h">Ngày</h3>
          <div className="bk-days">
            {Array.from({ length: STRIP_DAYS }, (_, i) => today.add(i, 'day')).map((d) => {
              const k = d.format('YYYY-MM-DD')
              return (
                <button type="button" key={k} className={day === k ? 'on' : ''} onClick={() => (setDate(k), setSlot(null))}>
                  <small>{d.isSame(today) ? 'Hôm nay' : WEEKDAY[d.day()]}</small>
                  <b>{d.format('DD')}</b>
                  <small>Th{d.format('M')}</small>
                </button>
              )
            })}
          </div>
          <DatePicker
            className="bk-more-days"
            placeholder="Ngày khác…"
            format="DD/MM/YYYY"
            inputReadOnly
            value={date && dayjs(date).diff(today, 'day') >= STRIP_DAYS ? dayjs(date) : null}
            disabledDate={(d) => d.isBefore(today, 'day') || d.diff(today, 'day') > info.horizon_days}
            onChange={(d) => d && (setDate(d.format('YYYY-MM-DD')), setSlot(null))}
          />
          <h3 className="bk-h">Giờ bắt đầu</h3>
          {slots.isLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : slots.isError ? (
            <Empty description={errorMessage(slots.error)} />
          ) : slots.data?.slots.length ? (
            <div className="bk-slots">
              {slots.data.slots.map((t) => (
                <button type="button" key={t} className={slot === t ? 'on' : ''} onClick={() => setSlot(t)}>
                  {inTz(t, tz).format('HH:mm')}
                </button>
              ))}
            </div>
          ) : (
            <Empty description="Ngày này đã kín lịch, vui lòng chọn ngày khác" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          )}
          <div className="bk-bar">
            <div>
              <b>{slot ? `${inTz(slot, tz).format('HH:mm')} · ${dayjs(day).format('DD/MM')}` : 'Chọn giờ'}</b>
              <div className="bk-muted">
                {picked.length} dịch vụ · {minutes} phút
              </div>
            </div>
            <Button type="primary" size="large" disabled={!slot} onClick={() => setStep('confirm')}>
              Tiếp tục
            </Button>
          </div>
        </>
      )}

      {step === 'confirm' && slot && (
        <>
          {back('time')}
          <Card size="small" className="bk-summary">
            <div className="bk-when">
              {inTz(slot, tz).format('HH:mm')} · {WEEKDAY[inTz(slot, tz).day()]} {inTz(slot, tz).format('DD/MM/YYYY')}
            </div>
            <div className="bk-muted">
              <MapPin size={14} /> {branch.name}
              {branch.address ? `, ${branch.address}` : ''}
            </div>
            <ul>
              {chosen.map((s) => (
                <li key={s.id}>
                  <span>
                    {s.name} <span className="bk-muted">· {s.duration_min} phút</span>
                  </span>
                  <span>{formatVND(s.price)}</span>
                </li>
              ))}
            </ul>
            <div className="bk-total">
              <span>Tạm tính</span>
              <b>{formatVND(total)}</b>
            </div>
            <Tag>{staffName ? `Nhân viên: ${staffName}` : 'Nhân viên bất kỳ'}</Tag>
          </Card>
          <Card size="small" title="Thông tin của bạn" style={{ marginTop: 12 }}>
            <Form form={form} layout="vertical" requiredMark={false} initialValues={savedContact()} onFinish={book}>
              <Form.Item name="full_name" label="Họ tên" rules={[{ required: true, whitespace: true, message: 'Nhập họ tên' }, { max: 100 }]}>
                <Input autoComplete="name" placeholder="Nguyễn Thị Lan" />
              </Form.Item>
              <Form.Item
                name="phone"
                label="Số điện thoại"
                validateTrigger="onBlur"
                rules={[
                  { required: true, message: 'Nhập số điện thoại' },
                  { pattern: /^(\+?84|0)\s*[1-9](\s*\d){8}$/, message: 'Số điện thoại chưa đúng' },
                ]}
              >
                <Input type="tel" inputMode="tel" autoComplete="tel" placeholder="09xx xxx xxx" />
              </Form.Item>
              <Form.Item name="note" label="Ghi chú">
                <Input.TextArea maxLength={500} autoSize={{ minRows: 2, maxRows: 4 }} placeholder="Không bắt buộc" />
              </Form.Item>
              <Button type="primary" htmlType="submit" size="large" block loading={busy}>
                Xác nhận đặt lịch
              </Button>
            </Form>
          </Card>
        </>
      )}
    </div>
  )
}
