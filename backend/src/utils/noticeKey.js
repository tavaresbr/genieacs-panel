/**
 * A chave do aviso fixo de um cliente: o cliente no SGP quando a linha o
 * conhece, senão a própria linha. Em arquivo à parte para o dossiê e a exclusão
 * do assinante (LGPD) usarem a MESMA regra sem puxar o serviço inteiro.
 */
export function noticeKeyOf(row) {
  if (!row) return null;
  const ref = String(row.client_ref ?? '').trim();
  if (ref) return `client:${ref}`;
  if (row.id) return `contact:${row.id}`;
  // A ONT sem linha em `sgp_contacts` (ficha montada do vínculo): o contrato é o que há.
  return row.contract ? `contract:${row.contract}` : null;
}

/** Todas as chaves de aviso que podem ser de uma pessoa: pelas linhas, pelos contratos e pelo cliente. */
export function noticeKeysOf({ contatos = [], contratos = [], clientes = [] } = {}) {
  const keys = new Set();
  for (const row of contatos) { const key = noticeKeyOf(row); if (key) keys.add(key); }
  for (const contract of contratos) if (contract) keys.add(`contract:${contract}`);
  for (const client of clientes) if (client?.sgp_client_id) keys.add(`client:${client.sgp_client_id}`);
  return [...keys];
}
