import { Modal } from 'antd'
import AppointmentForm from './AppointmentForm'

/**
 * Desktop wrapper around AppointmentForm. `defaults` pre-fills a new
 * appointment from the calendar slot that was clicked: { staff_id, start }.
 */
export default function AppointmentModal({ open, onClose, appt, defaults, branchId, tz }) {
  return (
    <Modal open={open} onCancel={onClose} title={appt ? 'Sửa lịch hẹn' : 'Đặt lịch hẹn'} footer={null} width={720} destroyOnHidden>
      {open && <AppointmentForm appt={appt} defaults={defaults} branchId={branchId} tz={tz} onDone={onClose} onCancel={onClose} />}
    </Modal>
  )
}
