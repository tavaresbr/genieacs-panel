import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const {
  asTenant, authHeaders, call, defaultTenantId, getDb, insertReturningId, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: ResellerNoticeService } = await import('../src/services/resellerNoticeService.js');

/** Avisos à revenda por WhatsApp: comissão paga e cliente que atrasou. */

const DAY = 86_400_000;
const ymd = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
const PHONE = '5593991100001';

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
    const first = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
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
    const out = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
    assert.equal(out.notified, 0);
    assert.equal((await messagesTo(phone)).length, 0);
  });

  it('avisa uma vez por atraso, junta os clientes numa mensagem e não repete na varredura seguinte', async () => {
    const r = await revenda();
    await cliente(r.id, { name: 'JOANA PEREIRA LIMA' });
    await cliente(r.id, { name: 'CARLOS ALBERTO SOUZA' });
    const first = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
    assert.equal(first.notified, 1);
    const msgs = await messagesTo(PHONE);
    assert.equal(msgs.length, 1);
    assert.match(msgs[0].body, /Joana L\./);
    assert.match(msgs[0].body, /Carlos S\./);
    assert.ok(!/@|CLN-|RVN-/.test(msgs[0].body));
    const again = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
    assert.equal(again.notified, 0);
    assert.equal((await messagesTo(PHONE)).length, 1);
  });

  it('desligado em Configurações não envia; sem número, devolve a vaga para tentar depois', async () => {
    const semFone = await revenda('');
    const c = await cliente(semFone.id);
    await asTenant(() => Setting.upsert('resellerNotices', 'false'));
    const off = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
    assert.equal(off.ran, false);
    await asTenant(() => Setting.upsert('resellerNotices', 'true'));
    const semNumero = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
    assert.equal(semNumero.notified, 0);
    assert.equal((await getDb()('reseller_notices').where({ link_id: c.linkId })).length, 0);
  });

  it('respeita quem pediu para não receber', async () => {
    const phone = '5593991100002';
    const r = await revenda(phone);
    await cliente(r.id);
    await asTenant(() => WaOptOut.record({ waPhone: phone, origin: 'customer', reasonText: 'sair' }));
    const out = await asTenant(() => ResellerNoticeService.latePass({ force: true }));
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
