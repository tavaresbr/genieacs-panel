import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// Os tetos por endereço são multiplicados só aqui; só vale com APP_ENV=test.
process.env.APP_ENV = 'test';
process.env.RATE_LIMIT_SCALE = '10';

const { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { uploadSet } = await import('./helpers/referralAttachments.js');
const { signReferralToken } = await import('../src/services/customerReferralService.js');

/**
 * O cadastro completo de um telefone que já está na lista, o do próprio dono do
 * link e o "Cadastrar cliente" (`cadastro`): o que é guardado e o que se diz.
 */
let panelUrl; let portalUrl; let alfa; let token;
const enviar = (payload) => call(`${portalUrl}/api/customer/referral`, { method: 'POST', body: payload });
const DONO = '5593991110555';
let seq = 0;
const fone = () => { seq += 1; return `(93) 99555-${String(1000 + seq)}`; };
const digitos = (value) => `55${value.replace(/\D/g, '')}`;
const ficha = { document: '529.982.247-25', zip: '68040-000', street: 'Rua das Palmeiras', number: '120', neighborhood: 'Centro', city: 'Santarém', state: 'pa', consent: true };
const indicacoes = (phone) => getDb()('customer_referrals').where({ phone_e164: digitos(phone) }).orderBy('id');
const anexosDe = (id) => getDb()('referral_attachments').where({ referral_id: id });
const soltos = async () => Number((await getDb()('referral_attachments').whereNull('referral_id').count({ n: '*' }))[0].n);

/** O envio completo pelo link do cliente 555 (ou pelo formulário geral, com `referrerPhone`). */
async function completo(phone, extra = {}, { geral = null } = {}) {
  const t = geral ? undefined : signReferralToken(alfa, '555');
  const attachments = await uploadSet(portalUrl, t ? { t } : {});
  const quem = geral ? { referrerName: 'Outro Nome', referrerPhone: geral } : { t };
  return enviar({ ...quem, name: 'Nome Do Cadastro', phone, ...ficha, attachments, ...extra });
}
const simples = (phone, { geral = null } = {}) => enviar(geral
  ? { referrerName: 'Carlos Lima', referrerPhone: geral, name: 'Ana Simples', phone }
  : { t: signReferralToken(alfa, '555'), name: 'Ana Simples', phone });

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  await getDb()('sgp_contacts').insert({ tenant_id: alfa, contract: '555', client_name: 'JOÃO SILVA', phone_e164: DONO, state: 'active' });
});
after(async () => { await stopTestServers(); });
// Os tetos diários por link não são o assunto daqui.
beforeEach(async () => { await getDb()('customer_referrals').update({ created_at: new Date('2020-01-01T00:00:00Z') }); });

describe('cadastro completo de quem já está na lista do link', () => {
  it('completa a indicação simples e prende os anexos nela', async () => {
    const phone = fone();
    assert.equal((await simples(phone)).status, 201);
    const r = await completo(phone);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data, { created: false, stored: true });
    const rows = await indicacoes(phone);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Ana Simples', 'quem é a pessoa não muda');
    assert.ok(rows[0].signup_at);
    assert.equal(rows[0].document_last4, '4725');
    assert.equal(rows[0].street, 'Rua das Palmeiras');
    assert.equal(rows[0].neighborhood, 'Centro');
    assert.equal((await anexosDe(rows[0].id)).length, 3);
  });

  it('a que já tem cadastro fica como está e a resposta diz que nada foi guardado', async () => {
    const phone = fone();
    assert.equal((await completo(phone)).status, 201);
    const [antes] = await indicacoes(phone);
    const r = await completo(phone, { street: 'Outra Rua' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { created: false, stored: false });
    const rows = await indicacoes(phone);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].street, antes.street);
    assert.equal((await anexosDe(antes.id)).length, 3);
  });

  it('a perdida não é reaberta nem sobrescrita', async () => {
    const phone = fone();
    await simples(phone);
    const [row] = await indicacoes(phone);
    await getDb()('customer_referrals').where({ id: row.id }).update({ status: 'lost' });
    assert.deepEqual((await completo(phone)).body.data, { created: false, stored: false });
    assert.equal((await indicacoes(phone))[0].signup_at, null);
  });

  it('cadastro inválido não completa nada', async () => {
    const phone = fone();
    await simples(phone);
    const r = await completo(phone, { consent: false });
    assert.equal(r.status, 400);
    assert.equal((await indicacoes(phone))[0].signup_at, null);
  });

  it('o formulário simples repetido continua como antes', async () => {
    const phone = fone();
    await simples(phone);
    const r = await simples(phone);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { created: false });
  });
});

