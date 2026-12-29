import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { tinsertReturningId } = await import('../src/config/database.js');
const { DATA_DIR } = await import('../src/config/paths.js');
const { runUnscoped } = await import('../src/config/tenantContext.js');
const { migrations } = await import('../src/config/migrations.js');
const { default: SgpClient } = await import('../src/models/SgpClient.js');
const { default: SgpContact } = await import('../src/models/SgpContact.js');
const { default: SgpContactSyncService } = await import('../src/services/sgpContactSyncService.js');

/**
 * O aviso fixo e os comprovantes são do cliente, e a chave do cliente MUDA: na
 * primeira edição da ficha, quando a sincronização traz o id do SGP, quando a
 * ONT ganha cadastro. Nada disso pode fazer o aviso ou o comprovante sumirem,
 * nem escaparem do dossiê e da exclusão do art. 18.
 */
let panelUrl; let token; let alfa;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const auth = () => ({ headers: authHeaders(token) });
const rota = (key, extra = '') => `${panelUrl}/api/contacts/${encodeURIComponent(key)}${extra}`;
const aviso = async (key) => (await call(rota(key, '/notice'), auth())).body.data.notice;
const gravarAviso = async (key, message) => assert.equal((await call(rota(key, '/notice'), { method: 'PUT', ...auth(), body: { message } })).status, 200);
const comprovantes = async (key) => (await call(rota(key, '/payment-proofs'), auth())).body.data.proofs;
const baixar = (key, id) => fetch(rota(key, `/payment-proofs/${id}/file`), { headers: authHeaders(token) });
async function anexar(key) {
  const r = await fetch(rota(key, '/payment-proofs'), {
    method: 'POST', headers: { ...authHeaders(token), 'Content-Type': 'application/octet-stream' }, body: JPEG
  });
  assert.equal(r.status, 201);
  return (await r.json()).data.proof;
}
const contato = (values) => asTenant(() => tinsertReturningId('sgp_contacts', values));
const chaves = async (table, column, id) => (await getDb()(table).where({ id }).first())?.[column];
const avisosEm = (keys) => getDb()('contact_notices').whereIn('notice_key', keys).orderBy('id');
const exists = (p) => fs.access(p).then(() => true, () => false);

async function avisoCru(tenantId, key, message, updatedAt = new Date()) {
  await getDb()('contact_notices').insert({ tenant_id: tenantId, notice_key: key, message, created_at: updatedAt, updated_at: updatedAt });
}
async function comprovanteCru(tenantId, key, nome) {
  const storage = `payment-proofs/t${tenantId}/${nome}.jpg`;
  await fs.mkdir(path.dirname(path.join(DATA_DIR, storage)), { recursive: true });
  await fs.writeFile(path.join(DATA_DIR, storage), JPEG);
  await getDb()('payment_proofs').insert({
    tenant_id: tenantId, client_key: key, file_name: `${nome}.jpg`, mime: 'image/jpeg',
    size_bytes: JPEG.length, storage_path: storage, uploaded_at: new Date()
  });
  return { storage, id: Number((await getDb()('payment_proofs').where({ storage_path: storage }).first()).id) };
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
});
after(async () => { await stopTestServers(); });

