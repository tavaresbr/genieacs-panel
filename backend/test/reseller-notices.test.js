import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const {
  asTenant, authHeaders, call, defaultTenantId, getDb, insertReturningId, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: WaDunningService } = await import('../src/services/waDunningService.js');
const { default: AddonService } = await import('../src/services/addonService.js');
const { default: BillingStatusService } = await import('../src/services/billingStatusService.js');
const { default: ResellerNoticeService } = await import('../src/services/resellerNoticeService.js');

/** Avisos à revenda por WhatsApp: comissão paga e cliente que atrasou. */

const DAY = 86_400_000;
const ymd = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
const PHONE = '5593991100001';
const janela = (closed) => ({
  timezone: 'America/Sao_Paulo',
  week: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, closed, open: '00:00', close: '23:59' }))
});
// Meio-dia de hoje em São Paulo (15h UTC): dentro de SEMPRE a qualquer hora que o teste rode.
const MEIO_DIA = new Date(new Date().setUTCHours(15, 0, 0, 0));
const passada = (opts = {}) => asTenant(() => ResellerNoticeService.latePass({ force: true, now: MEIO_DIA, ...opts }));
const vagas = (linkId) => getDb()('reseller_notices').where({ link_id: linkId });

let panelUrl;
let token;
let tenantId;
let seq = 0;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const messagesTo = async (phone) => {
  const convs = await getDb()('wa_conversations').where({ wa_phone_e164: phone }).select('id');
  if (!convs.length) return [];
  return getDb()('wa_messages').whereIn('conversation_id', convs.map((c) => c.id)).where({ is_note: false });
};

async function revenda(phone = PHONE) {
  seq += 1;
  const contract = `RVN-${seq}`;
  await insertReturningId('sgp_contacts', {
    tenant_id: tenantId, contract, client_name: 'MARIA DA REVENDA', state: 'active', document: String(10000000000 + seq),
    phone_e164: phone
  });
  const now = new Date();
  const id = await insertReturningId('reseller_accounts', {
    tenant_id: tenantId, contract, status: 'active', created_at: now, updated_at: now
  });
  return { id, contract };
}

async function cliente(resellerId, { late = 5, name = 'JOANA PEREIRA LIMA' } = {}) {
  seq += 1;
  const contract = `CLN-${seq}`;
  await insertReturningId('sgp_contacts', { tenant_id: tenantId, contract, client_name: name, state: 'active' });
  const linkId = await insertReturningId('reseller_links', {
    tenant_id: tenantId, reseller_id: resellerId, client_contract: contract,
    started_at: new Date(Date.now() - 30 * DAY), ends_at: new Date(Date.now() + 200 * DAY),
    commission_bp: 500, bonus_cents: 0, window_months: 12
  });
  await insertReturningId('sgp_billing_status', {
    tenant_id: tenantId, contract, oldest_due_date: ymd(-late), checked_at: new Date()
  });
  return { contract, linkId };
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  tenantId = await defaultTenantId();
  await asTenant(async () => {
    await WaDunningService.saveRule({ window: janela(false) });
    await WhatsAppConfigService.saveConfig({
      enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 600
    });
    await WhatsAppAccount.create({
      name: 'painel-cobranca', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected',
      is_default: true,
      ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
      ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
    });
  });
});

after(async () => {
  await stopTestServers();
});

describe('aviso de atraso', () => {
  it('a primeira varredura só registra a linha de base, sem mandar mensagem (nada de rajada ao ligar)', async () => {
    const phone = '5593991100009';
    const r = await revenda(phone);
    const c = await cliente(r.id);
    const first = await passada();
    assert.equal(first.notified, 0);
    assert.equal((await messagesTo(phone)).length, 0);
    assert.equal((await getDb()('reseller_notices').where({ link_id: c.linkId })).length, 1);
    assert.ok(await asTenant(() => Setting.getByKey('resellerNoticesSeeded')));
  });

  it('cliente já avisado nos últimos 30 dias não gera novo aviso, mesmo com outro vencimento mais antigo', async () => {
    const phone = '5593991100010';
    const r = await revenda(phone);
    const c = await cliente(r.id, { late: 8 });
    await getDb()('reseller_notices').insert({
      tenant_id: tenantId, reseller_id: r.id, link_id: c.linkId, kind: 'late', ref: ymd(-3), created_at: new Date(Date.now() - 5 * DAY)
    });
    const out = await passada();
    assert.equal(out.notified, 0);
    assert.equal((await messagesTo(phone)).length, 0);
  });

  it('avisa uma vez por atraso, junta os clientes numa mensagem e não repete na varredura seguinte', async () => {
    const r = await revenda();
    await cliente(r.id, { name: 'JOANA PEREIRA LIMA' });
    await cliente(r.id, { name: 'CARLOS ALBERTO SOUZA' });
    const first = await passada();
    assert.equal(first.notified, 1);
    const msgs = await messagesTo(PHONE);
    assert.equal(msgs.length, 1);
    assert.match(msgs[0].body, /Joana L\./);
    assert.match(msgs[0].body, /Carlos S\./);
    assert.ok(!/@|CLN-|RVN-/.test(msgs[0].body));
    const again = await passada();
    assert.equal(again.notified, 0);
    assert.equal((await messagesTo(PHONE)).length, 1);
  });

  it('desligado em Configurações não envia; sem número, devolve a vaga para tentar depois', async () => {
    const semFone = await revenda('');
    const c = await cliente(semFone.id);
    await asTenant(() => Setting.upsert('resellerNotices', 'false'));
    const off = await passada();
    assert.equal(off.ran, false);
    await asTenant(() => Setting.upsert('resellerNotices', 'true'));
    const semNumero = await passada();
    assert.equal(semNumero.notified, 0);
    assert.equal((await getDb()('reseller_notices').where({ link_id: c.linkId })).length, 0);
  });

  it('respeita quem pediu para não receber', async () => {
    const phone = '5593991100002';
    const r = await revenda(phone);
    await cliente(r.id);
    await asTenant(() => WaOptOut.record({ waPhone: phone, origin: 'customer', reasonText: 'sair' }));
    const out = await passada();
    assert.equal((await messagesTo(phone)).length, 0, JSON.stringify(out));
  });
});

