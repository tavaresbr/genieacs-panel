import AuditLog from '../../models/AuditLog.js';
import { createErrorResponse } from '../../utils/helpers.js';
import { translateError } from '../../i18n/index.js';
import { isAgentOffline, acsAgentOfflineBody } from '../genieacs/agent.js';
import { ACS_UNREACHABLE_STATUS, acsUnreachableBody, acsFailureOf } from '../genieacs/acsHealth.js';

/** Um erro de serviço como resposta: o traduzível com o próprio status, o resto 500. */
export function reportError(req, res, error) {
  if (isAgentOffline(error)) {
    return res.status(503).json(acsAgentOfflineBody(error, translateError(req.t, error)));
  }
  const falhaDoAcs = acsFailureOf(error);
  if (falhaDoAcs) return res.status(ACS_UNREACHABLE_STATUS).json(acsUnreachableBody(req.t, falhaDoAcs));
  if (error?.translationKey) {
    return res.status(error.status || 400).json(
      createErrorResponse(translateError(req.t, error), null, error.code || null)
    );
  }
  console.error('Report error:', error);
  return res.status(500).json(createErrorResponse(req.t('reports.failed')));
}

/** Envia a planilha e grava na trilha qual relatório saiu e quantas linhas. */
export async function sendReportCsv(req, res, { report, count, csv }) {
  await AuditLog.fromRequest(req, {
    action: AuditLog.ACTIONS.REPORT_EXPORTED,
    subjectType: 'report',
    subjectId: report,
    detail: { report, count }
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${report}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.send(csv);
}

/**
 * Relatórios cujo JSON traz dado pessoal de assinante: nome e CPF/CNPJ
 * (`delinquency`), nome e login (`customers`), nome e contrato (`no-device`),
 * contrato e login PPPoE (`swaps`). Os de aparelho que só trazem série e ID de
 * cliente (`offline`, `weak-signal`) e os agregados (`models`, `churn`,
 * `outages`, ...) não trazem ninguém — esses ficam de fora para a trilha não
 * virar ruído.
 */
export const PII_REPORTS = Object.freeze(['customers', 'delinquency', 'no-device', 'swaps']);
/** Uma leitura por pessoa e relatório a cada 10 minutos: a tela refaz a busca a cada filtro, e uma entrada por busca afogaria a trilha. */
export const VIEW_AUDIT_WINDOW_MS = 10 * 60_000;
/** Os filtros da consulta que vão para a trilha, e quanto de cada um (a busca por nome/CPF é a parte sensível). */
const AUDITED_FILTERS = Object.freeze(['q', 'city', 'plan', 'status', 'range', 'kind', 'bucket', 'days', 'months']);
const FILTER_MAX_CHARS = 80;
/** key → { at, q }: quando gravou por último e a busca que gravou. */
const viewedAt = new Map();
const VIEWED_MAX = 5000;

/** Zera a memória da janela (testes). */
export function resetReportViewThrottle() {
  viewedAt.clear();
}

function auditedFilters(query = {}) {
  const out = {};
  for (const name of AUDITED_FILTERS) {
    const raw = Array.isArray(query[name]) ? query[name][0] : query[name];
    const value = String(raw ?? '').trim().slice(0, FILTER_MAX_CHARS);
    if (value) out[name] = value;
  }
  return out;
}

/**
 * Grava `REPORT_VIEWED` para a leitura em JSON de um relatório com dado pessoal,
 * no máximo uma vez por janela — salvo uma busca (`q`) diferente da última
 * gravada, que sempre entra. A janela só é gasta depois que a gravação deu certo.
 */
export async function auditReportViewed(req, { slug, report, count }, now = Date.now()) {
  if (!PII_REPORTS.includes(slug)) return false;
  const key = `${req.tenantId ?? ''}:${req.user?.userId ?? req.ip ?? ''}:${slug}`;
  const filters = auditedFilters(req.query);
  const q = filters.q ?? '';
  const last = viewedAt.get(key);
  const inWindow = last !== undefined && now - last.at < VIEW_AUDIT_WINDOW_MS;
  if (inWindow && (!q || q === last.q)) return false;
  const written = await AuditLog.fromRequest(req, {
    action: AuditLog.ACTIONS.REPORT_VIEWED,
    subjectType: 'report',
    subjectId: report,
    detail: { report, count, format: 'json', ...(Object.keys(filters).length ? { filters } : {}) }
  });
  if (!written) return false;
  if (viewedAt.size >= VIEWED_MAX) {
    for (const [k, v] of viewedAt) if (now - v.at >= VIEW_AUDIT_WINDOW_MS) viewedAt.delete(k);
    if (viewedAt.size >= VIEWED_MAX) viewedAt.clear();
  }
  viewedAt.set(key, { at: now, q });
  return true;
}
