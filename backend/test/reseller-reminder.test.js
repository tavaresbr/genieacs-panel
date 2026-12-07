import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const {
  asTenant, authHeaders, call, defaultTenantId, getDb, insertReturningId, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');
const { default: WhatsAppConfigService, WaError } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');
const { default: WaDunningService } = await import('../src/services/waDunningService.js');
const { default: ResellerReminderService, REMIND_INTERVAL_MS } = await import('../src/services/resellerReminderService.js');

/**
 * "Lembrar cliente": a revenda toca num cliente atrasado dela e o cliente recebe,
 * na hora, o modelo do provedor pelo número do provedor. O que se prova: cada
 * recusa (409 com código), o limite de 7 dias, a trava da régua automática, que
 * dois toques simultâneos mandam uma mensagem só, o respeito ao não-perturbe,
 * o isolamento entre provedores e que a resposta nunca leva telefone nem contrato.
 */

const DAY = 86_400_000;
const SEMPRE = {
  timezone: 'America/Sao_Paulo',
  week: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, closed: false, open: '00:00', close: '23:59' }))
};
const FECHADA = {
  timezone: 'America/Sao_Paulo',
  week: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, closed: true, open: '08:00', close: '20:00' }))
};
const MODELO = 'Olá {{nome}}, sua fatura de {{valor}} venceu em {{vencimento}}. Qualquer dúvida, fale com a gente.';
const ymd = (offsetDays, base = Date.now()) => new Date(base + offsetDays * DAY).toISOString().slice(0, 10);

let panelUrl;
let portalUrl;
let token;
let tenantId;
let resellerId;
let otherResellerId;
let templateId;
let account;
let stub = async () => ({ invoices: [] });
const listReal = SgpService.listInvoices;
const sessions = {};
let seq = 0;

const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });

/** Um cliente vinculado à revenda, com fatura vencida há `late` dias (ou a vencer, se negativo). */
async function cliente(resellerOf, { late = 5, name = 'JOANA PEREIRA LIMA', phone = true, endsInDays = 200, billing = true } = {}) {
  seq += 1;
  const contract = `CLI-${seq}`;
  await insertReturningId('sgp_contacts', {
    tenant_id: tenantId, contract, client_name: name, state: 'active',
    phone_e164: phone ? `55939911${String(20000 + seq).slice(1)}` : null
  });
  const linkId = await insertReturningId('reseller_links', {
    tenant_id: tenantId, reseller_id: resellerOf, client_contract: contract,
    started_at: new Date(Date.now() - 30 * DAY), ends_at: new Date(Date.now() + endsInDays * DAY),
    commission_bp: 500, bonus_cents: 0, window_months: 12
  });
  if (billing) {
    await insertReturningId('sgp_billing_status', {
      tenant_id: tenantId, contract, oldest_due_date: ymd(-late), checked_at: new Date()
    });
  }
  return { contract, linkId, phone: phone ? `55939911${String(20000 + seq).slice(1)}` : null };
}

const faturas = (contract, due) => ({ invoices: [{ id: `T-${contract}`, amount: 89.9, dueDate: due, paid: false }] });
const remind = (linkId, extra = {}) => asTenant(() => ResellerReminderService.remind({ resellerId, linkId, ...extra }));
async function refused(promise) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof WaError, `esperava recusa, veio ${error?.stack}`);
    return error;
  }
  return assert.fail('esperava recusa e o lembrete saiu');
}
const reminders = (linkId) => getDb()('reseller_reminders').where({ link_id: linkId }).orderBy('id');
const messagesTo = async (phone) => {
  const convs = await getDb()('wa_conversations').where({ wa_phone_e164: phone }).select('id');
  if (!convs.length) return [];
  return getDb()('wa_messages').whereIn('conversation_id', convs.map((c) => c.id)).where({ is_note: false });
};
const notesTo = async (phone) => {
  const convs = await getDb()('wa_conversations').where({ wa_phone_e164: phone }).select('id');
  if (!convs.length) return [];
  return getDb()('wa_messages').whereIn('conversation_id', convs.map((c) => c.id)).where({ is_note: true });
};

