import { useState } from 'react'
import { App, Button, Card, Flex, Input, List, Switch, TimePicker } from 'antd'
import { CopyOutlined, ExportOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { Link2, Sparkles, Store, UsersRound } from 'lucide-react'
import { Avatar, IconChip } from '../../components/ui'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useServices, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { dayjs, formatVND } from '../../utils/format'

/**
 * Settings for customers' online booking: the link to share, the branch's
 * opening hours, and which services and staff can be booked online.
 */
export default function OnlineBookingPage() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const tenantId = useAuth((s) => s.me?.tenant_id)
  const { branchId, branch } = useCurrentBranch()
  const { data: services = [] } = useServices()
  const { data: staff = [] } = useStaff(branchId)
  const [edited, setHours] = useState(null)
  const [saving, setSaving] = useState(false)
  const link = `${window.location.origin}/book/${tenantId}`

  const hours = edited ?? (branch ? [dayjs(branch.open_time, 'HH:mm'), dayjs(branch.close_time, 'HH:mm')] : null)

  async function patch(path, body, keys) {
    try {
      await api.patch(path, body)
      for (const k of keys) qc.invalidateQueries({ queryKey: [k] })
      return true
    } catch (e) {
      message.error(errorMessage(e))
      return false
    }
  }

  async function saveBranch(body) {
    setSaving(true)
    if (await patch(`/branches/${branchId}`, body, ['branches'])) {
      setHours(null)
      message.success('Đã lưu')
    }
    setSaving(false)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      message.success('Đã sao chép link')
    } catch {
      message.info('Hãy chọn và sao chép link')
    }
  }

  if (!branch) return null
  return (
    <div className="ob">
      <Card className="ob-link" title={<span className="ob-title"><IconChip icon={Link2} tone="rose" size={30} />Link đặt lịch cho khách</span>}>
        <p className="muted" style={{ marginTop: 0 }}>
          Gửi link này qua Zalo, Facebook, Google Maps hoặc in mã QR tại quầy. Khách chọn dịch vụ, giờ trống rồi điền tên và số điện thoại để xác nhận.
        </p>
        <Flex gap={8} wrap>
          <Input readOnly value={link} style={{ flex: 1, minWidth: 240 }} onFocus={(e) => e.target.select()} />
          <Button icon={<CopyOutlined />} onClick={copy}>
            Sao chép
          </Button>
          <Button icon={<ExportOutlined />} href={link} target="_blank">
            Mở
          </Button>
        </Flex>
      </Card>

      <Card title={<span className="ob-title"><IconChip icon={Store} tone="violet" size={30} />Chi nhánh: {branch.name}</span>}>
        <Flex vertical gap={16}>
          <Flex gap={12} align="center">
            <Switch checked={branch.online_booking} loading={saving} onChange={(v) => saveBranch({ online_booking: v })} />
            <span>Nhận đặt lịch online ở chi nhánh này</span>
          </Flex>
          <Flex gap={8} align="center" wrap>
            <span>Giờ mở cửa</span>
            <TimePicker.RangePicker
              format="HH:mm"
              minuteStep={15}
              value={hours}
              onChange={setHours}
              allowClear={false}
              inputReadOnly
              order
            />
            <Button
              type="primary"
              loading={saving}
              disabled={!hours || (hours[0].format('HH:mm') === branch.open_time && hours[1].format('HH:mm') === branch.close_time)}
              onClick={() => saveBranch({ open_time: hours[0].format('HH:mm'), close_time: hours[1].format('HH:mm') })}
            >
              Lưu giờ
            </Button>
          </Flex>
          <ul className="ob-rules muted">
            <li>Giờ trống được tính theo ca làm: ngày nào chi nhánh đã xếp ca, chỉ nhân viên có ca mới nhận lịch, trong giờ ca. Ngày chưa xếp ca thì dùng giờ mở cửa.</li>
            <li>Khách đặt trước ít nhất 60 phút, tối đa 30 ngày; mỗi 30 phút một khung giờ.</li>
            <li>Khách tự hủy được đến 2 giờ trước giờ hẹn. Lịch đặt online và lịch bị hủy đều báo cho người quản lý lịch.</li>
            <li>Khách được nhắn tin nhắc lịch trong vòng 24 giờ trước giờ hẹn.</li>
          </ul>
        </Flex>
      </Card>

      <div className="ob-lists">
        <Card title={<span className="ob-title"><IconChip icon={Sparkles} tone="teal" size={30} />Dịch vụ cho đặt online</span>} styles={{ body: { padding: 0 } }}>
          <List
            dataSource={services}
            locale={{ emptyText: 'Chưa có dịch vụ' }}
            renderItem={(s) => (
              <List.Item
                extra={
                  <Switch
                    size="small"
                    checked={s.online_booking}
                    disabled={!can('service.manage')}
                    onChange={(v) => patch(`/services/${s.id}`, { online_booking: v }, ['services'])}
                  />
                }
              >
                <List.Item.Meta title={s.name} description={`${s.duration_min} phút · ${formatVND(s.price)}`} />
              </List.Item>
            )}
          />
        </Card>
        <Card title={<span className="ob-title"><IconChip icon={UsersRound} tone="amber" size={30} />Nhân viên nhận lịch online</span>} styles={{ body: { padding: 0 } }}>
          <List
            dataSource={staff}
            locale={{ emptyText: 'Chưa có nhân viên' }}
            renderItem={(s) => (
              <List.Item
                extra={
                  <Switch
                    size="small"
                    checked={s.online_booking}
                    disabled={!can('staff.manage')}
                    onChange={(v) => patch(`/staff/${s.id}`, { online_booking: v }, ['staff'])}
                  />
                }
              >
                <List.Item.Meta avatar={<Avatar name={s.full_name} size={36} />} title={s.full_name} description={s.position || ' '} />
              </List.Item>
            )}
          />
        </Card>
      </div>
    </div>
  )
}
