import { useMemo, useRef, useState } from 'react'
import { Alert, App, Button, DatePicker, Flex, Input, InputNumber, Select, TimePicker, Typography } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorDetails, errorMessage } from '../../api/client'
import { useAvailability, useMyStaff, useRooms, useServices, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import CustomerPicker from '../../components/CustomerPicker'
import { APPT_SOURCES, dayjs, formatVND, inTz, toApi } from '../../utils/format'
import { uuid } from '../../utils/uuid'

const HM = 'HH:mm'
let seq = 0
const rowKey = () => `r${++seq}`

/** "09:00" + minutes → "HH:mm" (clamped to the same day). */
function addMin(hm, min) {
  const t = dayjs(`2000-01-01 ${hm}`).add(min, 'minute')
  return t.date() === 1 ? t.format(HM) : '23:59'
}
const minutes = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5))

function initial(appt, defaults, tz) {
  if (appt)
    return {
      customer: appt.customer_id ? { id: appt.customer_id, full_name: appt.customer_name, phone: appt.customer_phone } : null,
      date: inTz(appt.starts_at, tz).startOf('day'),
      source: appt.source ?? undefined,
      note: appt.note ?? '',
      rows: appt.items.map((i) => ({
        key: rowKey(),
        id: i.id,
        service_id: i.service_id,
        staff_id: i.staff_id ?? undefined,
        seller_staff_id: i.seller_staff_id,
        room_id: i.room_id ?? undefined,
        start: inTz(i.starts_at, tz).format(HM),
        end: inTz(i.ends_at, tz).format(HM),
        price: i.price,
      })),
    }
  const start = defaults?.start ?? dayjs().tz(tz).add(1, 'hour').startOf('hour')
  return {
    customer: null,
    date: start.startOf('day'),
    source: undefined,
    note: '',
    rows: [{ key: rowKey(), staff_id: defaults?.staff_id ?? undefined, start: start.format(HM), end: start.add(60, 'minute').format(HM) }],
  }
}

/**
 * Create (no `appt`) or edit an appointment (§10.5): customer, date, and a
 * list of services, each with its own performer, time, room and seller.
 * A new service follows the previous one; times stay editable (two staff
 * in parallel). A 409 from the server marks the clashing line and offers
 * the nearest free start.
 *
 * `defaults`: { start (dayjs), staff_id } from the calendar slot clicked.
 */
