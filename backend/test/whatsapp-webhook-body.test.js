import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, call, getDb, insertReturningId, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: EvolutionInstanceService } = await import('../src/services/evolutionInstanceService.js');
const { default: WaMediaService, setMediaFetcher } = await import('../src/services/waMediaService.js');
const { reiniciarIndice } = await import('../src/utils/wa/waWebhookBodyGate.js');

/** Webhook com corpo grande só com token; mídia com nome único; número da Meta único. */
const TOKEN = 'token-do-corpo-grande-123';
let panelUrl;
let instancia;

before(async () => {
  ({ panelUrl } = await startTestServers());
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook', rateLimitPerMin: 60
  }));
  const conta = await asTenant(() => WhatsAppAccount.create({
    name: 'painel-corpo-grande', purpose: 'billing', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia-corpo'), ...WhatsAppConfigService.encryptWebhookToken(TOKEN)
  }));
  instancia = conta.name;
  reiniciarIndice();
});
after(stopTestServers);

const grande = (extra = {}) => ({ instance: instancia, event: 'connection.update', data: { pad: 'a'.repeat(2 * 1024 * 1024) }, ...extra });

describe('webhook: corpo acima de 1 MB', () => {
  it('com o token de uma conta, o corpo grande é lido', async () => {
    const { status } = await call(`${panelUrl}/api/whatsapp-webhook?t=${TOKEN}`, { method: 'POST', body: grande() });
    assert.notEqual(status, 413);
    assert.equal(status, 200);
  });

  it('sem token ou com token errado, continua o limite de 1 MB (413)', async () => {
    assert.equal((await call(`${panelUrl}/api/whatsapp-webhook`, { method: 'POST', body: grande() })).status, 413);
    assert.equal((await call(`${panelUrl}/api/whatsapp-webhook?t=nao-e-o-token`, { method: 'POST', body: grande() })).status, 413);
  });

  it('corpo pequeno segue como sempre', async () => {
    const { status } = await call(`${panelUrl}/api/whatsapp-webhook?t=${TOKEN}`, { method: 'POST', body: { instance: instancia, event: 'connection.update', data: {} } });
    assert.equal(status, 200);
  });
});

describe('mídia: nome único por gravação', () => {
  it('duas gravações do mesmo evento não escrevem o mesmo arquivo', async () => {
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    setMediaFetcher(async () => ({ base64: PNG.toString('base64'), mimetype: 'image/png' }));
    const grava = () => asTenant(() => WaMediaService.armazenar({
      account: { id: 1 }, conversationId: 9100, externalId: 'DUP1', dados: { key: { id: 'DUP1' } }, mensagem: { imageMessage: { mimetype: 'image/png' } }
    }));
    const [a, b] = [await grava(), await grava()];
    setMediaFetcher(null);
    assert.notEqual(a.attachment_path, b.attachment_path);
    assert.match(a.attachment_name, /\.png$/);
  });
});

describe('número oficial da Meta', () => {
  it('cadastrar o número de OUTRO provedor é recusado, antes de falar com o servidor', async () => {
    const outro = await insertReturningId('tenants', { slug: 'beta-meta', name: 'Provedor Beta Meta', status: 'active' });
    await getDb()('whatsapp_accounts').insert({
      tenant_id: outro, name: 'painel-meta-1', purpose: 'billing', flavor: 'v2', integration: 'cloud',
      meta_phone_number_id: '111222333444555', meta_waba_id: '999888777', base_url: 'https://evo.provedor.test', status: 'connected'
    });
    await assert.rejects(
      asTenant(() => EvolutionInstanceService.createCloudAccount({
        metaToken: 'EAAB-um-token-qualquer-com-vinte-caracteres', phoneNumberId: '111222333444555', wabaId: '999888777'
      })),
      (e) => e.code === 'meta_number_in_use' && e.status === 409
    );
  });

  it('a ponte falha fechada quando há duas contas com o mesmo número', async () => {
    await getDb()('whatsapp_accounts').insert({
      tenant_id: 1, name: 'painel-meta-2', purpose: 'billing', flavor: 'v2', integration: 'cloud',
      meta_phone_number_id: '111222333444555', meta_waba_id: '999888777', base_url: 'https://evo.provedor.test', status: 'connected'
    });
    assert.equal(await WhatsAppAccount.getByMetaPhoneNumberId('111222333444555'), null);
  });
});
