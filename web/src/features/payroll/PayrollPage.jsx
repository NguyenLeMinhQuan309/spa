import { useState } from 'react'
import { App, Button, Card, DatePicker, Drawer, Flex, Statistic, Table, Tag } from 'antd'
import { DownloadOutlined, FileExcelOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch } from '../../api/hooks'
import { ROLE_LABEL, dayjs, fmtRate, formatVND, inTz } from '../../utils/format'
import { useIsMobile } from '../../utils/useIsMobile'
import { customerLabel, exportPayroll } from './exportPayroll'

const money = (v) => <span className={v < 0 ? 'neg' : undefined}>{formatVND(v)}</span>

/**
 * Bảng lương: base salary + commissions per staff member for a month, with
 * an Excel export for everyone or for one person (payroll.view).
 */
export default function PayrollPage() {
  const { message } = App.useApp()
  const { branchId, branch, tz } = useCurrentBranch()
  const mobile = useIsMobile()
  const [month, setMonth] = useState(() => dayjs().tz(tz).startOf('month'))
  const [open, setOpen] = useState(null)
  const [busy, setBusy] = useState(null)
  const m = month.format('YYYY-MM')
  const params = { branch_id: branchId, month: m }

  const { data, isFetching } = useQuery({
    queryKey: ['payroll', branchId, m],
    queryFn: () => api.get('/payroll', { params }).then((r) => r.data),
    enabled: !!branchId,
  })
  const rows = data?.rows ?? []
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0)

  async function download(staff) {
    setBusy(staff?.staff_id ?? 'all')
    try {
      const lines = await api.get('/payroll/lines', { params: { ...params, staff_id: staff?.staff_id } }).then((r) => r.data)
      const tag = month.format('MM-YYYY')
      await exportPayroll({
        rows: staff ? [staff] : rows,
        single: !!staff,
        lines,
        month,
        tz,
        branchName: branch?.name,
        fileName: staff ? `Bảng lương ${tag} - ${staff.full_name}.xlsx` : `Bảng lương ${tag}.xlsx`,
      })
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const columns = [
    {
      title: 'Nhân viên',
      dataIndex: 'full_name',
      render: (v, r) => (
        <div>
          <a onClick={() => setOpen(r)}>{v}</a>
          {!r.is_active && <Tag style={{ marginLeft: 6 }}>Nghỉ</Tag>}
          {r.position && <div className="muted small">{r.position}</div>}
        </div>
      ),
    },
    { title: 'Ngày công', dataIndex: 'work_days', align: 'center', width: 96 },
    { title: 'Lương cơ bản', dataIndex: 'base_salary', align: 'right', render: money },
    { title: 'Doanh thu', dataIndex: 'revenue', align: 'right', render: money },
    { title: 'HH làm DV', dataIndex: 'perform', align: 'right', render: money },
    { title: 'HH tư vấn bán', dataIndex: 'sell', align: 'right', render: money },
    { title: 'Tổng lương', dataIndex: 'total', align: 'right', render: (v) => <b>{formatVND(v)}</b> },
    {
      key: 'x',
      width: 56,
      align: 'center',
      render: (_, r) => (
        <Button
          type="text"
          title="Xuất Excel nhân viên này"
          icon={<DownloadOutlined />}
          loading={busy === r.staff_id}
          disabled={!!busy && busy !== r.staff_id}
          onClick={() => download(r)}
        />
      ),
    },
  ]

  return (
    <div className="payroll">
      <Flex gap={8} wrap align="center" style={{ marginBottom: 12 }}>
        <DatePicker picker="month" value={month} onChange={(v) => v && setMonth(v)} format="MM/YYYY" allowClear={false} inputReadOnly />
        <div style={{ flex: 1 }} />
        <Button type="primary" icon={<FileExcelOutlined />} loading={busy === 'all'} disabled={!rows.length || (!!busy && busy !== 'all')} onClick={() => download(null)}>
          {mobile ? 'Xuất Excel' : 'Xuất Excel toàn bộ'}
        </Button>
      </Flex>

      <div className="dash-tiles three">
        <Card size="small">
          <Statistic title="Lương cơ bản" value={sum('base_salary')} formatter={formatVND} />
        </Card>
        <Card size="small">
          <Statistic title="Hoa hồng" value={sum('commission')} formatter={formatVND} />
        </Card>
        <Card size="small">
          <Statistic title="Tổng chi lương" value={sum('total')} formatter={formatVND} styles={{ content: { color: 'var(--brand)' } }} />
        </Card>
      </div>

      <Card style={{ marginTop: 12 }} styles={{ body: { padding: 0 } }}>
        <Table
          rowKey="staff_id"
          size={mobile ? 'small' : 'middle'}
          loading={isFetching}
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: 'Chưa có nhân viên' }}
          summary={() =>
            rows.length > 1 ? (
              <Table.Summary.Row className="payroll-sum">
                <Table.Summary.Cell index={0}>Tổng cộng</Table.Summary.Cell>
                <Table.Summary.Cell index={1} align="center">
                  {sum('work_days')}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={2} align="right">
                  {formatVND(sum('base_salary'))}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={3} align="right">
                  {formatVND(sum('revenue'))}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={4} align="right">
                  {formatVND(sum('perform'))}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={5} align="right">
                  {formatVND(sum('sell'))}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={6} align="right">
                  <b>{formatVND(sum('total'))}</b>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={7} />
              </Table.Summary.Row>
            ) : null
          }
        />
      </Card>
      <p className="muted small" style={{ marginTop: 8 }}>
        Tổng lương = lương cơ bản + hoa hồng. Hoa hồng tính theo ngày ghi nhận; hóa đơn bị hủy trừ lại vào tháng hủy. Ngày công đếm những ngày có
        check-in.
      </p>

      <LinesDrawer staff={open} params={params} tz={tz} busy={busy} mobile={mobile} onClose={() => setOpen(null)} onExport={download} />
    </div>
  )
}

