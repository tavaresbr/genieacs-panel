import { useEffect, useState } from 'react'

export interface PortalBrand {
  name: string | null
  color: string | null
  logoUrl: string | null
}

const VAZIO: PortalBrand = { name: null, color: null, logoUrl: null }

/** `#rrggbb` → `H S% L%`, o formato que os tokens do tema (`--primary`) esperam. */
export function hexToHslTriplet(hex: string): string | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  let h = 0
  let s = 0
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1))
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`
}

/** Texto sobre a cor: branco ou quase preto, o que ler melhor (luminância relativa). */
export function readableForeground(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  const lin = (c: number) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return lum > 0.4 ? '222 47% 11%' : '0 0% 100%'
}

/** Aplica a cor do provedor nos tokens do tema; sem cor, deixa o tema como está. */
export function applyPortalColor(color: string | null) {
  if (!color) return
  const triplet = hexToHslTriplet(color)
  if (!triplet) return
  const root = document.documentElement.style
  root.setProperty('--primary', triplet)
  root.setProperty('--ring', triplet)
  root.setProperty('--primary-foreground', readableForeground(color))
}

let pedido: Promise<PortalBrand> | null = null

/** A marca do provedor do host, pedida uma vez; falha de rede vira "sem marca". */
export function loadPortalBrand(): Promise<PortalBrand> {
  pedido ??= fetch('/api/customer/brand', { credentials: 'same-origin' })
    .then(async (response) => {
      if (!response.ok) return VAZIO
      const body = await response.json()
      const data = body?.data ?? {}
      return {
        name: typeof data.name === 'string' && data.name ? data.name : null,
        color: typeof data.color === 'string' && data.color ? data.color : null,
        logoUrl: typeof data.logoUrl === 'string' && data.logoUrl ? data.logoUrl : null,
      }
    })
    .catch(() => VAZIO)
  return pedido
}

export function usePortalBrand(): PortalBrand {
  const [brand, setBrand] = useState<PortalBrand>(VAZIO)
  useEffect(() => {
    let vivo = true
    void loadPortalBrand().then((b) => {
      if (!vivo) return
      setBrand(b)
      applyPortalColor(b.color)
    })
    return () => { vivo = false }
  }, [])
  return brand
}