export default function AppointmentForm({ appt, defaults, branchId, tz, onDone, onCancel, submitText }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const { data: services = [] } = useServices()
  const { data: staff = [] } = useStaff(branchId)
  const { data: rooms = [] } = useRooms(branchId)
  const { data: me } = useMyStaff()
  const svcById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services])

  // The form is mounted fresh each time it opens, so props only seed the state.
  const init = useMemo(() => initial(appt, defaults, tz), []) // eslint-disable-line react-hooks/exhaustive-deps
  const [customer, setCustomer] = useState(init.customer)
  const [date, setDate] = useState(init.date)
  const [source, setSource] = useState(init.source)
  const [note, setNote] = useState(init.note)
  const [rows, setRows] = useState(init.rows)
  const [problem, setProblem] = useState(null) // { index, text, suggestion }
  const [saving, setSaving] = useState(false)
  const idemKey = useRef(uuid())
  // seller_staff_id undefined = not chosen yet: the signed-in staff member (§10.5).
  const sellerOf = (r) => (r.seller_staff_id === undefined ? (me?.id ?? null) : r.seller_staff_id)

  const update = (key, patch) => {
    setProblem(null)
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }
  const setService = (r, id) => {
    const svc = svcById.get(id)
    update(r.key, { service_id: id, end: addMin(r.start, svc?.duration_min ?? 60), price: undefined })
  }
  const setStart = (r, hm) => update(r.key, { start: hm, end: addMin(hm, Math.max(5, minutes(r.end) - minutes(r.start))) })
  const addRow = () => {
    const last = rows[rows.length - 1]
    const start = last?.end ?? '09:00'
    setRows([...rows, { key: rowKey(), start, end: addMin(start, 60), seller_staff_id: last?.seller_staff_id }])
  }

  const dayStr = date?.format('YYYY-MM-DD')
  const at = (hm) => dayjs.tz(`${dayStr} ${hm}`, tz)
  const total = rows.reduce((s, r) => s + (r.price ?? svcById.get(r.service_id)?.price ?? 0), 0)
  const totalMin = rows.reduce((s, r) => s + Math.max(0, minutes(r.end) - minutes(r.start)), 0)

  async function submit() {
    if (rows.some((r) => !r.service_id)) return setProblem({ index: rows.findIndex((r) => !r.service_id), text: 'Chọn dịch vụ cho dòng này' })
    const bad = rows.findIndex((r) => minutes(r.end) <= minutes(r.start))
    if (bad >= 0) return setProblem({ index: bad, text: 'Giờ kết thúc phải sau giờ bắt đầu' })
    const body = {
      customer_id: customer?.id ?? null,
      source: source ?? null,
      note: note || null,
      items: rows.map((r) => ({
        id: r.id,
        service_id: r.service_id,
        staff_id: r.staff_id ?? null,
        seller_staff_id: sellerOf(r),
        room_id: r.room_id ?? null,
        starts_at: toApi(at(r.start)),
        ends_at: toApi(at(r.end)),
        ...(r.priceEdited && { price: r.price }),
      })),
    }
    setSaving(true)
    try {
      const res = appt
        ? await api.patch(`/appointments/${appt.id}`, body)
        : await api.post('/appointments', { branch_id: branchId, ...body }, { headers: { 'Idempotency-Key': idemKey.current } })
      idemKey.current = uuid()
      qc.invalidateQueries({ queryKey: ['appointments'] })
      qc.invalidateQueries({ queryKey: ['availability'] })
      qc.invalidateQueries({ queryKey: ['appointment'] })
      message.success(appt ? 'Đã cập nhật lịch hẹn' : 'Đã đặt lịch')
      onDone?.(res.data)
    } catch (e) {
      const d = errorDetails(e)
      if (d?.item_index != null) {
        setProblem({ index: d.item_index, text: errorMessage(e), suggestion: d.suggested_starts_at ? inTz(d.suggested_starts_at, tz).format(HM) : null })
      } else message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="appt-form">
      <div className="appt-form-grid">
        <label>Khách hàng</label>
        <CustomerPicker value={customer?.id} selected={customer} onChange={(_, c) => setCustomer(c ?? null)} />
        <label>Ngày</label>
        <DatePicker value={date} onChange={(d) => d && setDate(d.startOf('day'))} format="DD/MM/YYYY" allowClear={false} inputReadOnly />
      </div>

      <Typography.Text strong style={{ display: 'block', margin: '12px 0 6px' }}>
        Dịch vụ
      </Typography.Text>
      {rows.map((r, i) => (
        <ItemRow
          key={r.key}
          n={i + 1}
          row={r}
          seller={sellerOf(r)}
          svc={svcById.get(r.service_id)}
          services={services}
          staff={staff}
          rooms={rooms}
          branchId={branchId}
          startsAt={dayStr && r.start ? toApi(at(r.start)) : null}
          endsAt={dayStr && r.end ? toApi(at(r.end)) : null}
          excludeId={appt?.id}
          canPrice={can('appointment.price')}
          problem={problem?.index === i ? problem : null}
          onService={(id) => setService(r, id)}
          onStart={(hm) => setStart(r, hm)}
          onChange={(patch) => update(r.key, patch)}
          onRemove={rows.length > 1 ? () => setRows(rows.filter((x) => x.key !== r.key)) : null}
        />
      ))}
      <Button icon={<PlusOutlined />} onClick={addRow} block type="dashed" disabled={rows.length >= 20}>
        Thêm dịch vụ
      </Button>

      <div className="appt-form-grid" style={{ marginTop: 12 }}>
        <label>Nguồn</label>
        <Select allowClear value={source} onChange={setSource} placeholder="Gọi điện, Zalo…" options={APPT_SOURCES.map((s) => ({ value: s, label: s }))} />
        <label>Ghi chú</label>
        <Input.TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>

      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginTop: 12 }}>
        <Typography.Text>
          Tổng: <b>{rows.length}</b> dịch vụ · <b>{totalMin}</b> phút · <b>{formatVND(total)}</b>
        </Typography.Text>
        <Flex gap={8}>
          {onCancel && <Button onClick={onCancel}>Hủy</Button>}
          <Button type="primary" loading={saving} onClick={submit}>
            {submitText ?? (appt ? 'Lưu' : 'Lưu lịch hẹn')}
          </Button>
        </Flex>
      </Flex>
    </div>
  )
}

