import { Button, Descriptions, Drawer, Empty, Flex, Progress, Statistic, Table, Tabs, Tag, Typography } from 'antd'
import { EditOutlined, ShoppingCartOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api/client'
import { useCurrentBranch, useCustomerPackages, useWallet } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { useCart } from '../pos/cart'
import { INVOICE_STATUS, PKG_STATUS, WALLET_REASONS, dayjs, fmtDateTime, formatVND } from '../../utils/format'

/** Customer profile: details, packages, prepaid wallet and purchase history. */
export default function CustomerDrawer({ customer, onEdit, onClose }) {
  const { tz } = useCurrentBranch()
  const can = useAuth((s) => s.can)
  const navigate = useNavigate()
  const id = customer?.id
  const { data: packages = [], isFetching: loadingPkgs } = useCustomerPackages(id)
  const { data: wallet } = useWallet(id)
  const { data: invoices = [], isFetching: loadingInv } = useQuery({
    queryKey: ['invoices', 'customer', id],
    queryFn: () =>
      api.get('/invoices', { params: { customer_id: id, from: '2000-01-01T00:00:00Z', to: dayjs().add(1, 'day').format() } }).then((r) => r.data),
    enabled: !!id && can('invoice.view'),
  })
  if (!customer) return null
  const spent = invoices.filter((i) => i.status !== 'void').reduce((s, i) => s + i.total, 0)
  const owed = invoices.filter((i) => i.status !== 'void').reduce((s, i) => s + i.total - i.paid, 0)

  function sell() {
    useCart.getState().reset({ customer: { id: customer.id, full_name: customer.full_name, phone: customer.phone } })
    navigate('/admin/pos')
  }

  return (
    <Drawer
      open
      onClose={onClose}
      size={720}
      title={`${customer.full_name} · ${customer.code}`}
      extra={
        <Flex gap={8}>
          {can('invoice.create') && (
            <Button icon={<ShoppingCartOutlined />} onClick={sell}>
              Bán hàng
            </Button>
          )}
          {onEdit && (
            <Button icon={<EditOutlined />} onClick={() => onEdit(customer)}>
              Sửa
            </Button>
          )}
        </Flex>
      }
    >
      <Flex wrap gap={32} style={{ marginBottom: 16 }}>
        <Statistic title="Đã chi tiêu" value={spent} formatter={formatVND} />
        <Statistic title="Thẻ trả trước" value={wallet?.balance ?? customer.wallet_balance} formatter={formatVND} />
        <Statistic title="Điểm" value={customer.points} />
        {owed > 0 && <Statistic title="Còn nợ" value={owed} formatter={formatVND} styles={{ content: { color: '#d46b08' } }} />}
      </Flex>
      <Tabs
        items={[
          {
            key: 'info',
            label: 'Thông tin',
            children: (
              <Descriptions
                column={1}
                bordered
                size="small"
                items={[
                  { label: 'Số điện thoại', children: customer.phone },
                  { label: 'Ngày sinh', children: customer.birthday ? dayjs(customer.birthday).format('DD/MM/YYYY') : '' },
                  { label: 'Giới tính', children: customer.gender },
                  { label: 'Nguồn', children: customer.source },
                  { label: 'Tình trạng da / lưu ý', children: <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{customer.skin_note}</Typography.Paragraph> },
                  { label: 'Đồng ý chụp ảnh', children: customer.photo_consent_at ? `Có (${fmtDateTime(customer.photo_consent_at, tz)})` : 'Chưa' },
                  { label: 'Ngày tạo', children: fmtDateTime(customer.created_at, tz) },
                ]}
              />
            ),
          },
          {
            key: 'packages',
            label: `Liệu trình (${packages.filter((p) => p.status === 'active').length})`,
            children:
              packages.length === 0 && !loadingPkgs ? (
                <Empty description="Chưa mua liệu trình" />
              ) : (
                <Flex vertical gap={12}>
                  {packages.map((cp) => (
                    <div key={cp.id} style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 12, opacity: cp.status === 'active' ? 1 : 0.6 }}>
                      <Flex justify="space-between" wrap>
                        <b>{cp.package_name}</b>
                        <Tag color={PKG_STATUS[cp.status].color}>{PKG_STATUS[cp.status].label}</Tag>
                      </Flex>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        Mua {fmtDateTime(cp.purchased_at, tz)}
                        {cp.invoice_code && ` · ${cp.invoice_code}`}
                        {cp.expires_at && ` · HSD ${dayjs(cp.expires_at).tz(tz).format('DD/MM/YYYY')}`}
                      </Typography.Text>
                      {cp.balances.map((b) => (
                        <Flex key={b.service_id} gap={12} align="center">
                          <span style={{ width: 200 }}>{b.service_name}</span>
                          <Progress percent={b.total ? ((b.total - b.remaining) / b.total) * 100 : 0} showInfo={false} style={{ flex: 1, margin: 0 }} />
                          <span style={{ width: 90, textAlign: 'right' }}>
                            còn <b>{b.remaining}</b>/{b.total}
                          </span>
                        </Flex>
                      ))}
                    </div>
                  ))}
                </Flex>
              ),
          },
          {
            key: 'wallet',
            label: 'Thẻ trả trước',
            children: (
              <Table
                rowKey="id"
                size="small"
                dataSource={wallet?.transactions ?? []}
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                locale={{ emptyText: 'Chưa có giao dịch' }}
                columns={[
                  { title: 'Thời gian', dataIndex: 'created_at', render: (v) => fmtDateTime(v, tz) },
                  { title: 'Loại', dataIndex: 'reason', render: (r) => WALLET_REASONS[r] ?? r },
                  { title: 'Hóa đơn', dataIndex: 'invoice_code' },
                  {
                    title: 'Số tiền',
                    dataIndex: 'amount',
                    align: 'right',
                    render: (v) => <b style={{ color: v < 0 ? '#cf1322' : '#389e0d' }}>{v > 0 ? '+' : ''}{formatVND(v)}</b>,
                  },
                ]}
              />
            ),
          },
          ...(can('invoice.view')
            ? [
                {
                  key: 'invoices',
                  label: `Lịch sử (${invoices.length})`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      loading={loadingInv}
                      dataSource={invoices}
                      pagination={{ pageSize: 20, hideOnSinglePage: true }}
                      columns={[
                        { title: 'Mã', dataIndex: 'code' },
                        { title: 'Thời gian', dataIndex: 'created_at', render: (v) => fmtDateTime(v, tz) },
                        { title: 'Tổng', dataIndex: 'total', align: 'right', render: formatVND },
                        { title: 'Đã trả', dataIndex: 'paid', align: 'right', render: formatVND },
                        { title: 'Trạng thái', dataIndex: 'status', render: (s) => <Tag color={INVOICE_STATUS[s].color}>{INVOICE_STATUS[s].label}</Tag> },
                      ]}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
    </Drawer>
  )
}
