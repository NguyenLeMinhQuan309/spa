/**
 * Maps a notification's `payload.url` (server paths such as
 * `/appointments/<id>` or `/me`) to a route of this app.
 */
export function appUrl(url) {
  if (!url) return null
  if (url.startsWith('/admin/')) return url
  if (url.startsWith('/appointments/')) return `/admin${url}`
  if (url.startsWith('/staff/')) url = url.slice('/staff'.length)
  if (url === '/me' || url.startsWith('/me/')) return '/admin/more'
  return null
}
