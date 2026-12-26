// Navigation glyphs: 22px line icons that take the colour of the text around them.

import type { ReactNode } from 'react'

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg className="glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}

export function HomeIcon() {
  return (
    <Glyph>
      <path d="M4 11.2 12 4l8 7.2" />
      <path d="M6 10v9h12v-9" />
      <path d="M10 19v-5h4v5" />
    </Glyph>
  )
}

export function MarketIcon() {
  return (
    <Glyph>
      <path d="M4 19V5" />
      <path d="M4 19h16" />
      <path d="m7.5 14.5 3.5-4 3 2.5 5-6" />
    </Glyph>
  )
}

export function ForecastIcon() {
  return (
    <Glyph>
      <path d="M4 19h16" />
      <path d="m4 15 5-5 4 3" />
      <path d="M13 13c3 0 4-5 7-8" />
      <path d="M13 13c3 0 4 1 7 2" />
    </Glyph>
  )
}

export function RebalanceIcon() {
  return (
    <Glyph>
      <path d="M5 8h13" />
      <path d="m15 5 3 3-3 3" />
      <path d="M19 16H6" />
      <path d="m9 13-3 3 3 3" />
    </Glyph>
  )
}

export function LabIcon() {
  return (
    <Glyph>
      <path d="M9.5 4h5" />
      <path d="M10.5 4v5.2L5.6 18a1.6 1.6 0 0 0 1.4 2.4h10a1.6 1.6 0 0 0 1.4-2.4L13.5 9.2V4" />
      <path d="M8 14.5h8" />
    </Glyph>
  )
}

export function LogIcon() {
  return (
    <Glyph>
      <path d="M8 6.5h11" />
      <path d="M8 12h11" />
      <path d="M8 17.5h11" />
      <path d="M4.6 6.5h.01" />
      <path d="M4.6 12h.01" />
      <path d="M4.6 17.5h.01" />
    </Glyph>
  )
}

export function GearIcon() {
  return (
    <Glyph>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18" />
    </Glyph>
  )
}

// The phone's floating tab bar draws filled glyphs.
function Solid({ children }: { children: ReactNode }) {
  return (
    <svg className="glyph glyph--solid" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}

export function HomeSolidIcon() {
  return (
    <Solid>
      <path d="M3.5 11 12 4l8.5 7v8a1.5 1.5 0 0 1-1.5 1.5h-4V15H9v5.5H5A1.5 1.5 0 0 1 3.5 19z" />
    </Solid>
  )
}

export function MarketSolidIcon() {
  return (
    <Solid>
      <path d="M4 20v-7h3.6v7zM10.2 20V4h3.6v16zM16.4 20V9H20v11z" />
    </Solid>
  )
}

export function LabSolidIcon() {
  return (
    <Solid>
      <path className="glyph__line" d="M9 3h6M10 3v6.5L4.6 18.6A1.6 1.6 0 0 0 6 21h12a1.6 1.6 0 0 0 1.4-2.4L14 9.500V3" />
      <path d="M7.5 16h9l1.5 3.3H6z" />
    </Solid>
  )
}