describe('a chave do cliente muda e nada some', () => {
  it('a primeira edição da ficha leva o aviso e o comprovante para a chave do cliente', async () => {
    const id = await contato({ contract: 'RK-1', client_name: 'Elane' });
    await gravarAviso('RK-1', 'Cliente viajando');
    const proof = await anexar('RK-1');

    const editada = await call(rota('RK-1'), { method: 'PATCH', ...auth(), body: { name: 'Elane Souza' } });
    assert.equal(editada.status, 200);
    const ref = (await getDb()('sgp_contacts').where({ id }).first()).client_ref;
    assert.ok(ref, 'a edição gravou o cliente na linha');

    assert.equal((await aviso('RK-1'))?.message, 'Cliente viajando');
    assert.deepEqual((await comprovantes('RK-1')).map((p) => p.id), [proof.id]);
    assert.equal((await baixar('RK-1', proof.id)).status, 200);
    assert.equal(await chaves('payment_proofs', 'client_key', proof.id), `client:${ref}`);
    assert.equal((await avisosEm([`contact:${id}`])).length, 0);
    assert.equal((await avisosEm([`client:${ref}`])).length, 1);
  });

  it('a sincronização preencher o cliente depois não esconde nada; gravar junta na chave nova', async () => {
    const id = await contato({ contract: 'RK-2', client_name: 'Bruno' });
    await gravarAviso('RK-2', 'Antigo');
    const proof = await anexar('RK-2');
    await asTenant(() => SgpContact.upsertFromSgp({ contract: 'RK-2', client_name: 'Bruno', client_ref: '4002' }));

    assert.equal((await aviso('RK-2'))?.message, 'Antigo');
    assert.deepEqual((await comprovantes('RK-2')).map((p) => p.id), [proof.id]);
    assert.equal((await baixar('RK-2', proof.id)).status, 200);

    await gravarAviso('RK-2', 'Novo');
    const rows = await avisosEm([`contact:${id}`, 'client:4002']);
    assert.deepEqual(rows.map((r) => [r.notice_key, r.message]), [['client:4002', 'Novo']]);
    assert.equal((await call(rota('RK-2', `/payment-proofs/${proof.id}`), { method: 'DELETE', ...auth() })).status, 200);
  });

  it('o id do SGP substituir o cliente criado pelo painel (doc:) também não esconde', async () => {
    await contato({ contract: 'RK-DOC', client_name: 'Carla', document: '52998224725' });
    await call(rota('RK-DOC'), { method: 'PATCH', ...auth(), body: { name: 'Carla Dias' } });
    await gravarAviso('RK-DOC', 'Pelo documento');
    const proof = await anexar('RK-DOC');
    await asTenant(() => SgpContact.upsertFromSgp({ contract: 'RK-DOC', document: '52998224725', client_ref: '4003' }));

    assert.equal((await aviso('RK-DOC'))?.message, 'Pelo documento');
    assert.deepEqual((await comprovantes('RK-DOC')).map((p) => p.id), [proof.id]);
  });

  it('a ficha só da ONT ganhar cadastro não perde o que foi gravado; apagar não deixa o antigo voltar', async () => {
    await asTenant(() => tinsertReturningId('sgp_links', { device_id: 'ONT-RK', contract: 'RK-3', client_name: 'Dora' }));
    await gravarAviso('RK-3', 'Só a ONT');
    const proof = await anexar('RK-3');
    assert.equal(await chaves('payment_proofs', 'client_key', proof.id), 'contract:RK-3');

    const id = await contato({ contract: 'RK-3', client_name: 'Dora' });
    assert.equal((await aviso('RK-3'))?.message, 'Só a ONT');
    assert.equal((await baixar('RK-3', proof.id)).status, 200);

    // Um segundo, já na chave nova: apagar tira os dois.
    await avisoCru(alfa, `contact:${id}`, 'Na chave nova');
    assert.equal((await aviso('RK-3'))?.message, 'Na chave nova', 'a chave de hoje vale');
    assert.equal((await call(rota('RK-3', '/notice'), { method: 'DELETE', ...auth() })).status, 200);
    assert.equal(await aviso('RK-3'), null);
  });

  it('a linha sem contrato que a sincronização aposenta entrega ao contrato', async () => {
    const id = await contato({ sgp_client_id: '4004', client_name: 'Edu' });
    await gravarAviso(`c:${id}`, 'Antes do contrato');
    const proof = await anexar(`c:${id}`);
    await contato({ contract: 'RK-4', client_ref: '4004', client_name: 'Edu' });
    await asTenant(async () => SgpContactSyncService.retireClientRow('4004', await SgpContact.getByContract('RK-4')));

    assert.equal((await aviso('RK-4'))?.message, 'Antes do contrato');
    assert.equal(await chaves('payment_proofs', 'client_key', proof.id), 'client:4004');
  });

  it('o cliente do painel que passa a ter id no SGP leva junto', async () => {
    const criado = await call(`${panelUrl}/api/contacts`, { method: 'POST', ...auth(), body: { name: 'Fabi Nova' } });
    assert.equal(criado.status, 201);
    const { key } = criado.body.data;
    await gravarAviso(key, 'Do painel');
    const proof = await anexar(key);
    const row = await getDb()('sgp_contacts').where({ id: Number(key.slice(2)) }).first();
    await asTenant(async () => SgpClient.adoptPanelClient(await SgpClient.getBySgpId(row.client_ref), '4005'));

    assert.equal((await aviso(key))?.message, 'Do painel');
    assert.equal(await chaves('payment_proofs', 'client_key', proof.id), 'client:4005');
  });
});

describe('LGPD: o que ficou numa chave antiga', () => {
  it('entra no dossiê e sai, com o arquivo, na exclusão do art. 18', async () => {
    const { default: CustomerService } = await import('../src/services/customerService.js');
    const { default: CustomerDataExportService, alcanceDoAssinante } = await import('../src/services/customerDataExportService.js');
    const { default: CustomerErasureService } = await import('../src/services/customerErasureService.js');
    const id = await contato({ contract: 'RK-5', client_ref: '4006', client_name: 'Gil' });
    // Outra linha do mesmo cliente, sem ONT: o aviso preso nela também é dele.
    const irma = await contato({ contract: 'RK-5B', client_ref: '4006', client_name: 'Gil' });
    const conta = await asTenant(() => CustomerService.ensureAccount({ _id: 'ONT-RK5', softwareId: 'V1', pppoe: 'assinante-rk5' }));
    await asTenant(() => tinsertReturningId('sgp_links', { account_id: conta.id, device_id: 'ONT-RK5', contract: 'RK-5', client_name: 'Gil' }));
    await avisoCru(alfa, `contact:${id}`, 'órfão da linha');
    await avisoCru(alfa, `contact:${irma}`, 'órfão da irmã');
    const proof = await comprovanteCru(alfa, `contact:${id}`, 'a'.repeat(32));

    const dossie = await asTenant(() => CustomerDataExportService.build(conta.id));
    assert.deepEqual(dossie.data.contact_notices.map((n) => n.message).sort(), ['órfão da irmã', 'órfão da linha']);
    assert.equal(dossie.data.payment_proofs.length, 1);

    const alcance = await asTenant(() => alcanceDoAssinante(conta));
    await asTenant(() => CustomerErasureService.apagarAnexos(alcance.conversaIds, alcance.messengerConversaIds, alcance.comprovantes));
    await asTenant(() => CustomerErasureService.erase(conta, { alcance }));
    assert.equal((await avisosEm([`contact:${id}`, `contact:${irma}`])).length, 0);
    assert.equal((await getDb()('payment_proofs').where({ id: proof.id })).length, 0);
    assert.equal(await exists(path.join(DATA_DIR, proof.storage)), false);
  });
});

