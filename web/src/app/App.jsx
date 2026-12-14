import { Suspense, lazy, useEffect } from 'react'
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { Spin } from 'antd'
import axios from 'axios'
import { useAuth } from './auth'
import { api, refreshToken } from '../api/client'
import AppLayout from './AppLayout'
import LoginPage from './LoginPage'
import { useIsMobile } from '../utils/useIsMobile'
const CalendarPage = lazy(() => import('../features/calendar/CalendarPage'))
const PosPage = lazy(() => import('../features/pos/PosPage'))
const InvoicesPage = lazy(() => import('../features/invoices/InvoicesPage'))
const CustomersPage = lazy(() => import('../features/customers/CustomersPage'))
const ServicesPage = lazy(() => import('../features/services/ServicesPage'))
const StaffPage = lazy(() => import('../features/staff/StaffPage'))
const RoomsPage = lazy(() => import('../features/rooms/RoomsPage'))
const ProductsPage = lazy(() => import('../features/products/ProductsPage'))
const InventoryPage = lazy(() => import('../features/inventory/InventoryPage'))
const PackagesPage = lazy(() => import('../features/packages/PackagesPage'))
const CashbookPage = lazy(() => import('../features/cashbook/CashbookPage'))
const ReportsPage = lazy(() => import('../features/reports/ReportsPage'))
const DashboardPage = lazy(() => import('../features/dashboard/DashboardPage'))
const SchedulePage = lazy(() => import('../features/schedule/SchedulePage'))
const AppointmentDetailPage = lazy(() => import('../features/schedule/AppointmentPages').then((m) => ({ default: m.AppointmentDetailPage })))
const AppointmentFormPage = lazy(() => import('../features/schedule/AppointmentPages').then((m) => ({ default: m.AppointmentFormPage })))
const NotificationsPage = lazy(() => import('../features/notifications/NotificationsPage'))
const MorePage = lazy(() => import('../features/more/MorePage'))
const CommissionsPage = lazy(() => import('../features/commissions/CommissionsPage'))
const ShiftsPage = lazy(() => import('../features/team/ShiftsPage'))
const AccountsPage = lazy(() => import('../features/team/AccountsPage'))
const RolesPage = lazy(() => import('../features/team/RolesPage'))

/** On load, try to resume the session from the refresh cookie. */
function useBootstrap() {
  useEffect(() => {
    const s = useAuth.getState()
    refreshToken()
      .then(() => api.get('/me'))
      .then((r) => s.setMe(r.data))
      .catch((e) => {
        if (!axios.isAxiosError(e) || e.response?.status !== 401) console.warn(e)
        s.clear()
      })
      .finally(() => s.setReady())
  }, [])
}

export default function App() {
  useBootstrap()
  const ready = useAuth((s) => s.ready)
  const me = useAuth((s) => s.me)
  const can = useAuth((s) => s.can)
  const mobile = useIsMobile()

  if (!ready) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}>
        <Spin size="large" />
      </div>
    )
  }
  if (!me) return <LoginPage />
  // Phones open on the dashboard (or the schedule without report access), desktops on the calendar.
  const home = mobile ? (can('report.view') ? 'dashboard' : 'schedule') : 'calendar'

  return (
    <Suspense fallback={<Spin style={{ display: 'block', marginTop: 80 }} />}>
    <Routes>
      <Route path="/admin" element={<AppLayout />}>
        <Route index element={<Navigate to={home} replace />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="schedule" element={<SchedulePage />} />
        <Route path="appointments/new" element={<AppointmentFormPage />} />
        <Route path="appointments/:id" element={<AppointmentDetailPage />} />
        <Route path="appointments/:id/edit" element={<AppointmentFormPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="more" element={<MorePage />} />
        <Route path="commissions" element={<CommissionsPage />} />
        <Route path="shifts" element={<ShiftsPage />} />
        <Route path="accounts" element={<AccountsPage />} />
        <Route path="roles" element={<RolesPage />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="pos" element={<PosPage />} />
        <Route path="invoices" element={<InvoicesPage />} />
        <Route path="customers" element={<CustomersPage />} />
        <Route path="services" element={<ServicesPage />} />
        <Route path="staff" element={<StaffPage />} />
        <Route path="rooms" element={<RoomsPage />} />
        <Route path="products" element={<ProductsPage />} />
        <Route path="inventory" element={<InventoryPage />} />
        <Route path="packages" element={<PackagesPage />} />
        <Route path="cashbook" element={<CashbookPage />} />
        <Route path="reports" element={<ReportsPage />} />
      </Route>
      {/* Notification links (payload.url) use server paths. */}
      <Route path="/appointments/:id" element={<RedirectAppointment />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
    </Suspense>
  )
}

function RedirectAppointment() {
  const { id } = useParams()
  return <Navigate to={`/admin/appointments/${id}`} replace />
}
