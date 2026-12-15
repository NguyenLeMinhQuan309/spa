import { lazy, Suspense, useEffect } from 'react'
import { Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Result, Spin } from 'antd'
import { CalendarHeart, UserRound } from 'lucide-react'
import { SafeArea, TabBar } from 'antd-mobile'
import { useQuery } from '@tanstack/react-query'
import Logo from '../../components/Logo'
import { capi } from './customerApi'

const BookPage = lazy(() => import('./BookPage'))
const MyPage = lazy(() => import('./MyPage'))

/** Customer-facing app: `/book/:tenantId` (book) and `/book/:tenantId/me`. */
export default function BookingApp() {
  return (
    <Routes>
      <Route path=":tenantId" element={<Shell />}>
        <Route index element={<BookPage />} />
        <Route path="me" element={<MyPage />} />
      </Route>
      <Route path="*" element={<Result status="404" title="Không tìm thấy cửa hàng" subTitle="Đường dẫn đặt lịch không đúng." />} />
    </Routes>
  )
}

function Shell() {
  const { tenantId } = useParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()

  const { data: info, isLoading, isError } = useQuery({
    queryKey: ['book-info', tenantId],
    queryFn: () => capi.get(`/public/${tenantId}/info`).then((r) => r.data),
    staleTime: 5 * 60_000,
    retry: false,
  })

  useEffect(() => {
    if (info?.name) document.title = `Đặt lịch - ${info.name}`
  }, [info?.name])

  if (isError) return <Result status="404" title="Không tìm thấy cửa hàng" subTitle="Đường dẫn đặt lịch không đúng hoặc cửa hàng đã ngừng nhận đặt lịch." />
  if (isLoading) return <Spin size="large" style={{ display: 'block', marginTop: 120 }} />

  const base = `/book/${tenantId}`
  const active = pathname.endsWith('/me') ? `${base}/me` : base
  return (
    <div className="bk">
      <header className="bk-head">
        <Logo size={34} />
        <div>
          <div className="bk-shop">{info.name}</div>
          <div className="bk-sub">Đặt lịch online</div>
        </div>
      </header>
      <main className="bk-main">
        {info.branches.length === 0 ? (
          <Result status="info" title="Cửa hàng chưa nhận đặt lịch online" subTitle="Vui lòng liên hệ trực tiếp với cửa hàng." />
        ) : (
          <Suspense fallback={<Spin style={{ display: 'block', marginTop: 60 }} />}>
            <Outlet context={{ tenantId, info }} />
          </Suspense>
        )}
      </main>
      <nav className="bk-tabs">
        <TabBar activeKey={active} onChange={(k) => navigate(k)}>
          <TabBar.Item key={base} icon={<CalendarHeart size={22} strokeWidth={1.8} />} title="Đặt lịch" />
          <TabBar.Item key={`${base}/me`} icon={<UserRound size={22} strokeWidth={1.8} />} title="Lịch của tôi" />
        </TabBar>
        <SafeArea position="bottom" />
      </nav>
    </div>
  )
}
