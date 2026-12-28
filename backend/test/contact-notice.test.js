import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { tinsertReturningId } = await import('../src/config/database.js');
const { noticeKeyOf, today } = await import('../src/services/contactNoticeService.js');

let panelUrl; let token; let contratoA; let contratoB; let avulso; let conversaId;
const auth = () => ({ headers: authHeaders(token) });
const url = (key, extra = '') => `${panelUrl}/api/contacts/${encodeURIComponent(key)}/notice${extra}`;
const put = (key, body) => call(url(key), { method: 'PUT', ...auth(), body });
const del = (key, body) => call(url(key), { method: 'DELETE', ...auth(), body });
const read = (key) => call(url(key, '/read'), { method: 'POST', ...auth(), body: {} });
const get = (key) => call(url(key), auth());
const ficha = (key) => call(`${panelUrl}/api/contacts/${encodeURIComponent(key)}`, auth());
const painel = () => call(`${panelUrl}/api/whatsapp/conversations/${conversaId}/subscriber`, auth());
const diaDe = (dias) => new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10);
const auditoria = (action) => getDb()('audit_log').where({ action }).orderBy('id');

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(async () => {
    // Um cliente (ref 77) com dois contratos, e um cliente sem ref.
    contratoA = await tinsertReturningId('sgp_contacts', { contract: 'AV-1', client_name: 'Elane', client_ref: '77' });
    contratoB = await tinsertReturningId('sgp_contacts', { contract: 'AV-2', client_name: 'Elane', client_ref: '77' });
    avulso = await tinsertReturningId('sgp_contacts', { contract: 'AV-3', client_name: 'Outro' });
    const conta = await tinsertReturningId('whatsapp_accounts', { name: 'inst', base_url: 'https://evo.exemplo.test' });
    conversaId = await tinsertReturningId('wa_conversations', {
      account_id: conta, wa_phone_e164: '5593991230001', external_thread_id: 't-1', push_name: 'Elane',
      contract: 'AV-2', last_message_at: new Date()
    });
  });
});
after(async () => { await stopTestServers(); });

describe('noticeKeyOf', () => {
  it('uses the client when the row knows it, else the row', () => {
    assert.equal(noticeKeyOf({ id: 5, client_ref: '77' }), 'client:77');
    assert.equal(noticeKeyOf({ id: 5, client_ref: '' }), 'contact:5');
    assert.equal(noticeKeyOf({ id: null, contract: 'X' }), 'contract:X');
    assert.equal(noticeKeyOf(null), null);
  });
});

