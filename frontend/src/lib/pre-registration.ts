import type { SgpSplitter } from '@/lib/api'

/** Straight-line distance in metres between two coordinates (haversine). */
export function distanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (value: number) => (value * Math.PI) / 180
  const dLat = rad(bLat - aLat)
  const dLng = rad(bLng - aLng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** "120 m", "1,4 km". */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`
}

/**
 * The splitters the operator picks from: nearest first when both the client's
 * address and the splitter have coordinates, alphabetical otherwise (the ones
 * without a position after the ones with).
 */
export function sortSplitters(
  splitters: SgpSplitter[],
  lat?: number,
  lng?: number
): (SgpSplitter & { distance: number | null })[] {
  const hasOrigin = typeof lat === 'number' && typeof lng === 'number'
  return splitters
    .map((splitter) => ({
      ...splitter,
      distance: hasOrigin && typeof splitter.lat === 'number' && typeof splitter.lng === 'number'
        ? distanceMeters(lat, lng, splitter.lat, splitter.lng)
        : null
    }))
    .sort((a, b) => {
      if (a.distance !== null && b.distance !== null) return a.distance - b.distance
      if (a.distance !== null) return -1
      if (b.distance !== null) return 1
      return a.label.localeCompare(b.label, 'pt-BR', { numeric: true })
    })
}

/** A login out of the name ("maria.silva"): first and last name, no accents. */
export function suggestLogin(name: string): string {
  const parts = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean)
  return parts.length ? [parts[0], parts.at(-1)].filter((part, index, all) => all.indexOf(part) === index).join('.') : ''
}

/** A first password to change, without the characters that look alike. */
export function suggestPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = new Uint8Array(10)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')
}

export type SgpMissingField = 'document' | 'street' | 'district' | 'city' | 'zip' | 'state'

/**
 * What a client typed only in the panel still lacks before the SGP accepts it:
 * a valid-length document and the whole installation address. The server
 * checks the same and answers with the list; this one lets the dialog ask
 * before the trip.
 */
export function missingForSgp(fields: {
  document: string | null
  address: { street?: string | null; district?: string | null; city?: string | null; state?: string | null; zip?: string | null } | null
}): SgpMissingField[] {
  const missing: SgpMissingField[] = []
  const digits = (fields.document ?? '').replace(/\D/g, '')
  if (digits.length !== 11 && digits.length !== 14) missing.push('document')
  const address = fields.address ?? {}
  if (!address.street?.trim()) missing.push('street')
  if (!address.district?.trim()) missing.push('district')
  if (!address.city?.trim()) missing.push('city')
  if ((address.zip ?? '').replace(/\D/g, '').length !== 8) missing.push('zip')
  if (!/^[A-Za-z]{2}$/.test((address.state ?? '').trim())) missing.push('state')
  return missing
}
