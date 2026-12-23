import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, runInTenant, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const Setting = (await import('../src/models/Setting.js')).default;
const { getServiceCities } = await import('../src/services/serviceCitiesService.js');

let panelUrl; let token; let alfa;
const auth = () => ({ headers: authHeaders(token) });
const put = (cities) => call(`${panelUrl}/api/tenant/service-cities`, { method: 'PUT', ...auth(), body: { cities } });
const get = () => call(`${panelUrl}/api/contacts/service-cities`, auth());

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
});
after(async () => { await stopTestServers(); });

describe('service cities', () => {
  it('requires a session', async () => {
    assert.equal((await call(`${panelUrl}/api/contacts/service-cities`)).status, 401);
    assert.equal((await call(`${panelUrl}/api/tenant/service-cities`, { method: 'PUT', body: { cities: [] } })).status, 401);
  });

  it('is empty until saved', async () => {
    const res = await get();
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, { cities: [] });
  });

  it('saves and reads back', async () => {
    const saved = await put([{ city: 'Itaituba', state: 'PA' }, { city: 'Santarém', state: 'PA' }]);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.success, true);
    assert.deepEqual(saved.body.data.cities, [{ city: 'Itaituba', state: 'PA' }, { city: 'Santarém', state: 'PA' }]);
    assert.deepEqual((await get()).body.data.cities, saved.body.data.cities);
  });

  it('trims, uppercases the state and drops case/accent duplicates keeping the first', async () => {
    const res = await put([
      { city: '  Santarém ', state: 'pa' },
      { city: 'SANTAREM', state: 'PA' },
      { city: 'santarém', state: 'PA' },
      { city: 'Santarém', state: 'MG' }
    ]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.cities, [{ city: 'Santarém', state: 'PA' }, { city: 'Santarém', state: 'MG' }]);
  });

  it('accepts an empty list (clears)', async () => {
    assert.deepEqual((await put([])).body.data.cities, []);
    assert.deepEqual((await get()).body.data.cities, []);
  });

  it('rejects invalid payloads with 400 and keeps the saved list', async () => {
    await put([{ city: 'Itaituba', state: 'PA' }]);
    const bad = [
      [{ city: 'Itaituba', state: 'XX' }],
      [{ city: 'Itaituba' }],
      [{ city: '   ', state: 'PA' }],
      [{ city: 'x'.repeat(81), state: 'PA' }],
      [{ city: 'Itaituba', state: 'PA' }, 'texto'],
      Array.from({ length: 51 }, (_, i) => ({ city: `Cidade ${i}`, state: 'PA' })),
      'nao-e-lista'
    ];
    for (const cities of bad) {
      const res = await put(cities);
      assert.equal(res.status, 400, JSON.stringify(cities).slice(0, 60));
      assert.equal(res.body.success, false);
    }
    assert.equal((await call(`${panelUrl}/api/tenant/service-cities`, { method: 'PUT', ...auth(), body: {} })).status, 400);
    assert.deepEqual((await get()).body.data.cities, [{ city: 'Itaituba', state: 'PA' }]);
  });

  it('a gravação entra na trilha; a recusada não', async () => {
    const linhas = () => getDb()('audit_log').where({ action: 'service_cities.updated' }).orderBy('id');
    const antes = (await linhas()).length;
    assert.equal((await put([{ city: 'Itaituba', state: 'PA' }])).status, 200);
    assert.equal((await put([{ city: 'Itaituba', state: 'XX' }])).status, 400);
    const depois = await linhas();
    assert.equal(depois.length, antes + 1);
    assert.equal(depois.at(-1).actor_username, 'dona');
    assert.deepEqual(JSON.parse(depois.at(-1).detail), { count: 1 });
  });

  it('returns [] when the stored JSON is malformed', async () => {
    await runInTenant(alfa, () => Setting.upsert('service_cities', '{nao é json'));
    assert.deepEqual((await get()).body.data.cities, []);
    await runInTenant(alfa, () => Setting.upsert('service_cities', '{"a":1}'));
    assert.deepEqual(await runInTenant(alfa, () => getServiceCities()), []);
  });
});
