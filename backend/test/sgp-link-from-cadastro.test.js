import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { asTenant, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: SgpContact } = await import('../src/models/SgpContact.js');

/**
 * O equipamento com login PPPoE que o cadastro sincronizado (`sgp_contacts`)
 * conhece, mas que a consulta por login ao SGP não devolve (login escrito
 * diferente, ou resposta vazia): ficava "Sem vínculo" na lista para sempre.
 */
let sgpServer;
const linkRow = (deviceId) => asTenant(() => getDb()('sgp_links').where({ device_id: deviceId }).first());

before(async () => {
  await startTestServers();
  sgpServer = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 1, contratos: [] }));
    });
  });
  const url = await new Promise((done) => sgpServer.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${sgpServer.address().port}`)));
  await asTenant(() => SgpService.saveConfig({ enabled: true, baseUrl: url, app: 'painel', token: 't', linkMode: 'pppoe' }));
  await asTenant(async () => {
    await SgpContact.upsertFromSgp({ contract: 'CAD-1', client_name: 'Cliente Cadastro', state: 'active', login: 'TA100.286' });
    await SgpContact.upsertFromSgp({ contract: 'CAD-2', client_name: 'Outro', state: 'active', login: 'dup.login' });
    await SgpContact.upsertFromSgp({ contract: 'CAD-3', client_name: 'Outro 2', state: 'active', login: 'dup.login' });
  });
});

after(async () => {
  await new Promise((done) => sgpServer.close(done));
  await stopTestServers();
});

const sync = (device, login, stored = null) => asTenant(async () => SgpService.syncAccount(
  { id: null, device_id: device, customer_id: null, pppoe_username: login },
  stored,
  await SgpService.getConfig()
));

describe('vínculo automático pelo cadastro sincronizado', () => {
  it('liga o equipamento ao contrato do mesmo login (sem diferenciar maiúsculas) quando o SGP não responde com contrato', async () => {
    assert.equal(await sync('cad-ont-1', 'ta100.286'), 'created');
    const link = await linkRow('cad-ont-1');
    assert.equal(link.contract, 'CAD-1');
    assert.equal(link.link_mode, 'auto');
  });

  it('não adivinha quando o login pertence a mais de um contrato', async () => {
    assert.equal(await sync('cad-ont-2', 'dup.login'), 'skipped');
    assert.equal(await linkRow('cad-ont-2'), undefined);
  });

  it('login desconhecido continua sem vínculo', async () => {
    assert.equal(await sync('cad-ont-3', 'nao.existe'), 'skipped');
    assert.equal(await linkRow('cad-ont-3'), undefined);
  });
});
