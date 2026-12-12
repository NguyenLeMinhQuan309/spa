import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Receipt } from './Receipt'

let root = null

/** Renders the receipt into #print-root and opens the browser print dialog. */
export function printReceipt(props) {
  const el = document.getElementById('print-root')
  root ??= createRoot(el)
  flushSync(() => root.render(<Receipt {...props} />))
  window.print()
}
