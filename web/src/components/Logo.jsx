import { useId } from 'react'

/** The water-drop mark (same as favicon.svg). */
export default function Logo({ size = 36 }) {
  // Unique per instance: a gradient inside a hidden copy would not paint.
  const id = useId()
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e0457b" />
          <stop offset="1" stopColor="#9c1450" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="10" fill={`url(#${id})`} />
      <path d="M16 7c-3 4-5 7-5 10a5 5 0 0 0 10 0c0-3-2-6-5-10z" fill="#fff" />
    </svg>
  )
}
