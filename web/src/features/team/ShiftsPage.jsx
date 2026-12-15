import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { App, Button, DatePicker, Empty, Flex, Form, Input, Modal, Popconfirm, Select, Space, Spin, Tag, TimePicker, Typography } from 'antd'
import { Person } from '../../components/ui'
import { CopyOutlined, LeftOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { dayjs, inTz, toApi } from '../../utils/format'
import { useIsMobile } from '../../utils/useIsMobile'

/** Quick shift times (branch time). */
const TEMPLATES = [
  { label: 'Sáng', start: '08:00', end: '14:00' },
  { label: 'Chiều', start: '14:00', end: '20:00' },
  { label: 'Cả ngày', start: '09:00', end: '21:00' },
]

const STATE = {
  planned: { label: 'Chưa vào ca', color: 'default' },
  working: { label: 'Đang làm', color: 'processing' },
  done: { label: 'Đã ra ca', color: 'success' },
  absent: { label: 'Vắng', color: 'error' },
}

/** A late check-in counts from this many minutes. */
const LATE_GRACE = 5

function stateOf(s, now) {
  if (s.checked_out_at) return 'done'
  if (s.checked_in_at) return 'working'
  return dayjs(s.ends_at).valueOf() < now ? 'absent' : 'planned'
}

const hours = (min) => {
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`
}

/** Monday of the week holding `day` (YYYY-MM-DD). */
const mondayOf = (day) => {
  const d = dayjs(day)
  return d.subtract((d.day() + 6) % 7, 'day').format('YYYY-MM-DD')
}

/**
 * Ca làm & chấm công. Managers (staff.view) see the branch week; with
 * staff.manage they plan shifts and correct check-ins. Everyone else sees
 * their own shifts.
 */
export default function ShiftsPage() {
  const { tz, branchId } = useCurrentBranch()
  const can = useAuth((s) => s.can)
  const manager = can('staff.view')
  const manage = can('staff.manage')
  const mobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const today = dayjs().tz(tz).format('YYYY-MM-DD')
  const week = mondayOf(params.get('week') || today)
  const day = params.get('day') || (mondayOf(today) === week ? today : week)
  const days = Array.from({ length: 7 }, (_, i) => dayjs(week).add(i, 'day').format('YYYY-MM-DD'))
  const from = dayjs.tz(`${week} 00:00`, tz)
  const to = from.add(7, 'day')
  // Page-open time, for "Vắng" (a planned shift that ended without a check-in).
  const [now] = useState(() => Date.now())

  const q = useQuery({
    queryKey: ['shifts', manager ? branchId : 'me', week],
    queryFn: () =>
      manager
        ? api.get('/shifts', { params: { from: toApi(from), to: toApi(to), branch_id: branchId } }).then((r) => r.data)
        : api.get('/me/shifts', { params: { from: toApi(from), to: toApi(to) } }).then((r) => r.data),
    enabled: !manager || !!branchId,
  })
  const { data: staff = [] } = useStaff(manager ? branchId : null)
  const [editing, setEditing] = useState(null)

  const shifts = q.data ?? []
  const dayOf = (s) => inTz(s.starts_at, tz).format('YYYY-MM-DD')
  const go = (delta) => setParams({ week: dayjs(week).add(delta * 7, 'day').format('YYYY-MM-DD') }, { replace: true })

  const header = (
    <Flex justify="space-between" align="center" gap={8} wrap style={{ marginBottom: 12 }}>
      <Space>
        <Button icon={<LeftOutlined />} onClick={() => go(-1)} aria-label="Tuần trước" />
        <DatePicker
          picker="week"
          allowClear={false}
          value={dayjs(week)}
          format={() => `${dayjs(week).format('DD/MM')} – ${dayjs(week).add(6, 'day').format('DD/MM/YYYY')}`}
          onChange={(d) => d && setParams({ week: mondayOf(d.format('YYYY-MM-DD')) }, { replace: true })}
        />
        <Button icon={<RightOutlined />} onClick={() => go(1)} aria-label="Tuần sau" />
        {mondayOf(today) !== week && <Button onClick={() => setParams({}, { replace: true })}>Tuần này</Button>}
      </Space>
      {manage && (
        <Space wrap>
          <CopyWeek week={week} tz={tz} branchId={branchId} />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({ date: day })}>
            Thêm ca
          </Button>
        </Space>
      )}
    </Flex>
  )

  const card = (s) => (
    <ShiftChip key={s.id} s={s} tz={tz} now={now} onClick={manage ? () => setEditing({ shift: s }) : undefined} />
  )

  let body
  if (!manager || mobile) {
    // One day at a time: the staff member's own week, or a manager on a phone.
    const list = shifts.filter((s) => dayOf(s) === day)
    body = (
      <>
        <div className="day-strip">
          {days.map((d) => (
            <button key={d} type="button" className={d === day ? 'on' : ''} onClick={() => setParams({ week, day: d }, { replace: true })}>
              <span>{dayjs(d).format('dd')}</span>
              <b>{dayjs(d).format('DD')}</b>
              {shifts.some((s) => dayOf(s) === d) && <i className="shift-dot" />}
            </button>
          ))}
        </div>
        {list.length === 0 ? (
          <Empty description={manager ? 'Không có ca nào trong ngày' : 'Bạn không có ca nào trong ngày'} />
        ) : (
          <div className="shift-list">
            {list.map((s) => (
              <div key={s.id} className="shift-list-row">
                {manager && <b className="shift-who">{s.staff_name}</b>}
                {card(s)}
              </div>
            ))}
          </div>
        )}
        {!manager && <WeekTotal shifts={shifts} />}
      </>
    )
  } else {
    // Rows per staff member, columns per day.
    const ids = new Set(staff.map((s) => s.id))
    const rows = [
      ...staff.map((s) => ({ id: s.id, name: s.full_name })),
      // Someone moved or deactivated who still has shifts this week.
      ...[...new Map(shifts.filter((s) => !ids.has(s.staff_id)).map((s) => [s.staff_id, { id: s.staff_id, name: s.staff_name }])).values()],
    ]
    body = (
      <div className="shift-grid-wrap">
        <div className="shift-grid">
          <div className="sg-head sg-name">Nhân viên</div>
          {days.map((d) => (
            <div key={d} className={`sg-head${d === today ? ' today' : ''}`}>
              {dayjs(d).format('dd DD/MM')}
            </div>
          ))}
          {rows.map((r) => {
            const mine = shifts.filter((s) => s.staff_id === r.id)
            return [
              <div key={`${r.id}-n`} className="sg-name">
                <Person name={r.name} size={30} />
                <WeekTotal shifts={mine} compact />
              </div>,
              ...days.map((d) => (
                <div key={`${r.id}-${d}`} className="sg-cell">
                  {mine.filter((s) => dayOf(s) === d).map(card)}
                  {manage && (
                    <button type="button" className="sg-add" aria-label={`Thêm ca ${r.name} ${d}`} onClick={() => setEditing({ date: d, staff_id: r.id })}>
                      <PlusOutlined />
                    </button>
                  )}
                </div>
              )),
            ]
          })}
        </div>
        {rows.length === 0 && <Empty description="Chi nhánh chưa có nhân viên" />}
      </div>
    )
  }

  return (
    <>
      {header}
      <Spin spinning={q.isFetching}>{body}</Spin>
      {editing && <ShiftModal init={editing} tz={tz} staff={staff} onClose={() => setEditing(null)} />}
    </>
  )
}

function ShiftChip({ s, tz, now, onClick }) {
  const st = stateOf(s, now)
  const t = (iso) => inTz(iso, tz).format('HH:mm')
  return (
    <button type="button" className={`shift-chip ${st}`} onClick={onClick} disabled={!onClick}>
      <span className="shift-time">
        {t(s.starts_at)}–{t(s.ends_at)}
      </span>
      <span className="shift-tags">
        <Tag color={STATE[st].color}>{STATE[st].label}</Tag>
        {s.late_min > LATE_GRACE && <Tag color="warning">Muộn {s.late_min}′</Tag>}
        {!s.scheduled && <Tag>Ngoài lịch</Tag>}
      </span>
      {(s.checked_in_at || s.note) && (
        <span className="shift-sub">
          {s.checked_in_at && `Vào ${t(s.checked_in_at)}`}
          {s.checked_out_at && ` · Ra ${t(s.checked_out_at)} · ${hours(s.worked_min ?? 0)}`}
          {s.note && `${s.checked_in_at ? ' · ' : ''}${s.note}`}
        </span>
      )}
    </button>
  )
}

/** Hours worked (closed shifts) and late check-ins for a set of shifts. */
function WeekTotal({ shifts, compact }) {
  const worked = shifts.reduce((n, s) => n + (s.worked_min ?? 0), 0)
  const late = shifts.filter((s) => s.late_min > LATE_GRACE).length
  const text = `${shifts.length} ca · ${hours(worked)}${late ? ` · muộn ${late}` : ''}`
  if (compact) return <div className="sub">{text}</div>
  return (
    <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>
      Cả tuần: {text}
    </Typography.Paragraph>
  )
}

/** Create a shift, or edit one (times, check-in/out corrections, note). */
function ShiftModal({ init, tz, staff, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const s = init.shift
  const T = (iso) => (iso ? inTz(iso, tz) : null)
  const initial = s
    ? { date: T(s.starts_at), start: T(s.starts_at), end: T(s.ends_at), checked_in: T(s.checked_in_at), checked_out: T(s.checked_out_at), note: s.note }
    : { staff_id: init.staff_id, date: dayjs(init.date), start: dayjs(`${init.date} 08:00`), end: dayjs(`${init.date} 14:00`) }

  // A wall-clock time on the shift's date; `after` pushes it past midnight.
  const at = (date, t, after) => {
    if (!t) return null
    let d = dayjs.tz(`${date.format('YYYY-MM-DD')} ${t.format('HH:mm')}`, tz)
    if (after && !d.isAfter(after)) d = d.add(1, 'day')
    return d
  }

  async function save(v) {
    const start = at(v.date, v.start)
    const end = at(v.date, v.end, start)
    const body = { starts_at: toApi(start), ends_at: toApi(end), note: v.note?.trim() || null }
    setSaving(true)
    try {
      if (s) {
        const cin = at(v.date, v.checked_in)
        const cout = at(v.date, v.checked_out, cin)
        await api.patch(`/shifts/${s.id}`, { ...body, checked_in_at: cin ? toApi(cin) : null, checked_out_at: cout ? toApi(cout) : null })
      } else {
        await api.post('/shifts', { ...body, staff_id: v.staff_id })
      }
      qc.invalidateQueries({ queryKey: ['shifts'] })
      qc.invalidateQueries({ queryKey: ['me-staff'] })
      message.success('Đã lưu ca làm')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    try {
      await api.delete(`/shifts/${s.id}`)
      qc.invalidateQueries({ queryKey: ['shifts'] })
      message.success('Đã xóa ca')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <Modal
      open
      title={s ? `Ca của ${s.staff_name}` : 'Thêm ca làm'}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="Lưu"
      confirmLoading={saving}
      destroyOnHidden
      footer={(origin) => (
        <Flex justify="space-between">
          {s && !s.checked_in_at ? (
            <Popconfirm title="Xóa ca này?" onConfirm={remove}>
              <Button danger>Xóa</Button>
            </Popconfirm>
          ) : (
            <span />
          )}
          <Space>{origin}</Space>
        </Flex>
      )}
    >
      <Form form={form} layout="vertical" initialValues={initial} onFinish={save}>
        {!s && (
          <Form.Item name="staff_id" label="Nhân viên" rules={[{ required: true, message: 'Chọn nhân viên' }]}>
            <Select options={staff.map((x) => ({ value: x.id, label: x.full_name }))} showSearch={{ optionFilterProp: 'label' }} />
          </Form.Item>
        )}
        <Form.Item name="date" label="Ngày" rules={[{ required: true }]}>
          <DatePicker format="dddd DD/MM/YYYY" allowClear={false} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item label="Giờ làm" required extra="Giờ kết thúc sớm hơn giờ bắt đầu = ca qua đêm.">
          <Space wrap>
            <Form.Item name="start" noStyle rules={[{ required: true }]}>
              <TimePicker format="HH:mm" minuteStep={15} allowClear={false} needConfirm={false} />
            </Form.Item>
            <span>đến</span>
            <Form.Item name="end" noStyle rules={[{ required: true }]}>
              <TimePicker format="HH:mm" minuteStep={15} allowClear={false} needConfirm={false} />
            </Form.Item>
          </Space>
          <div style={{ marginTop: 8 }}>
            <Space wrap size={4}>
              {TEMPLATES.map((t) => (
                <Button
                  key={t.label}
                  size="small"
                  onClick={() => form.setFieldsValue({ start: dayjs(`2000-01-01 ${t.start}`), end: dayjs(`2000-01-01 ${t.end}`) })}
                >
                  {t.label} {t.start}–{t.end}
                </Button>
              ))}
            </Space>
          </div>
        </Form.Item>
        {s && (
          <Form.Item label="Chấm công (sửa khi nhân viên quên)">
            <Space wrap>
              <Form.Item name="checked_in" noStyle>
                <TimePicker format="HH:mm" placeholder="Giờ vào" needConfirm={false} />
              </Form.Item>
              <Form.Item name="checked_out" noStyle>
                <TimePicker format="HH:mm" placeholder="Giờ ra" needConfirm={false} />
              </Form.Item>
            </Space>
          </Form.Item>
        )}
        <Form.Item name="note" label="Ghi chú">
          <Input maxLength={200} />
        </Form.Item>
      </Form>
    </Modal>
  )
}

/** Copies last week's planned shifts into this week, skipping clashes. */
function CopyWeek({ week, tz, branchId }) {
  const { message, modal } = App.useApp()
  const qc = useQueryClient()

  function run() {
    modal.confirm({
      title: 'Sao chép ca của tuần trước sang tuần này?',
      content: 'Ca nào trùng với ca đã có sẽ được bỏ qua.',
      okText: 'Sao chép',
      onOk: async () => {
        try {
          const from = dayjs.tz(`${week} 00:00`, tz).subtract(7, 'day')
          const prev = (await api.get('/shifts', { params: { from: toApi(from), to: toApi(from.add(7, 'day')), branch_id: branchId } })).data.filter(
            // Only shifts that start inside last week (not one running into it).
            (s) => s.scheduled && !dayjs(s.starts_at).isBefore(from),
          )
          if (prev.length === 0) {
            message.info('Tuần trước không có ca nào')
            return
          }
          const res = await Promise.allSettled(
            prev.map((s) =>
              api.post('/shifts', {
                staff_id: s.staff_id,
                starts_at: toApi(inTz(s.starts_at, tz).add(7, 'day')),
                ends_at: toApi(inTz(s.ends_at, tz).add(7, 'day')),
                note: s.note,
              }),
            ),
          )
          const ok = res.filter((r) => r.status === 'fulfilled').length
          qc.invalidateQueries({ queryKey: ['shifts'] })
          message.success(`Đã thêm ${ok} ca${ok < prev.length ? `, bỏ qua ${prev.length - ok} ca trùng` : ''}`)
        } catch (e) {
          message.error(errorMessage(e))
        }
      },
    })
  }

  return (
    <Button icon={<CopyOutlined />} onClick={run}>
      Sao chép tuần trước
    </Button>
  )
}
