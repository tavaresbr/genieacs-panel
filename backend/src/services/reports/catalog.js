/**
 * Os relatórios que o backend sabe gerar. A tela tem o catálogo completo
 * (`frontend/src/lib/reports.ts`, com os "em breve"); este é só o que responde.
 */
export const REPORT_CATALOG = Object.freeze([
  { id: 'delinquency', group: 'billing', available: true },
  { id: 'customers', group: 'customers', available: true },
  { id: 'weak-signal', group: 'equipment', available: true }
]);
