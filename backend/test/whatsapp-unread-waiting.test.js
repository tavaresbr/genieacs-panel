import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');

let panelUrl;
let token;
let accountId;
let n = 0;
const lista = () => call(`${panelUrl}/api/whatsapp/conversations?status=open&unread=1`, { headers: authHeaders(token) });
const selo = async () => (await call(`${panelUrl}/api/whatsapp/conversations/unread-count`, { headers: authHeaders(token) })).body.data.unread;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => WhatsAppConfigService.saveConfig({ enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60 }));
  accountId = (await asTenant(() => WhatsAppAccount.create({
    name: 'painel-espera', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
    ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }))).id;
});
after(stopTestServers);
beforeEach(async () => {
  await getDb()('wa_messages').del();
  await getDb()('wa_conversations').del();
});

async function conversa(patch = {}) {
  n += 1;
  const c = await asTenant(() => WaConversation.ensure({
    accountId, externalThreadId: `55939912${String(n).padStart(4, '0')}@s.whatsapp.net`, waPhone: `55939912${String(n).padStart(4, '0')}`, pushName: `C${n}`
  }));
  await getDb()('wa_conversations').where({ id: c.id }).update({ engaged_at: new Date(), last_inbound_at: new Date(), unread_count: 0, ...patch });
  return c;
}
const msg = (conversationId, direction, source = 'operator', extra = {}) => asTenant(() => WaMessage.create({
  conversation_id: conversationId, direction, body: 'x', source, created_at: new Date(), updated_at: new Date(), ...extra
}));

describe('"Não lidas" inclui o cliente esperando resposta de atendente', () => {
  it('lida, mas o cliente falou depois da última resposta de atendente: entra na lista e no selo', async () => {
    const c = await conversa();
    await msg(c.id, 'in'); await msg(c.id, 'out'); await msg(c.id, 'in');
    const r = await lista();
    assert.deepEqual(r.body.data.map((x) => x.id), [c.id]);
    assert.equal(await selo(), 1);
  });

  it('o atendente respondeu por último: fica de fora', async () => {
    const c = await conversa();
    await msg(c.id, 'in'); await msg(c.id, 'out');
    assert.equal((await lista()).body.data.length, 0);
    assert.equal(await selo(), 0);
  });

  it('resposta do bot NÃO tira a conversa da lista; cobrança e campanha também não', async () => {
    const c = await conversa();
    await msg(c.id, 'in'); await msg(c.id, 'out', 'bot'); await msg(c.id, 'out', 'campaign'); await msg(c.id, 'out', 'alert');
    assert.deepEqual((await lista()).body.data.map((x) => x.id), [c.id]);
  });

  it('nota interna não conta como resposta nem como mensagem do cliente', async () => {
    const c = await conversa();
    await msg(c.id, 'in'); await msg(c.id, 'out', 'operator', { is_note: true });
    assert.deepEqual((await lista()).body.data.map((x) => x.id), [c.id]);
    const d = await conversa();
    await msg(d.id, 'in', 'operator', { is_note: true });
    assert.equal((await lista()).body.data.filter((x) => x.id === d.id).length, 0);
  });

  it('encerrada e grupo ficam de fora; a que tem não lida continua entrando', async () => {
    const fechada = await conversa({ closed_at: new Date() });
    await msg(fechada.id, 'in');
    const grupo = await conversa({ is_group: true });
    await msg(grupo.id, 'in');
    const naoLida = await conversa({ unread_count: 2 });
    await msg(naoLida.id, 'in'); await msg(naoLida.id, 'out');
    const r = await lista();
    assert.deepEqual(r.body.data.map((x) => x.id), [naoLida.id]);
    assert.equal(await selo(), 1);
  });

  it('mensagem do cliente com mais de 30 dias não entra pelo critério de espera', async () => {
    const velha = await conversa({ last_inbound_at: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) });
    await msg(velha.id, 'in');
    assert.equal((await lista()).body.data.length, 0);
  });

  it('o selo e a lista sempre têm o mesmo tamanho', async () => {
    for (let i = 0; i < 3; i += 1) { const c = await conversa(); await msg(c.id, 'in'); }
    const c2 = await conversa({ unread_count: 1 }); await msg(c2.id, 'in'); await msg(c2.id, 'out');
    assert.equal((await lista()).body.data.length, await selo());
    assert.equal(await selo(), 4);
  });
});
