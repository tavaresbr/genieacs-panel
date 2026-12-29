import AuditLog from '../models/AuditLog.js';

/** A trilha da baixa manual no Asaas, a mesma na ficha do cliente e no financeiro. */
export const auditAsaasSettle = (req, key, chargeId) => AuditLog.fromRequest(req, {
  action: AuditLog.ACTIONS.CONTACT_UPDATED,
  subjectType: 'contact',
  subjectId: key,
  detail: { asaas: true, asaasChargeId: chargeId, settled: true }
});
