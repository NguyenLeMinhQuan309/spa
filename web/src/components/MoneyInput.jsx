import { InputNumber } from 'antd'

const fmt = (v) => (v === undefined || v === null || v === '' ? '' : `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, '.'))
const parse = (v) => (v ? v.replace(/[^\d]/g, '') : '')

/** VND amount input: "350.000", whole numbers only. */
export default function MoneyInput(props) {
  return <InputNumber min={0} step={10000} formatter={fmt} parser={parse} suffix="₫" style={{ width: '100%' }} {...props} />
}
