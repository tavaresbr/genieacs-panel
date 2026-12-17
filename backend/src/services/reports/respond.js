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
  return res.status(500).json(createErrorResponse(req.t('reports.failed'), error?.message));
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