function LinesDrawer({ staff, params, tz, busy, mobile, onClose, onExport }) {
  const { data = [], isFetching } = useQuery({
    queryKey: ['payroll-lines', params.branch_id, params.month, staff?.staff_id],
    queryFn: () => api.get('/payroll/lines', { params: { ...params, staff_id: staff.staff_id } }).then((r) => r.data),
    enabled: !!staff,
  })
  const columns = [
    { title: '#', key: 'i', width: 44, render: (_, __, i) => i + 1 },
    { title: 'Ngày', dataIndex: 'created_at', width: 96, render: (v) => inTz(v, tz).format('DD/MM/YYYY') },
    { title: 'Khách hàng', key: 'c', render: (_, l) => customerLabel(l) },
    {
      title: 'Tên hàng',
      dataIndex: 'item_name',
      render: (v, l) => (
        <>
          {v}
          <div className="muted small">{ROLE_LABEL[l.role]}</div>
        </>
      ),
    },
    { title: 'DT tính thưởng', dataIndex: 'revenue', align: 'right', render: money },
    { title: 'DT tính HH', dataIndex: 'base_amount', align: 'right', render: money },
    { title: 'Mức', key: 'rate', align: 'right', render: (_, l) => fmtRate(l.rate_type, l.rate_value) },
    { title: 'Tiền HH', dataIndex: 'amount', align: 'right', render: money },
  ]
  return (
    <Drawer
      open={!!staff}
      onClose={onClose}
      size={mobile ? '100%' : 980}
      destroyOnHidden
      className="payroll"
      title={staff ? `Hoa hồng - ${staff.full_name}` : ''}
      extra={
        staff && (
          <Button icon={<DownloadOutlined />} loading={busy === staff.staff_id} onClick={() => onExport(staff)}>
            Excel
          </Button>
        )
      }
    >
      {staff && (
        <Flex gap={16} wrap style={{ marginBottom: 12 }}>
          <Statistic title="Lương cơ bản" value={staff.base_salary} formatter={formatVND} />
          <Statistic title="Hoa hồng" value={staff.commission} formatter={formatVND} />
          <Statistic title="Tổng lương" value={staff.total} formatter={formatVND} styles={{ content: { color: 'var(--brand)' } }} />
        </Flex>
      )}
      {mobile ? (
        <div className="payroll-lines">
          {data.map((l) => (
            <div key={l.id} className="pl-row">
              <div className="pl-main">
                <div>{l.item_name}</div>
                <div className="muted small">
                  {inTz(l.created_at, tz).format('DD/MM')} · {customerLabel(l)}
                </div>
                <div className="muted small">
                  {ROLE_LABEL[l.role]} ·{' '}
                  {l.rate_type === 'percent' ? `${fmtRate(l.rate_type, l.rate_value)} × ${formatVND(l.base_amount)}` : `cố định ${formatVND(l.rate_value)}`}
                </div>
              </div>
              <b className={l.amount < 0 ? 'neg' : undefined}>{formatVND(l.amount)}</b>
            </div>
          ))}
          {!isFetching && !data.length && <div className="muted">Không có hoa hồng trong tháng</div>}
        </div>
      ) : (
        <Table rowKey="id" size="small" loading={isFetching} columns={columns} dataSource={data} pagination={false} scroll={{ x: 'max-content' }} />
      )}
    </Drawer>
  )
}
