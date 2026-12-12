import { useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Button, Grid, Layout, Menu, Select, Typography } from 'antd'
import {
  AccountBookOutlined,
  AppstoreOutlined,
  BarChartOutlined,
  DatabaseOutlined,
  GiftOutlined,
  ShopOutlined,
  CalendarOutlined,
  FileTextOutlined,
  HomeOutlined,
  LogoutOutlined,
  ShoppingCartOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { useBranches, useCurrentBranch } from '../api/hooks'
import { useAuth } from './auth'

const MENU = [
  { key: 'calendar', icon: <CalendarOutlined />, label: 'Lịch hẹn', perm: 'appointment.view' },
  { key: 'pos', icon: <ShoppingCartOutlined />, label: 'Thu ngân', perm: 'invoice.create' },
  { key: 'invoices', icon: <FileTextOutlined />, label: 'Hóa đơn', perm: 'invoice.view' },
  { key: 'customers', icon: <UserOutlined />, label: 'Khách hàng', perm: 'customer.view' },
  { key: 'services', icon: <AppstoreOutlined />, label: 'Dịch vụ', perm: 'service.view' },
  { key: 'packages', icon: <GiftOutlined />, label: 'Liệu trình', perm: 'service.view' },
  { key: 'products', icon: <ShopOutlined />, label: 'Sản phẩm', perm: 'service.view' },
  { key: 'inventory', icon: <DatabaseOutlined />, label: 'Kho', perm: 'inventory.view' },
  { key: 'staff', icon: <TeamOutlined />, label: 'Nhân viên', perm: 'staff.view' },
  { key: 'cashbook', icon: <AccountBookOutlined />, label: 'Sổ quỹ', perm: 'cashbook.view' },
  { key: 'reports', icon: <BarChartOutlined />, label: 'Báo cáo', perm: 'report.view' },
  { key: 'rooms', icon: <HomeOutlined />, label: 'Phòng / giường', perm: 'branch.manage' },
]

export default function AppLayout() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const screens = Grid.useBreakpoint()
  const [collapsed, setCollapsed] = useState(false)
  const can = useAuth((s) => s.can)
  const { data: branches = [] } = useBranches()
  const { branchId } = useCurrentBranch()
  const setBranchId = useAuth((s) => s.setBranchId)
  const qc = useQueryClient()

  // Remember the first branch if none was chosen yet.
  useEffect(() => {
    if (branchId && !useAuth.getState().branchId) setBranchId(branchId)
  }, [branchId, setBranchId])

  const selected = pathname.split('/')[2] ?? 'calendar'
  const items = MENU.filter((m) => can(m.perm)).map(({ perm: _perm, ...m }) => m)

  async function logout() {
    try {
      await api.post('/auth/logout')
    } finally {
      qc.clear()
      useAuth.getState().clear()
      navigate('/admin/calendar')
    }
  }

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Sider
        breakpoint="lg"
        collapsedWidth={screens.md ? 64 : 0}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        theme="light"
        style={{ borderRight: '1px solid #eee' }}
      >
        <div style={{ height: 56, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, color: '#c2185b', fontSize: 18 }}>
          {collapsed ? 'S' : 'Spa'}
        </div>
        <Menu
          mode="inline"
          selectedKeys={[selected]}
          items={items}
          onClick={({ key }) => {
            navigate(`/admin/${key}`)
            if (!screens.lg) setCollapsed(true)
          }}
          style={{ borderInlineEnd: 0 }}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header style={{ background: '#fff', padding: '0 16px', display: 'flex', alignItems: 'center', gap: 12, borderBottom: '1px solid #eee' }}>
          <Typography.Text type="secondary">Chi nhánh</Typography.Text>
          <Select
            style={{ minWidth: 180 }}
            value={branchId}
            onChange={(id) => {
              setBranchId(id)
              qc.invalidateQueries()
            }}
            options={branches.map((b) => ({ value: b.id, label: b.name }))}
          />
          <div style={{ flex: 1 }} />
          <Button icon={<LogoutOutlined />} onClick={logout}>
            {screens.sm ? 'Đăng xuất' : null}
          </Button>
        </Layout.Header>
        <Layout.Content style={{ padding: 16 }}>{branchId ? <Outlet /> : null}</Layout.Content>
      </Layout>
    </Layout>
  )
}
