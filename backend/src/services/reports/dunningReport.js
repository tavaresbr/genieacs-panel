import { tdb } from '../../config/database.js';

export const DUNNING_COLUMNS = Object.freeze([
  { header: 'Etapa', field: 'stepText' },
  { header: 'Enviados', field: 'sent' },
  { header: 'Pagos depois', field: 'paid' },
  { header: 'Taxa de pagamento (%)', field: 'ratePct' },
  { header: 'Pulados', field: 'skipped' }
]);

/** A etapa em palavras: "−3" (3 dias antes), "0" (no vencimento), "+5", ou "Agradecimento". */
export function stepLabel(kind, offset) {
  if (kind === 'thanks') return 'Agradecimento';
  if (offset === 0) return 'No vencimento';
  return offset < 0 ? `${-offset} dia(s) antes` : `${offset} dia(s) depois`;
}

/**
 * Eficiência da régua de cobrança: por etapa, quantos lembretes saíram e
 * quantos dos títulos foram pagos depois (`paid_at`, quando o painel soube do
 * pagamento). "Pago depois" não prova que o lembrete causou o pagamento; é o
 * que o painel consegue afirmar.
 */
export async function dunningReport({ days = 90, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const found = await tdb('wa_dunning_sends')
    .where('created_at', '>=', since)
    .where('created_at', '<', now)
    .select('kind', 'step_offset', 'status', 'paid_at', 'amount');
  const byStep = new Map();
  let paidCents = 0;
  for (const r of found) {
    const key = `${r.kind}:${Number(r.step_offset) || 0}`;
    const acc = byStep.get(key) ?? { kind: r.kind, offset: Number(r.step_offset) || 0, sent: 0, paid: 0, skipped: 0 };
    if (r.status === 'queued') {
      acc.sent += 1;
      if (r.paid_at && r.kind === 'step') {
        acc.paid += 1;
        paidCents += Math.round((Number(r.amount) || 0) * 100);
      }
    } else if (r.status === 'skipped') acc.skipped += 1;
    byStep.set(key, acc);
  }
  const rows = [...byStep.values()]
    .sort((a, b) => (a.kind === b.kind ? a.offset - b.offset : a.kind === 'step' ? -1 : 1))
    .map((s) => ({
      kind: s.kind, offset: s.offset, step: stepLabel(s.kind, s.offset),
      sent: s.sent, paid: s.paid, skipped: s.skipped,
      ratePct: s.kind === 'step' && s.sent > 0 ? Math.round((s.paid / s.sent) * 1000) / 10 : null
    }));
  const steps = rows.filter((r) => r.kind === 'step');
  const sent = steps.reduce((n, r) => n + r.sent, 0);
  const paid = steps.reduce((n, r) => n + r.paid, 0);
  return {
    summary: {
      sent, paid, paidCents,
      skipped: rows.reduce((n, r) => n + r.skipped, 0),
      ratePct: sent > 0 ? Math.round((paid / sent) * 1000) / 10 : 0
    },
    rows
  };
}

export const dunningCsvRow = (row) => ({ ...row, stepText: row.step, ratePct: row.ratePct ?? '' });
