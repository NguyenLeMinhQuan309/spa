import { useState } from 'react'
import { InputNumber, Select, Space } from 'antd'
import MoneyInput from './MoneyInput'
import { pctFromApi, pctToApi } from '../utils/format'

const TYPES = [
  { value: 'percent', label: '%' },
  { value: 'fixed', label: '₫ / lần' },
]

/**
 * A commission rate: `value` is `{ type, value }` in API units (percent in
 * 0.01 %, so 1500 = 15 %; fixed in VND). The user types whole percents.
 * `allowEmpty` (per-staff overrides): an empty value means "use the
 * service's rate" and is reported as `null`.
 */
export default function CommissionInput({ value, onChange, allowEmpty = false, size, placeholder }) {
  // The chosen type is kept locally too, so an empty override can still switch to "fixed".
  const [localType, setLocalType] = useState('percent')
  const type = value?.type ?? localType
  const raw = value?.value
  const set = (t, v) => {
    setLocalType(t)
    onChange?.(allowEmpty && (v === null || v === undefined) ? null : { type: t, value: v ?? 0 })
  }
  return (
    <Space.Compact style={{ width: '100%' }} size={size}>
      <Select style={{ width: 92 }} value={type} options={TYPES} onChange={(t) => set(t, t === type ? raw : null)} size={size} />
      {type === 'fixed' ? (
        <MoneyInput value={raw} onChange={(v) => set('fixed', v)} placeholder={placeholder} size={size} style={{ flex: 1 }} />
      ) : (
        <InputNumber
          style={{ flex: 1 }}
          size={size}
          min={0}
          max={100}
          step={1}
          placeholder={placeholder}
          value={raw == null ? null : pctFromApi(raw)}
          onChange={(v) => set('percent', v == null ? null : pctToApi(v))}
          suffix="%"
        />
      )}
    </Space.Compact>
  )
}