async function entrar(customerId, deviceId, contract, n) {
  const created = await CustomerPortalPasswordService.createRecord();
  await getDb()('customer_accounts').insert({
    tenant_id: tenantId, customer_id: customerId, device_id: deviceId, identity_hash: String(n).padEnd(64, '0'),
    software_id: 'V1', pppoe_username: `u${n}@isp`, active: true, ...created.record
  });
  await getDb()('sgp_links').insert({ tenant_id: tenantId, device_id: deviceId, contract, client_name: 'Sessão', state: 'active' });
  const login = await call(`${portalUrl}/api/customer/login`, { method: 'POST', body: { customerId, password: created.password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
}
const portal = (cookie, rota, options = {}) => call(`${portalUrl}/api/customer${rota}`, { headers: cookie ? { Cookie: cookie } : {}, ...options });

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  tenantId = await defaultTenantId();
  SgpService.listInvoices = (args) => stub(args);
  stub = async ({ contract }) => faturas(contract, ymd(-5));

  await asTenant(async () => {
    await WhatsAppConfigService.saveConfig({
      enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 600
    });
    account = await WhatsAppAccount.create({
      name: 'painel-cobranca', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected',
      is_default: true,
      ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
      ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
    });
    await WaDunningService.saveRule({ window: SEMPRE });
  });
  const tpl = await api('/templates', { method: 'POST', body: { name: 'lembrete da revenda', body: MODELO, category: 'cobranca' } });
  assert.equal(tpl.status, 201, JSON.stringify(tpl.body));
  templateId = tpl.body.data.id;

  const now = new Date();
  resellerId = await insertReturningId('reseller_accounts', {
    tenant_id: tenantId, contract: 'RV-1', status: 'active', created_at: now, updated_at: now
  });
  otherResellerId = await insertReturningId('reseller_accounts', {
    tenant_id: tenantId, contract: 'RV-2', status: 'active', created_at: now, updated_at: now
  });
  sessions.rev = await entrar('CSG-RMDREV1-111111', 'dev-rmd-rev', 'RV-1', 1);
  sessions.plain = await entrar('CSG-RMDPLN1-222222', 'dev-rmd-pln', 'PLAIN-1', 2);
});

after(async () => {
  SgpService.listInvoices = listReal;
  await stopTestServers();
});

describe('o modelo de lembrete nos padrões', () => {
  it('sem modelo escolhido nada sai; escolher exige modelo ativo', async () => {
    const lista = await api('/resellers');
    assert.equal(lista.body.data.defaults.reminderTemplateId, null);
    const c = await cliente(resellerId);
    assert.equal((await refused(remind(c.linkId))).code, 'no_template');

    const body = { bonusCents: 100, commissionBp: 500, windowMonths: 12 };
    for (const bad of [99999, 'abc', 1.5, 0, -1, true]) {
      const r = await api('/resellers/defaults', { method: 'PUT', body: { ...body, reminderTemplateId: bad } });
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.body.code, 'invalid_reminder_template');
    }
    const inativo = await api('/templates', { method: 'POST', body: { name: 'inativo', body: 'Oi {{nome}}', category: 'cobranca' } });
    await asTenant(() => getDb()('wa_templates').where({ id: inativo.body.data.id }).update({ active: false }));
    assert.equal((await api('/resellers/defaults', { method: 'PUT', body: { ...body, reminderTemplateId: inativo.body.data.id } })).status, 400);

    const ok = await api('/resellers/defaults', { method: 'PUT', body: { ...body, reminderTemplateId: templateId } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.defaults.reminderTemplateId, templateId);
    assert.equal((await api('/resellers')).body.data.defaults.reminderTemplateId, templateId);
    // Ausente mantém; null tira.
    await api('/resellers/defaults', { method: 'PUT', body });
    assert.equal((await api('/resellers')).body.data.defaults.reminderTemplateId, templateId);
    await api('/resellers/defaults', { method: 'PUT', body: { ...body, reminderTemplateId: null } });
    assert.equal((await api('/resellers')).body.data.defaults.reminderTemplateId, null);
    await api('/resellers/defaults', { method: 'PUT', body: { ...body, reminderTemplateId: templateId } });
  });

  it('um modelo apagado ou desativado depois volta a ser no_template', async () => {
    const c = await cliente(resellerId);
    await asTenant(() => getDb()('wa_templates').where({ id: templateId }).update({ active: false }));
    assert.equal((await refused(remind(c.linkId))).code, 'no_template');
    await asTenant(() => getDb()('wa_templates').where({ id: templateId }).update({ active: true }));
  });
});

describe('quem pode lembrar', () => {
  it('só os vínculos da própria revenda; id torto ou de outra revenda é 404', async () => {
    const dela = await cliente(otherResellerId);
    for (const id of [dela.linkId, 987654, 'abc', '', null, '1; drop']) {
      const e = await refused(remind(id));
      assert.equal(e.code, 'link_not_found', String(id));
      assert.equal(e.status, 404);
    }
    assert.equal((await reminders(dela.linkId)).length, 0);
  });
});

describe('recusas', () => {
  it('not_late: em dia, sem foto financeira, vínculo encerrado, e fatura que o SGP já não tem em aberto', async () => {
    const emDia = await cliente(resellerId, { late: -5 });
    const semFoto = await cliente(resellerId, { billing: false });
    const encerrado = await cliente(resellerId, { endsInDays: -1 });
    const paga = await cliente(resellerId);
    const outraFatura = await cliente(resellerId);
    const previous = stub;
    stub = async ({ contract }) => {
      if (contract === paga.contract) return { invoices: [] };
      if (contract === outraFatura.contract) return faturas(contract, ymd(20));
      return previous({ contract });
    };
    try {
      for (const c of [emDia, semFoto, encerrado, paga, outraFatura]) {
        const e = await refused(remind(c.linkId));
        assert.equal(e.code, 'not_late', c.contract);
        assert.equal(e.status, 409);
        assert.equal((await reminders(c.linkId)).length, 0);
        assert.deepEqual(await messagesTo(c.phone), []);
      }
    } finally {
      stub = previous;
    }
  });

  it('too_soon vem antes do SGP: toque repetido dentro de 7 dias não chama o SGP', async () => {
    const c = await cliente(resellerId);
    await remind(c.linkId);
    const previous = stub;
    let calls = 0;
    stub = async (args) => { calls += 1; return previous(args); };
    try {
      const e = await refused(remind(c.linkId));
      assert.equal(e.code, 'too_soon');
      assert.ok(e.details.nextRemindAt);
    } finally {
      stub = previous;
    }
    assert.equal(calls, 0);
  });

  it('SGP fora do ar: 502 sgp_unavailable e nada gravado', async () => {
    const c = await cliente(resellerId);
    const previous = stub;
    stub = async () => { throw new Error('SGP fora do ar'); };
    try {
      const e = await refused(remind(c.linkId));
      assert.equal(e.code, 'sgp_unavailable');
      assert.equal(e.status, 502);
    } finally {
      stub = previous;
    }
    assert.equal((await reminders(c.linkId)).length, 0);
  });

  it('dunning_recent: a régua cobrou o contrato nos últimos 3 dias; com mais de 3 dias, ou pulada, não vale', async () => {
    const c = await cliente(resellerId);
    const regua = (created, extra = {}) => insertReturningId('wa_dunning_sends', {
      tenant_id: tenantId, kind: 'step', step_offset: 1, contract: c.contract, invoice_key: `T-${c.contract}`,
      status: 'queued', created_at: created, updated_at: created, ...extra
    });
    const antiga = await regua(new Date(Date.now() - 4 * DAY));
    await regua(new Date(Date.now() - DAY), { step_offset: 2, status: 'skipped', reason: 'optOut' });
    await regua(new Date(Date.now() - DAY), { step_offset: 3, kind: 'thanks' });
    const recente = await regua(new Date(Date.now() - 2 * DAY), { step_offset: 4 });
    const e = await refused(remind(c.linkId));
    assert.equal(e.code, 'dunning_recent');
    assert.equal(e.status, 409);
    assert.equal((await reminders(c.linkId)).length, 0);
    assert.deepEqual(await messagesTo(c.phone), []);
    await getDb()('wa_dunning_sends').where({ id: recente }).update({ created_at: new Date(Date.now() - 4 * DAY) });
    assert.ok(antiga);
    assert.deepEqual(Object.keys(await remind(c.linkId)), ['nextRemindAt']);
  });

  it('outside_hours: fora da janela da régua não sai; dentro, sai', async () => {
    const c = await cliente(resellerId);
    await asTenant(() => WaDunningService.saveRule({ window: FECHADA }));
    try {
      const e = await refused(remind(c.linkId));
      assert.equal(e.code, 'outside_hours');
      assert.equal(e.status, 409);
    } finally {
      await asTenant(() => WaDunningService.saveRule({ window: SEMPRE }));
    }
    assert.equal((await reminders(c.linkId)).length, 0);
    await remind(c.linkId);
    assert.equal((await reminders(c.linkId)).length, 1);
  });

  it('cannot_send: não-perturbe, sem telefone, modelo incompleto, sem conta; sempre a mesma resposta genérica', async () => {
    const optOut = await cliente(resellerId);
    const semFone = await cliente(resellerId, { phone: false });
    const semNome = await cliente(resellerId, { name: null });
    const semConta = await cliente(resellerId);
    await asTenant(() => WaOptOut.record({ waPhone: optOut.phone, origin: 'customer' }));

    const erros = [];
    for (const c of [optOut, semFone, semNome]) {
      const e = await refused(remind(c.linkId));
      assert.equal(e.code, 'cannot_send', c.contract);
      assert.equal(e.status, 409);
      erros.push(e.translationKey);
      assert.equal((await reminders(c.linkId)).length, 0);
      if (c.phone) assert.deepEqual(await messagesTo(c.phone), [], 'nada na fila de quem pediu silêncio');
    }
    await getDb()('whatsapp_accounts').where({ id: account.id }).update({ status: 'disconnected' });
    try {
      const e = await refused(remind(semConta.linkId));
      assert.equal(e.code, 'cannot_send');
      erros.push(e.translationKey);
    } finally {
      await getDb()('whatsapp_accounts').where({ id: account.id }).update({ status: 'connected' });
    }
    assert.equal(new Set(erros).size, 1, 'a mesma mensagem: não revela a escolha do cliente');
  });
});

describe('pausa da régua, nota interna e botão', () => {
  it('contrato com a régua pausada: cannot_send, sem linha e sem mensagem', async () => {
    const c = await cliente(resellerId);
    await asTenant(() => WaDunningService.pause({ contract: c.contract, until: new Date(Date.now() + 5 * DAY), reason: 'receipt' }));
    const e = await refused(remind(c.linkId));
    assert.equal(e.code, 'cannot_send');
    assert.equal((await reminders(c.linkId)).length, 0);
    assert.deepEqual(await messagesTo(c.phone), []);
  });

  it('deixa nota interna na conversa com o nome da revenda, sem telefone', async () => {
    const c = await cliente(resellerId);
    await remind(c.linkId);
    const notes = await notesTo(c.phone);
    assert.equal(notes.length, 1);
    assert.match(notes[0].body, /revenda/i);
    assert.ok(!notes[0].body.includes(c.phone));
    // A nota não é atendimento humano: a conversa segue sem `engaged_at`.
    const conversation = await getDb()('wa_conversations').where({ id: notes[0].conversation_id }).first();
    assert.equal(conversation.engaged_at, null);
  });

  it('se a nota falha, a linha segue queued e não há reenvio', async () => {
    const c = await cliente(resellerId);
    const real = WaSendService.enqueue;
    WaSendService.enqueue = async (args) => {
      if (args?.isNote) throw new Error('nota fora do ar');
      return real.call(WaSendService, args);
    };
    try {
      await remind(c.linkId);
    } finally {
      WaSendService.enqueue = real;
    }
    const rows = await reminders(c.linkId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'queued');
    assert.equal((await messagesTo(c.phone)).length, 1);
    assert.deepEqual(await notesTo(c.phone), []);
    assert.equal((await refused(remind(c.linkId))).code, 'too_soon');
  });

  it('canRemind é falso sem conta de cobrança conectada', async () => {
    const c = await cliente(resellerId);
    await getDb()('whatsapp_accounts').where({ id: account.id }).update({ status: 'disconnected' });
    try {
      const estado = await asTenant(() => ResellerReminderService.portalState([{ id: c.linkId }]));
      assert.equal(estado.get(c.linkId).canRemind, false);
    } finally {
      await getDb()('whatsapp_accounts').where({ id: account.id }).update({ status: 'connected' });
    }
    const ok = await asTenant(() => ResellerReminderService.portalState([{ id: c.linkId }]));
    assert.equal(ok.get(c.linkId).canRemind, true);
  });
});

describe('o lembrete sai', () => {
  it('na hora, com o texto do modelo, pelo número do provedor, e deixa a trilha', async () => {
    const c = await cliente(resellerId);
    const before = Date.now();
    const result = await remind(c.linkId);
    assert.deepEqual(Object.keys(result), ['nextRemindAt']);
    const next = new Date(result.nextRemindAt).getTime();
    assert.ok(Math.abs(next - (before + REMIND_INTERVAL_MS)) < 60_000);

    const rows = await reminders(c.linkId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'queued');
    assert.equal(rows[0].seq, 0);
    assert.equal(rows[0].invoice_key, `T-${c.contract}`);
    assert.equal(Number(rows[0].template_id), templateId);
    assert.equal(Number(rows[0].reseller_id), resellerId);
    assert.ok(rows[0].message_id);

    const msgs = await messagesTo(c.phone);
    assert.equal(msgs.length, 1);
    assert.equal(Number(msgs[0].id), Number(rows[0].message_id));
    assert.match(msgs[0].body, /Olá JOANA PEREIRA LIMA, sua fatura de R\$\s?89,90 venceu em /);
    const conversa = await getDb()('wa_conversations').where({ id: msgs[0].conversation_id }).first();
    assert.equal(Number(conversa.account_id), Number(account.id));
  });

  it('limite de 7 dias por vínculo: too_soon com nextRemindAt; passados 7 dias, a mesma fatura sai de novo (seq 1)', async () => {
    const c = await cliente(resellerId);
    await remind(c.linkId);
    const e = await refused(remind(c.linkId));
    assert.equal(e.code, 'too_soon');
    assert.equal(e.status, 409);
    const [first] = await reminders(c.linkId);
    const expected = new Date(first.created_at).getTime() + REMIND_INTERVAL_MS;
    assert.ok(Math.abs(new Date(e.details.nextRemindAt).getTime() - expected) < 1000);
    assert.equal((await messagesTo(c.phone)).length, 1);

    // Seis dias depois ainda espera; oito dias depois, sai de novo.
    assert.equal((await refused(remind(c.linkId, { now: new Date(Date.now() + 6 * DAY) }))).code, 'too_soon');
    const later = new Date(Date.now() + 8 * DAY);
    const previous = stub;
    stub = async ({ contract }) => faturas(contract, ymd(-5));
    try {
      await asTenant(() => getDb()('sgp_billing_status').where({ contract: c.contract }).update({ oldest_due_date: ymd(-5) }));
      await remind(c.linkId, { now: later });
    } finally {
      stub = previous;
    }
    const rows = await reminders(c.linkId);
    assert.deepEqual(rows.map((r) => r.seq), [0, 1]);
    assert.equal((await messagesTo(c.phone)).length, 2);
  });

  it('se só a anotação do message_id falha, a linha segue queued e o segundo toque não manda de novo', async () => {
    const c = await cliente(resellerId);
    const real = WaDunningService.enqueue;
    WaDunningService.enqueue = async (...args) => {
      const message = await real(...args);
      return { ...message, id: { torto: true } };
    };
    try {
      await remind(c.linkId);
    } finally {
      WaDunningService.enqueue = real;
    }
    const rows = await reminders(c.linkId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'queued');
    assert.equal((await refused(remind(c.linkId))).code, 'too_soon');
    assert.equal((await messagesTo(c.phone)).length, 1);
  });

  it('dois toques ao mesmo tempo: uma mensagem só', async () => {
    const c = await cliente(resellerId);
    const results = await Promise.allSettled([remind(c.linkId), remind(c.linkId), remind(c.linkId)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const no = results.filter((r) => r.status === 'rejected');
    assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.status)));
    assert.equal(no.length, 2);
    for (const r of no) {
      assert.ok(r.reason instanceof WaError);
      assert.equal(r.reason.code, 'too_soon');
      assert.ok(r.reason.details.nextRemindAt);
    }
    assert.equal((await reminders(c.linkId)).length, 1);
    assert.equal((await messagesTo(c.phone)).length, 1);
  });

  it('se a fila falha, a linha fica skipped, o cliente não recebe e a revenda pode tentar de novo', async () => {
    const c = await cliente(resellerId);
    const real = WaDunningService.enqueue;
    WaDunningService.enqueue = async () => { throw new WaError('whatsapp.error.noDestination', { code: 'no_destination', status: 409 }); };
    try {
      assert.equal((await refused(remind(c.linkId))).code, 'cannot_send');
    } finally {
      WaDunningService.enqueue = real;
    }
    let rows = await reminders(c.linkId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'skipped');
    assert.equal(rows[0].reason, 'no_destination');
    assert.deepEqual(await messagesTo(c.phone), []);
    await remind(c.linkId);
    rows = await reminders(c.linkId);
    assert.deepEqual(rows.map((r) => [r.seq, r.status]), [[0, 'skipped'], [1, 'queued']]);
    assert.equal((await messagesTo(c.phone)).length, 1);
  });
});

