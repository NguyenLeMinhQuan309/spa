import { useState } from 'react'
import { App, Button, Switch } from 'antd'
import { List } from 'antd-mobile'
import { BellOutlined, DownloadOutlined, SendOutlined } from '@ant-design/icons'
import { useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '../../api/client'
import { disablePush, enablePush, isIos, isStandalone, usePush, usePwa } from '../../app/pwa'

function useToggle() {
  const { message } = App.useApp()
  const qc = useQueryClient()
  const push = usePush()
  const [busy, setBusy] = useState(false)

  async function toggle(on) {
    setBusy(true)
    try {
      if (on) {
        await enablePush(push.serverKey)
        message.success('Đã bật thông báo trên máy này')
      } else {
        await disablePush()
        message.success('Đã tắt thông báo trên máy này')
      }
    } catch (e) {
      message.error(e.response ? errorMessage(e) : e.message)
    } finally {
      await qc.invalidateQueries({ queryKey: ['push-sub'] })
      setBusy(false)
    }
  }
  return { push, busy, toggle }
}

/** "Nhiều hơn": push on this device, a test push, and installing the app. */
export function PushSettings() {
  const { message } = App.useApp()
  const { push, busy, toggle } = useToggle()
  const installEvent = usePwa((s) => s.installEvent)
  const [testing, setTesting] = useState(false)

  async function test() {
    setTesting(true)
    try {
      await api.post('/devices/test')
      message.info('Đã gửi. Thông báo sẽ hiện khi app không mở trên màn hình.')
    } catch (e) {
      message.error(errorMessage(e))
    } finally {
      setTesting(false)
    }
  }

  async function install() {
    installEvent.prompt()
    await installEvent.userChoice.catch(() => {})
    usePwa.setState({ installEvent: null })
  }

  const blocked = push.permission === 'denied'
  const description = push.unsupported
    ? push.unsupported
    : push.serverKey === null && !push.loading
      ? 'Máy chủ chưa bật thông báo đẩy.'
      : blocked
        ? 'Thông báo đang bị chặn. Hãy cho phép trong cài đặt trình duyệt.'
        : 'Nhắc lịch, lịch mới và nhắc ra ca, kể cả khi app đang đóng.'

  return (
    <List mode="card" header="Thông báo & ứng dụng">
      <List.Item
        prefix={<BellOutlined />}
        description={description}
        extra={
          <Switch
            aria-label="Thông báo trên máy này"
            checked={push.subscribed}
            loading={busy || push.loading}
            disabled={!!push.unsupported || !push.serverKey || (blocked && !push.subscribed)}
            onChange={toggle}
          />
        }
      >
        Thông báo trên máy này
      </List.Item>
      {push.subscribed && (
        <List.Item prefix={<SendOutlined />} onClick={testing ? undefined : test} arrowIcon={false}>
          Gửi thông báo thử
        </List.Item>
      )}
      {installEvent && (
        <List.Item prefix={<DownloadOutlined />} onClick={install}>
          Cài app lên màn hình chính
        </List.Item>
      )}
      {!installEvent && isIos() && !isStandalone() && (
        <List.Item prefix={<DownloadOutlined />} description='Mở bằng Safari, bấm Chia sẻ → "Thêm vào MH chính".'>
          Cài app lên màn hình chính
        </List.Item>
      )}
    </List>
  )
}

/** Top of the notifications page, while this device gets no push. */
export function PushPrompt() {
  const { push, busy, toggle } = useToggle()
  if (push.loading || push.subscribed || push.unsupported || !push.serverKey || push.permission === 'denied') return null
  return (
    <div className="push-prompt">
      <BellOutlined />
      <span>Nhận thông báo cả khi app đang đóng?</span>
      <Button size="small" type="primary" loading={busy} onClick={() => toggle(true)}>
        Bật
      </Button>
    </div>
  )
}
