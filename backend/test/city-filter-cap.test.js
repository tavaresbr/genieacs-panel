import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

await import('./helpers/harness.js'); // o ambiente antes dos módulos
const { capCityFilter, cityMatcher } = await import('../src/services/reports/customerBaseReport.js');
const { default: WaContactService } = await import('../src/services/waContactService.js');

/** O filtro por cidade: termo no teto, normalizado uma vez só. */
describe('filtro por cidade', () => {
  const rows = [{ city: 'Santarém' }, { city: 'SANTAREM' }, { city: 'Itaituba' }, { city: '' }];
  const cidades = (term) => WaContactService.inCity(rows, term).map((r) => r.city);

  it('nomes normais continuam casando sem diferenciar acento, caixa nem espaços', () => {
    assert.deepEqual(cidades('  santarem '), ['Santarém', 'SANTAREM']);
    assert.deepEqual(cidades('ITAITUBA'), ['Itaituba']);
    assert.equal(cityMatcher(''), null);
    assert.deepEqual(cidades('   '), rows.map((r) => r.city));
  });

  it('termo só com lixo (acento solto) não casa com ninguém, nem com quem está sem cidade', () => {
    assert.deepEqual(cidades('\u0301'), []);
    assert.deepEqual(cidades('\u0301 \u0300'), []);
  });

  it('termo enorme é cortado em 80 e não trava a lista', () => {
    const enorme = 'á'.repeat(5000);
    assert.equal(capCityFilter(enorme).length, 80);
    const muitos = Array.from({ length: 20_000 }, () => ({ city: 'Santarém' }));
    const started = process.hrtime.bigint();
    assert.deepEqual(WaContactService.inCity(muitos, enorme), []);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 1000, `demorou ${ms} ms`);
    // O corte vale também para o termo que só casaria depois do teto.
    assert.deepEqual(cidades(`Itaituba${' '.repeat(80)}x`), ['Itaituba']);
  });
});
