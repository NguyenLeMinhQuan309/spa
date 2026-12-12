import { useState } from 'react'
import { Alert, Button, Card, Form, Input, Typography } from 'antd'
import { LockOutlined, ShopOutlined, UserOutlined } from '@ant-design/icons'
import { api, errorMessage } from '../api/client'
import { useAuth } from './auth'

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
    <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', padding: 16, background: 'linear-gradient(135deg,#fce4ec,#f3e5f5)' }}>
      <Card style={{ width: 380, maxWidth: '100%' }}>
        <Typography.Title level={3} style={{ textAlign: 'center', marginTop: 0 }}>
          Quản lý Spa
        </Typography.Title>
        {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
        <Form layout="vertical" initialValues={{ tenant_id: tenantId }} onFinish={onFinish} requiredMark={false}>
          <Form.Item
            name="tenant_id"
            label="Mã cửa hàng"
            rules={[{ required: true, message: 'Nhập mã cửa hàng' }]}
            hidden={!showTenant}
          >
            <Input prefix={<ShopOutlined />} placeholder="tenant_id" />
          </Form.Item>
          <Form.Item name="username" label="Tên đăng nhập" rules={[{ required: true, message: 'Nhập tên đăng nhập' }]}>
            <Input prefix={<UserOutlined />} autoFocus autoComplete="username" />
          </Form.Item>
          <Form.Item name="password" label="Mật khẩu" rules={[{ required: true, message: 'Nhập mật khẩu' }]}>
            <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={loading} size="large">
            Đăng nhập
          </Button>
          {!showTenant && (
            <Button type="link" block onClick={() => setShowTenant(true)} style={{ marginTop: 8 }}>
              Đổi mã cửa hàng
            </Button>
          )}
        </Form>
      </Card>
    </div>
  )
}
