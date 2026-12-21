/**
 * QR rendering for the login card, backed by the vendored MIT
 * `qrcode-generator` (lib/vendor/qrcode.cjs).
 *
 * @module dsh-raccoon-connect/qr
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const qrcode = require('./vendor/qrcode.cjs')

/** Render `text` as an inline SVG data URL usable in an <img src>. */
export function qrSvgDataUrl(text) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const svg = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true })
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}
