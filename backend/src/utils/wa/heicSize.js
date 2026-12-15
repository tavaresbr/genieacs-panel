/**
 * O tamanho em pixels de um HEIC/HEIF, lido do contêiner SEM decodificar nada.
 *
 * O `heic-convert` decodifica em JS/wasm, de forma síncrona, e a memória e o
 * tempo dele crescem com a área da imagem, não com os bytes do arquivo: um HEIC
 * de poucos KB pode declarar dezenas de milhares de pixels de lado. Quem
 * decide se vale decodificar é este cabeçalho — a caixa `ispe` (image spatial
 * extents) de cada item, dentro de `meta` → `iprp` → `ipco`.
 *
 * Só desce nos três contêineres que levam ao `ispe` e confere cada tamanho de
 * caixa contra o que sobra do buffer; qualquer coisa fora disso é "não deu para
 * ler", que quem chama trata como recusa.
 */

/** Celulares de 108 MP e 200 MP (16320x12240) existem; acima de 210 MP não é foto de operador. */
export const MAX_HEIC_PIXELS = 210_000_000;
/** Teto de caixas visitadas: um contêiner de milhões de caixas vazias não pode prender o laço. */
const MAX_BOXES = 4096;
const MAX_DEPTH = 6;

/** `meta` é FullBox (4 bytes de versão/flags antes dos filhos); `iprp` e `ipco` não. */
const CONTAINERS = new Map([['meta', 4], ['iprp', 0], ['ipco', 0]]);

/**
 * Todas as dimensões `{ width, height }` declaradas nas caixas `ispe`, ou `null`
 * se o contêiner não tem nenhuma legível (ou está malformado).
 */
export function readHeicExtents(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  const extents = [];
  let visited = 0;

  // Devolve false quando o contêiner está malformado.
  const walk = (start, end, depth) => {
    let offset = start;
    while (offset + 8 <= end) {
      visited += 1;
      if (visited > MAX_BOXES || depth > MAX_DEPTH) return false;
      let size = buffer.readUInt32BE(offset);
      const type = buffer.toString('latin1', offset + 4, offset + 8);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) return false;
        const big = buffer.readBigUInt64BE(offset + 8);
        if (big > BigInt(end - offset)) return false;
        size = Number(big);
        header = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < header || offset + size > end) return false;
      const bodyStart = offset + header;
      const bodyEnd = offset + size;
      if (type === 'ispe') {
        // FullBox: versão/flags (4) + largura (4) + altura (4).
        if (bodyEnd - bodyStart < 12) return false;
        extents.push({ width: buffer.readUInt32BE(bodyStart + 4), height: buffer.readUInt32BE(bodyStart + 8) });
      } else if (CONTAINERS.has(type)) {
        if (!walk(bodyStart + CONTAINERS.get(type), bodyEnd, depth + 1)) return false;
      }
      offset += size;
    }
    return true;
  };

  return walk(0, buffer.byteLength, 0) && extents.length ? extents : null;
}

/**
 * O HEIC é pequeno o bastante para decodificar? Falso para: contêiner ilegível,
 * sem `ispe`, dimensão zero, ou qualquer item acima de `MAX_HEIC_PIXELS`.
 */
export function heicWithinPixelLimit(buffer, maxPixels = MAX_HEIC_PIXELS) {
  const extents = readHeicExtents(buffer);
  if (!extents) return false;
  return extents.every(({ width, height }) => width > 0 && height > 0 && width * height <= maxPixels);
}
