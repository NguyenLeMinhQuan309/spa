import { useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import PageBoundary from '../components/PageBoundary'
import { NavBar, Popup, SafeArea, TabBar } from 'antd-mobile'
import { Select } from 'antd'
import { AppstoreOutlined, BellOutlined, CalendarOutlined, DashboardOutlined, FileAddOutlined, PlusOutlined, ScheduleOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { useBranches, useCurrentBranch, useUnreadCount } from '../api/hooks'
import { useAuth } from './auth'
import { routeInfo } from './titles'

/** Bottom tabs (§10.1); `plus` opens the "add" sheet instead of navigating. */
const TABS = [
  { key: '/admin/dashboard', title: 'Tổng quan', icon: <DashboardOutlined /> },
  { key: '/admin/schedule', title: 'Lịch dịch vụ', icon: <CalendarOutlined /> },
  { key: 'plus', title: '', icon: <span className="m-plus" aria-label="Thêm"><PlusOutlined /></span> },
  { key: '/admin/notifications', title: 'Thông báo', icon: <BellOutlined /> },
  { key: '/admin/more', title: 'Nhiều hơn', icon: <AppstoreOutlined /> },
]


/** Phone layout (§10): top bar with the branch, content, bottom tab bar. */
export default function MobileLayout() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const setBranchId = useAuth((s) => s.setBranchId)
  const { data: branches = [] } = useBranches()
  const { branchId } = useCurrentBranch()
  const { data: unread } = useUnreadCount()
  const [sheet, setSheet] = useState(false)

  const [, title, back] = routeInfo(pathname)
  // Pages outside the tabs highlight none, so every tab stays tappable from them.
  const active = TABS.find((t) => t.key !== 'plus' && pathname.startsWith(t.key))?.key ?? 'none'

  const go = (path) => {
    setSheet(false)
    navigate(path)
  }

  return (
    <div className="m-shell">
      <div className="m-top">
        <NavBar
          back={back ? '' : null}
          onBack={() => (window.history.length > 1 ? navigate(-1) : navigate('/admin/schedule'))}
          right={
            branches.length > 1 && (
              <Select
                size="small"
                variant="borderless"
                popupMatchSelectWidth={false}
                value={branchId}
                onChange={(id) => {
                  setBranchId(id)
                  qc.invalidateQueries()
                }}
                options={branches.map((b) => ({ value: b.id, label: b.name }))}
                style={{ maxWidth: 140 }}
              />
            )
          }
        >
          {title}
        </NavBar>
      </div>
      <main className="m-main">{branchId ? <PageBoundary><Outlet /></PageBoundary> : null}</main>
      <div className="m-tabbar">
        <TabBar activeKey={active} onChange={(key) => (key === 'plus' ? setSheet(true) : navigate(key))}>
          {TABS.map((t) => (
            <TabBar.Item
              key={t.key}
              icon={t.icon}
              title={t.title}
              badge={t.key === '/admin/notifications' && unread?.unread > 0 ? (unread.unread > 99 ? '99+' : unread.unread) : undefined}
            />
          ))}
        </TabBar>
        <SafeArea position="bottom" />
      </div>

      <Popup visible={sheet} onMaskClick={() => setSheet(false)} onClose={() => setSheet(false)} bodyStyle={{ borderRadius: '16px 16px 0 0' }}>
        <div className="m-sheet">
          <div className="m-sheet-title">Thêm mới</div>
          {can('appointment.create') && (
            <button type="button" className="m-sheet-btn" onClick={() => go('/admin/appointments/new')}>
              <ScheduleOutlined /> Thêm lịch hẹn
            </button>
          )}
          {can('invoice.create') && (
            <button
              type="button"
              className="m-sheet-btn"
              onClick={() => go('/admin/pos')}
            >
              <FileAddOutlined /> Thêm hóa đơn
            </button>
          )}
          <SafeArea position="bottom" />
        </div>
      </Popup>
    </div>
  )
}
