import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// The dev server proxies the API so the app and API share one origin:
// the refresh-token cookie (Path=/v1/auth) and the WebSocket just work.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const api = env.VITE_API_PROXY || 'http://localhost:8088'
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/v1': { target: api, changeOrigin: true, ws: true },
        '/healthz': { target: api, changeOrigin: true },
      },
    },
  }
})
