import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';

const { normalizeCityName, canonicalCity, canonicalizeAddressCity } = await import('../src/utils/brCities.js');
const { run } = await import('../src/services/cityNormalizeService.js');
const { default: SgpClient } = await import('../src/models/SgpClient.js');
const { default: Setting } = await import('../src/models/Setting.js');

let panelUrl; let token; let alfa; let beta;
const wrap = (value) => ({ value, by: 'op', at: '2026-01-01T00:00:00.000Z' });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  const db = getDb();
  alfa = (await db('tenants').orderBy('id', 'asc').first()).id;
  await db('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await db('tenants').where({ slug: 'beta' }).first()).id;
});
after(async () => { await stopTestServers(); });

describe('brCities', () => {
  it('normalizeCityName tira acento, caixa e espaços repetidos', () => {
    assert.equal(normalizeCityName('  SANTARÉM  '), 'santarem');
    assert.equal(normalizeCityName('Belém   do  Pará'), 'belem do para');
    assert.equal(normalizeCityName(null), '');
  });
  it('canonicalCity devolve a grafia da lista, ou null', () => {
    assert.equal(canonicalCity('pa', 'SANTAREM'), 'Santarém');
    assert.equal(canonicalCity('PA', 'itaituba'), 'Itaituba');
    assert.equal(canonicalCity('PA', 'Cidade Que Nao Existe'), null);
    assert.equal(canonicalCity('XX', 'Santarém'), null);
    assert.equal(canonicalCity('', 'Santarém'), null);
  });
  it('canonicalizeAddressCity: com estado usa a lista dele', () => {
    assert.deepEqual(canonicalizeAddressCity({ city: 'SANTAREM', state: 'pa' }), { city: 'Santarém', state: 'PA' });
    assert.deepEqual(canonicalizeAddressCity({ city: 'Santarem', state: 'SP' }), { city: 'Santarem', state: 'SP' });
  });
  it('sem estado só casa com as cidades de atuação, e preenche o estado', () => {
    const service = [{ city: 'Santarém', state: 'PA' }, { city: 'Itaituba', state: 'PA' }];
    assert.deepEqual(canonicalizeAddressCity({ city: 'SANTAREM' }, service), { city: 'Santarém', state: 'PA' });
    assert.deepEqual(canonicalizeAddressCity({ city: 'itaituba', state: 'ZZ' }, service), { city: 'Itaituba', state: 'PA' });
    // sem lista de atuação, nada é inventado
    assert.deepEqual(canonicalizeAddressCity({ city: 'SANTAREM' }), { city: 'SANTAREM', state: undefined });
    // ambíguo: mesmo nome em dois estados
    const dup = [{ city: 'Bom Jesus', state: 'PI' }, { city: 'Bom Jesus', state: 'RS' }];
    assert.deepEqual(canonicalizeAddressCity({ city: 'bom jesus' }, dup), { city: 'bom jesus', state: undefined });
  });
  it('cidade vazia ou sem correspondência volta igual', () => {
    assert.deepEqual(canonicalizeAddressCity({ city: '', state: 'PA' }), { city: '', state: 'PA' });
    assert.deepEqual(canonicalizeAddressCity({ city: 'Lugar Nenhum', state: 'PA' }), { city: 'Lugar Nenhum', state: 'PA' });
  });
});

