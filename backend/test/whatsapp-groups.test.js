import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { destinationFor } = await import('../src/services/waSendService.js');
const { settingsSetRequest, groupInfoRequest } = await import('../src/utils/wa/evolutionApi.js');

const INSTANCE = 'painel-grupos';
const TOKEN = 'segredo-webhook-grupos';
const GRUPO = '120363041234567890-1600000000@g.us';
let panelUrl;
let token;

const hook = (body) => call(`${panelUrl}/api/whatsapp-webhook?t=${TOKEN}`, { method: 'POST', body });
const evento = ({ id, jid, fromMe = false, participant, pushName = 'Dona Rita', texto = 'boa tarde' }) => ({
  event: 'messages.upsert',
  instance: INSTANCE,
  data: { key: { remoteJid: jid, fromMe, id, ...(participant ? { participant } : {}) }, pushName, message: { conversation: texto }, messageType: 'conversation', messageTimestamp: 1739990000 }
});
const lista = (query) => call(`${panelUrl}/api/whatsapp/conversations?${query}`, { headers: authHeaders(token) });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => WhatsAppAccount.create({
    name: INSTANCE, purpose: 'support', flavor: 'v2', base_url: 'https://evo.grupos.test', status: 'pending', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia-grupos'),
    ...WhatsAppConfigService.encryptWebhookToken(TOKEN)
  }));
});
after(stopTestServers);

describe('grupos do WhatsApp', () => {
  it('o padrão é desligado e a mensagem de grupo é ignorada', async () => {
    assert.equal((await asTenant(() => WhatsAppConfigService.getConfig())).showGroups, false);
    const r = await hook(evento({ id: 'G-OFF-1', jid: GRUPO, participant: '5593981110001@s.whatsapp.net' }));
    assert.equal(r.status, 200);
    assert.equal((await getDb()('wa_conversations').where({ external_thread_id: GRUPO }).first()), undefined);
  });

  it('ligado: grava a conversa de grupo com o autor, sem telefone', async () => {
    await asTenant(() => WhatsAppConfigService.saveConfig({ showGroups: true }));
    const r = await hook(evento({ id: 'G-ON-1', jid: GRUPO, participant: '5593981110001@s.whatsapp.net', pushName: 'Dona Rita' }));
    assert.equal(r.status, 200);
    const conversa = await getDb()('wa_conversations').where({ external_thread_id: GRUPO }).first();
    assert.ok(conversa);
    assert.equal(Boolean(conversa.is_group), true);
    assert.equal(conversa.wa_phone_e164, null);
    assert.equal(conversa.push_name, null);
    const msg = await getDb()('wa_messages').where({ external_id: 'G-ON-1' }).first();
    assert.equal(msg.sender_name, 'Dona Rita');
    assert.equal(msg.sender_phone, '5593981110001');
    assert.equal(msg.direction, 'in');
  });

  it('em grupo nada automático: sem resposta do bot e sem fila de saída', async () => {
    await hook(evento({ id: 'G-ON-2', jid: GRUPO, participant: '5593981110002@s.whatsapp.net', pushName: 'Seu João', texto: 'menu' }));
    await new Promise((r) => { setTimeout(r, 250); });
    const conversa = await getDb()('wa_conversations').where({ external_thread_id: GRUPO }).first();
    const saidas = await getDb()('wa_messages').where({ conversation_id: conversa.id, direction: 'out' });
    assert.equal(saidas.length, 0);
  });

  it('o grupo só aparece na aba Grupos (e na busca); fora das outras pilhas e do contador', async () => {
    const grupos = await lista('status=groups');
    assert.equal(grupos.status, 200);
    assert.equal(grupos.body.data.length, 1);
    assert.equal(grupos.body.data[0].isGroup, true);
    for (const status of ['open', 'all', 'noreply']) {
      const r = await lista(`status=${status}`);
      assert.equal(r.body.data.filter((c) => c.isGroup).length, 0, status);
    }
    const u = await lista('status=open&unread=1');
    assert.equal(u.body.data.filter((c) => c.isGroup).length, 0);
    const total = await call(`${panelUrl}/api/whatsapp/conversations/unread-count`, { headers: authHeaders(token) });
    assert.equal(total.body.data.unread, 0);
  });

  it('o destino do envio é o JID do grupo', () => {
    assert.equal(destinationFor({ is_group: true, external_thread_id: GRUPO }), GRUPO);
    assert.equal(destinationFor({ is_group: true, external_thread_id: 'lixo@g.us' }), null);
  });

  it('desligar volta a ignorar', async () => {
    await asTenant(() => WhatsAppConfigService.saveConfig({ showGroups: false }));
    await hook(evento({ id: 'G-OFF-2', jid: '120363099999999999@g.us', participant: '5593981110003@s.whatsapp.net' }));
    assert.equal((await getDb()('wa_conversations').where({ external_thread_id: '120363099999999999@g.us' }).first()), undefined);
  });

  it('pedidos do servidor: v2 monta o ajuste de grupos; GO não tem', () => {
    const set = settingsSetRequest('v2', 'x', { rejectCall: true, groupsIgnore: false, qualquer: 1 });
    assert.equal(set.path, '/settings/set/x');
    assert.deepEqual(set.body, { rejectCall: true, groupsIgnore: false });
    assert.equal(settingsSetRequest('go', 'x', {}), null);
    assert.match(groupInfoRequest('v2', 'x', GRUPO).path, /^\/group\/findGroupInfos\/x\?groupJid=/);
    assert.equal(groupInfoRequest('go', 'x', GRUPO), null);
  });
});
