import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// The dev server proxies the API so the app and API share one origin:
// the refresh-token cookie (Path=/v1/auth) and the WebSocket just work.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const api = env.VITE_API_PROXY || 'http://localhost:8088'
  const proxy = {
    '/v1': { target: api, changeOrigin: true, ws: true },
    '/healthz': { target: api, changeOrigin: true },
  }
  return {
    plugins: [
      react(),
      // §7: installable app + our own service worker (src/sw.js) for
      // precaching, the read cache and Web Push.
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.js',
        registerType: 'prompt',
        injectRegister: false, // registered by src/app/pwa.js
        includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'badge-96.png'],
        injectManifest: { maximumFileSizeToCacheInBytes: 4 * 1024 * 1024, globIgnores: ['**/exceljs*.js'] },
        manifest: {
          id: '/admin',
          name: 'Quản lý Spa',
          short_name: 'Spa',
          description: 'Lịch hẹn, thu ngân và thông báo cho nhân viên spa',
          lang: 'vi',
          start_url: '/admin',
          scope: '/',
          display: 'standalone',
          orientation: 'portrait',
          theme_color: '#c2185b',
          background_color: '#ffffff',
          icons: [
            { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
          shortcuts: [
            { name: 'Lịch dịch vụ', url: '/admin/schedule', icons: [{ src: '/pwa-192.png', sizes: '192x192' }] },
            { name: 'Thêm lịch hẹn', url: '/admin/appointments/new', icons: [{ src: '/pwa-192.png', sizes: '192x192' }] },
          ],
        },
        // `npm run dev` serves the worker too (as an ES module), so push can
        // be tried without a build.
        devOptions: { enabled: true, type: 'module', navigateFallback: 'index.html' },
      }),
    ],
    server: { port: 5173, proxy },
    preview: { port: 4173, proxy },
  }
})
