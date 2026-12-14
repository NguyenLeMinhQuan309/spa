import { useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import PageBoundary from '../components/PageBoundary'
import { App, Avatar, Badge, Button, Dropdown, Grid, Layout, Menu, Select } from 'antd'
import {
  AccountBookOutlined,
  AppstoreOutlined,
  BarChartOutlined,
  BellOutlined,
  DashboardOutlined,
  DollarOutlined,
  GlobalOutlined,
  PercentageOutlined,
  DatabaseOutlined,
  GiftOutlined,
  ShopOutlined,
  CalendarOutlined,
  DownOutlined,
  FileTextOutlined,
  HomeOutlined,
  LogoutOutlined,
  IdcardOutlined,
  KeyOutlined,
  SafetyOutlined,
  ScheduleOutlined,
  ShoppingCartOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { useBranches, useCurrentBranch, useMyStaff, useUnreadCount } from '../api/hooks'
import { useIsMobile } from '../utils/useIsMobile'
import { appUrl } from './links'
import { useLiveSocket } from './live'
import { logout, usePushSync, usePwa, useSwNavigation } from './pwa'
import MobileLayout from './MobileLayout'
import ChangePasswordModal from '../features/team/ChangePasswordModal'
import { useAuth } from './auth'
import { pageTitle } from './titles'
import Logo from '../components/Logo'

/** Side menu, in groups; `perm: null` = everyone. */
const MENU = [
  {
    group: 'Vận hành',
    items: [
      { key: 'dashboard', icon: <DashboardOutlined />, label: 'Tổng quan', perm: 'report.view' },
      { key: 'calendar', icon: <CalendarOutlined />, label: 'Lịch hẹn', perm: 'appointment.view' },
      { key: 'pos', icon: <ShoppingCartOutlined />, label: 'Thu ngân', perm: 'invoice.create' },
      { key: 'invoices', icon: <FileTextOutlined />, label: 'Hóa đơn', perm: 'invoice.view' },
      { key: 'customers', icon: <UserOutlined />, label: 'Khách hàng', perm: 'customer.view' },
      { key: 'notifications', icon: <BellOutlined />, label: 'Thông báo', perm: null },
    ],
  },
  {
    group: 'Danh mục',
    items: [
      { key: 'services', icon: <AppstoreOutlined />, label: 'Dịch vụ', perm: 'service.view' },
      { key: 'packages', icon: <GiftOutlined />, label: 'Liệu trình', perm: 'service.view' },
      { key: 'products', icon: <ShopOutlined />, label: 'Sản phẩm', perm: 'service.view' },
      { key: 'inventory', icon: <DatabaseOutlined />, label: 'Kho', perm: 'inventory.view' },
      { key: 'rooms', icon: <HomeOutlined />, label: 'Phòng / giường', perm: 'branch.manage' },
      { key: 'online-booking', icon: <GlobalOutlined />, label: 'Đặt lịch online', perm: 'branch.manage' },
    ],
  },
  {
    group: 'Nhân sự',
    items: [
      { key: 'staff', icon: <TeamOutlined />, label: 'Nhân viên', perm: 'staff.view' },
      { key: 'shifts', icon: <ScheduleOutlined />, label: 'Ca làm', perm: null },
      { key: 'commissions', icon: <PercentageOutlined />, label: 'Hoa hồng', perm: null },
      { key: 'payroll', icon: <DollarOutlined />, label: 'Bảng lương', perm: 'payroll.view' },
      { key: 'accounts', icon: <IdcardOutlined />, label: 'Tài khoản', perm: 'staff.manage' },
      { key: 'roles', icon: <SafetyOutlined />, label: 'Vai trò', perm: 'staff.manage' },
    ],
  },
  {
    group: 'Tài chính',
    items: [
      { key: 'cashbook', icon: <AccountBookOutlined />, label: 'Sổ quỹ', perm: 'cashbook.view' },
      { key: 'reports', icon: <BarChartOutlined />, label: 'Báo cáo', perm: 'report.view' },
    ],
  },
]

/**
 * Picks the layout by screen width (§10.8): bottom tabs on phones, side menu
 * on larger screens. Both share the routes, the realtime socket and the
 * notification toasts.
 */
export default function AppLayout() {
  const mobile = useIsMobile()
  const navigate = useNavigate()
  const { notification } = App.useApp()
  const { branchId } = useCurrentBranch()
  useSwNavigation()
  usePushSync()
  useLiveSocket(branchId, (n) => {
    const to = appUrl(n?.payload?.url)
    notification.info({
      title: n?.title ?? 'Thông báo mới',
      description: n?.body,
      placement: mobile ? 'top' : 'topRight',
      duration: 6,
      onClick: to ? () => navigate(to) : undefined,
      style: to ? { cursor: 'pointer' } : undefined,
    })
  })
  return (
    <>
      {mobile ? <MobileLayout /> : <DesktopLayout />}
      <UpdateBanner />
    </>
  )
}

/** A new version was deployed: reload into it when the user is ready. */
function UpdateBanner() {
  const { needRefresh, update } = usePwa()
  if (!needRefresh || !update) return null
  return (
    <div className="pwa-update" role="status">
      <span>Đã có phiên bản mới</span>
      <Button size="small" type="primary" onClick={update}>
        Cập nhật
      </Button>
      <Button size="small" type="text" onClick={() => usePwa.setState({ needRefresh: false })}>
        Để sau
      </Button>
    </div>
  )
}

function DesktopLayout() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const screens = Grid.useBreakpoint()
  const [collapsed, setCollapsed] = useState(false)
  const [pwOpen, setPwOpen] = useState(false)
  const can = useAuth((s) => s.can)
  const { data: branches = [] } = useBranches()
  const { branchId, branch } = useCurrentBranch()
  const setBranchId = useAuth((s) => s.setBranchId)
  const qc = useQueryClient()
  const { data: unread } = useUnreadCount()
  const who = useWho()

  // Remember the first branch if none was chosen yet.
  useEffect(() => {
    if (branchId && !useAuth.getState().branchId) setBranchId(branchId)
  }, [branchId, setBranchId])

  const selected = pathname.split('/')[2] ?? 'calendar'
  const items = MENU.map((g) => ({
    type: 'group',
    key: g.group,
    label: collapsed ? null : g.group,
    children: g.items
      .filter((m) => m.perm == null || can(m.perm))
      .map(({ perm: _perm, ...m }) =>
        m.key === 'notifications' && unread?.unread > 0
          ? { ...m, label: <Badge count={unread.unread} offset={[14, 0]} size="small">{m.label}</Badge> }
          : m,
      ),
  })).filter((g) => g.children.length > 0)
  const title = pageTitle(pathname)

  async function onLogout() {
    await logout(qc).catch(() => {})
    navigate('/admin/calendar')
  }

  return (
    <Layout className="d-shell">
      <Layout.Sider
        breakpoint="lg"
        width={240}
        collapsedWidth={screens.md ? 72 : 0}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        theme="light"
        className="d-sider"
      >
        <div className={`d-brand${collapsed ? ' collapsed' : ''}`}>
          <Logo />
          {!collapsed && (
            <div className="d-brand-text">
              <b>Spa</b>
              <span>{branch?.name ?? 'Quản lý spa'}</span>
            </div>
          )}
        </div>
        <Menu
          mode="inline"
          selectedKeys={[selected]}
          items={items}
          onClick={({ key }) => {
            navigate(`/admin/${key}`)
            if (!screens.lg) setCollapsed(true)
          }}
          className="d-menu"
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header className="d-header">
          <h1 className="d-title">{title}</h1>
          <div style={{ flex: 1 }} />
          {branches.length > 1 && (
            <Select
              className="d-branch"
              variant="filled"
              prefix={<HomeOutlined />}
              value={branchId}
              onChange={(id) => {
                setBranchId(id)
                qc.invalidateQueries()
              }}
              options={branches.map((b) => ({ value: b.id, label: b.name }))}
            />
          )}
          <Badge count={unread?.unread ?? 0} size="small" offset={[-6, 6]}>
            <Button type="text" shape="circle" size="large" icon={<BellOutlined />} aria-label="Thông báo" onClick={() => navigate('/admin/notifications')} />
          </Badge>
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'pw', icon: <KeyOutlined />, label: 'Đổi mật khẩu', onClick: () => setPwOpen(true) },
                { type: 'divider' },
                { key: 'out', icon: <LogoutOutlined />, label: 'Đăng xuất', danger: true, onClick: onLogout },
              ],
            }}
          >
            <button type="button" className="d-user">
              <Avatar size={34} className="d-avatar">
                {who.initial}
              </Avatar>
              {screens.md && (
                <span className="d-user-text">
                  <b>{who.name}</b>
                  <span>{who.role}</span>
                </span>
              )}
              <DownOutlined style={{ fontSize: 10, color: '#958e9c' }} />
            </button>
          </Dropdown>
        </Layout.Header>
        <Layout.Content className="d-content">{branchId ? <PageBoundary><Outlet /></PageBoundary> : null}</Layout.Content>
      </Layout>
      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
    </Layout>
  )
}

/** The signed-in person for the header: staff name, else the username. */
function useWho() {
  const me = useAuth((s) => s.me)
  const { data: staff } = useMyStaff()
  const name = staff?.full_name ?? me?.username ?? 'Tài khoản'
  return {
    name,
    role: me?.role_name ?? (me?.permissions?.includes('*') ? 'Chủ cửa hàng' : 'Nhân viên'),
    initial: name.trim().split(/\s+/).pop()?.[0]?.toUpperCase() ?? '?',
  }
}
