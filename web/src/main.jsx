import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App as AntApp, ConfigProvider } from 'antd'
import viVN from 'antd/locale/vi_VN'
import { ConfigProvider as MobileConfig } from 'antd-mobile'
import mobileVi from 'antd-mobile/es/locales/vi-VN'
import '@fontsource/be-vietnam-pro/400.css'
import '@fontsource/be-vietnam-pro/500.css'
import '@fontsource/be-vietnam-pro/600.css'
import '@fontsource/be-vietnam-pro/700.css'
import './utils/format' // dayjs plugins + Vietnamese locale
import './index.css'
import './ui.css'
import App from './app/App'
import { registerPwa } from './app/pwa'
import { theme } from './app/theme'

registerPwa()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 },
  },
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ConfigProvider locale={viVN} theme={theme}>
      <MobileConfig locale={mobileVi}>
        <AntApp>
          <QueryClientProvider client={queryClient}>
            <BrowserRouter>
              <App />
            </BrowserRouter>
          </QueryClientProvider>
        </AntApp>
      </MobileConfig>
    </ConfigProvider>
  </StrictMode>,
)
