import { useState } from 'react'
import { App, Form, Input, Modal } from 'antd'
import { api, errorMessage } from '../../api/client'
import { PASSWORD_RULES } from './perms'

/** Changes one's own password; other devices are signed out. */
export default function ChangePasswordModal({ open, onClose }) {
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)

  async function save({ current_password, new_password }) {
    setSaving(true)
    try {
      await api.post('/auth/password', { current_password, new_password })
      message.success('Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.')
      form.resetFields()
      onClose()
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} title="Đổi mật khẩu" onCancel={onClose} onOk={() => form.submit()} okText="Đổi mật khẩu" confirmLoading={saving} destroyOnHidden>
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="current_password" label="Mật khẩu hiện tại" rules={[{ required: true, message: 'Nhập mật khẩu hiện tại' }]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item name="new_password" label="Mật khẩu mới" rules={PASSWORD_RULES}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="Nhập lại mật khẩu mới"
          dependencies={['new_password']}
          rules={[
            { required: true, message: 'Nhập lại mật khẩu mới' },
            ({ getFieldValue }) => ({
              validator: (_, v) => (!v || v === getFieldValue('new_password') ? Promise.resolve() : Promise.reject(new Error('Hai mật khẩu không khớp'))),
            }),
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
      </Form>
    </Modal>
  )
}
