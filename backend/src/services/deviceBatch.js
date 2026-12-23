/**
 * Ações em vários equipamentos de uma vez: o que é puro nisso.
 *
 * O lote tem teto porque cada aparelho é uma tarefa no ACS e uma chamada ao
 * servidor do provedor: duzentos cobre a página cheia e o recorte típico de um
 * bairro ou de uma OLT, e segura o clique que mandaria a frota inteira de uma
 * vez. O executor fica em `DeviceService.runBatch`.
 */

export const BATCH_LIMIT = 200;
export const BATCH_ACTIONS = Object.freeze(['reboot', 'firmware', 'inform']);

/** Um id de aparelho do GenieACS, do tamanho que a trilha e o ACS aceitam. */
const ID_MAX = 256;

/**
 * Os ids do pedido, limpos: texto, sem vazio, sem repetição, na ordem em que
 * vieram. `null` quando o pedido não é uma lista de ids — quem chama responde
 * 400 sem mandar nada a ninguém.
 */
export function normalizeBatchIds(raw) {
  if (!Array.isArray(raw)) return null;
  const vistos = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const id = item.trim();
    if (!id || id.length > ID_MAX) return null;
    vistos.add(id);
  }
  return [...vistos];
}

/** Teto do `detail` serializado do lote na trilha (ver `AuditLog.DETAIL_MAX_BY_ACTION`). */
export const BATCH_DETAIL_MAX = 16_000;

/** Texto vindo do navegador sem caracteres de controle nem metades soltas de par substituto. */
const cleanText = (value) => value.replace(/[\p{Cc}\p{Cs}]/gu, '');

/**
 * Os aparelhos do lote para a trilha, medidos junto com o resto do `detail`
 * (`base`): o JSON inteiro precisa caber no teto. Ids reais cabem todos (200 ×
 * ~50 caracteres); os do fim que não couberem viram só a contagem
 * `devicesOmitted`, para o JSON nunca ser cortado no meio.
 */
export function batchDevicesDetail(ids, base = {}, max = BATCH_DETAIL_MAX) {
  const devices = [];
  // Reserva o contador de omitidos no pior caso.
  let size = JSON.stringify({ ...base, devices, devicesOmitted: ids.length }).length;
  for (const id of ids.slice(0, BATCH_LIMIT)) {
    const clean = cleanText(id);
    size += JSON.stringify(clean).length + (devices.length ? 1 : 0);
    if (size > max) break;
    devices.push(clean);
  }
  const omitted = ids.length - devices.length;
  return { devices, ...(omitted ? { devicesOmitted: omitted } : {}) };
}

/**
 * O recorte que a tela usou, para a trilha dizer "reiniciou os 37 offline do
 * bairro X" e não só "reiniciou 37". Só os campos que o filtro da lista tem, e
 * cada um curto: é texto vindo do navegador indo para a trilha.
 */
export function batchFilterLabel(filter) {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return null;
  const out = {};
  for (const campo of ['search', 'status', 'focus', 'sgp', 'manufacturer', 'model', 'firmware']) {
    const valor = filter[campo];
    if (typeof valor !== 'string') continue;
    // O corte em 64 pode partir um par substituto: limpa depois dele também.
    const texto = cleanText(cleanText(valor).trim().slice(0, 64));
    if (texto && texto !== 'all') out[campo] = texto;
  }
  return Object.keys(out).length ? out : null;
}

/** As contagens do resultado, na forma que a trilha e a tela leem. */
export function batchSummary(results) {
  const summary = { total: results.length, sent: 0, queued: 0, failed: 0 };
  for (const result of results) {
    if (result.outcome in summary) summary[result.outcome] += 1;
  }
  return summary;
}

/**
 * Roda `fn` sobre cada item com no máximo `limit` de uma vez, e devolve os
 * resultados na ordem dos itens. `fn` não deve lançar — o executor devolve a
 * falha de cada aparelho como resultado —, mas se lançar, a falha fica naquele
 * item e o resto segue.
 */
export async function mapWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < items.length) {
      const indice = proximo;
      proximo += 1;
      try {
        // eslint-disable-next-line no-await-in-loop -- o limite É a sequência
        results[indice] = await fn(items[indice], indice);
      } catch (error) {
        results[indice] = { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, trabalhador));
  return results;
}
