import { useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import PageBoundary from '../components/PageBoundary'
import { NavBar, Popup, SafeArea, TabBar } from 'antd-mobile'
import { Select } from 'antd'
import { Bell, CalendarDays, CalendarPlus, LayoutDashboard, LayoutGrid, Plus, ReceiptText } from 'lucide-react'
import { IconChip, PageMotion } from '../components/ui'
import { useQueryClient } from '@tanstack/react-query'
import { useBranches, useCurrentBranch, useUnreadCount } from '../api/hooks'
import { useAuth } from './auth'
import { routeInfo } from './titles'

/** Bottom tabs (§10.1); `plus` opens the "add" sheet instead of navigating. */
const TABS = [
  { key: '/admin/dashboard', title: 'Tổng quan', icon: LayoutDashboard },
  { key: '/admin/schedule', title: 'Lịch dịch vụ', icon: CalendarDays },
  { key: 'plus', title: '', icon: null },
  { key: '/admin/notifications', title: 'Thông báo', icon: Bell },
  { key: '/admin/more', title: 'Nhiều hơn', icon: LayoutGrid },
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
      <main className="m-main">
        {branchId ? (
          <PageBoundary>
            <PageMotion key={pathname}>
              <Outlet />
            </PageMotion>
          </PageBoundary>
        ) : null}
      </main>
      <div className="m-tabbar">
        <TabBar activeKey={active} onChange={(key) => (key === 'plus' ? setSheet(true) : navigate(key))}>
          {TABS.map((t) => (
            <TabBar.Item
              key={t.key}
              icon={
                t.icon ? (
                  <span className="m-tab-ico">
                    <t.icon size={22} strokeWidth={1.9} />
                  </span>
                ) : (
                  <span className="m-plus" aria-label="Thêm">
                    <Plus size={26} strokeWidth={2.4} />
                  </span>
                )
              }
              title={t.title}
              badge={t.key === '/admin/notifications' && unread?.unread > 0 ? (unread.unread > 99 ? '99+' : unread.unread) : undefined}
            />
          ))}
        </TabBar>
        <SafeArea position="bottom" />
      </div>

      <Popup visible={sheet} onMaskClick={() => setSheet(false)} onClose={() => setSheet(false)} bodyStyle={{ borderRadius: '24px 24px 0 0' }}>
        <div className="m-sheet">
          <div className="m-sheet-title">Thêm mới</div>
          {can('appointment.create') && (
            <button type="button" className="m-sheet-btn" onClick={() => go('/admin/appointments/new')}>
              <IconChip icon={CalendarPlus} tone="rose" /> Thêm lịch hẹn
            </button>
          )}
          {can('invoice.create') && (
            <button
              type="button"
              className="m-sheet-btn"
              onClick={() => go('/admin/pos')}
            >
              <IconChip icon={ReceiptText} tone="violet" /> Thêm hóa đơn
            </button>
          )}
          <SafeArea position="bottom" />
        </div>
      </Popup>
    </div>
  )
}
