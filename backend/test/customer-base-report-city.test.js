import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, startTestServers, stopTestServers } from './helpers/harness.js';

const { customerBaseReport } = await import('../src/services/reports/customerBaseReport.js');
const { default: SgpContact } = await import('../src/models/SgpContact.js');
const { default: SgpClient } = await import('../src/models/SgpClient.js');
const { default: WaContactService } = await import('../src/services/waContactService.js');

/**
 * A cidade que o operador corrige no cadastro do cliente entra no relatório
 * "Base de clientes": ele lia só a cidade do contrato espelhado do SGP.
 */

before(async () => {
  await startTestServers();
  await asTenant(async () => {
    const client = await SgpClient.upsertFromSgp({ clientId: 'cli-city', name: 'Cliente Cidade', address: { city: 'Santarem' } });
    await SgpContact.upsertFromSgp({
      contract: 'CC-1', client_name: 'Cliente Cidade', state: 'active', login: 'cc.um',
      client_ref: 'cli-city', address_parts: JSON.stringify({ city: 'Santarem' })
    });
    await SgpContact.upsertFromSgp({
      contract: 'CC-2', client_name: 'Sem Cadastro', state: 'active', login: 'cc.dois',
      address_parts: JSON.stringify({ city: 'Itaituba' })
    });
    await SgpClient.update(client.id, { overrides: { address: { city: 'Itaituba', street: 'RUA X' } } });
  });
});

after(async () => { await stopTestServers(); });

describe('cidade na base de clientes', () => {
  it('usa a cidade corrigida no cadastro do cliente e o filtro a acompanha', async () => {
    const all = await asTenant(() => customerBaseReport({ q: 'CC-' }));
    assert.equal(all.rows.find((r) => r.contract === 'CC-1').city, 'Itaituba');
    assert.equal(all.rows.find((r) => r.contract === 'CC-2').city, 'Itaituba');
    const filtered = await asTenant(() => customerBaseReport({ q: 'CC-', city: 'Itaituba' }));
    assert.equal(filtered.rows.length, 2);
  });
  it('agrupa grafias diferentes da mesma cidade e o filtro antigo continua valendo', async () => {
    await asTenant(async () => {
      await SgpContact.upsertFromSgp({
        contract: 'CG-1', client_name: 'Grupo Um', state: 'active', login: 'cg.um',
        address_parts: JSON.stringify({ city: 'SANTAREM', state: 'PA' })
      });
      await SgpContact.upsertFromSgp({
        contract: 'CG-2', client_name: 'Grupo Dois', state: 'active', login: 'cg.dois',
        address_parts: JSON.stringify({ city: 'santarém', state: 'pa' })
      });
      const c = await SgpClient.upsertFromSgp({ clientId: 'cli-grupo', name: 'Grupo Tres' });
      await SgpContact.upsertFromSgp({ contract: 'CG-3', client_name: 'Grupo Tres', state: 'active', login: 'cg.tres', client_ref: 'cli-grupo' });
      await SgpClient.update(c.id, { overrides: { address: { value: { city: 'SANTAREM', state: 'PA' }, by: 'op', at: 'x' } } });
    });
    const all = await asTenant(() => customerBaseReport({ q: 'CG-' }));
    assert.deepEqual(all.rows.map((r) => r.city), ['Santarém', 'Santarém', 'Santarém']);
    assert.deepEqual(all.summary.byCity, [{ city: 'Santarém', count: 3 }]);
    const old = await asTenant(() => customerBaseReport({ q: 'CG-', city: 'SANTAREM' }));
    assert.equal(old.rows.length, 3);
  });
});

describe('cidade na lista de contatos (o destino do gráfico do relatório)', () => {
  it('acha pela cidade corrigida, não pela antiga, e a conta bate com o relatório', async () => {
    await asTenant(async () => {
      const com = await SgpClient.upsertFromSgp({ clientId: 'cli-lista', name: 'Lista Um', address: { city: 'Belterra' } });
      await SgpContact.upsertFromSgp({
        contract: 'CL-1', client_name: 'Lista Um', state: 'active', login: 'cl.um',
        client_ref: 'cli-lista', address_parts: JSON.stringify({ city: 'Belterra', state: 'PA' })
      });
      await SgpClient.update(com.id, { overrides: { address: { value: { city: 'Óbidos', state: 'PA' }, by: 'op', at: 'x' } } });
      await SgpContact.upsertFromSgp({
        contract: 'CL-2', client_name: 'Lista Dois', state: 'active', login: 'cl.dois',
        address_parts: JSON.stringify({ city: 'OBIDOS', state: 'PA' })
      });
      // Sem contrato: a cidade corrigida vale igual.
      const solto = await SgpClient.upsertFromSgp({ clientId: 'cli-solto', name: 'Lista Três' });
      await SgpContact.upsertFromSgp({
        sgp_client_id: 'cli-solto', client_name: 'Lista Três', client_ref: 'cli-solto',
        address_parts: JSON.stringify({ city: 'Belterra', state: 'PA' })
      });
      await SgpClient.update(solto.id, { overrides: { address: { city: 'Obidos', state: 'PA' } } });
    });
    const report = await asTenant(() => customerBaseReport({ city: 'Óbidos' }));
    const list = await asTenant(() => WaContactService.list({ city: 'Óbidos' }));
    assert.equal(report.rows.length, 3);
    assert.equal(list.total, report.rows.length);
    const exported = await asTenant(() => WaContactService.collect({ city: 'obidos' }));
    assert.equal(exported.length, 3);
    const old = await asTenant(() => WaContactService.list({ city: 'Belterra' }));
    assert.equal(old.total, 0);
  });
});