describe('aviso fixo', () => {
  it('exige sessão', async () => {
    assert.equal((await call(url('AV-1'))).status, 401);
    assert.equal((await call(url('AV-1'), { method: 'PUT', body: { message: 'x' } })).status, 401);
    assert.equal((await call(url('AV-1'), { method: 'DELETE' })).status, 401);
    assert.equal((await call(url('AV-1', '/read'), { method: 'POST' })).status, 401);
  });

  it('começa sem aviso', async () => {
    assert.equal((await get('AV-1')).body.data.notice, null);
    assert.equal((await ficha('AV-1')).body.data.notice, null);
    assert.equal((await read('AV-1')).status, 404);
    assert.equal((await del('AV-1')).status, 404);
  });

  it('cliente inexistente é 404', async () => {
    assert.equal((await put('NAO-EXISTE', { message: 'oi' })).status, 404);
    assert.equal((await get('NAO-EXISTE')).status, 404);
  });

  it('valida o corpo', async () => {
    const casos = [
      [{}, 'message_required'],
      [{ message: '   ' }, 'message_required'],
      [{ message: 42 }, 'message_required'],
      [{ message: 'x'.repeat(1001) }, 'message_too_long'],
      [{ message: 'oi', expiresAt: '2020-01-01' }, 'invalid_expiry'],
      [{ message: 'oi', expiresAt: '2099-02-30' }, 'invalid_expiry'],
      [{ message: 'oi', expiresAt: '15/01/2099' }, 'invalid_expiry'],
      [{ message: 'oi', showOnContact: false, showOnChat: false }, 'notice_no_target']
    ];
    for (const [body, code] of casos) {
      const res = await put('AV-1', body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 50));
      assert.equal(res.body.code, code);
      assert.equal(res.body.success, false);
    }
    assert.equal((await get('AV-1')).body.data.notice, null);
  });

  it('grava, devolve o formato combinado e o mesmo aviso aparece em todos os contratos do cliente', async () => {
    const res = await put('AV-1', { message: '  Viajando, volta dia 15  ', expiresAt: diaDe(3) });
    assert.equal(res.status, 200);
    const n = res.body.data.notice;
    assert.deepEqual(Object.keys(n).sort(), [
      'createdAt', 'createdBy', 'expiresAt', 'id', 'message', 'reads', 'showOnChat', 'showOnContact', 'updatedAt', 'updatedBy'
    ]);
    assert.equal(n.message, 'Viajando, volta dia 15');
    assert.equal(n.showOnContact, true);
    assert.equal(n.showOnChat, true);
    assert.equal(n.expiresAt, diaDe(3));
    assert.equal(n.createdBy, 'dona');
    assert.deepEqual(n.reads, []);
    assert.ok(!Number.isNaN(Date.parse(n.createdAt)));
    // O outro contrato do mesmo cliente, a chave `c:<id>` e a ficha veem o mesmo.
    for (const key of ['AV-2', `c:${contratoB}`, `c:${contratoA}`]) {
      assert.equal((await get(key)).body.data.notice.id, n.id, key);
      assert.equal((await ficha(key)).body.data.notice.message, 'Viajando, volta dia 15', key);
    }
    // Outro cliente não vê.
    assert.equal((await get('AV-3')).body.data.notice, null);
    assert.equal(today().length, 10);
  });

  it('registra a leitura (upsert por usuário) e a troca de texto apaga as leituras', async () => {
    const um = await read('AV-2');
    assert.equal(um.status, 200);
    assert.deepEqual(um.body.data.notice.reads.map((r) => r.by), ['dona']);
    assert.ok(!Number.isNaN(Date.parse(um.body.data.notice.reads[0].at)));
    await read('AV-1');
    assert.equal((await get('AV-1')).body.data.notice.reads.length, 1);

    // Só flags e validade: as leituras ficam.
    const flags = await put('AV-1', { message: 'Viajando, volta dia 15', showOnChat: false, expiresAt: diaDe(5) });
    assert.equal(flags.body.data.notice.reads.length, 1);
    assert.equal(flags.body.data.notice.showOnChat, false);
    // Texto novo: as leituras somem, o aviso continua o mesmo registro.
    const novo = await put('AV-1', { message: 'Viajando, volta dia 20', showOnChat: false });
    assert.equal(novo.body.data.notice.reads.length, 0);
    assert.equal(novo.body.data.notice.id, flags.body.data.notice.id);
    assert.equal(novo.body.data.notice.expiresAt, null);
    assert.equal((await getDb()('contact_notices').where({ notice_key: 'client:77' })).length, 1);
  });

  it('cada flag liga ou desliga o destino; a tela de edição vê sempre', async () => {
    await put('AV-1', { message: 'Só no chat', showOnContact: false });
    assert.equal((await ficha('AV-1')).body.data.notice, null);
    assert.equal((await get('AV-1')).body.data.notice.message, 'Só no chat');
    await put('AV-1', { message: 'Só na ficha', showOnChat: false });
    assert.equal((await ficha('AV-1')).body.data.notice.message, 'Só na ficha');
  });

  it('vencido some das leituras; o último dia ainda vale', async () => {
    await put('AV-3', { message: 'Vale hoje', expiresAt: today() });
    assert.equal((await get('AV-3')).body.data.notice.message, 'Vale hoje');
    await getDb()('contact_notices').where({ notice_key: `contact:${avulso}` }).update({ expires_at: diaDe(-2) });
    assert.equal((await get('AV-3')).body.data.notice, null);
    assert.equal((await ficha('AV-3')).body.data.notice, null);
    assert.equal((await read('AV-3')).status, 404);
    // Gravar de novo reaproveita a linha vencida.
    const novo = await put('AV-3', { message: 'De novo' });
    assert.equal(novo.status, 200);
    assert.equal((await getDb()('contact_notices').where({ notice_key: `contact:${avulso}` })).length, 1);
  });

  it('o painel da conversa leva o aviso do cliente ligado, só se showOnChat', async () => {
    await put('AV-1', { message: 'Cliente pediu para não cortar', showOnContact: false });
    const res = await painel();
    assert.equal(res.status, 200);
    assert.equal(res.body.data.notice.message, 'Cliente pediu para não cortar');
    assert.equal(res.body.data.notice.showOnChat, true);
    await put('AV-1', { message: 'Cliente pediu para não cortar', showOnChat: false });
    assert.equal((await painel()).body.data.notice, null);
    assert.equal(Boolean((await getDb()('contact_notices').where({ notice_key: 'client:77' }).first()).show_on_chat), false);
  });

  it('apaga com auditoria (resolvido ou não) e sem o texto na trilha', async () => {
    await put('AV-1', { message: 'Segredo do recado 123', showOnContact: true });
    const id = (await get('AV-1')).body.data.notice.id;
    const resolvido = await del('AV-2', { resolved: true });
    assert.equal(resolvido.status, 200);
    assert.equal(resolvido.body.data.notice, null);
    assert.equal((await get('AV-1')).body.data.notice, null);
    assert.equal((await getDb()('contact_notice_reads').where({ notice_id: id })).length, 0);
    assert.equal((await del('AV-1')).status, 404);

    await put('AV-1', { message: 'Outro' });
    assert.equal((await del('AV-1')).status, 200);

    assert.equal((await auditoria('contact_notice.resolved')).length, 1);
    assert.equal((await auditoria('contact_notice.deleted')).length, 1);
    const salvas = await auditoria('contact_notice.saved');
    assert.ok(salvas.length >= 5);
    assert.equal(salvas.at(-1).actor_username, 'dona');
    const tudo = JSON.stringify(await getDb()('audit_log').select('*'));
    assert.ok(!tudo.includes('Segredo do recado'));
  });
});

