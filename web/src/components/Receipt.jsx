import { fmtDateTime, formatVND, payLabel } from '../utils/format'

/** 80 mm thermal-printer style receipt. */
export function Receipt({ invoice, branch, tz }) {
  const owed = invoice.total - invoice.paid
  return (
    <div className="receipt">
      <h3>{branch?.name ?? 'Spa'}</h3>
      {branch?.address && <div className="center">{branch.address}</div>}
      {branch?.phone && <div className="center">ĐT: {branch.phone}</div>}
      <hr />
      <div className="center">
        <b>HÓA ĐƠN {invoice.code}</b>
      </div>
      <div className="center">{fmtDateTime(invoice.created_at, tz)}</div>
      {invoice.customer_name && <div>Khách: {invoice.customer_name}</div>}
      <hr />
      {invoice.items.map((it) => (
        <div key={it.id}>
          <div>{it.name}</div>
          <div className="row">
            <span>
              {it.qty} x {formatVND(it.unit_price)}
              {it.discount > 0 && ` (-${formatVND(it.discount)})`}
            </span>
            {/* Before the share of the invoice discount, so lines add up to "Tạm tính". */}
            <span>{formatVND(it.line_total + (it.order_discount ?? 0))}</span>
          </div>
        </div>
      ))}
      <hr />
      <div className="row">
        <span>Tạm tính</span>
        <span>{formatVND(invoice.subtotal)}</span>
      </div>
      {invoice.discount > 0 && (
        <div className="row">
          <span>Giảm giá</span>
          <span>-{formatVND(invoice.discount)}</span>
        </div>
      )}
      <div className="row">
        <b>TỔNG CỘNG</b>
        <b>{formatVND(invoice.total)}</b>
      </div>
      {invoice.payments.map((p) => (
        <div className="row" key={p.id}>
          <span>{payLabel(p.method)}</span>
          <span>{formatVND(p.amount)}</span>
        </div>
      ))}
      {owed > 0 && invoice.status !== 'void' && (
        <div className="row">
          <b>Còn nợ</b>
          <b>{formatVND(owed)}</b>
        </div>
      )}
      {invoice.status === 'void' && <div className="center"><b>*** ĐÃ HỦY ***</b></div>}
      <hr />
      <div className="center">Cảm ơn quý khách!</div>
    </div>
  )
}

