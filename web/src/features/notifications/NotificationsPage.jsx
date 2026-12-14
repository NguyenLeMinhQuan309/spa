import { useNavigate } from 'react-router-dom'
import { App, Button, Empty, Flex, Skeleton } from 'antd'
import { BellOutlined, CalendarOutlined, ClockCircleOutlined, InboxOutlined } from '@ant-design/icons'
import { InfiniteScroll } from 'antd-mobile'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useUnreadCount } from '../../api/hooks'
import { appUrl } from '../../app/links'
import { PushPrompt } from './PushSettings'
import { dayjs, inTz } from '../../utils/format'

const PAGE = 30
const ICON = { appointment: <CalendarOutlined />, appointment_reminder: <ClockCircleOutlined />, shift_checkout: <ClockCircleOutlined />, low_stock: <InboxOutlined /> }

/** Thông báo (§10.7): today / earlier, unread dot, tap opens the related screen. */
export default function NotificationsPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { message } = App.useApp()
  const { tz } = useCurrentBranch()
  const { data: unread } = useUnreadCount()
  const q = useInfiniteQuery({
    queryKey: ['notifications', 'list'],
    queryFn: ({ pageParam }) => api.get('/notifications', { params: { limit: PAGE, before: pageParam ?? undefined } }).then((r) => r.data),
    initialPageParam: null,
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
  })
  const rows = q.data?.pages.flat() ?? []
  const today = dayjs().tz(tz).format('YYYY-MM-DD')
  const groups = [
    { title: 'Hôm nay', items: rows.filter((n) => inTz(n.created_at, tz).format('YYYY-MM-DD') === today) },
    { title: 'Trước đó', items: rows.filter((n) => inTz(n.created_at, tz).format('YYYY-MM-DD') !== today) },
  ].filter((g) => g.items.length)

  async function open(n) {
    if (!n.read_at) {
      api
        .patch(`/notifications/${n.id}/read`)
        .then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))
        .catch(() => {})
    }
    const to = appUrl(n.payload?.url)
    if (to) navigate(to)
  }

  async function readAll() {
    try {
      await api.post('/notifications/read-all')
      qc.invalidateQueries({ queryKey: ['notifications'] })
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  if (q.isLoading) return <Skeleton active />
  return (
    <div className="noti">
      <PushPrompt />
      <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
        <span className="noti-count">{unread?.unread ? `${unread.unread} chưa đọc` : 'Đã đọc hết'}</span>
        <Button size="small" type="link" disabled={!unread?.unread} onClick={readAll}>
          Đánh dấu tất cả đã đọc
        </Button>
      </Flex>
      {rows.length === 0 && <Empty image={<BellOutlined style={{ fontSize: 48, color: '#d9d9d9' }} />} description="Chưa có thông báo" />}
      {groups.map((g) => (
        <section key={g.title}>
          <div className="sched-day">{g.title}</div>
          {g.items.map((n) => (
            <button type="button" key={n.id} className={`noti-item${n.read_at ? '' : ' unread'}`} onClick={() => open(n)}>
              <span className="noti-icon">{ICON[n.kind] ?? <BellOutlined />}</span>
              <span className="noti-text">
                <b>{n.title}</b>
                {n.body && <span>{n.body}</span>}
                <small>{inTz(n.created_at, tz).format(g.title === 'Hôm nay' ? 'HH:mm' : 'HH:mm · DD/MM')}</small>
              </span>
              {!n.read_at && <span className="noti-dot" aria-label="Chưa đọc" />}
            </button>
          ))}
        </section>
      ))}
      {rows.length > 0 && <InfiniteScroll loadMore={() => q.fetchNextPage()} hasMore={q.hasNextPage !== false && !q.isError}>{q.hasNextPage === false ? <span /> : undefined}</InfiniteScroll>}
    </div>
  )
}
