import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, App, Button, Card, Col, Divider, Empty, Flex, Input, InputNumber, Modal, Row, Segmented, Select, Space, Table, Tabs, Tag, Typography } from 'antd'
import { CloseOutlined, DeleteOutlined, GiftOutlined, PlusOutlined, PrinterOutlined, SearchOutlined, WalletOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCategories, useCurrentBranch, useCustomerPackages, useMyStaff, usePackages, useProducts, useServices, useStaff, useWallet } from '../../api/hooks'
import CustomerPicker from '../../components/CustomerPicker'
import MoneyInput from '../../components/MoneyInput'
import { Receipt } from '../../components/Receipt'
import { printReceipt } from '../../components/printReceipt'
import { ITEM_TYPES, PAY_METHODS, dayjs, fmtQty, fmtTime, formatVND } from '../../utils/format'
import { lineTotal, sessionsInCart, toItems, totals, useCart } from './cart'
import { uuid } from '../../utils/uuid'
import { Gift, Package, Sparkles } from 'lucide-react'
import { IconChip } from '../../components/ui'

/** Icon tile tone per service category (by its place in the list). */
const CHIP_TONES = ['rose', 'violet', 'teal', 'amber', 'sky', 'green']

const TOPUP_PRESETS = [500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000]

export default function PosPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const { branch, branchId, tz } = useCurrentBranch()
  const cart = useCart()
  const t = totals(cart)
  const [tab, setTab] = useState('service')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [topup, setTopup] = useState(null)
  const [cashGiven, setCashGiven] = useState(null)
  const [paying, setPaying] = useState(false)
  const [done, setDone] = useState(null) // the created invoice
  const searchRef = useRef(null)
  const { data: services = [] } = useServices()
  const { data: categories = [] } = useCategories('service')
  const { data: products = [] } = useProducts(branchId, { retailOnly: true })
  const { data: packages = [] } = usePackages()
  const { data: staff = [] } = useStaff(branchId)
  const { data: me } = useMyStaff()
  useEffect(() => useCart.getState().setDefaultSeller(me?.id ?? null), [me?.id])
  const staffOptions = useMemo(() => staff.map((s) => ({ value: s.id, label: s.full_name })), [staff])
  const customerId = cart.customer?.id
  const { data: ownPackages = [] } = useCustomerPackages(customerId, { activeOnly: true })
  const { data: wallet } = useWallet(customerId)
  const walletBalance = wallet?.balance ?? 0
  const hasTopup = cart.lines.some((l) => l.item_type === 'topup')

  // ?appointment=<id>: load it into a fresh cart.
  const apptId = params.get('appointment')
  useEffect(() => {
    if (!apptId || cart.appointment?.id === apptId) return
    api
      .get(`/appointments/${apptId}`)
      .then(({ data: a }) => {
        useCart.getState().reset({
          appointment: { id: a.id, starts_at: a.starts_at },
          customer: a.customer_id ? { id: a.customer_id, full_name: a.customer_name, phone: a.customer_phone } : null,
          lines: a.items.map((i) => ({
            key: uuid(),
            item_type: 'service',
            ref_id: i.service_id,
            name: i.service_name,
            price: i.price,
            staff_id: i.staff_id,
            seller_staff_id: i.seller_staff_id,
            appointment_item_id: i.id,
            qty: 1,
            discount: 0,
            customer_package_id: null,
          })),
        })
      })
      .catch((e) => message.error(errorMessage(e)))
      .finally(() => setParams({}, { replace: true }))
  }, [apptId, cart.appointment?.id, message, setParams])

  const q = search.trim().toLowerCase()
  const shownServices = useMemo(
    () => services.filter((s) => (category === 'all' || s.category_id === category) && (!q || s.name.toLowerCase().includes(q))),
    [services, q, category],
  )
  const shownProducts = useMemo(
    () => products.filter((p) => !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().startsWith(q)),
    [products, q],
  )
  const shownPackages = useMemo(() => packages.filter((p) => !q || p.name.toLowerCase().includes(q)), [packages, q])

  /** Active package of this customer that still has a session of `serviceId` not yet in the cart. */
  const packageFor = (serviceId) =>
    ownPackages.find((cp) =>
      cp.balances.some((b) => b.service_id === serviceId && b.remaining > sessionsInCart(cart.lines, cp.id, serviceId)),
    )

  const cashPaid = t.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + (p.amount || 0), 0)
  const change = cashGiven != null && cashGiven > cashPaid ? cashGiven - cashPaid : 0

  async function checkout() {
    if (cart.lines.length === 0) return message.warning('Chưa có dịch vụ hoặc sản phẩm nào')
    if (t.owed < 0) return message.error('Số tiền thanh toán vượt quá tổng hóa đơn')
    if (hasTopup && t.owed > 0) return message.error('Hóa đơn có nạp thẻ phải thanh toán đủ')
    setPaying(true)
    try {
      const body = {
        branch_id: branchId,
        customer_id: cart.customer?.id ?? null,
        appointment_id: cart.appointment?.id ?? null,
        items: toItems(cart.lines),
        discount: cart.discount || 0,
        payments: t.payments.filter((p) => p.amount > 0).map((p) => ({ method: p.method, amount: p.amount })),
      }
      const r = await api.post('/invoices', body, { headers: { 'Idempotency-Key': cart.checkoutKey } })
      setDone(r.data)
      for (const k of ['appointments', 'invoices', 'customers', 'customer-packages', 'wallet', 'products', 'stock']) {
        qc.invalidateQueries({ queryKey: [k] })
      }
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setPaying(false)
    }
  }

  function finish() {
    setDone(null)
    setCashGiven(null)
    cart.reset()
  }

  // F2: search · F9: check out
  const checkoutRef = useRef(checkout)
  useEffect(() => {
    checkoutRef.current = checkout
  })
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'F2') {
        e.preventDefault()
        searchRef.current?.focus()
      } else if (e.key === 'F9') {
        e.preventDefault()
        checkoutRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const fixKeys = (list) => list.map((x) => ({ ...x, key: x.key === 'auto' ? uuid() : x.key }))
  const setPayment = (key, patch) => cart.setPayments(fixKeys(t.payments.map((p) => (p.key === key ? { ...p, ...patch } : p))))

  /** Pays as much as the wallet allows; the rest stays in cash. */
  function payByWallet() {
    const others = t.payments.filter((p) => p.method !== 'wallet')
    const amount = Math.min(walletBalance, t.total)
    const rest = t.total - amount
    cart.setPayments([
      { key: uuid(), method: 'wallet', amount },
      ...(rest > 0 ? [{ key: uuid(), method: others[0]?.method ?? 'cash', amount: rest }] : []),
    ])
  }

  function onEnter() {
    if (tab === 'service' && shownServices[0]) cart.addService(shownServices[0])
    if (tab === 'product' && shownProducts[0]) cart.addProduct(shownProducts[0])
    if (tab === 'package' && shownPackages[0] && customerId) cart.addPackage(shownPackages[0])
  }

  const catalog = (
    <>
      {tab !== 'topup' && (
        <Input
          ref={searchRef}
          prefix={<SearchOutlined />}
          placeholder={tab === 'product' ? 'Tìm sản phẩm theo tên hoặc mã (F2)' : 'Tìm (F2)'}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onPressEnter={onEnter}
          allowClear
          style={{ marginBottom: 8 }}
        />
      )}
      {tab === 'service' && (
        <>
          {categories.length > 0 && (
            <Segmented
              style={{ marginBottom: 12, maxWidth: '100%', overflowX: 'auto' }}
              value={category}
              onChange={setCategory}
              options={[{ value: 'all', label: 'Tất cả' }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
            />
          )}
          {shownServices.length === 0 ? (
            <Empty description="Chưa có dịch vụ" />
          ) : (
            <div className="pos-services">
              {shownServices.map((s) => (
                <Button key={s.id} className="pos-service" onClick={() => cart.addService(s)}>
                  <div>
                    <IconChip icon={Sparkles} tone={CHIP_TONES[(categories.findIndex((c) => c.id === s.category_id) + 1) % CHIP_TONES.length]} size={34} />
                    <div className="pos-name">{s.name}</div>
                    <div className="price">{formatVND(s.price)}</div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {s.duration_min} phút
                    </Typography.Text>
                  </div>
                </Button>
              ))}
            </div>
          )}
        </>
      )}
      {tab === 'product' &&
        (shownProducts.length === 0 ? (
          <Empty description="Chưa có sản phẩm bán lẻ" />
        ) : (
          <div className="pos-services">
            {shownProducts.map((p) => (
              <Button key={p.id} className="pos-service" onClick={() => cart.addProduct(p)}>
                <div>
                  <IconChip icon={Package} tone="teal" size={34} />
                  <div className="pos-name">{p.name}</div>
                  <div className="price">{formatVND(p.sale_price)}</div>
                  <Typography.Text type={p.stock > 0 ? 'secondary' : 'danger'} style={{ fontSize: 12 }}>
                    Tồn: {fmtQty(p.stock)} {p.unit ?? ''}
                  </Typography.Text>
                </div>
              </Button>
            ))}
          </div>
        ))}
      {tab === 'package' &&
        (shownPackages.length === 0 ? (
          <Empty description="Chưa có gói liệu trình" />
        ) : (
          <>
            {!customerId && <Alert style={{ marginBottom: 8 }} type="info" showIcon title="Chọn khách hàng trước khi bán liệu trình" />}
            <div className="pos-services">
              {shownPackages.map((p) => (
                <Button key={p.id} className="pos-service" onClick={() => cart.addPackage(p)} disabled={!customerId}>
                  <div>
                    <IconChip icon={Gift} tone="violet" size={34} />
                    <div className="pos-name">{p.name}</div>
                    <div className="price">{formatVND(p.price)}</div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {p.items.map((i) => `${i.sessions} ${i.service_name}`).join(', ')}
                    </Typography.Text>
                  </div>
                </Button>
              ))}
            </div>
          </>
        ))}
      {tab === 'topup' &&
        (!customerId ? (
          <Alert type="info" showIcon title="Chọn khách hàng ở khung hóa đơn để nạp thẻ trả trước" />
        ) : (
          <Flex vertical gap={12}>
            <Typography.Text>
              Số dư hiện tại của {cart.customer.full_name}: <b>{formatVND(walletBalance)}</b>
            </Typography.Text>
            <Flex wrap gap={8}>
              {TOPUP_PRESETS.map((v) => (
                <Button key={v} onClick={() => cart.addTopup(v)}>
                  {formatVND(v)}
                </Button>
              ))}
            </Flex>
            <Space.Compact style={{ maxWidth: 360 }}>
              <MoneyInput value={topup} onChange={setTopup} placeholder="Số tiền khác" />
              <Button
                type="primary"
                disabled={!topup}
                onClick={() => {
                  cart.addTopup(topup)
                  setTopup(null)
                }}
              >
                Thêm
              </Button>
            </Space.Compact>
          </Flex>
        ))}
    </>
  )

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={13} xl={14}>
        <Card size="small">
          <Tabs
            activeKey={tab}
            onChange={(k) => {
              setTab(k)
              setSearch('')
            }}
            items={[
              { key: 'service', label: 'Dịch vụ' },
              { key: 'product', label: 'Sản phẩm' },
              { key: 'package', label: 'Liệu trình' },
              { key: 'topup', label: 'Nạp thẻ' },
            ]}
          />
          {catalog}
        </Card>
      </Col>

      <Col xs={24} lg={11} xl={10}>
        <Card
          title="Hóa đơn"
          size="small"
          extra={
            (cart.lines.length > 0 || cart.customer) && (
              <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={finish}>
                Xóa đơn
              </Button>
            )
          }
        >
          {cart.appointment && (
            <Alert
              style={{ marginBottom: 8 }}
              type="info"
              showIcon
              title={`Thanh toán lịch hẹn lúc ${fmtTime(cart.appointment.starts_at, tz)}`}
            />
          )}
          <CustomerPicker value={cart.customer?.id} selected={cart.customer} onChange={(_, c) => cart.setCustomer(c)} />

          {customerId && (walletBalance > 0 || ownPackages.length > 0) && (
            <div className="pos-customer-assets">
              {walletBalance > 0 && (
                <div>
                  <WalletOutlined /> Thẻ trả trước: <b>{formatVND(walletBalance)}</b>
                </div>
              )}
              {ownPackages.map((cp) => (
                <div key={cp.id}>
                  <GiftOutlined /> <b>{cp.package_name}</b>
                  {cp.expires_at && <Typography.Text type="secondary"> · HSD {dayjs(cp.expires_at).tz(tz).format('DD/MM/YYYY')}</Typography.Text>}
                  <Flex wrap gap={4} style={{ marginTop: 4 }}>
                    {cp.balances.map((b) => {
                      const left = b.remaining - sessionsInCart(cart.lines, cp.id, b.service_id)
                      return (
                        <Button key={b.service_id} size="small" disabled={left <= 0} onClick={() => cart.addPackageSession(cp, b)}>
                          {b.service_name}: còn {left}/{b.total}
                        </Button>
                      )
                    })}
                  </Flex>
                </div>
              ))}
            </div>
          )}

          <Table
            style={{ marginTop: 12 }}
            size="small"
            pagination={false}
            rowKey="key"
            dataSource={cart.lines}
            locale={{ emptyText: 'Chọn dịch vụ, sản phẩm bên trái' }}
            columns={[
              {
                title: 'Mặt hàng',
                render: (_, l) => {
                  const cp = l.item_type === 'service' && !l.customer_package_id ? packageFor(l.ref_id) : null
                  return (
                    <>
                      <div>
                        {l.item_type !== 'service' && <Tag color={ITEM_TYPES[l.item_type].color}>{ITEM_TYPES[l.item_type].label}</Tag>}
                        {l.customer_package_id && <Tag color="purple">Trừ buổi</Tag>}
                        {l.name}
                      </div>
                      {cp && (
                        <Button
                          size="small"
                          type="link"
                          style={{ padding: 0 }}
                          onClick={() =>
                            cart.updateLine(l.key, { customer_package_id: cp.id, seller_staff_id: null, price: 0, discount: 0, qty: 1, name: `${l.name} (trừ ${cp.package_name})` })
                          }
                        >
                          Trừ buổi từ "{cp.package_name}"
                        </Button>
                      )}
                      {l.item_type === 'topup' ? (
                        <MoneyInput size="small" value={l.price} onChange={(v) => cart.updateLine(l.key, { price: v || 0 })} style={{ marginTop: 4 }} />
                      ) : l.item_type === 'service' ? (
                        <>
                          <Select
                            size="small"
                            style={{ width: '100%', marginTop: 4 }}
                            placeholder="Nhân viên làm"
                            allowClear
                            value={l.staff_id ?? undefined}
                            onChange={(v) => cart.updateLine(l.key, { staff_id: v ?? null })}
                            options={staffOptions}
                          />
                          {!l.customer_package_id && (
                            <Select
                              size="small"
                              style={{ width: '100%', marginTop: 4 }}
                              placeholder="Tư vấn bán"
                              prefix="TV:"
                              allowClear
                              value={l.seller_staff_id ?? undefined}
                              onChange={(v) => cart.updateLine(l.key, { seller_staff_id: v ?? null })}
                              options={staffOptions}
                            />
                          )}
                        </>
                      ) : (
                        <Select
                          size="small"
                          style={{ width: '100%', marginTop: 4 }}
                          placeholder="Nhân viên bán"
                          allowClear
                          value={l.seller_staff_id ?? l.staff_id ?? undefined}
                          onChange={(v) => cart.updateLine(l.key, { seller_staff_id: v ?? null, staff_id: null })}
                          options={staffOptions}
                        />
                      )}
                    </>
                  )
                },
              },
              {
                title: 'SL',
                width: 64,
                render: (_, l) =>
                  l.item_type === 'package' || l.item_type === 'topup' || l.customer_package_id ? (
                    1
                  ) : (
                    <InputNumber
                      size="small"
                      min={1}
                      max={l.item_type === 'product' ? 999 : 99}
                      value={l.qty}
                      onChange={(v) => cart.updateLine(l.key, { qty: v || 1 })}
                      style={{ width: 56 }}
                    />
                  ),
              },
              {
                title: 'Giảm',
                width: 110,
                render: (_, l) =>
                  l.item_type === 'topup' || l.customer_package_id ? null : (
                    <MoneyInput size="small" value={l.discount} onChange={(v) => cart.updateLine(l.key, { discount: v || 0 })} suffix={null} />
                  ),
              },
              { title: 'Thành tiền', align: 'right', width: 100, render: (_, l) => formatVND(lineTotal(l)) },
              { width: 32, render: (_, l) => <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => cart.removeLine(l.key)} /> },
            ]}
          />

          <Flex vertical gap={8} style={{ marginTop: 12 }}>
            <Flex justify="space-between">
              <span>Tạm tính</span>
              <b>{formatVND(t.subtotal)}</b>
            </Flex>
            <Flex justify="space-between" align="center" gap={8}>
              <span>Giảm giá hóa đơn</span>
              <MoneyInput value={cart.discount} onChange={cart.setDiscount} style={{ width: 160 }} />
            </Flex>
            <Flex justify="space-between" align="center">
              <span>Khách phải trả</span>
              <span className="pos-total">{formatVND(t.total)}</span>
            </Flex>
          </Flex>

          <Divider style={{ margin: '12px 0' }} titlePlacement="start" plain>
            Thanh toán
          </Divider>
          <Flex vertical gap={8}>
            {t.payments.map((p) => (
              <Flex key={p.key} gap={8}>
                <Select
                  style={{ width: 150 }}
                  value={p.method}
                  options={PAY_METHODS.filter((m) => m.value !== 'wallet' || (walletBalance > 0 && !hasTopup) || p.method === 'wallet')}
                  onChange={(m) => setPayment(p.key, { method: m })}
                />
                <MoneyInput value={p.amount} onChange={(v) => setPayment(p.key, { amount: v || 0 })} />
                <Button icon={<DeleteOutlined />} onClick={() => cart.setPayments(fixKeys(t.payments.filter((x) => x.key !== p.key)))} />
              </Flex>
            ))}
            <Flex gap={8} wrap>
              <Button
                icon={<PlusOutlined />}
                onClick={() => cart.setPayments([...fixKeys(t.payments), { key: uuid(), method: 'bank', amount: Math.max(0, t.owed) }])}
              >
                Thêm hình thức
              </Button>
              {walletBalance > 0 && !hasTopup && t.total > 0 && (
                <Button icon={<WalletOutlined />} onClick={payByWallet}>
                  Trả bằng thẻ
                </Button>
              )}
              {cart.payments && (
                <Button type="link" onClick={() => cart.setPayments(null)}>
                  Trả đủ tiền mặt
                </Button>
              )}
            </Flex>
            {cashPaid > 0 && (
              <Flex justify="space-between" align="center" gap={8}>
                <span>Khách đưa (tiền mặt)</span>
                <MoneyInput value={cashGiven} onChange={setCashGiven} style={{ width: 160 }} />
              </Flex>
            )}
            {change > 0 && (
              <Flex justify="space-between">
                <span>Tiền thối lại</span>
                <b style={{ color: '#389e0d' }}>{formatVND(change)}</b>
              </Flex>
            )}
            {t.owed !== 0 && (
              <Flex justify="space-between">
                <span>{t.owed > 0 ? 'Còn nợ' : 'Vượt quá'}</span>
                <Tag color={t.owed > 0 ? 'orange' : 'red'}>{formatVND(Math.abs(t.owed))}</Tag>
              </Flex>
            )}
            <Button type="primary" size="large" block loading={paying} disabled={cart.lines.length === 0 || t.owed < 0} onClick={checkout}>
              Thanh toán (F9)
            </Button>
          </Flex>
        </Card>
      </Col>

      <Modal
        open={!!done}
        title="Thanh toán thành công"
        onCancel={finish}
        footer={[
          <Button key="print" icon={<PrinterOutlined />} onClick={() => printReceipt({ invoice: done, branch, tz })}>
            In hóa đơn
          </Button>,
          <Button key="new" type="primary" onClick={finish}>
            Đơn mới
          </Button>,
        ]}
        width={380}
      >
        {done && (
          <div style={{ display: 'flex', justifyContent: 'center', background: '#fafafa', padding: 12 }}>
            <Receipt invoice={done} branch={branch} tz={tz} />
          </div>
        )}
      </Modal>
    </Row>
  )
}
