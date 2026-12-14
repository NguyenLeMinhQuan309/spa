import { useState } from 'react'
import { App, Button, Card, Drawer, Empty, Flex, Form, Input, Modal, Select, Skeleton, Space, Switch, Tag, Typography } from 'antd'
import { KeyOutlined, LockOutlined, PlusOutlined, UserOutlined } from '@ant-design/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useCurrentBranch, useRoles, useStaff } from '../../api/hooks'
import { useAuth } from '../../app/auth'
import ChangePasswordModal from './ChangePasswordModal'
import { PASSWORD_RULES } from './perms'

/** Tài khoản đăng nhập (staff.manage): who can sign in, with which role. */
export default function AccountsPage() {
  const me = useAuth((s) => s.me?.user_id)
  const { branchId } = useCurrentBranch()
  const { data: accounts, isLoading } = useQuery({ queryKey: ['accounts'], queryFn: () => api.get('/accounts').then((r) => r.data) })
  const { data: staff = [] } = useStaff(branchId)
  const [editing, setEditing] = useState(null)
  const [creating, setCreating] = useState(null)
  const [pwOpen, setPwOpen] = useState(false)

  const without = staff.filter((s) => !s.user_id)

  if (isLoading) return <Skeleton active />
  return (
    <>
      <Flex justify="space-between" align="center" style={{ marginBottom: 12 }} gap={8} wrap>
        <Typography.Text type="secondary">{accounts?.length ?? 0} tài khoản</Typography.Text>
        <Space wrap>
          <Button icon={<KeyOutlined />} onClick={() => setPwOpen(true)}>
            Đổi mật khẩu của tôi
          </Button>
          <Button type="primary" icon={<PlusOutlined />} disabled={without.length === 0} onClick={() => setCreating({})}>
            Tạo tài khoản
          </Button>
        </Space>
      </Flex>
      <div className="team-grid">
        {accounts?.map((a) => {
          const editable = !!a.staff_id
          return (
            <Card key={a.user_id} size="small" hoverable={editable} onClick={editable ? () => setEditing(a) : undefined} className={a.is_active ? '' : 'muted'}>
              <Flex gap={12} align="center">
                <span className="acc-avatar">{a.is_owner ? <LockOutlined /> : <UserOutlined />}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>
                    <b>{a.username}</b>
                    {a.user_id === me && <Typography.Text type="secondary"> (bạn)</Typography.Text>}
                  </div>
                  <div className="sub">{a.staff_name ?? 'Không gắn nhân viên'}</div>
                </div>
                <Flex vertical align="end" gap={4}>
                  <Tag color={a.is_owner ? 'magenta' : 'default'} style={{ marginInlineEnd: 0 }}>
                    {a.role_name}
                  </Tag>
                  {!a.is_active ? (
                    <Tag color="red" style={{ marginInlineEnd: 0 }}>
                      Đã khóa
                    </Tag>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {a.sessions > 0 ? `${a.sessions} thiết bị đang đăng nhập` : 'Chưa đăng nhập'}
                    </Typography.Text>
                  )}
                </Flex>
              </Flex>
            </Card>
          )
        })}
      </div>
      {without.length > 0 && (
        <>
          <Typography.Title level={5} style={{ marginTop: 20 }}>
            Nhân viên chưa có tài khoản
          </Typography.Title>
          <div className="team-grid">
            {without.map((s) => (
              <Card key={s.id} size="small">
                <Flex justify="space-between" align="center" gap={8}>
                  <div>
                    <b>{s.full_name}</b>
                    <div className="sub">{s.position ?? ''}</div>
                  </div>
                  <Button size="small" onClick={() => setCreating({ staff_id: s.id })}>
                    Tạo tài khoản
                  </Button>
                </Flex>
              </Card>
            ))}
          </div>
        </>
      )}
      {accounts?.length === 0 && <Empty />}
      {creating && <CreateAccount init={creating} staff={without} onClose={() => setCreating(null)} />}
      <AccountDrawer account={editing} self={editing?.user_id === me} onClose={() => setEditing(null)} />
      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
    </>
  )
}

function roleOptions(roles) {
  return (roles ?? []).map((r) => ({ value: r.id, label: r.permissions.includes('*') ? `${r.name} (toàn quyền)` : r.name }))
}

