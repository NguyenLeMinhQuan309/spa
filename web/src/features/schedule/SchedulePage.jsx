import { useState } from 'react'
import { Badge, Button, Segmented } from 'antd'
import { CalendarPicker, Checkbox, Popup, Selector } from 'antd-mobile'
import { CalendarOutlined, FilterOutlined, TeamOutlined } from '@ant-design/icons'
import { useCurrentBranch, useStaff } from '../../api/hooks'
import { APPT_STATUS, PAY_STATUS, dayjs } from '../../utils/format'
import { useScheduleFilters } from './filters'
import ListView from './ListView'
import { StaffView, TimeView } from './DayViews'

/** Lịch dịch vụ (§10.3): filters, then a list, a time axis or staff columns. */
export default function SchedulePage() {
  const { branchId, tz } = useCurrentBranch()
  const [f, set] = useScheduleFilters(tz)
  const { data: staff = [] } = useStaff(branchId)
  const [open, setOpen] = useState(null) // 'dates' | 'staff' | 'filter'

  const fmt = (d) => dayjs(d).format('DD/MM')
  const dates = f.from === f.to ? fmt(f.from) : `${fmt(f.from)} – ${fmt(f.to)}`
  const staffLabel = f.staff.length === 0 ? 'Tất cả' : f.staff.length === 1 ? (staff.find((s) => s.id === f.staff[0])?.full_name ?? '1 người') : `${f.staff.length} người`
  const nFilters = (f.status.length ? 1 : 0) + (f.pay.length ? 1 : 0)

  return (
    <div className="sched">
      <div className="sched-filters">
        <Button size="small" icon={<CalendarOutlined />} onClick={() => setOpen('dates')}>
          {dates}
        </Button>
        <Button size="small" icon={<TeamOutlined />} onClick={() => setOpen('staff')}>
          {staffLabel}
        </Button>
        <Badge count={nFilters} size="small">
          <Button size="small" icon={<FilterOutlined />} type={nFilters ? 'primary' : 'default'} ghost={!!nFilters} onClick={() => setOpen('filter')}>
            Lọc
          </Button>
        </Badge>
      </div>
      <Segmented
        block
        value={f.view}
        onChange={(view) => set({ view })}
        options={[
          { value: 'list', label: 'Danh sách' },
          { value: 'time', label: 'Thời gian' },
          { value: 'staff', label: 'Nhân viên' },
        ]}
        style={{ marginBottom: 8 }}
      />

      {f.view === 'list' && <ListView f={f} branchId={branchId} tz={tz} />}
      {f.view === 'time' && <TimeView f={f} set={set} branchId={branchId} tz={tz} />}
      {f.view === 'staff' && <StaffView f={f} set={set} branchId={branchId} tz={tz} staff={staff} />}

      <CalendarPicker
        visible={open === 'dates'}
        selectionMode="range"
        title="Chọn khoảng ngày"
        weekStartsOn="Monday"
        defaultValue={[dayjs(f.from).toDate(), dayjs(f.to).toDate()]}
        onClose={() => setOpen(null)}
        onConfirm={(v) => {
          if (v) set({ from: dayjs(v[0]).format('YYYY-MM-DD'), to: dayjs(v[1]).format('YYYY-MM-DD'), day: null })
          setOpen(null)
        }}
      />

      <StaffSheet visible={open === 'staff'} staff={staff} value={f.staff} onClose={() => setOpen(null)} onApply={(ids) => set({ staff: ids })} />
      <FilterSheet visible={open === 'filter'} f={f} onClose={() => setOpen(null)} onApply={(p) => set(p)} />
    </div>
  )
}

function StaffSheet({ visible, staff, value, onClose, onApply }) {
  // Explicit ids while the sheet is open; applying "everyone" (or nobody) clears the filter.
  const ids = staff.map((s) => s.id)
  const [picked, setPicked] = useState([])
  const all = picked.length === ids.length && ids.length > 0
  return (
    <Popup
      visible={visible}
      onMaskClick={onClose}
      afterShow={() => setPicked(value.length ? value : ids)}
      bodyStyle={{ borderRadius: '16px 16px 0 0', maxHeight: '75vh', overflow: 'auto' }}
    >
      <div className="m-sheet">
        <div className="m-sheet-title">Nhân viên</div>
        <Checkbox checked={all} indeterminate={!all && picked.length > 0} onChange={(c) => setPicked(c ? ids : [])} style={{ marginBottom: 12 }}>
          Chọn tất cả
        </Checkbox>
        <Checkbox.Group value={picked} onChange={setPicked}>
          <div className="sheet-checks">
            {staff.map((s) => (
              <Checkbox key={s.id} value={s.id}>
                {s.full_name}
              </Checkbox>
            ))}
          </div>
        </Checkbox.Group>
        <SheetButtons
          onClear={() => setPicked(ids)}
          onApply={() => {
            onApply(all ? [] : picked)
            onClose()
          }}
        />
      </div>
    </Popup>
  )
}

function FilterSheet({ visible, f, onClose, onApply }) {
  const [status, setStatus] = useState(f.status)
  const [pay, setPay] = useState(f.pay)
  return (
    <Popup
      visible={visible}
      onMaskClick={onClose}
      afterShow={() => {
        setStatus(f.status)
        setPay(f.pay)
      }}
      bodyStyle={{ borderRadius: '16px 16px 0 0' }}
    >
      <div className="m-sheet">
        <div className="m-sheet-title">Lọc</div>
        <div className="sheet-label">Trạng thái khách</div>
        <Selector multiple columns={3} value={status} onChange={setStatus} options={Object.entries(APPT_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
        <div className="sheet-label">Trạng thái thanh toán</div>
        <Selector multiple columns={2} value={pay} onChange={setPay} options={Object.entries(PAY_STATUS).map(([value, s]) => ({ value, label: s.label }))} />
        <SheetButtons
          onClear={() => {
            setStatus([])
            setPay([])
          }}
          onApply={() => {
            onApply({ status, pay })
            onClose()
          }}
        />
      </div>
    </Popup>
  )
}

function SheetButtons({ onClear, onApply }) {
  return (
    <div className="sheet-buttons">
      <Button onClick={onClear}>Xóa lọc</Button>
      <Button type="primary" onClick={onApply}>
        Áp dụng
      </Button>
    </div>
  )
}