function ItemRow({ n, row, seller, svc, services, staff, rooms, branchId, startsAt, endsAt, excludeId, canPrice, problem, onService, onStart, onChange, onRemove }) {
  const { data: avail = [] } = useAvailability(row.service_id ? branchId : null, startsAt, endsAt, excludeId)
  const freeOf = new Map(avail.map((a) => [a.staff_id, a]))
  const price = row.price ?? svc?.price ?? 0
  const staffOptions = staff.map((s) => {
    const a = freeOf.get(s.id)
    const tag = !a ? '' : a.free ? ' · Rảnh' : ` · Bận`
    return { value: s.id, label: `${s.full_name}${tag}`, className: a && !a.free ? 'opt-busy' : undefined }
  })
  const picked = row.staff_id ? freeOf.get(row.staff_id) : null
  return (
    <div className={`appt-item${problem ? ' has-problem' : ''}`}>
      <Flex align="center" gap={8}>
        <b style={{ width: 18 }}>{n}.</b>
        <Select
          style={{ flex: 1, minWidth: 0 }}
          placeholder="Chọn dịch vụ"
          value={row.service_id}
          onChange={onService}
          showSearch={{ optionFilterProp: 'label' }}
          options={services.map((s) => ({ value: s.id, label: `${s.name} · ${s.duration_min}′` }))}
        />
        {canPrice ? (
          <InputNumber
            style={{ width: 120 }}
            min={0}
            step={10000}
            value={row.service_id ? price : null}
            formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}
            parser={(v) => v.replace(/\./g, '')}
            onChange={(v) => onChange({ price: v ?? 0, priceEdited: true })}
          />
        ) : (
          <span style={{ whiteSpace: 'nowrap' }}>{formatVND(price)}</span>
        )}
        {onRemove && <Button type="text" danger icon={<DeleteOutlined />} onClick={onRemove} aria-label="Xóa dịch vụ" />}
      </Flex>
      <div className="appt-item-grid">
        <label>Nhân viên làm</label>
        <div>
          <Select
            allowClear
            style={{ width: '100%' }}
            placeholder="Chưa xếp"
            value={row.staff_id}
            onChange={(v) => onChange({ staff_id: v })}
            options={staffOptions}
            showSearch={{ optionFilterProp: 'label' }}
          />
          {picked && !picked.free && (
            <Typography.Text type="danger" style={{ fontSize: 12 }}>
              Bận đến {dayjs(picked.busy_until).format('HH:mm')}
            </Typography.Text>
          )}
        </div>
        <label>Giờ làm</label>
        <Flex gap={6} align="center">
          <TimePicker format={HM} minuteStep={5} value={dayjs(`2000-01-01 ${row.start}`)} onChange={(t) => t && onStart(t.format(HM))} allowClear={false} needConfirm={false} inputReadOnly />
          –
          <TimePicker format={HM} minuteStep={5} value={dayjs(`2000-01-01 ${row.end}`)} onChange={(t) => t && onChange({ end: t.format(HM) })} allowClear={false} needConfirm={false} inputReadOnly />
        </Flex>
        <label>Phòng</label>
        <Select allowClear placeholder="Không chọn" value={row.room_id} onChange={(v) => onChange({ room_id: v })} options={rooms.map((r) => ({ value: r.id, label: r.name }))} />
        <label>Tư vấn bán</label>
        <Select
          allowClear
          placeholder="Không có"
          value={seller ?? undefined}
          onChange={(v) => onChange({ seller_staff_id: v ?? null })}
          options={staff.map((s) => ({ value: s.id, label: s.full_name }))}
          showSearch={{ optionFilterProp: 'label' }}
        />
      </div>
      {problem && (
        <Alert
          type="error"
          showIcon
          style={{ marginTop: 8 }}
          title={problem.text}
          action={
            problem.suggestion && (
              <Button size="small" onClick={() => onStart(problem.suggestion)}>
                Dùng {problem.suggestion}
              </Button>
            )
          }
        />
      )}
    </div>
  )
}
