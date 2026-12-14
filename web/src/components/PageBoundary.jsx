import { Component } from 'react'
import { Button, Result } from 'antd'
import { useLocation } from 'react-router-dom'

class Boundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error(error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <Result
        status="warning"
        title="Trang này gặp lỗi"
        subTitle={String(error?.message ?? error)}
        extra={
          <Button type="primary" onClick={() => window.location.reload()}>
            Tải lại
          </Button>
        }
      />
    )
  }
}

/** Shows an error card instead of a blank screen when a page crashes; resets on navigation. */
export default function PageBoundary({ children }) {
  const { pathname } = useLocation()
  return <Boundary key={pathname}>{children}</Boundary>
}