describe('LGPD: o aviso do cliente no dossiê e na exclusão', () => {
  it('entra no dossiê do assinante e sai na exclusão do art. 18', async () => {
    const { default: CustomerService } = await import('../src/services/customerService.js');
    const { default: CustomerDataExportService } = await import('../src/services/customerDataExportService.js');
    const { default: CustomerErasureService } = await import('../src/services/customerErasureService.js');
    const { alcanceDoAssinante } = await import('../src/services/customerDataExportService.js');
    const conta = await asTenant(() => CustomerService.ensureAccount({ _id: 'ONT-AVISO', softwareId: 'V1', pppoe: 'assinante-aviso' }));
    await asTenant(() => tinsertReturningId('sgp_links', {
      account_id: conta.id, device_id: 'ONT-AVISO', contract: 'AV-1', document: '52998224725', client_name: 'Elane'
    }));
    assert.equal((await put('AV-1', { message: 'Cliente viajando' })).status, 200);
    await read('AV-1');

    const dossie = await asTenant(() => CustomerDataExportService.build(conta.id));
    assert.equal(dossie.data.contact_notices.length, 1);
    assert.equal(dossie.data.contact_notices[0].message, 'Cliente viajando');
    assert.equal(dossie.data.contact_notice_reads.length, 1);

    const alcance = await asTenant(() => alcanceDoAssinante(conta));
    const { rowCounts } = await asTenant(() => CustomerErasureService.survey(conta));
    assert.equal(rowCounts.contact_notices, 1);
    assert.equal(rowCounts.contact_notice_reads, 1);
    await asTenant(() => CustomerErasureService.erase(conta, { alcance }));
    assert.equal((await getDb()('contact_notices').where({ notice_key: 'client:77' })).length, 0);
    assert.equal((await getDb()('contact_notice_reads')).length, 0);
  });
});
