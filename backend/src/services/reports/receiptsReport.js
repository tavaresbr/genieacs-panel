import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import SgpService from '../sgpService.js';
import { SGP_EVENT_RETENTION } from '../../config/retention.js';

/** As situações do Asaas que querem dizer "o dinheiro entrou". */
export const PAID_STATUSES = Object.freeze(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);
export const RECEIPTS_MAX = 50000;

export const money = (cents) => ((Number(cents) || 0) / 100).toFixed(2).replace('.', ',');

export const RECEIPTS_COLUMNS = Object.freeze([
  { header: 'Data', field: 'date' },
  { header: 'Pagamentos', field: 'count' },
  { header: 'Total (R$)', field: 'totalText' },
  { header: 'Pagamentos no SGP', field: 'sgpCount' },
  { header: 'Total no SGP (R$)', field: 'sgpTotalText' }
]);

const PAID_AMOUNT_KEYS = /^(valor_?pago|valor_?baixa|valor_?recebido|valor_?liquidado|paid_?amount|amount_?paid)$/i;
const NOMINAL_AMOUNT_KEYS = /^(valor|amount|value)$/i;
/** Identificador do título/fatura no corpo do aviso (não confundir com `document`, que é o CPF/CNPJ). */
const INVOICE_KEYS = /^(id_?fatura|fatura(_?id)?|id_?titulo|titulo(_?id)?|invoice(_?id)?|id_?invoice|nosso_?numero|numero_?documento|id_?cobranca|cobranca_?id|payment_?id|id_?pagamento)$/i;

/**
 * "1.234,56", "89.90", "1.234" (milhar sem decimais, pt-BR) ou 89.9 viram
 * centavos; o que não for número vira null. Ponto seguido de exatamente três
 * dígitos, sem vírgula, é separador de milhar.
 */
export function toCents(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) : null;
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/[^\d.,-]/g, '');
  if (!t || t === '-') return null;
  let normalized;
  if (t.includes(',')) normalized = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) normalized = t.replace(/\./g, '');
  else normalized = t;
  const n = Number(normalized);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** Primeiro valor lido de uma chave que case com `pattern`, em qualquer nível (até 3). */
function findByKey(body, pattern, read, depth = 0) {
  if (!body || typeof body !== 'object' || depth > 3) return null;
  for (const [key, value] of Object.entries(body)) {
    if (pattern.test(key)) {
      const got = read(value);
      if (got !== null) return got;
    }
  }
  for (const value of Object.values(body)) {
    if (value && typeof value === 'object') {
      const got = findByKey(value, pattern, read, depth + 1);
      if (got !== null) return got;
    }
  }
  return null;
}

