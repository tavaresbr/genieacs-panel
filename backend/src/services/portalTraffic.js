/**
 * Quem está usando muito a internet, para a tela "Aparelhos conectados".
 *
 * O roteador só informa um contador que cresce (bytes enviados e recebidos por
 * aparelho Wi-Fi, no TR-181: `Device.WiFi.AccessPoint.*.AssociatedDevice.*.Stats`).
 * "Usando muito" é uma taxa, então ela sai da diferença entre duas leituras
 * seguidas do mesmo contador, dividida pelo tempo que o roteador diz ter
 * passado entre elas.
 *
 * Só vale quando as duas leituras são recentes e próximas: uma média de uma
 * hora não diz o que o aparelho faz agora, e um contador que voltou para baixo
 * (o roteador reiniciou) não tem taxa. Sem taxa confiável o resultado é
 * "não sei" — nunca "não está usando muito".
 */

/** 2 Mbit/s mantidos entre duas leituras: o limite de "usando muito". */
export const HEAVY_BYTES_PER_SECOND = 250_000;
/** Duas leituras com menos que isto entre si não dão uma taxa confiável. */
export const MIN_WINDOW_MS = 10_000;
/** Mais longe que isto, a média já não diz o que acontece agora. */
export const MAX_WINDOW_MS = 15 * 60 * 1000;

export const normalizeMac = (value) => String(value ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');

const nodeValue = (node) => (node && typeof node === 'object' && '_value' in node ? node._value : node);

function toMs(timestamp) {
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) return timestamp;
  const parsed = Date.parse(String(timestamp ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Os contadores por aparelho Wi-Fi que o roteador informou:
 * `Map<MAC sem separador, { bytes, at }>`. `at` é o instante da leitura que o
 * GenieACS guardou (`_timestamp`), e não o instante em que o portal perguntou.
 */
export function readWifiCounters(item) {
  const counters = new Map();
  const accessPoints = item?.Device?.WiFi?.AccessPoint;
  if (!accessPoints || typeof accessPoints !== 'object') return counters;
  for (const [apKey, accessPoint] of Object.entries(accessPoints)) {
    if (apKey.startsWith('_')) continue;
    const devices = accessPoint?.AssociatedDevice;
    if (!devices || typeof devices !== 'object') continue;
    for (const [key, device] of Object.entries(devices)) {
      if (key.startsWith('_') || !device || typeof device !== 'object') continue;
      const mac = normalizeMac(nodeValue(device.MACAddress));
      const sent = device.Stats?.BytesSent;
      const received = device.Stats?.BytesReceived;
      const sentValue = Number(nodeValue(sent));
      const receivedValue = Number(nodeValue(received));
      if (mac.length !== 12 || !Number.isFinite(sentValue) || !Number.isFinite(receivedValue)) continue;
      const at = toMs(Math.max(toMs(sent?._timestamp) ?? 0, toMs(received?._timestamp) ?? 0) || null);
      if (at === null) continue;
      counters.set(mac, { bytes: sentValue + receivedValue, at });
    }
  }
  return counters;
}

/**
 * Guarda a última leitura de cada aparelho (na memória, por provedor e dispositivo) e
 * devolve, a cada consulta, a taxa em bytes por segundo dos que têm duas
 * leituras recentes. Depois de reiniciar o servidor a primeira consulta não
 * tem taxa para ninguém: é o custo de não gravar tráfego no banco.
 */
export function createTrafficTracker({ now = Date.now, maxDevices = 2000 } = {}) {
  const devices = new Map();
  return {
    /** `scope`: o provedor. O mesmo id de aparelho pode existir em dois provedores. */
    observe(deviceId, counters, scope = '') {
      const id = `${scope}|${deviceId}`;
      const previous = devices.get(id);
      const next = new Map();
      const rates = new Map();
      for (const [mac, reading] of counters) {
        const before = previous?.get(mac);
        let record = { bytes: reading.bytes, at: reading.at, rate: null };
        if (before) {
          if (reading.at > before.at) {
            const elapsed = reading.at - before.at;
            const usable = reading.bytes >= before.bytes && elapsed >= MIN_WINDOW_MS && elapsed <= MAX_WINDOW_MS;
            record.rate = usable ? (reading.bytes - before.bytes) / (elapsed / 1000) : null;
          } else {
            record = before; // mesma leitura (ou mais velha): nada de novo
          }
        }
        next.set(mac, record);
        if (record.rate !== null && now() - record.at <= MAX_WINDOW_MS) rates.set(mac, record.rate);
      }
      devices.delete(id);
      devices.set(id, next);
      while (devices.size > maxDevices) devices.delete(devices.keys().next().value);
      return rates;
    }
  };
}