function CreateAccount({ init, staff, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const { data: roles } = useRoles()
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)

  async function save({ staff_id, ...v }) {
    setSaving(true)
    try {
      await api.post(`/staff/${staff_id}/account`, v)
      qc.invalidateQueries({ queryKey: ['accounts'] })
      qc.invalidateQueries({ queryKey: ['staff'] })
      qc.invalidateQueries({ queryKey: ['roles'] })
      message.success('Đã tạo tài khoản')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open title="Tạo tài khoản đăng nhập" onCancel={onClose} onOk={() => form.submit()} okText="Tạo" confirmLoading={saving} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={init} onFinish={save} autoComplete="off">
        <Form.Item name="staff_id" label="Nhân viên" rules={[{ required: true, message: 'Chọn nhân viên' }]}>
          <Select options={staff.map((s) => ({ value: s.id, label: s.full_name }))} showSearch={{ optionFilterProp: 'label' }} />
        </Form.Item>
        <Form.Item
          name="username"
          label="Tên đăng nhập"
          rules={[
            { required: true, whitespace: true, message: 'Nhập tên đăng nhập' },
            { pattern: /^[a-zA-Z0-9._-]+$/, message: 'Chỉ dùng chữ không dấu, số, dấu . _ -' },
          ]}
        >
          <Input autoComplete="off" placeholder="vd. hoa.ktv" />
        </Form.Item>
        <Form.Item name="password" label="Mật khẩu" rules={PASSWORD_RULES} extra="Đưa mật khẩu này cho nhân viên; họ có thể tự đổi sau.">
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item name="role_id" label="Vai trò" rules={[{ required: true, message: 'Chọn vai trò' }]}>
          <Select options={roleOptions(roles)} />
        </Form.Item>
      </Form>
    </Modal>
  )
}

function AccountDrawer({ account: a, self, onClose }) {
  const { message, modal } = App.useApp()
  const qc = useQueryClient()
  const { data: roles } = useRoles(!!a)
  const [pwForm] = Form.useForm()
  const [busy, setBusy] = useState(false)

  async function patch(body, done) {
    setBusy(true)
    try {
      await api.patch(`/staff/${a.staff_id}/account`, body)
      qc.invalidateQueries({ queryKey: ['accounts'] })
      qc.invalidateQueries({ queryKey: ['roles'] })
      message.success(done)
      return true
    } catch (e) {
      message.error(errorMessage(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  function toggleLock(active) {
    if (active) {
      patch({ is_active: true }, 'Đã mở khóa').then((ok) => ok && onClose())
      return
    }
    modal.confirm({
      title: `Khóa tài khoản ${a.username}?`,
      content: 'Người này bị đăng xuất khỏi mọi thiết bị và không đăng nhập được nữa.',
      okText: 'Khóa',
      okButtonProps: { danger: true },
      onOk: () => patch({ is_active: false }, 'Đã khóa tài khoản').then((ok) => ok && onClose()),
    })
  }

  return (
    <Drawer open={!!a} onClose={onClose} title={a ? `${a.username} · ${a.staff_name}` : ''} size={420} destroyOnHidden>
      {a && (
        <Space orientation="vertical" size="large" style={{ width: '100%' }}>
          <div>
            <Typography.Text strong>Vai trò</Typography.Text>
            <Select
              style={{ width: '100%', marginTop: 8 }}
              value={a.role_id}
              options={roleOptions(roles)}
              disabled={self || busy}
              onChange={(role_id) => patch({ role_id }, 'Đã đổi vai trò').then((ok) => ok && onClose())}
            />
            {self && <div className="sub">Không tự đổi vai trò của mình được.</div>}
          </div>
          <Form form={pwForm} layout="vertical" onFinish={({ password }) => patch({ password }, 'Đã đặt lại mật khẩu').then((ok) => ok && pwForm.resetFields())}>
            <Form.Item name="password" label={<b>Đặt lại mật khẩu</b>} rules={PASSWORD_RULES} extra="Người này sẽ bị đăng xuất khỏi mọi thiết bị.">
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Button htmlType="submit" loading={busy}>
              Đặt lại mật khẩu
            </Button>
          </Form>
          <Flex justify="space-between" align="center">
            <div>
              <Typography.Text strong>Cho phép đăng nhập</Typography.Text>
              <div className="sub">{self ? 'Không tự khóa tài khoản của mình được.' : 'Tắt để khóa, ví dụ khi nhân viên nghỉ việc.'}</div>
            </div>
            <Switch checked={a.is_active} disabled={self || busy} onChange={toggleLock} />
          </Flex>
        </Space>
      )}
    </Drawer>
  )
}