describe('aviso de comissão paga', () => {
  it('o acerto avisa a revenda, sem dados do cliente, e aviso desligado não envia', async () => {
    const phone = '5593991100003';
    const r = await revenda(phone);
    const c = await cliente(r.id);
    await getDb()('reseller_ledger').insert({
      tenant_id: tenantId, reseller_id: r.id, link_id: c.linkId, kind: 'commission', invoice_key: 'k1',
      amount_cents: 12345, status: 'accrued', created_at: new Date()
    });
    const pay = await api(`/resellers/${r.id}/pay`, { method: 'POST', body: { expectedCents: 12345 } });
    assert.equal(pay.status, 200, JSON.stringify(pay.body));
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    const msgs = await messagesTo(phone);
    assert.equal(msgs.length, 1);
    assert.match(msgs[0].body, /123,45/);

    await asTenant(() => Setting.upsert('resellerNotices', 'false'));
    const none = await asTenant(() => ResellerNoticeService.commissionPaid({ contract: r.contract }, { paidCents: 500, count: 1 }));
    assert.equal(none, false);
    await asTenant(() => Setting.upsert('resellerNotices', 'true'));
  });
});

describe('travas dos avisos à revenda', () => {
  it('sem o complemento de WhatsApp nada sai e nenhuma vaga é reservada', async () => {
    const phone = '5593991100020';
    const r = await revenda(phone);
    const c = await cliente(r.id);
    const real = AddonService.allows;
    AddonService.allows = async (feature) => (feature === 'whatsapp' ? false : real.call(AddonService, feature));
    try {
      const late = await passada();
      assert.equal(late.notified, 0);
      const paid = await asTenant(() => ResellerNoticeService.commissionPaid({ contract: r.contract }, { paidCents: 500, count: 1 }));
      assert.equal(paid, false);
    } finally {
      AddonService.allows = real;
    }
    assert.equal((await messagesTo(phone)).length, 0);
    assert.equal((await vagas(c.linkId)).length, 0);
    await passada();
    assert.equal((await messagesTo(phone)).length, 1);
  });

  it('fora da janela não envia nem gasta o intervalo de 6 h; quando abre, a passada seguinte envia', async () => {
    const phone = '5593991100021';
    const r = await revenda(phone);
    const c = await cliente(r.id);
    // Um dia à frente: os testes anteriores já gastaram o intervalo de hoje.
    const now = new Date(MEIO_DIA.getTime() + DAY);
    await asTenant(() => WaDunningService.saveRule({ window: janela(true) }));
    try {
      const fechada = await asTenant(() => ResellerNoticeService.latePass({ now }));
      assert.equal(fechada.ran, false);
      assert.equal((await passada()).ran, false, 'force não pula a janela');
      assert.equal((await messagesTo(phone)).length, 0);
      assert.equal((await vagas(c.linkId)).length, 0);
    } finally {
      await asTenant(() => WaDunningService.saveRule({ window: janela(false) }));
    }
    const aberta = await asTenant(() => ResellerNoticeService.latePass({ now: new Date(now.getTime() + 60_000) }));
    assert.equal(aberta.ran, true);
    assert.equal((await messagesTo(phone)).length, 1);
  });

  it('o "não perturbe" que vale é o de cobrança, não o de promoção', async () => {
    const soPromo = '5593991100022';
    const semCobranca = '5593991100023';
    const a = await revenda(soPromo);
    const b = await revenda(semCobranca);
    await cliente(a.id);
    await cliente(b.id);
    await asTenant(() => WaOptOut.record({ waPhone: soPromo, origin: 'operator', categories: ['marketing'] }));
    await asTenant(() => WaOptOut.record({ waPhone: semCobranca, origin: 'operator', categories: ['billing'] }));
    await passada();
    const msgs = await messagesTo(soPromo);
    assert.equal(msgs.length, 1);
    assert.ok(msgs[0].billing);
    assert.equal((await messagesTo(semCobranca)).length, 0);
  });

  it('o nome do cliente é o que o operador editou na ficha', async () => {
    const phone = '5593991100024';
    const r = await revenda(phone);
    const c = await cliente(r.id, { name: 'NOME DO SGP' });
    await getDb()('sgp_clients').insert({
      tenant_id: tenantId, sgp_client_id: 'ed-1', overrides: JSON.stringify({ name: { value: 'Roberta Nunes Alves' } }),
      created_at: new Date(), updated_at: new Date()
    });
    await getDb()('sgp_contacts').where({ contract: c.contract }).update({ client_ref: 'ed-1' });
    await passada();
    const [msg] = await messagesTo(phone);
    assert.match(msg.body, /Roberta A\./);
    assert.doesNotMatch(msg.body, /Nome/i);
  });

  it('número oficial fora da janela de 24 h: a vaga fica, sem repetir a cada varredura, com um só aviso no log', async () => {
    const conta = await getDb()('whatsapp_accounts').where({ purpose: 'billing' }).first();
    const a = await revenda('5593991100025');
    const b = await revenda('5593991100026');
    const ca = await cliente(a.id);
    const cb = await cliente(b.id);
    const logs = [];
    const realWarn = console.warn;
    await getDb()('whatsapp_accounts').where({ id: conta.id }).update({ integration: 'cloud' });
    try {
      console.warn = (line) => logs.push(String(line));
      const first = await passada();
      assert.equal(first.notified, 0);
      const vagaA = await vagas(ca.linkId);
      assert.equal(vagaA.length, 1);
      assert.equal((await vagas(cb.linkId)).length, 1);
      assert.equal(logs.filter((l) => l.includes('aviso de atraso')).length, 1, logs.join('\n'));
      logs.length = 0;
      await passada();
      assert.equal((await vagas(ca.linkId))[0].id, vagaA[0].id);
      assert.equal(logs.filter((l) => l.includes('aviso de atraso')).length, 0, logs.join('\n'));
    } finally {
      console.warn = realWarn;
      await getDb()('whatsapp_accounts').where({ id: conta.id }).update({ integration: conta.integration });
    }
    assert.equal((await messagesTo('5593991100025')).length, 0);
  });

  it('revenda que falha na linha de base a refaz em silêncio, sem rajada e sem calar as outras', async () => {
    await asTenant(async () => {
      await Setting.delete('resellerNoticesSeeded');
      await Setting.delete('resellerNoticesUnseeded');
    });
    const phoneFalha = '5593991100027';
    const phoneOk = '5593991100028';
    const falha = await revenda(phoneFalha);
    const ok = await revenda(phoneOk);
    const antigo = await cliente(falha.id);
    const realForContracts = BillingStatusService.forContracts;
    BillingStatusService.forContracts = async (contracts, now) => {
      if (contracts.includes(antigo.contract)) throw new Error('SGP fora');
      return realForContracts.call(BillingStatusService, contracts, now);
    };
    try {
      await passada();
      await cliente(ok.id);
      await passada();
      assert.equal((await messagesTo(phoneOk)).length, 1, 'quem não falhou segue recebendo');
    } finally {
      BillingStatusService.forContracts = realForContracts;
    }
    const recuperada = await passada();
    assert.equal(recuperada.notified, 0);
    assert.equal((await messagesTo(phoneFalha)).length, 0);
    assert.equal((await vagas(antigo.linkId)).length, 1);
    await cliente(falha.id);
    await passada();
    assert.equal((await messagesTo(phoneFalha)).length, 1);
  });

  it('revenda inativa na linha de base: ao ser ativada, a primeira passada é silenciosa', async () => {
    await asTenant(async () => {
      await Setting.delete('resellerNoticesSeeded');
      await Setting.delete('resellerNoticesUnseeded');
    });
    const phone = '5593991100029';
    const r = await revenda(phone);
    const antigo = await cliente(r.id, { late: 90 });
    await getDb()('reseller_accounts').where({ id: r.id }).update({ status: 'inactive' });
    await passada();
    assert.equal((await vagas(antigo.linkId)).length, 0);
    await getDb()('reseller_accounts').where({ id: r.id }).update({ status: 'active' });
    const primeira = await passada();
    assert.equal(primeira.notified, 0);
    assert.equal((await messagesTo(phone)).length, 0);
    assert.equal((await vagas(antigo.linkId)).length, 1);
    await cliente(r.id, { name: 'PEDRO NOVO ATRASO' });
    await passada();
    const [msg, ...resto] = await messagesTo(phone);
    assert.equal(resto.length, 0);
    assert.match(msg.body, /Pedro A\./);
    assert.doesNotMatch(msg.body, /Joana/);
  });
});