function parsePayload(text, parsed) {
  if (parsed !== undefined) return parsed;
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * O valor que o aviso do SGP traz, se trouxer: cada instalação escreve o corpo
 * do seu jeito. As chaves de valor PAGO (`valor_pago`, `valor_baixa`, ...) vêm
 * antes das nominais (`valor`, `amount`, `value`): o nominal é o da fatura, e
 * o pago é o que entrou.
 */
export function amountFromPayload(text, depth = 0, parsed) {
  const body = parsePayload(text, parsed);
  if (!body || typeof body !== 'object') return null;
  return findByKey(body, PAID_AMOUNT_KEYS, toCents, depth)
    ?? findByKey(body, NOMINAL_AMOUNT_KEYS, toCents, depth);
}

/** O identificador da fatura no aviso, ou null. */
export function invoiceIdFromPayload(text) {
  const body = parsePayload(text);
  const id = findByKey(body, INVOICE_KEYS, (v) => {
    if (typeof v === 'string' || typeof v === 'number') {
      const t = String(v).trim();
      return t ? t.slice(0, 64) : null;
    }
    return null;
  });
  return id;
}

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Desde quando o painel tem aviso do SGP: o mais tardio entre o início da retenção e o aviso mais antigo guardado. */
async function sgpCoveredSince(hoje) {
  let retentionDays = SGP_EVENT_RETENTION.defaultDays;
  try {
    const configured = Number((await SgpService.getConfig())?.eventRetentionDays);
    if (Number.isFinite(configured) && configured > 0) retentionDays = configured;
  } catch { /* sem configuração legível: vale o padrão */ }
  const boundary = addDays(hoje, -retentionDays);
  const oldest = await tdb('sgp_events').where({ type: 'payment_confirmed' }).min({ d: 'received_at' }).first();
  if (!oldest?.d) return null;
  const oldestDay = hojeNoFuso(new Date(oldest.d));
  return oldestDay > boundary ? oldestDay : boundary;
}

/**
 * Recebimentos dos últimos `days` dias, por dia, a partir das cobranças da conta
 * Asaas do provedor (`asaas_charges`, pela data de pagamento). O SGP não
 * entrega o histórico de faturas pagas; o que o painel tem dele são os AVISOS
 * de pagamento confirmado (`sgp_events`), contados à parte em `summary.sgp`:
 * a quantidade vale sempre, e o valor só onde o aviso traz um (`withAmount`).
 * Um boleto pago nos dois lugares aparece nos dois: não se soma um ao outro.
 * `firstPayment` diz desde quando o painel tem dado.
 *
 * Cada consulta lê só a janela pedida (limite de baixo e de cima), em ordem
 * fixa, e para em `RECEIPTS_MAX` + 1 linha: passou disso, `summary.truncated`
 * avisa que os totais estão abaixo do real. Os avisos do SGP só existem
 * dentro da retenção de `sgp_events`: `summary.sgp.coveredSince` diz desde
 * quando há dado e `partial` marca a janela que começa antes disso.
 */
export async function receiptsReport({ days = 30, today, max = RECEIPTS_MAX } = {}) {
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? '')) ? today : hojeNoFuso(new Date());
  const since = addDays(hoje, -(days - 1));
  const chargeRows = await tdb('asaas_charges')
    .whereIn('status', PAID_STATUSES)
    .where({ deleted: false })
    .whereNotNull('payment_date')
    .where('payment_date', '>=', since)
    .where('payment_date', '<=', hoje)
    .orderBy([{ column: 'payment_date' }, { column: 'id' }])
    .limit(max + 1)
    .select('payment_date', 'value_cents', 'billing_type');
  let truncated = chargeRows.length > max;
  const found = truncated ? chargeRows.slice(0, max) : chargeRows;
  const byDay = new Map();
  const byType = new Map();
  let total = 0;
  for (const c of found) {
    const cents = Number(c.value_cents) || 0;
    total += cents;
    const d = byDay.get(c.payment_date) ?? { date: c.payment_date, count: 0, totalCents: 0 };
    d.count += 1;
    d.totalCents += cents;
    byDay.set(c.payment_date, d);
    const t = String(c.billing_type || '—');
    byType.set(t, (byType.get(t) ?? 0) + cents);
  }
  // Avisos do SGP: por dia no fuso do provedor. O mesmo pagamento pode chegar
  // pelo webhook e pela reconciliação: conta uma vez quando os dois dizem a
  // mesma fatura, ou o mesmo contrato+dia+valor. Aviso sem valor e sem fatura
  // nunca se funde com outro.
  const sgpDays = new Map();
  const seen = new Set();
  let sgpCount = 0;
  let sgpCents = 0;
  let sgpWithAmount = 0;
  // Uma folga de um dia para cada lado cobre o fuso: o dia exato é conferido abaixo.
  const lower = new Date(Date.parse(`${since}T00:00:00Z`) - 86_400_000);
  const upper = new Date(Date.parse(`${hoje}T00:00:00Z`) + 2 * 86_400_000);
  const eventRows = await tdb('sgp_events')
    .where({ type: 'payment_confirmed' })
    .where('received_at', '>=', lower)
    .where('received_at', '<', upper)
    .orderBy('id')
    .limit(max + 1)
    .select('contract', 'occurred_at', 'received_at', 'payload');
  if (eventRows.length > max) truncated = true;
  const events = eventRows.length > max ? eventRows.slice(0, max) : eventRows;
  for (const e of events) {
    const when = e.occurred_at ?? e.received_at;
    if (!when) continue;
    const day = hojeNoFuso(new Date(when));
    if (day < since || day > hoje) continue;
    const cents = amountFromPayload(e.payload);
    const invoice = invoiceIdFromPayload(e.payload);
    const key = invoice
      ? `inv|${e.contract ?? ''}|${invoice}`
      : (e.contract && cents !== null ? `${e.contract}|${day}|${cents}` : null);
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const d = sgpDays.get(day) ?? { count: 0, cents: 0 };
    d.count += 1;
    sgpCount += 1;
    if (cents !== null) { d.cents += cents; sgpCents += cents; sgpWithAmount += 1; }
    sgpDays.set(day, d);
  }
  const coveredSince = await sgpCoveredSince(hoje);
  const first = await tdb('asaas_charges').whereIn('status', PAID_STATUSES).whereNotNull('payment_date').min({ d: 'payment_date' }).first();
  for (const day of sgpDays.keys()) if (!byDay.has(day)) byDay.set(day, { date: day, count: 0, totalCents: 0 });
  const rows = [...byDay.values()]
    .map((r) => ({ ...r, sgpCount: sgpDays.get(r.date)?.count ?? 0, sgpTotalCents: sgpDays.get(r.date)?.cents ?? 0 }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return {
    summary: {
      count: found.length,
      totalCents: total,
      avgCents: found.length ? Math.round(total / found.length) : 0,
      firstPayment: first?.d ?? null,
      period: { from: since, to: hoje },
      truncated,
      sgp: {
        count: sgpCount, withAmount: sgpWithAmount, totalCents: sgpCents,
        coveredSince,
        partial: coveredSince !== null && since < coveredSince
      },
      byType: [...byType.entries()].map(([type, cents]) => ({ type, cents })).sort((a, b) => b.cents - a.cents)
    },
    rows
  };
}

export const receiptsCsvRow = (row) => ({ ...row, totalText: money(row.totalCents), sgpTotalText: money(row.sgpTotalCents) });