describe('a corrida de verdade', () => {
  it('o segundo toque que já passou da checagem, mas chega depois da reserva do primeiro, perde no índice', async () => {
    const c = await cliente(resellerId);
    // O primeiro toque reservou e está na fila; o segundo tinha lido "pode" antes disso.
    const real = ResellerReminderService.waitingUntil;
    let primeiro = true;
    ResellerReminderService.waitingUntil = async (...args) => {
      const out = await real.apply(ResellerReminderService, args);
      if (primeiro) { primeiro = false; return new Map(); }
      return out;
    };
    try {
      await remind(c.linkId);
      primeiro = true;
      // `waitingUntil` mentindo "livre" simula a leitura atrasada do segundo toque.
      const e = await refused(remind(c.linkId));
      assert.equal(e.code, 'too_soon');
    } finally {
      ResellerReminderService.waitingUntil = real;
    }
    assert.equal((await reminders(c.linkId)).length, 1);
    assert.equal((await messagesTo(c.phone)).length, 1);
  });
});

describe('isolamento entre provedores', () => {
  it('o provedor vizinho não alcança vínculo, modelo nem lembretes de outro', async () => {
    const c = await cliente(resellerId);
    await remind(c.linkId);
    const vizinho = await insertReturningId('tenants', { slug: 'vizinho-rmd', name: 'Vizinho', status: 'active' });
    const e = await refused(runInTenant(vizinho, () => ResellerReminderService.remind({ resellerId, linkId: c.linkId })));
    assert.equal(e.code, 'link_not_found');
    assert.equal(await runInTenant(vizinho, () => ResellerReminderService.activeTemplate()), null);
    const estado = await runInTenant(vizinho, () => ResellerReminderService.portalState([{ id: c.linkId }]));
    assert.deepEqual(estado.get(c.linkId), { canRemind: false, nextRemindAt: null });
    assert.equal((await reminders(c.linkId)).length, 1);
    assert.equal((await getDb()('reseller_reminders').where({ link_id: c.linkId }).first()).tenant_id, tenantId);
  });
});