describe('cityNormalizeService', () => {
  let ids;
  const read = (id) => runInTenant(alfa, () => SgpClient.getById(id));
  before(async () => {
    await runInTenant(alfa, async () => {
      await Setting.upsert('service_cities', JSON.stringify([{ city: 'Santarém', state: 'PA' }]));
      const a = await SgpClient.upsertFromSgp({ clientId: 'n-1', name: 'A', address: { city: 'SANTAREM', state: 'PA' } });
      const b = await SgpClient.upsertFromSgp({ clientId: 'n-2', name: 'B' });
      const c = await SgpClient.upsertFromSgp({ clientId: 'n-3', name: 'C' });
      const d = await SgpClient.upsertFromSgp({ clientId: 'n-4', name: 'D' });
      await SgpClient.update(a.id, { overrides: {
        name: wrap('A Silva'),
        address: wrap({ street: 'RUA X', city: 'SANTAREM', state: 'pa', zip: '68000000' }),
        extraAddresses: wrap([{ city: 'itaituba', state: 'PA' }, { city: 'Lugar Nenhum', state: 'PA' }])
      } });
      await SgpClient.update(b.id, { overrides: { address: wrap({ city: 'santarem' }) } });
      await SgpClient.update(c.id, { overrides: { address: wrap({ city: 'Santarém', state: 'PA' }) } });
      await SgpClient.update(d.id, { overrides: { name: wrap('Sem endereço') } });
      ids = [a.id, b.id, c.id, d.id];
    });
    await runInTenant(beta, async () => {
      const x = await SgpClient.upsertFromSgp({ clientId: 'n-b', name: 'Beta' });
      await SgpClient.update(x.id, { overrides: { address: wrap({ city: 'SANTAREM', state: 'PA' }) } });
    });
  });

  it('simulação não grava nada', async () => {
    const before = await read(ids[0]);
    const r = await runInTenant(alfa, () => run());
    assert.equal(r.applied, false);
    assert.equal(r.scanned, 3);
    assert.equal(r.changed, 3); // A (principal), A (extra "itaituba") e B (estado preenchido)
    assert.deepEqual(await read(ids[0]), before);
  });

  it('aplica só cidade/estado, preserva o resto e não mexe nos espelhos do SGP', async () => {
    const r = await runInTenant(alfa, () => run({ apply: true }));
    assert.equal(r.applied, true);
    assert.equal(r.unmatched, 1);
    assert.deepEqual(r.samples[0], { from: 'SANTAREM/pa', to: 'Santarém/PA', count: 1 });
    const a = await read(ids[0]);
    assert.equal(a.overrides.name.value, 'A Silva');
    assert.equal(a.overrides.address.by, 'op');
    assert.deepEqual(a.overrides.address.value, { street: 'RUA X', city: 'Santarém', state: 'PA', zip: '68000000' });
    assert.deepEqual(a.overrides.extraAddresses.value, [{ city: 'Itaituba', state: 'PA' }, { city: 'Lugar Nenhum', state: 'PA' }]);
    assert.deepEqual(a.address, { city: 'SANTAREM', state: 'PA' }); // espelho do SGP intacto
    assert.deepEqual((await read(ids[1])).overrides.address.value, { city: 'Santarém', state: 'PA' });
  });

  it('é idempotente', async () => {
    const r = await runInTenant(alfa, () => run({ apply: true }));
    assert.equal(r.changed, 0);
    assert.equal(r.scanned, 3);
    assert.deepEqual(r.samples, []);
  });

  it('não atravessa provedores', async () => {
    const x = await runInTenant(beta, async () => (await SgpClient.getBySgpId('n-b')));
    assert.equal(x.overrides.address.value.city, 'SANTAREM');
  });
});

describe('POST /api/tenant/service-cities/normalize', () => {
  it('exige login', async () => {
    const r = await call(`${panelUrl}/api/tenant/service-cities/normalize`, { method: 'POST', body: {} });
    assert.equal(r.status, 401);
  });
  it('simula por padrão e responde com o resumo', async () => {
    const r = await call(`${panelUrl}/api/tenant/service-cities/normalize`, { method: 'POST', headers: authHeaders(token), body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    assert.equal(r.body.data.applied, false);
    assert.equal(typeof r.body.data.changed, 'number');
  });
  it('aplica com apply:true', async () => {
    const r = await call(`${panelUrl}/api/tenant/service-cities/normalize`, { method: 'POST', headers: authHeaders(token), body: { apply: true } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.applied, true);
  });
});
