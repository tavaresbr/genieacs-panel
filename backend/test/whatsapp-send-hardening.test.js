import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: WaOutboxWorker } = await import('../src/services/waOutboxWorker.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');

/** Endurecimento do envio: "não perturbe" na hora de sair, SAIR do cliente, registro pós-envio, reenvio. */
let panelUrl;
let token;
let accountId;
let n = 0;
let enviados;
const dispatchOriginal = WaSendService.dispatch;
const api = (rota, options = {}) => call(`${panelUrl}/api${rota}`, { headers: authHeaders(token), ...options });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60
  }));
  const account = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-envio', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'), ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }));
  accountId = account.id;
});
after(async () => { WaSendService.dispatch = dispatchOriginal; await stopTestServers(); });
beforeEach(async () => {
  enviados = [];
  WaSendService.dispatch = async (message) => { enviados.push(message.id); n += 1; return { externalId: `EXT-H-${n}` }; };
  await getDb()('wa_opt_outs').del();
  await getDb()('wa_messages').del();
  await getDb()('wa_conversations').del();
});

async function conversa() {
  n += 1;
  return asTenant(() => WaConversation.ensure({
    accountId, externalThreadId: `55939911104${n}@s.whatsapp.net`, waPhone: `55939911104${n}`, pushName: 'C'
  }));
}
const fila = (c, extra = {}) => asTenant(() => WaSendService.enqueue({ conversationId: c.id, body: 'oi', ...extra }));
const deliver = (m) => asTenant(() => WaOutboxWorker.deliver(m.id));
const linha = (id) => asTenant(() => WaMessage.getById(id));
const sair = (c) => asTenant(() => WaOptOut.record({ waPhone: c.wa_phone_e164, origin: 'customer', reasonText: 'SAIR' }));

describe('"não perturbe" vale na hora de sair', () => {
  it('cobrança e campanha na fila não saem depois do SAIR; resposta do bot e código de acesso saem', async () => {
    const c = await conversa();
    const cobranca = await fila(c, { source: 'campaign', billing: true });
    const campanha = await fila(c, { source: 'campaign' });
    const aviso = await fila(c, { source: 'alert' });
    const bot = await fila(c, { source: 'bot' });
    const codigo = await fila(c, { source: 'alert', essential: true });
    await sair(c);
    assert.equal(await deliver(cobranca), 'opted_out');
    assert.equal(await deliver(campanha), 'opted_out');
    assert.equal(await deliver(aviso), 'opted_out');
    assert.equal(await deliver(bot), 'sent');
    assert.equal(await deliver(codigo), 'sent');
    assert.deepEqual(enviados, [bot.id, codigo.id]);
    assert.equal((await linha(cobranca.id)).delivery_status, 'failed');
  });

  it('bloqueio só de promoção não segura a cobrança', async () => {
    const c = await conversa();
    const cobranca = await fila(c, { source: 'campaign', billing: true });
    const geral = await fila(c, { source: 'campaign' });
    await asTenant(() => WaOptOut.record({ waPhone: c.wa_phone_e164, origin: 'operator', categories: ['marketing'] }));
    assert.equal(await deliver(cobranca), 'sent');
    assert.equal(await deliver(geral), 'opted_out');
  });
});

describe('o SAIR do cliente não é desfeito por "Liberar mensagens"', () => {
  it('encerrar sem enviar nada, o cliente manda SAIR, o atendente libera: o bloqueio fica', async () => {
    const c = await conversa();
    await api(`/whatsapp/conversations/${c.id}/status`, { method: 'POST', body: { status: 'closed', noContact: true, reason: 'Motivo de teste do encerramento' } });
    await sair(c);
    const r = await api(`/whatsapp/conversations/${c.id}/allow-contact`, { method: 'POST' });
    assert.equal(r.status, 200);
    const ativo = await asTenant(() => WaOptOut.findActive({ waPhone: c.wa_phone_e164 }));
    assert.ok(ativo, 'o SAIR do cliente continua valendo');
    assert.equal(ativo.origin, 'customer');
    assert.equal(ativo.categories, null);
  });
});

describe('registro do envio', () => {
  it('erro transitório do banco depois do envio é repetido e não devolve a linha à fila', async () => {
    const c = await conversa();
    const m = await fila(c, { source: 'bot' });
    // O registro do envio passou a ser `WaMessage.recordSent` (estado e id numa escrita só):
    // as duas primeiras chamadas falham como o banco travado, a terceira é a de verdade.
    const original = WaMessage.recordSent;
    let falhas = 0;
    WaMessage.recordSent = async (id, patch) => {
      if (patch.externalId && falhas < 2) { falhas += 1; throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }); }
      return original.call(WaMessage, id, patch);
    };
    try {
      await asTenant(() => WaOutboxWorker.gravarEnvio({ id: m.id }, 'EXT-X', null, [0, 0, 0]));
    } finally {
      WaMessage.recordSent = original;
    }
    assert.equal(falhas, 2);
    const depois = await linha(m.id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.external_id, 'EXT-X');
  });
});

describe('reenvio de falhas', () => {
  it('só devolve à fila o que nunca saiu (sem external_id)', async () => {
    const c = await conversa();
    const nunca = await fila(c, { source: 'bot' });
    const aceita = await fila(c, { source: 'bot' });
    await getDb()('wa_messages').where({ id: nunca.id }).update({ delivery_status: 'failed' });
    await getDb()('wa_messages').where({ id: aceita.id }).update({ delivery_status: 'failed', external_id: 'EXT-ACEITA' });
    const r = await api('/whatsapp/messages/requeue-failed', { method: 'POST', body: { hours: 24 } });
    assert.equal(r.body.data.requeued, 1);
    assert.equal((await linha(nunca.id)).delivery_status, 'queued');
    assert.equal((await linha(aceita.id)).delivery_status, 'failed');
    const auditado = await getDb()('audit_log').where({ action: 'whatsapp.messages_requeued' }).first();
    assert.ok(auditado);
  });
});