describe('migração 0183: conserta o que já ficou para trás', () => {
  const passo = migrations.find((m) => m.id === '0183_notice_keys_and_referral_price');
  const consertar = () => runUnscoped('o teste da migração', () => passo.up(getDb()));

  it('leva cada órfão à chave de hoje, fica com o aviso mais novo, por provedor, e repetir não muda nada', async () => {
    await getDb()('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
    const beta = (await getDb()('tenants').where({ slug: 'beta' }).first()).id;
    const velho = new Date('2026-01-01T00:00:00Z');
    const novo = new Date('2026-06-01T00:00:00Z');

    const a = await contato({ contract: 'MG-1', client_ref: '5001' });
    const b = await contato({ contract: 'MG-2', client_ref: '5002' });
    const c = await contato({ contract: 'MG-3', client_ref: '5003' });
    const d = await contato({ contract: 'MG-4' });
    const semRef = await contato({ contract: 'MG-5' });

    await avisoCru(alfa, `contact:${a}`, 'só o antigo', velho);
    await avisoCru(alfa, `contact:${b}`, 'antigo mais novo', novo);
    await avisoCru(alfa, 'client:5002', 'canônico velho', velho);
    await avisoCru(alfa, `contact:${c}`, 'antigo velho', velho);
    await avisoCru(alfa, 'client:5003', 'canônico novo', novo);
    await avisoCru(alfa, 'contract:MG-4', 'da ONT', velho);
    await avisoCru(alfa, `contact:${semRef}`, 'continua valendo', velho);
    const p1 = await comprovanteCru(alfa, `contact:${a}`, 'b'.repeat(32));
    const p2 = await comprovanteCru(alfa, 'contract:MG-4', 'c'.repeat(32));
    // Outro provedor com a MESMA chave: a linha é do alfa, então nada dele muda.
    await avisoCru(beta, `contact:${a}`, 'do outro provedor', velho);
    const doBeta = await comprovanteCru(beta, `contact:${a}`, 'd'.repeat(32));
    const leitura = await getDb()('contact_notices').where({ message: 'canônico velho' }).first();
    await getDb()('contact_notice_reads').insert({ tenant_id: alfa, notice_id: leitura.id, username: 'dona', read_at: velho });

    const estado = async () => (await getDb()('contact_notices').orderBy('id'))
      .map((r) => `${r.tenant_id === beta ? 'beta' : 'alfa'} ${r.notice_key} ${r.message}`);
    await consertar();
    const depois = await estado();
    for (const linha of [
      'alfa client:5001 só o antigo', 'alfa client:5002 antigo mais novo', 'alfa client:5003 canônico novo',
      `alfa contact:${d} da ONT`, `alfa contact:${semRef} continua valendo`, `beta contact:${a} do outro provedor`
    ]) assert.ok(depois.includes(linha), `${linha} em ${JSON.stringify(depois)}`);
    assert.equal(depois.some((l) => l.includes('canônico velho') || l.includes('antigo velho')), false);
    assert.equal((await getDb()('contact_notice_reads').where({ notice_id: leitura.id })).length, 0);
    assert.equal(await chaves('payment_proofs', 'client_key', p1.id), 'client:5001');
    assert.equal(await chaves('payment_proofs', 'client_key', p2.id), `contact:${d}`);
    assert.equal(await chaves('payment_proofs', 'client_key', doBeta.id), `contact:${a}`);

    await consertar();
    assert.deepEqual(await estado(), depois);
  });

  it('passa de um lote', async () => {
    const id = await contato({ contract: 'MG-L', client_ref: '6000' });
    const rows = Array.from({ length: 1100 }, (_, i) => ({
      tenant_id: alfa, client_key: `contact:${id}`, file_name: `l${i}.jpg`, mime: 'image/jpeg', size_bytes: 1,
      storage_path: `payment-proofs/t${alfa}/l${i}.jpg`, uploaded_at: new Date()
    }));
    for (let i = 0; i < rows.length; i += 50) await getDb()('payment_proofs').insert(rows.slice(i, i + 50));
    await consertar();
    const [{ n }] = await getDb()('payment_proofs').where({ client_key: 'client:6000' }).count({ n: '*' });
    assert.equal(Number(n), 1100);
  });
});
