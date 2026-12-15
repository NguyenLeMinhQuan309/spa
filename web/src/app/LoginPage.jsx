import { useState } from 'react'
import { Alert, Button, Form, Input } from 'antd'
import { LockOutlined, ShopOutlined, UserOutlined } from '@ant-design/icons'
import { motion } from 'motion/react'
import { CalendarCheck, ChartNoAxesColumn, Wallet } from 'lucide-react'
import { api, errorMessage } from '../api/client'
import { useAuth } from './auth'
import Logo from '../components/Logo'

export default function LoginPage() {
  const tenantId = useAuth((s) => s.tenantId)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [showTenant, setShowTenant] = useState(!tenantId)

  async function onFinish(v) {
    setLoading(true)
    setError(null)
    const s = useAuth.getState()
    try {
      const r = await api.post('/auth/login', {
        tenant_id: v.tenant_id.trim(),
        username: v.username.trim(),
        password: v.password,
        device_label: navigator.userAgent.slice(0, 120),
      })
      s.setTenantId(v.tenant_id.trim())
      s.setToken(r.data.access_token)
      const me = await api.get('/me')
      s.setMe(me.data)
    } catch (e) {
      setError(e.response?.status === 400 ? 'Mã cửa hàng không hợp lệ' : errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login">
      <aside className="login-hero">
        <motion.span
          className="login-blob"
          style={{ width: 420, height: 420, background: '#ff8fbf', top: -120, left: -80 }}
          animate={{ x: [0, 60, 0], y: [0, 40, 0] }}
          transition={{ duration: 14, repeat: Infinity, ease: 'easeInOut' }}
        />
        <motion.span
          className="login-blob"
          style={{ width: 360, height: 360, background: '#9b6bff', bottom: -100, right: -60 }}
          animate={{ x: [0, -50, 0], y: [0, -30, 0] }}
          transition={{ duration: 17, repeat: Infinity, ease: 'easeInOut' }}
        />
        <span className="login-ring" style={{ width: 520, height: 520, top: -180, right: -200 }} />
        <span className="login-ring" style={{ width: 360, height: 360, top: -100, right: -120 }} />
        <motion.div
          className="login-hero-in"
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        >
          <Logo size={52} />
          <h1>Chăm sóc khách hàng, không phải sổ sách.</h1>
          <ul>
            {[
              [CalendarCheck, 'Lịch hẹn theo từng nhân viên, chống trùng giờ'],
              [Wallet, 'Thu ngân, liệu trình, thẻ trả trước trong một chỗ'],
              [ChartNoAxesColumn, 'Hoa hồng, ca làm và báo cáo tự tính'],
            ].map(([Icon, text], i) => (
              <motion.li key={text} initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.1, duration: 0.45 }}>
                <Icon size={18} strokeWidth={2} />
                {text}
              </motion.li>
            ))}
          </ul>
        </motion.div>
      </aside>
      <main className="login-main">
        <motion.div
          className="login-card"
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="login-mobile-logo">
            <Logo size={44} />
          </div>
          <h2>Đăng nhập</h2>
          <p className="login-sub">Chào mừng trở lại. Nhập tài khoản được cửa hàng cấp.</p>
          {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
          <Form layout="vertical" initialValues={{ tenant_id: tenantId }} onFinish={onFinish} requiredMark={false} size="large">
            <Form.Item name="tenant_id" label="Mã cửa hàng" rules={[{ required: true, message: 'Nhập mã cửa hàng' }]} hidden={!showTenant}>
              <Input prefix={<ShopOutlined />} placeholder="tenant_id" />
            </Form.Item>
            <Form.Item name="username" label="Tên đăng nhập" rules={[{ required: true, message: 'Nhập tên đăng nhập' }]}>
              <Input prefix={<UserOutlined />} autoFocus autoComplete="username" />
            </Form.Item>
            <Form.Item name="password" label="Mật khẩu" rules={[{ required: true, message: 'Nhập mật khẩu' }]}>
              <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={loading}>
              Đăng nhập
            </Button>
            {!showTenant && (
              <Button type="link" block onClick={() => setShowTenant(true)} style={{ marginTop: 8 }}>
                Đổi mã cửa hàng
              </Button>
            )}
          </Form>
        </motion.div>
      </main>
    </div>
  )
}
