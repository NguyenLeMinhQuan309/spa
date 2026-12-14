import { useState } from 'react'
import { Alert, Button, Form, Input } from 'antd'
import { LockOutlined, ShopOutlined, UserOutlined } from '@ant-design/icons'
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
        <div className="login-hero-in">
          <Logo size={48} />
          <h1>Chăm sóc khách hàng, không phải sổ sách.</h1>
          <ul>
            <li>Lịch hẹn theo từng nhân viên, chống trùng giờ</li>
            <li>Thu ngân, liệu trình, thẻ trả trước trong một chỗ</li>
            <li>Hoa hồng, ca làm và báo cáo tự tính</li>
          </ul>
        </div>
      </aside>
      <main className="login-main">
        <div className="login-card">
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
        </div>
      </main>
    </div>
  )
}
