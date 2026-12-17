/**
 * Os relatórios que o backend sabe gerar. A tela tem o catálogo completo
 * (`frontend/src/lib/reports.ts`, com os "em breve"); este é só o que responde.
 */
export const REPORT_CATALOG = Object.freeze([
  { id: 'delinquency', group: 'billing', available: true },
  { id: 'customers', group: 'customers', available: true },
  { id: 'weak-signal', group: 'equipment', available: true },
  { id: 'offline', group: 'equipment', available: true },
  { id: 'models', group: 'equipment', available: true },
  { id: 'swaps', group: 'equipment', available: true },
  { id: 'no-device', group: 'customers', available: true },
  { id: 'churn', group: 'customers', available: true },
  { id: 'outages', group: 'service', available: true },
  { id: 'receipts', group: 'billing', available: true },
  { id: 'forecast', group: 'billing', available: true },
  { id: 'dunning', group: 'billing', available: true },
  { id: 'satisfaction', group: 'service', available: true }
]);
