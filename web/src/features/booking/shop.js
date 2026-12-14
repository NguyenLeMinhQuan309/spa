import { useOutletContext } from 'react-router-dom'

/** `{ tenantId, info }` given by the booking shell to its pages. */
export const useShop = () => useOutletContext()
