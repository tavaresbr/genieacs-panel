import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { default: migrations } = await import('../src/config/migrations.js');
const { runUnscoped } = await import('../src/config/tenantContext.js');

const INSTANCE = 'painel-nome';
const TOKEN = 'segredo-webhook-nome';
let panelUrl;
let accountId;

const hook = (body) => call(`${panelUrl}/api/whatsapp-webhook?t=${TOKEN}`, { method: 'POST', body });
const evento = ({ id, jid, fromMe, pushName }) => ({
  event: 'messages.upsert',
  instance: INSTANCE,
  data: { key: { remoteJid: jid, fromMe, id }, pushName, message: { conversation: 'oi' }, messageType: 'conversation', messageTimestamp: 1739990000 }
});
const conversaDe = (jid) => getDb()('wa_conversations').where({ external_thread_id: jid }).first();

before(async () => {
  ({ panelUrl } = await startTestServers());
  const account = await asTenant(() => WhatsAppAccount.create({
    name: INSTANCE, purpose: 'support', flavor: 'v2', base_url: 'https://evo.provedor.com.br', status: 'pending', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia-nome'),
    ...WhatsAppConfigService.encryptWebhookToken(TOKEN)
  }));
  accountId = account.id;
});
after(stopTestServers);

describe('nome da própria empresa nas conversas', () => {
  it('mensagem nossa (fromMe) não dá nome ao contato; a do cliente depois dá', async () => {
    const jid = '5593981110501@s.whatsapp.net';
    assert.equal((await hook(evento({ id: 'NOME-1', jid, fromMe: true, pushName: 'Tavares Fibra Provedor' }))).status, 200);
    assert.equal((await conversaDe(jid)).push_name, null);
    assert.equal((await hook(evento({ id: 'NOME-2', jid, fromMe: false, pushName: 'Maria Souza' }))).status, 200);
    assert.equal((await conversaDe(jid)).push_name, 'Maria Souza');
  });

  it('a migração zera o nome repetido em conversas sem mensagem do cliente, e só esse', async () => {
    const nova = (n, pushName) => asTenant(() => WaConversation.ensure({
      accountId, externalThreadId: `55939811106${n}@s.whatsapp.net`, waPhone: `55939811106${n}`, pushName
    }));
    const proprias = [];
    for (let i = 0; i < 3; i += 1) proprias.push(await nova(i, 'Empresa Teste'));
    const comCliente = await nova(3, 'Empresa Teste');
    await asTenant(() => WaMessage.create({
      conversation_id: comCliente.id, direction: 'in', body: 'oi', source: 'operator', created_at: new Date(), updated_at: new Date()
    }));
    const unica = await nova(4, 'Nome Único');

    const m = migrations.find((x) => x.id === '0159_wa_push_name_proprio');
    const rodar = (fn) => runUnscoped('teste da migração 0159', fn);
    assert.equal(await rodar(() => m.isApplied(getDb())), false);
    await rodar(() => m.up(getDb()));
    assert.equal(await rodar(() => m.isApplied(getDb())), true);

    const nome = async (c) => (await rodar(() => getDb()('wa_conversations').where({ id: c.id }).first())).push_name;
    for (const c of proprias) assert.equal(await nome(c), null);
    assert.equal(await nome(comCliente), 'Empresa Teste');
    assert.equal(await nome(unica), 'Nome Único');
  });
});
