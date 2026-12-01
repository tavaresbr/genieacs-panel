import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';
import { rotearBase } from './helpers/evolutionRoute.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { default: WaReadReceiptService } = await import('../src/services/waReadReceiptService.js');
const { markReadRequest } = await import('../src/utils/wa/evolutionApi.js');

let panelUrl;
let token;
let account;
let conversaId;
let desfazer;
let servidor;
const chamadas = [];
let n = 0;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  servidor = http.createServer((req, res) => {
    let corpo = '';
    req.on('data', (c) => { corpo += c; });
    req.on('end', () => {
      chamadas.push({ url: req.url, body: corpo ? JSON.parse(corpo) : null });
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    });
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  desfazer = rotearBase('https://evo.leitura.test', `http://127.0.0.1:${servidor.address().port}`);
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, allowedHosts: ['evo.leitura.test'], webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60
  }));
  account = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-leitura', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.leitura.test',
    status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
    ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }));
});
after(async () => {
  desfazer?.();
  await new Promise((r) => servidor.close(r));
  await stopTestServers();
});
beforeEach(async () => {
  chamadas.length = 0;
  await getDb()('wa_messages').del();
  await getDb()('wa_conversations').del();
  n += 1;
  const c = await asTenant(() => WaConversation.ensure({
    accountId: account.id, externalThreadId: `5593991120${n}@s.whatsapp.net`, waPhone: `5593991120${n}`, pushName: 'C'
  }));
  conversaId = c.id;
  await getDb()('wa_conversations').where({ id: conversaId }).update({ unread_count: 2, engaged_at: new Date() });
});

const modo = (markReadMode) => asTenant(() => WhatsAppConfigService.saveConfig({ markReadMode }));
const entrada = (externalId) => asTenant(() => WaMessage.create({
  conversation_id: conversaId, direction: 'in', body: 'oi', source: 'operator', external_id: externalId,
  created_at: new Date(), updated_at: new Date()
}));
const abrir = () => call(`${panelUrl}/api/whatsapp/conversations/${conversaId}/messages`, { headers: authHeaders(token) });
const esperar = () => new Promise((r) => { setTimeout(r, 150); });

describe('aviso de leitura ao WhatsApp', () => {
  it('o padrão é desligado e valores estranhos viram desligado', async () => {
    assert.equal((await asTenant(() => WhatsAppConfigService.getConfig())).markReadMode, 'off');
    await modo('qualquer');
    assert.equal((await asTenant(() => WhatsAppConfigService.getConfig())).markReadMode, 'off');
  });

  it('modo off: abrir a conversa não chama o servidor', async () => {
    await modo('off');
    await entrada('ABC1');
    await abrir();
    await esperar();
    assert.equal(chamadas.length, 0);
  });

  it('modo open: ao abrir manda as mensagens do cliente, uma vez só', async () => {
    await modo('open');
    await entrada('ABC1');
    await entrada('ABC2');
    assert.equal((await abrir()).status, 200);
    await esperar();
    assert.equal(chamadas.length, 1);
    assert.match(chamadas[0].url, /\/chat\/markMessageAsRead\/painel-leitura$/);
    assert.deepEqual(chamadas[0].body.readMessages.map((m) => m.id).sort(), ['ABC1', 'ABC2']);
    assert.equal(chamadas[0].body.readMessages[0].fromMe, false);
    // Reabrir (com não lida de novo) não reenvia o que já foi avisado.
    await getDb()('wa_conversations').where({ id: conversaId }).update({ unread_count: 1 });
    await abrir();
    await esperar();
    assert.equal(chamadas.length, 1);
  });

  it('modo reply: abrir não avisa; a resposta do atendente avisa', async () => {
    await modo('reply');
    await entrada('ABC1');
    await abrir();
    await esperar();
    assert.equal(chamadas.length, 0);
    assert.equal(await asTenant(() => WaReadReceiptService.onOperatorReply(conversaId)), true);
    assert.equal(chamadas.length, 1);
  });

  it('falha do servidor não derruba abrir a conversa', async () => {
    await modo('open');
    await entrada('ABC1');
    desfazer();
    desfazer = rotearBase('https://evo.leitura.test', 'http://127.0.0.1:9');
    const r = await abrir();
    await esperar();
    assert.equal(r.status, 200);
    desfazer();
    desfazer = rotearBase('https://evo.leitura.test', `http://127.0.0.1:${servidor.address().port}`);
  });

  it('sabor go não tem pedido', () => {
    assert.equal(markReadRequest('go', 'x', { remoteJid: 'a@s.whatsapp.net', ids: ['1'] }), null);
  });
});
