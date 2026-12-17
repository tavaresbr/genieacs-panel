import type { TranslationKey } from '@/lib/i18n/dictionary'

/**
 * O catálogo dos relatórios — a ÚNICA lista do que existe, como `screens.ts` é
 * a do que há no menu. O backend só responde pelos que têm `available` (e
 * `href` vazio); os de `href` são atalhos para telas que já existiam, e os
 * demais aparecem como "em breve" sem link.
 */
export type ReportGroup = 'customers' | 'billing' | 'equipment' | 'service'

export type ReportId =
  | 'customers' | 'churn' | 'noDevice'
  | 'delinquency' | 'receipts' | 'forecast' | 'dunning'
  | 'inventory' | 'weakSignal' | 'offline' | 'models' | 'swaps'
  | 'bot' | 'sales' | 'satisfaction' | 'outages' | 'audit'

export type ReportEntry = {
  id: ReportId
  group: ReportGroup
  /** Abre dentro de `/reports/<slug>`. */
  slug?: string
  /** Atalho para uma tela que já existe. */
  href?: string
  available: boolean
}

export const REPORT_GROUP_ORDER: readonly ReportGroup[] = ['customers', 'billing', 'equipment', 'service']

export const REPORTS: readonly ReportEntry[] = [
  { id: 'customers', group: 'customers', slug: 'customers', available: true },
  { id: 'churn', group: 'customers', slug: 'churn', available: true },
  { id: 'noDevice', group: 'customers', slug: 'no-device', available: true },
  { id: 'delinquency', group: 'billing', slug: 'delinquency', available: true },
  { id: 'receipts', group: 'billing', slug: 'receipts', available: true },
  { id: 'forecast', group: 'billing', slug: 'forecast', available: true },
  { id: 'dunning', group: 'billing', slug: 'dunning', available: true },
  { id: 'inventory', group: 'equipment', href: '/devices', available: true },
  { id: 'weakSignal', group: 'equipment', slug: 'weak-signal', available: true },
  { id: 'offline', group: 'equipment', slug: 'offline', available: true },
  { id: 'models', group: 'equipment', slug: 'models', available: true },
  { id: 'swaps', group: 'equipment', slug: 'swaps', available: true },
  { id: 'bot', group: 'service', href: '/whatsapp', available: true },
  { id: 'sales', group: 'service', href: '/whatsapp', available: true },
  { id: 'satisfaction', group: 'service', slug: 'satisfaction', available: true },
  { id: 'outages', group: 'service', slug: 'outages', available: true },
  { id: 'audit', group: 'service', href: '/audit', available: true }
]

export const reportLabelKey = (id: ReportId) => `reports.item.${id}` as TranslationKey
export const reportDescriptionKey = (id: ReportId) => `reports.item.${id}Desc` as TranslationKey

export function groupReports(): { group: ReportGroup, items: ReportEntry[] }[] {
  return REPORT_GROUP_ORDER.map((group) => ({ group, items: REPORTS.filter((r) => r.group === group) }))
}

/** O relatório que mora em `/reports/<slug>`, se houver. */
export const reportBySlug = (slug: string | undefined) =>
  (slug ? REPORTS.find((r) => r.slug === slug && r.available) : undefined)

/** Centavos em reais ("R$ 99,90"); `null` — valor que a origem não guarda — é "—". */
export function formatCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

/** Quanto dos contratos do SGP já foi consultado, de 0 a 100. */
export function coveragePercent(checked: number, contracts: number): number {
  if (!contracts || contracts <= 0) return 0
  return Math.min(100, Math.round((checked / contracts) * 100))
}
