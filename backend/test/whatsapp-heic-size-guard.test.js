/**
 * O guarda de tamanho do HEIC: lê o `ispe` do contêiner e recusa, ANTES de o
 * `heic-convert` decodificar, o que passa de `MAX_HEIC_PIXELS` ou não tem
 * tamanho legível. Buffers sintéticos e curtos; o upload de ponta a ponta usa o
 * mesmo HEIC real de 8x8 dos outros testes.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HEIC } from './helpers/attachmentSamples.js';
import { MAX_HEIC_PIXELS, heicWithinPixelLimit, readHeicExtents } from '../src/utils/wa/heicSize.js';
await import('./helpers/harness.js');
const { default: WaAttachmentService, setHeicConverterForTests } = await import('../src/services/waAttachmentService.js');

const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
const u32 = (...values) => {
  const b = Buffer.alloc(4 * values.length);
  values.forEach((v, i) => b.writeUInt32BE(v, i * 4));
  return b;
};
const ispe = (w, h) => box('ispe', u32(0, w, h));
const heicWith = (...ispes) => Buffer.concat([
  box('ftyp', Buffer.from('heic', 'latin1'), u32(0), Buffer.from('mif1heic', 'latin1')),
  box('meta', u32(0), box('iprp', box('ipco', ...ispes))),
  box('mdat', Buffer.alloc(16))
]);

describe('guarda de pixels do HEIC', () => {
  it('lê o ispe do HEIC real e o aceita', () => {
    assert.deepEqual(readHeicExtents(HEIC), [{ width: 64, height: 64 }]);
    assert.equal(heicWithinPixelLimit(HEIC), true);
  });

  it('aceita uma foto de celular e recusa o que passa do teto', () => {
    assert.equal(MAX_HEIC_PIXELS, 210_000_000);
    assert.equal(heicWithinPixelLimit(heicWith(ispe(4032, 3024))), true);
    assert.equal(heicWithinPixelLimit(heicWith(ispe(8000, 6000))), true, '48 MP cabe');
    assert.equal(heicWithinPixelLimit(heicWith(ispe(12000, 9000))), true, '108 MP cabe');
    assert.equal(heicWithinPixelLimit(heicWith(ispe(16320, 12240))), true, '200 MP cabe');
    assert.equal(heicWithinPixelLimit(heicWith(ispe(15000, 14001))), false, 'logo acima do teto');
    assert.equal(heicWithinPixelLimit(heicWith(ispe(65535, 65535))), false, 'poucos bytes, bilhões de pixels');
    assert.equal(heicWithinPixelLimit(heicWith(ispe(0xffffffff, 0xffffffff))), false);
  });

  it('um item grande entre vários (grade de ladrilhos) já recusa', () => {
    assert.equal(heicWithinPixelLimit(heicWith(ispe(512, 512), ispe(20000, 20000))), false);
    assert.equal(heicWithinPixelLimit(heicWith(ispe(512, 512), ispe(4000, 3000))), true);
  });

  it('contêiner sem tamanho legível é recusado', () => {
    assert.equal(heicWithinPixelLimit(box('ftyp', Buffer.from('heic', 'latin1'), u32(0))), false, 'sem meta');
    assert.equal(heicWithinPixelLimit(heicWith()), false, 'sem ispe');
    assert.equal(heicWithinPixelLimit(heicWith(ispe(0, 100))), false, 'dimensão zero');
    assert.equal(heicWithinPixelLimit(HEIC.subarray(0, 64)), false, 'truncado');
    assert.equal(heicWithinPixelLimit(Buffer.alloc(0)), false);
    assert.equal(heicWithinPixelLimit('não é buffer'), false);
  });

  it('tamanho de caixa que passa do buffer não é seguido', () => {
    const bom = heicWith(ispe(100, 100));
    const ruim = Buffer.from(bom);
    ruim.writeUInt32BE(0x7fffffff, bom.indexOf('meta') - 4);
    assert.equal(heicWithinPixelLimit(ruim), false);
    const ispeCurto = Buffer.concat([
      box('ftyp', Buffer.from('heic', 'latin1'), u32(0)),
      box('meta', u32(0), box('iprp', box('ipco', box('ispe', u32(0, 5)))))
    ]);
    assert.equal(heicWithinPixelLimit(ispeCurto), false);
  });
});

describe('o upload de HEIC passa pelo guarda antes de decodificar', () => {
  let chamadas = 0;
  beforeEach(() => {
    chamadas = 0;
    setHeicConverterForTests(async () => { chamadas += 1; return Buffer.from('jpeg'); });
  });
  afterEach(() => setHeicConverterForTests(null));

  it('um HEIC que declara pixels demais é recusado como conteúdo inválido, sem chamar o conversor', async () => {
    const enorme = heicWith(ispe(65535, 65535));
    await assert.rejects(
      WaAttachmentService.store({ buffer: enorme, contentType: 'image/heic', fileName: 'bomba.heic' }),
      { code: 'attachment_content_mismatch', status: 415 }
    );
    assert.equal(chamadas, 0, 'o conversor nem foi chamado');
  });

  it('o mesmo HEIC REAL com o ispe adulterado para 65535x65535 também (sem o guarda ele decodificaria)', async () => {
    const adulterado = Buffer.from(HEIC);
    const at = adulterado.indexOf('ispe') + 8; // depois de versão/flags
    adulterado.writeUInt32BE(65535, at);
    adulterado.writeUInt32BE(65535, at + 4);
    await assert.rejects(
      WaAttachmentService.store({ buffer: adulterado, contentType: 'image/heic', fileName: 'bomba-real.heic' }),
      { code: 'attachment_content_mismatch', status: 415 }
    );
    assert.equal(chamadas, 0);
  });

  it('um HEIC sem tamanho legível também', async () => {
    await assert.rejects(
      WaAttachmentService.store({ buffer: heicWith(), contentType: 'image/heic', fileName: 'sem-ispe.heic' }),
      { code: 'attachment_content_mismatch', status: 415 }
    );
    assert.equal(chamadas, 0);
  });
});
