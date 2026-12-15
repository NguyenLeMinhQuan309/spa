import { useNavigate } from 'react-router-dom'
import { App, Button, Card, Flex, Typography } from 'antd'
import { List } from 'antd-mobile'
import { KeyRound, LogOut } from 'lucide-react'
import { Avatar, IconChip } from '../../components/ui'
import { LoginOutlined, LogoutOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useMyOverview, useMyStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import { visibleMenu } from '../../app/moreMenu'
import { logout } from '../../app/pwa'
import { PushSettings } from '../notifications/PushSettings'
import ChangePasswordModal from '../team/ChangePasswordModal'
import { fmtTime, inTz } from '../../utils/format'

/** Nhiều hơn (§10.1): the configured menu, plus check-in/out for staff accounts. */
export default function MorePage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const can = useAuth((s) => s.can)
  const menu = visibleMenu(can)
  const [pwOpen, setPwOpen] = useState(false)

  async function onLogout() {
    await logout(qc).catch(() => {})
    navigate('/admin')
  }

  return (
    <div className="more">
      <Profile />
      <ShiftCard />
      {menu.some((m) => !m.children) && (
        <List mode="card" header="Bán hàng & khác">
          {menu
            .filter((m) => !m.children)
            .map((m) => (
              <List.Item key={m.key} onClick={() => navigate(m.path)} prefix={m.icon && <IconChip icon={m.icon} tone={m.tone} size={32} />}>
                {m.label}
              </List.Item>
            ))}
        </List>
      )}
      {menu
        .filter((m) => m.children)
        .map((m) => (
          <List key={m.key} header={m.label} mode="card">
            {m.children.map((c) => (
              <List.Item key={c.path} onClick={() => navigate(c.path)} prefix={c.icon && <IconChip icon={c.icon} tone={c.tone} size={32} />}>
                {c.label}
              </List.Item>
            ))}
          </List>
        ))}
      <PushSettings />
      <List mode="card">
        <List.Item onClick={() => setPwOpen(true)} prefix={<IconChip icon={KeyRound} tone="sky" size={32} />}>
          Đổi mật khẩu
        </List.Item>
        <List.Item onClick={onLogout} arrowIcon={false} prefix={<IconChip icon={LogOut} tone="rose" size={32} />}>
          <span style={{ color: '#cf1322' }}>Đăng xuất</span>
        </List.Item>
      </List>
      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
    </div>
  )
}

/** Chấm công: only for accounts linked to a staff profile. */
function ShiftCard() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const { tz } = useCurrentBranch()
  const { data: o } = useMyOverview()
  const [busy, setBusy] = useState(false)
  if (!o?.staff) return null
  const open = o.open_shift

  async function toggle() {
    setBusy(true)
    try {
      await api.post(open ? '/shifts/check-out' : '/shifts/check-in')
      message.success(open ? 'Đã chấm công ra' : 'Đã chấm công vào')
      qc.invalidateQueries({ queryKey: ['me-staff'] })
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card size="small" className="more-shift">
      <Flex justify="space-between" align="center" gap={8}>
        <div>
          <Typography.Text strong>{o.staff.full_name}</Typography.Text>
          <div className="sub">
            {open
              ? `Đang trong ca từ ${fmtTime(open.checked_in_at, tz)}`
              : o.next_shift
                ? `Ca tới: ${inTz(o.next_shift.starts_at, tz).format('HH:mm DD/MM')}`
                : 'Chưa vào ca'}
          </div>
        </div>
        <Button type={open ? 'default' : 'primary'} danger={!!open} loading={busy} icon={open ? <LogoutOutlined /> : <LoginOutlined />} onClick={toggle}>
          {open ? 'Ra ca' : 'Vào ca'}
        </Button>
      </Flex>
    </Card>
  )
}

/** Who is signed in, at the top of the tab. */
function Profile() {
  const me = useAuth((st) => st.me)
  const { data: staff } = useMyStaff()
  const name = staff?.full_name ?? me?.username ?? 'Tài khoản'
  return (
    <div className="more-profile">
      <Avatar name={name} size={52} />
      <div>
        <b>{name}</b>
        <span>
          {me?.role_name}
          {me?.shop_name ? ` · ${me.shop_name}` : ''}
        </span>
      </div>
    </div>
  )
}
