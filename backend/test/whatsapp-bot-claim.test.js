import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');

/** A reserva da mensagem recebida: de dois processos, só um responde. */
let conversaId;
before(async () => {
  await startTestServers();
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60
  }));
  const account = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-reserva', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'), ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }));
  const c = await asTenant(() => WaConversation.ensure({
    accountId: account.id, externalThreadId: '5593991110401@s.whatsapp.net', waPhone: '5593991110401', pushName: 'C'
  }));
  conversaId = c.id;
});
after(stopTestServers);

const nova = (direction) => asTenant(() => WaMessage.create({
  conversation_id: conversaId, direction, body: 'oi', source: 'operator', created_at: new Date(), updated_at: new Date()
}));

describe('reserva da mensagem para o bot', () => {
  it('só a primeira reserva vale; a segunda (outro processo) é recusada', async () => {
    const m = await nova('in');
    const [a, b] = await Promise.all([
      asTenant(() => WaMessage.claimForBot(m.id)),
      asTenant(() => WaMessage.claimForBot(m.id))
    ]);
    assert.deepEqual([a, b].sort(), [false, true]);
  });

  it('a reserva vence: quem morreu no meio não silencia o cliente para sempre', async () => {
    const m = await nova('in');
    assert.equal(await asTenant(() => WaMessage.claimForBot(m.id)), true);
    assert.equal(await asTenant(() => WaMessage.claimForBot(m.id)), false);
    await getDb()('wa_messages').where({ id: m.id }).update({ bot_claimed_at: new Date(Date.now() - 10 * 60_000) });
    assert.equal(await asTenant(() => WaMessage.claimForBot(m.id)), true);
  });

  it('só mensagem recebida pode ser reservada', async () => {
    const saida = await nova('out');
    assert.equal(await asTenant(() => WaMessage.claimForBot(saida.id)), false);
  });
});
