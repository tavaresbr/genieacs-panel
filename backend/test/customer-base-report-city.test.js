import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, startTestServers, stopTestServers } from './helpers/harness.js';

const { customerBaseReport } = await import('../src/services/reports/customerBaseReport.js');
const { default: SgpContact } = await import('../src/models/SgpContact.js');
const { default: SgpClient } = await import('../src/models/SgpClient.js');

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
});
