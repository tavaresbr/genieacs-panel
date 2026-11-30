import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Cota de disco da mídia recebida, por provedor, e limite de downloads
 * simultâneos. Quem escreve em `wa-media` é um servidor de terceiro falando por
 * uma rota pública: sem teto, um provedor (ou um contato com muito vídeo) enche
 * o volume de todos.
 */
const MB = 1024 * 1024;
const CACHE_MS = 5 * 60 * 1000;
export const MAX_DOWNLOADS = 4;

/** Cota em bytes (0 = sem cota). `WA_MEDIA_QUOTA_MB`, padrão 5120 (5 GB). */
export function quotaBytes(env = process.env) {
  const bruto = env.WA_MEDIA_QUOTA_MB;
  const mb = bruto === undefined || bruto === '' ? 5120 : Number(bruto);
  return Number.isFinite(mb) && mb >= 0 ? Math.floor(mb * MB) : 5120 * MB;
}

async function tamanhoDaPasta(dir) {
  let total = 0;
  let entradas;
  try {
    entradas = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entradas) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await tamanhoDaPasta(p); // eslint-disable-line no-await-in-loop
    else if (e.isFile()) {
      try { total += (await fs.stat(p)).size; } catch { /* sumiu no meio */ } // eslint-disable-line no-await-in-loop
    }
  }
  return total;
}

const cache = new Map(); // dir -> { bytes, em }

/**
 * Cabe `extra` bytes na pasta do provedor? O tamanho é medido no máximo a cada
 * 5 min e somado com o que foi gravado desde então.
 */
export async function cabeNaCota(dir, extra, { limite = quotaBytes(), agora = Date.now() } = {}) {
  if (!(limite > 0)) return true;
  let item = cache.get(dir);
  if (!item || agora - item.em > CACHE_MS) {
    item = { bytes: await tamanhoDaPasta(dir), em: agora };
    cache.set(dir, item);
  }
  if (item.bytes + extra > limite) return false;
  item.bytes += extra;
  return true;
}

export function resetarCotaDeMidia() {
  cache.clear();
}

let ativos = 0;
const fila = [];

/** Roda `fn` com no máximo `MAX_DOWNLOADS` em andamento no processo. */
export async function comVagaDeDownload(fn, max = MAX_DOWNLOADS) {
  if (ativos >= max) await new Promise((resolve) => { fila.push(resolve); });
  else ativos += 1;
  try {
    return await fn();
  } finally {
    const proximo = fila.shift();
    if (proximo) proximo();
    else ativos -= 1;
  }
}
