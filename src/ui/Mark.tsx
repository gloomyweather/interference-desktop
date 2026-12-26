import type { CSSProperties } from 'react'

// Keep both ends fixed. Stagger the bends so the wave travels through the lines.
const lines = Array.from({ length: 13 }, (_, index) => {
  const y = index * 4
  const amplitude = 4 - 2 * ((index - 6) / 6) ** 2
  const curve = (offset: number) =>
    `M2 24 C${26 + offset} ${y - 24 + offset} ${70 + offset} ${y + 24 + offset} 94 24`

  return {
    d: curve(0),
    style: {
      '--crest': `path("${curve(-amplitude)}")`,
      '--trough': `path("${curve(amplitude)}")`,
      animationDelay: `${-index * 0.25}s`,
    } as CSSProperties,
  }
})

export function Mark() {
  return (
    <svg className="mark" width="96" height="48" viewBox="0 0 96 48" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="0.9" strokeLinecap="round">
      {lines.map(line => <path key={line.d} {...line} />)}
    </svg>
  )
}
