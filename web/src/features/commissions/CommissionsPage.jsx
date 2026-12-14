import { useState } from 'react'
import { Card, DatePicker, Empty, Flex, Select, Skeleton, Statistic, Tag } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { useCurrentBranch, useMyStaff, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { ROLE_LABEL, dayjs, fmtRate, formatVND, inTz } from '../../utils/format'

/**
 * Hoa hồng by month. Staff see their own (/me/commissions); managers with
 * report.view can pick anyone (/staff/{id}/commissions).
 */
export default function CommissionsPage() {
  const { branchId, tz } = useCurrentBranch()
  const can = useAuth((s) => s.can)
  const manager = can('report.view')
  const { data: me, isLoading: meLoading } = useMyStaff()
  const { data: staff = [] } = useStaff(manager ? branchId : null)
  const [month, setMonth] = useState(() => dayjs().tz(tz).startOf('month'))
  const [picked, setPicked] = useState(null)
  const staffId = picked ?? me?.id ?? (manager ? staff[0]?.id : null)
  const own = !manager || (me && staffId === me.id)
  const m = month.format('YYYY-MM')

  const { data, isFetching } = useQuery({
    queryKey: ['commissions', own ? 'me' : staffId, m],
    queryFn: () => api.get(own ? '/me/commissions' : `/staff/${staffId}/commissions`, { params: { month: m, branch_id: branchId } }).then((r) => r.data),
    enabled: own ? !!me : !!staffId,
  })

  if (meLoading) return <Skeleton active />
  if (!manager && !me) return <Empty description="Tài khoản này chưa gắn với hồ sơ nhân viên" />

  return (
    <div className="comm">
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <DatePicker picker="month" value={month} onChange={(v) => v && setMonth(v)} format="MM/YYYY" allowClear={false} inputReadOnly />
        {manager && (
          <Select
            style={{ minWidth: 180, flex: 1 }}
            value={staffId}
            onChange={setPicked}
            showSearch={{ optionFilterProp: 'label' }}
            options={staff.map((s) => ({ value: s.id, label: s.full_name }))}
            placeholder="Chọn nhân viên"
          />
        )}
      </Flex>
      <div className="dash-tiles three">
        <Card size="small">
          <Statistic title="Làm dịch vụ" value={data?.perform ?? 0} formatter={formatVND} />
        </Card>
        <Card size="small">
          <Statistic title="Tư vấn bán" value={data?.sell ?? 0} formatter={formatVND} />
        </Card>
        <Card size="small">
          <Statistic title="Tổng" value={data?.total ?? 0} formatter={formatVND} styles={{ content: { color: '#c2185b' } }} />
        </Card>
      </div>
      <div style={{ opacity: isFetching ? 0.5 : 1 }}>
        {(data?.lines ?? []).length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có hoa hồng trong tháng" />
        ) : (
          data.lines.map((l) => (
            <div key={l.id} className="comm-line">
              <Flex justify="space-between" gap={8}>
                <span>
                  <Tag color={l.role === 'sell' ? 'purple' : 'blue'}>{ROLE_LABEL[l.role] ?? l.role}</Tag>
                  {l.item_name}
                </span>
                <b style={{ color: l.amount < 0 ? '#cf1322' : undefined, whiteSpace: 'nowrap' }}>{formatVND(l.amount)}</b>
              </Flex>
              <div className="sub">
                {inTz(l.created_at, tz).format('DD/MM HH:mm')} · {l.invoice_code} · {l.rate_type === 'percent' ? `${fmtRate(l.rate_type, l.rate_value)} × ${formatVND(l.base_amount)}` : `${fmtRate(l.rate_type, l.rate_value)} / lần`}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
