import { useState } from 'react'
import { App, Button, Card, Checkbox, Flex, Form, Input, Modal, Popconfirm, Skeleton, Space, Tag, Typography } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Crown, ShieldCheck, Users } from 'lucide-react'
import { EmptyState, IconChip, Toolbar } from '../../components/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { useRoles } from '../../api/hooks'
import { PRESETS, groupPerms, summarize } from './perms'

/** Vai trò: named permission sets given to accounts (staff.manage). */
export default function RolesPage() {
  const { data: roles, isLoading } = useRoles()
  const [editing, setEditing] = useState(null)

  if (isLoading) return <Skeleton active />
  return (
    <>
      <Toolbar
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({ name: '', permissions: [] })}>
            Thêm vai trò
          </Button>
        }
      >
        <Typography.Text type="secondary">Mỗi tài khoản có một vai trò. Đổi quyền có hiệu lực trong vòng 15 phút.</Typography.Text>
      </Toolbar>
      {roles?.length === 0 && <EmptyState icon={ShieldCheck} title="Chưa có vai trò" />}
      <div className="team-grid">
        {roles?.map((r) => {
          const owner = r.permissions.includes('*')
          return (
            <Card
              key={r.id}
              size="small"
              hoverable={!owner}
              onClick={owner ? undefined : () => setEditing(r)}
              title={
                <Space>
                  <IconChip icon={owner ? Crown : ShieldCheck} tone={owner ? 'amber' : 'violet'} size={30} />
                  {r.name}
                </Space>
              }
              extra={
                <span className="ui-pill neutral no-dot">
                  <Users size={13} /> {r.users}
                </span>
              }
            >
              {owner ? (
                <Typography.Text type="secondary">Toàn quyền. Vai trò chủ cửa hàng không sửa được.</Typography.Text>
              ) : r.permissions.length === 0 ? (
                <Typography.Text type="secondary">Chưa có quyền nào</Typography.Text>
              ) : (
                <ul className="role-sum">
                  {summarize(r.permissions).map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              )}
            </Card>
          )
        })}
      </div>
      {editing && <RoleModal role={editing} onClose={() => setEditing(null)} />}
    </>
  )
}

function RoleModal({ role, onClose }) {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const { data: all = [] } = useQuery({ queryKey: ['permissions'], queryFn: () => api.get('/permissions').then((r) => r.data), staleTime: Infinity })

  async function save(v) {
    setSaving(true)
    try {
      if (role.id) await api.patch(`/roles/${role.id}`, v)
      else await api.post('/roles', v)
      qc.invalidateQueries({ queryKey: ['roles'] })
      qc.invalidateQueries({ queryKey: ['accounts'] })
      message.success('Đã lưu vai trò')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    try {
      await api.delete(`/roles/${role.id}`)
      qc.invalidateQueries({ queryKey: ['roles'] })
      message.success('Đã xóa vai trò')
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    }
  }

  return (
    <Modal
      open
      title={role.id ? 'Sửa vai trò' : 'Thêm vai trò'}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="Lưu"
      confirmLoading={saving}
      width={640}
      destroyOnHidden
      footer={(origin) => (
        <Flex justify="space-between">
          {role.id ? (
            <Popconfirm title="Xóa vai trò này?" onConfirm={remove} disabled={role.users > 0}>
              <Button danger disabled={role.users > 0} title={role.users > 0 ? 'Vai trò đang được dùng' : undefined}>
                Xóa
              </Button>
            </Popconfirm>
          ) : (
            <span />
          )}
          <Space>{origin}</Space>
        </Flex>
      )}
    >
      <Form form={form} layout="vertical" initialValues={{ name: role.name, permissions: role.permissions }} onFinish={save}>
        <Form.Item name="name" label="Tên vai trò" rules={[{ required: true, whitespace: true, message: 'Nhập tên vai trò' }]}>
          <Input placeholder="Lễ tân, kỹ thuật viên, …" />
        </Form.Item>
        {!role.id && (
          <Form.Item label="Bắt đầu từ mẫu">
            <Space wrap>
              {PRESETS.map((p) => (
                <Button
                  key={p.name}
                  size="small"
                  onClick={() => form.setFieldsValue({ name: form.getFieldValue('name') || p.name, permissions: p.permissions })}
                >
                  {p.name}
                </Button>
              ))}
            </Space>
          </Form.Item>
        )}
        <Form.Item name="permissions" label="Quyền" extra="Tích tên nhóm để cho mọi quyền của nhóm đó, kể cả quyền thêm sau này.">
          <PermissionMatrix all={all} />
        </Form.Item>
      </Form>
    </Modal>
  )
}

/** Checkboxes per module; "Tất cả" stores `<module>.*`. */
function PermissionMatrix({ all, value = [], onChange }) {
  const set = new Set(value)
  const emit = (s) => onChange?.([...s].sort())
  return (
    <div className="perm-matrix">
      {groupPerms(all).map((g) => {
        const wild = `${g.module}.*`
        const allOn = set.has(wild)
        return (
          <div key={g.module} className="perm-row">
            <Checkbox
              className="perm-mod"
              checked={allOn}
              indeterminate={!allOn && g.actions.some((a) => set.has(a.perm))}
              onChange={(e) => {
                const s = new Set(value)
                g.actions.forEach((a) => s.delete(a.perm))
                if (e.target.checked) s.add(wild)
                else s.delete(wild)
                emit(s)
              }}
            >
              <b>{g.label}</b>
            </Checkbox>
            <div className="perm-acts">
              {g.actions.map((a) => (
                <Checkbox
                  key={a.perm}
                  checked={allOn || set.has(a.perm)}
                  disabled={allOn}
                  onChange={(e) => {
                    const s = new Set(value)
                    if (e.target.checked) s.add(a.perm)
                    else s.delete(a.perm)
                    emit(s)
                  }}
                >
                  {a.label}
                </Checkbox>
              ))}
            </div>
          </div>
        )
      })}
      {value.some((p) => !all.includes(p) && !p.endsWith('.*')) && (
        <Tag color="warning">Có quyền không còn dùng: {value.filter((p) => !all.includes(p) && !p.endsWith('.*')).join(', ')}</Tag>
      )}
    </div>
  )
}