describe('formulário geral', () => {
  const EU = '(93) 98888-1111';
  const OUTRA = '(93) 98888-2222';

  it('quem indicou completa a própria indicação', async () => {
    const phone = fone();
    assert.equal((await simples(phone, { geral: EU })).status, 201);
    assert.deepEqual((await completo(phone, {}, { geral: EU })).body.data, { created: false, stored: true });
    assert.equal((await indicacoes(phone)).length, 1);
  });

  it('outro indicador não altera a de ninguém: ganha a própria, com a resposta de um cadastro novo', async () => {
    const phone = fone();
    await simples(phone, { geral: EU });
    const [primeira] = await indicacoes(phone);
    const r = await completo(phone, {}, { geral: OUTRA });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data, { created: true });
    const rows = await indicacoes(phone);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], primeira);
    assert.equal(rows[1].referrer_phone_e164, digitos(OUTRA));
    assert.equal((await anexosDe(rows[1].id)).length, 3);
    // O mesmo de novo cai na dele, não numa terceira.
    assert.deepEqual((await completo(phone, {}, { geral: OUTRA })).body.data, { created: false, stored: false });
    assert.equal((await indicacoes(phone)).length, 2);
  });
});

describe('o telefone do próprio dono do link', () => {
  it('com o cadastro completo: recusa às claras e não guarda nada', async () => {
    const r = await completo('(93) 99111-0555');
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'own_phone');
    assert.ok(r.body.message);
    assert.equal((await indicacoes('(93) 99111-0555')).length, 0);
    assert.ok(await soltos() >= 3, 'os anexos seguem soltos, para corrigir o telefone e reenviar');
  });

  it('sem os anexos a resposta não revela nada sobre o telefone', async () => {
    const t = signReferralToken(alfa, '555');
    const r = await enviar({ t, name: 'Nome', phone: '(93) 99111-0555', ...ficha });
    assert.equal(r.body.code, 'attachments_required');
  });

  it('o formulário simples responde como antes', async () => {
    const r = await simples('(93) 99111-0555');
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.data, { created: true });
    assert.equal((await indicacoes('(93) 99111-0555')).length, 0);
  });
});

describe('"Cadastrar cliente" (cadastro) exige o cadastro inteiro no servidor', () => {
  it('sem documento, número ou bairro: 400 signup_required e nada é criado', async () => {
    for (const falta of ['document', 'number', 'neighborhood']) {
      const phone = fone();
      const r = await completo(phone, { cadastro: true, [falta]: '' });
      assert.equal(r.status, 400, falta);
      assert.equal(r.body.code, 'signup_required');
      assert.equal((await indicacoes(phone)).length, 0);
    }
  });

  it('sem os anexos: 400; completo: 201', async () => {
    const phone = fone();
    const t = signReferralToken(alfa, '555');
    const sem = await enviar({ t, name: 'Sem Anexos', phone, ...ficha, cadastro: true });
    assert.equal(sem.body.code, 'attachments_required');
    assert.equal((await completo(phone, { cadastro: true })).status, 201);
  });

  it('o link público simples não muda', async () => {
    assert.equal((await simples(fone())).status, 201);
  });
});

describe('o preço oferecido fica registrado', () => {
  it('guarda preço e desconto do catálogo da cidade, e o painel os recebe', async () => {
    const api = (rota, body) => call(`${panelUrl}/api${rota}`, { method: 'PUT', headers: authHeaders(token), body });
    assert.equal((await api('/sgp/config', { preRegPlans: [{ id: 10, name: '300 MEGA' }] })).status, 200);
    const catalogo = await api('/whatsapp/referrals/plan-catalog', {
      cities: [{ name: 'Santarém', plans: [{ planId: '10', label: '300 Mega', description: 'Fibra', priceCents: 9990, discountCents: 1000, featured: false }] }]
    });
    assert.equal(catalogo.status, 200, JSON.stringify(catalogo.body));
    const { default: CustomerReferralService } = await import('../src/services/customerReferralService.js');
    const phone = fone();
    const r = await completo(phone, { planId: '10' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [row] = await indicacoes(phone);
    assert.equal(row.plan_price_cents, 9990);
    assert.equal(row.plan_discount_cents, 1000);
    const lista = await asTenant(() => CustomerReferralService.list());
    const item = lista.referrals.find((x) => x.id === Number(row.id));
    assert.deepEqual([item.planPriceCents, item.planDiscountCents], [9990, 1000]);
  });
});