describe('POST /api/customer/reseller/remind', () => {
  const post = (cookie, body) => portal(cookie, '/reseller/remind', { method: 'POST', body });

  it('sem sessão 401; cliente comum 403 not_reseller', async () => {
    assert.equal((await post(null, { linkId: 1 })).status, 401);
    const res = await post(sessions.plain, { linkId: 1 });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'not_reseller');
  });

  it('revenda suspensa: 403', async () => {
    await getDb()('reseller_accounts').where({ id: resellerId }).update({ status: 'suspended' });
    try {
      const c = await cliente(resellerId);
      assert.equal((await post(sessions.rev, { linkId: c.linkId })).status, 403);
      assert.equal((await reminders(c.linkId)).length, 0);
    } finally {
      await getDb()('reseller_accounts').where({ id: resellerId }).update({ status: 'active' });
    }
  });

  it('vínculo de outra revenda é 404 e nada sai', async () => {
    const alheio = await cliente(otherResellerId);
    const res = await post(sessions.rev, { linkId: alheio.linkId });
    assert.equal(res.status, 404, JSON.stringify(res.body));
    assert.equal(res.body.code, 'link_not_found');
    assert.equal((await reminders(alheio.linkId)).length, 0);
    assert.equal((await post(sessions.rev, { linkId: 'x' })).status, 404);
    assert.equal((await post(sessions.rev, {})).status, 404);
  });

  it('o portal mostra id, canRemind e nextRemindAt; tocar manda, e o toque seguinte volta 409 too_soon', async () => {
    const c = await cliente(resellerId, { late: 5, name: 'ZELIA PORTAL SOUZA' });
    const antes = (await portal(sessions.rev, '/reseller')).body.data.links.find((l) => l.id === c.linkId);
    assert.deepEqual(Object.keys(antes).sort(),
      ['canRemind', 'daysLate', 'displayName', 'dueDate', 'id', 'monthsLeft', 'nextRemindAt', 'openAmount', 'state']);
    assert.equal(antes.canRemind, true);
    assert.equal(antes.nextRemindAt, null);
    assert.equal(typeof antes.id, 'number');

    const res = await post(sessions.rev, { linkId: c.linkId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(Object.keys(res.body.data), ['nextRemindAt']);
    assert.equal((await messagesTo(c.phone)).length, 1);

    const depois = (await portal(sessions.rev, '/reseller')).body.data.links.find((l) => l.id === c.linkId);
    assert.equal(depois.canRemind, false);
    // O MySQL guarda a data sem frações: lida do banco, pode diferir até 1 s.
    assert.ok(Math.abs(new Date(depois.nextRemindAt) - new Date(res.body.data.nextRemindAt)) <= 1000);

    const again = await post(sessions.rev, { linkId: c.linkId });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'too_soon');
    assert.ok(Math.abs(new Date(again.body.nextRemindAt) - new Date(res.body.data.nextRemindAt)) <= 1000);
    assert.equal((await messagesTo(c.phone)).length, 1);

    // Nenhuma resposta (nem do painel, nem do 200, nem do 409) leva telefone ou contrato.
    const raw = JSON.stringify([res.body, again.body, (await portal(sessions.rev, '/reseller')).body]);
    for (const secret of [c.phone, c.contract, 'RV-1', 'client_contract', 'phone', 'ZELIA PORTAL SOUZA']) {
      assert.ok(!raw.includes(secret), `vazou ${secret}`);
    }
  });

  it('cliente em dia: 409 not_late; sem modelo: canRemind false no painel e 409 no_template', async () => {
    const emDia = await cliente(resellerId, { late: -4 });
    const res = await post(sessions.rev, { linkId: emDia.linkId });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'not_late');
    assert.ok(!('nextRemindAt' in res.body));

    const atrasado = await cliente(resellerId);
    await api('/resellers/defaults', { method: 'PUT', body: { bonusCents: 100, commissionBp: 500, windowMonths: 12, reminderTemplateId: null } });
    try {
      const painel = (await portal(sessions.rev, '/reseller')).body.data.links.find((l) => l.id === atrasado.linkId);
      assert.equal(painel.canRemind, false);
      const semModelo = await post(sessions.rev, { linkId: atrasado.linkId });
      assert.equal(semModelo.status, 409);
      assert.equal(semModelo.body.code, 'no_template');
    } finally {
      await api('/resellers/defaults', { method: 'PUT', body: { bonusCents: 100, commissionBp: 500, windowMonths: 12, reminderTemplateId: templateId } });
    }
  });
});
