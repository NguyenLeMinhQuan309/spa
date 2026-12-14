import { inTz } from '../../utils/format'

const GREEN = 'FFC4D79B'
const HEAD = 'FFEBF1DE'
const MONEY = '#,##0'
const thin = { style: 'thin', color: { argb: 'FF808080' } }
const BOX = { top: thin, left: thin, bottom: thin, right: thin }

export const customerLabel = (l) => (l.customer_name ? [l.customer_code, l.customer_name].filter(Boolean).join(' - ') : 'Khách lẻ')

/** Excel sheet names: at most 31 characters, none of []:*?/\ and unique. */
function sheetName(name, used) {
  const base = (name || 'Nhân viên').replace(/[[\]:*?/\\]/g, ' ').slice(0, 28).trim() || 'Nhân viên'
  let n = base
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`
  used.add(n.toLowerCase())
  return n
}

function styleRow(row, from, to, extra = {}) {
  for (let c = from; c <= to; c++) {
    const cell = row.getCell(c)
    cell.border = BOX
    Object.assign(cell, extra)
  }
}

/**
 * One staff member's sheet: base salary and total commission on top, then
 * the commission lines (STT, Ngày, Khách hàng, Tên hàng, Doanh thu tính
 * thưởng, Doanh thu tính hoa hồng, Mức, Tiền hoa hồng).
 */
function commissionSheet(wb, name, staff, lines, monthLabel, tz) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 3 }] })
  ws.columns = [
    { width: 6 }, // A STT
    { width: 12 }, // B Ngày
    { width: 28 }, // C Khách hàng
    { width: 38 }, // D Tên hàng
    { width: 15 }, // E Doanh thu tính thưởng
    { width: 15 }, // F Doanh thu tính hoa hồng
    { width: 10 }, // G Mức
    { width: 15 }, // H Tiền hoa hồng
  ]
  ws.mergeCells('A1:H1')
  const t = ws.getCell('A1')
  t.value = `Hoa hồng theo doanh thu cá nhân - ${staff.full_name} - Tháng ${monthLabel}`
  t.font = { bold: true, size: 12 }
  t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } }
  t.alignment = { vertical: 'middle' }
  ws.getRow(1).height = 22

  // Row 2: Lương cơ bản | value ... Tổng hoa hồng | value (above Tiền hoa hồng).
  const first = 4
  const last = first + Math.max(lines.length, 1) - 1
  const top = ws.getRow(2)
  top.height = 20
  ws.mergeCells('A2:B2')
  top.getCell(1).value = 'Lương cơ bản'
  top.getCell(3).value = staff.base_salary
  top.getCell(3).numFmt = MONEY
  top.getCell(3).alignment = { horizontal: 'left' }
  ws.mergeCells('E2:G2')
  top.getCell(5).value = 'Tổng hoa hồng'
  top.getCell(5).alignment = { horizontal: 'right' }
  top.getCell(8).value = { formula: `SUM(H${first}:H${last})`, result: lines.reduce((s, l) => s + l.amount, 0) }
  top.getCell(8).numFmt = MONEY
  for (const c of [1, 3, 5, 8]) top.getCell(c).font = { bold: true }

  const head = ws.getRow(3)
  head.values = ['STT', 'Ngày', 'Khách hàng', 'Tên hàng', 'Doanh thu tính thưởng', 'Doanh thu tính hoa hồng', 'Mức', 'Tiền hoa hồng']
  head.height = 32
  styleRow(head, 1, 8, {
    font: { bold: true },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } },
  })

  lines.forEach((l, i) => {
    const r = ws.getRow(first + i)
    r.values = [
      i + 1,
      inTz(l.created_at, tz).format('DD/MM/YYYY'),
      customerLabel(l),
      l.role === 'sell' ? `${l.item_name} (tư vấn bán)` : l.item_name,
      l.revenue,
      l.base_amount,
      l.rate_type === 'percent' ? l.rate_value / 10000 : l.rate_value,
      l.amount,
    ]
    styleRow(r, 1, 8)
    r.getCell(1).alignment = { horizontal: 'center' }
    r.getCell(2).alignment = { horizontal: 'center' }
    for (const c of [5, 6, 8]) r.getCell(c).numFmt = MONEY
    r.getCell(7).numFmt = l.rate_type === 'percent' ? '0.00%' : MONEY
  })
  return ws
}

/** The month's payroll, one row per staff member. */
function summarySheet(wb, rows, monthLabel, branchName) {
  const ws = wb.addWorksheet('Bảng lương', { views: [{ state: 'frozen', ySplit: 2 }] })
  const cols = [
    ['STT', 6],
    ['Nhân viên', 26],
    ['Chức vụ', 16],
    ['Ngày công', 10],
    ['Lương cơ bản', 15],
    ['Doanh thu tính thưởng', 16],
    ['HH làm dịch vụ', 15],
    ['HH tư vấn bán', 15],
    ['Tổng hoa hồng', 15],
    ['Tổng lương', 16],
  ]
  ws.columns = cols.map(([, width]) => ({ width }))
  ws.mergeCells('A1:J1')
  const t = ws.getCell('A1')
  t.value = `Bảng lương tháng ${monthLabel}${branchName ? ` - ${branchName}` : ''}`
  t.font = { bold: true, size: 12 }
  t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } }
  ws.getRow(1).height = 22

  const head = ws.getRow(2)
  head.values = cols.map(([h]) => h)
  head.height = 32
  styleRow(head, 1, 10, {
    font: { bold: true },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } },
  })
  rows.forEach((s, i) => {
    const r = ws.getRow(3 + i)
    r.values = [i + 1, s.full_name, s.position ?? '', s.work_days, s.base_salary, s.revenue, s.perform, s.sell, s.commission, s.total]
    styleRow(r, 1, 10)
    r.getCell(1).alignment = { horizontal: 'center' }
    r.getCell(4).alignment = { horizontal: 'center' }
    for (let c = 5; c <= 10; c++) r.getCell(c).numFmt = MONEY
    r.getCell(10).font = { bold: true }
  })
  const end = 2 + rows.length
  const sum = ws.getRow(end + 1)
  sum.getCell(2).value = 'Tổng cộng'
  for (let c = 4; c <= 10; c++) {
    const col = String.fromCharCode(64 + c)
    const key = [null, null, null, 'work_days', 'base_salary', 'revenue', 'perform', 'sell', 'commission', 'total'][c - 1]
    sum.getCell(c).value = { formula: `SUM(${col}3:${col}${end})`, result: rows.reduce((a, s) => a + (s[key] || 0), 0) }
    if (c > 4) sum.getCell(c).numFmt = MONEY
  }
  styleRow(sum, 1, 10, { font: { bold: true } })
  return ws
}

/**
 * Builds and downloads the workbook: for several staff, a "Bảng lương"
 * sheet, then one sheet per staff member in `rows`.
 */
export async function exportPayroll({ rows, lines, month, tz, branchName, fileName, single = false }) {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Spa'
  wb.created = new Date()
  wb.calcProperties.fullCalcOnLoad = true
  const monthLabel = month.format('MM/YYYY')
  // One person: just their sheet. Everyone: the payroll summary first.
  if (!single) summarySheet(wb, rows, monthLabel, branchName)
  const used = new Set(single ? [] : ['bảng lương'])
  for (const s of rows) {
    const mine = lines.filter((l) => l.staff_id === s.staff_id)
    commissionSheet(wb, sheetName(s.full_name, used), s, mine, monthLabel, tz)
  }
  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
