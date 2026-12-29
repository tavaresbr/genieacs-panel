import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WaBotConfigService } = await import('../src/services/waBotConfigService.js');
const { default: WaAiClient } = await import('../src/services/waAiClient.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WaAiUsageService } = await import('../src/services/waAiUsageService.js');
const { tomarVaga, resetarTetoPorHora, contagemDaHora } = await import('../src/utils/wa/aiHourlyCap.js');

let panelUrl;
let token;
before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'dona-senha-123', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
});
after(stopTestServers);

let n = 0;
let accountId;
/** Uma conversa de verdade: o teto depende do vínculo dela. */
async function conversa(patch = {}) {
  accountId ??= (await asTenant(() => WhatsAppAccount.create({
    name: 'painel-teto', purpose: 'support', flavor: 'v2', base_url: 'https://evo.provedor.test', status: 'connected', is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken('token-instancia'),
    ...WhatsAppConfigService.encryptWebhookToken('token-webhook')
  }))).id;
  n += 1;
  const fone = `55939920${String(n).padStart(4, '0')}`;
  return asTenant(async () => {
    const c = await WaConversation.ensure({ accountId, externalThreadId: `${fone}@s.whatsapp.net`, waPhone: fone });
    if (Object.keys(patch).length) await WaConversation.update(c.id, patch);
    return c.id;
  });
}

const chat = (task, conversationId = null) => asTenant(() => WaAiClient.chat({
  provider: 'openai', baseUrl: 'https://ia.invalido.test', apiKey: 'chave-de-teste-123456', model: 'm', messages: [{ role: 'user', content: 'oi' }], task, conversationId
}));

describe('teto por hora da IA', () => {
  it('janela deslizante: libera depois de uma hora e 0 = sem teto', () => {
    resetarTetoPorHora();
    const t0 = 1_000_000;
    assert.equal(tomarVaga('k', 2, t0), true);
    assert.equal(tomarVaga('k', 2, t0 + 1), true);
    assert.equal(tomarVaga('k', 2, t0 + 2), false);
    assert.equal(contagemDaHora('k', t0 + 3), 2);
    assert.equal(tomarVaga('k', 2, t0 + 3_600_001), true);
    for (let i = 0; i < 50; i += 1) assert.equal(tomarVaga('livre', 0, t0), true);
  });

  it('a configuração valida o teto horário', async () => {
    const salvar = (hourlyCallLimit) => call(`${panelUrl}/api/whatsapp/bot-config`, {
      method: 'PUT', headers: authHeaders(token), body: { ai: { hourlyCallLimit } }
    });
    assert.equal((await salvar(-1)).status, 400);
    assert.equal((await salvar(2.5)).status, 400);
    assert.equal((await salvar(100001)).status, 400);
    const ok = await salvar(2);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.ai.hourlyCallLimit, 2);
  });

  it('bloqueia a automática acima do teto do provedor; a do atendente não', async () => {
    resetarTetoPorHora();
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 0, hourlyCallLimit: 2 } }));
    await assert.rejects(chat('conversa'), (e) => e.code !== 'ai_hourly_limit');
    await assert.rejects(chat('conversa'), (e) => e.code !== 'ai_hourly_limit');
    await assert.rejects(chat('conversa'), (e) => e.code === 'ai_hourly_limit' && e.status === 429);
    await assert.rejects(chat('resumo'), (e) => e.code !== 'ai_hourly_limit');
  });

  it('teto por conversa: uma conversa estourada não trava as outras', async () => {
    const um = await conversa({ contract: 'C-1', bound_via: 'operator' });
    const dois = await conversa({ contract: 'C-2', bound_via: 'operator' });
    resetarTetoPorHora();
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 0, hourlyCallLimit: 0 } }));
    for (let i = 0; i < 60; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(chat('conversa', um), (e) => e.code !== 'ai_hourly_limit');
    }
    await assert.rejects(chat('conversa', um), (e) => e.code === 'ai_hourly_limit');
    await assert.rejects(chat('conversa', dois), (e) => e.code !== 'ai_hourly_limit');
  });

  it('conversa sem vínculo com cliente tem teto menor (15 por hora)', async () => {
    resetarTetoPorHora();
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 0, hourlyCallLimit: 0 } }));
    const solta = await conversa();
    for (let i = 0; i < 15; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(chat('conversa', solta), (e) => e.code !== 'ai_hourly_limit');
    }
    await assert.rejects(chat('conversa', solta), (e) => e.code === 'ai_hourly_limit');
  });

  it('os últimos 25% do teto do provedor são dos clientes com vínculo confiável', async () => {
    resetarTetoPorHora();
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 0, hourlyCallLimit: 8 } }));
    const solta = await conversa();
    const restrita = await conversa({ contract: 'C-DE-OUTRO', bound_via: 'document' });
    const cliente = await conversa({ contract: 'C-3', bound_via: 'operator' });
    for (let i = 0; i < 6; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(chat('conversa', solta), (e) => e.code !== 'ai_hourly_limit');
    }
    await assert.rejects(chat('conversa', solta), (e) => e.code === 'ai_hourly_limit');
    await assert.rejects(chat('classificar', restrita), (e) => e.code === 'ai_hourly_limit');
    await assert.rejects(chat('conversa', cliente), (e) => e.code !== 'ai_hourly_limit');
    await assert.rejects(chat('conversa', cliente), (e) => e.code !== 'ai_hourly_limit');
    await assert.rejects(chat('conversa', cliente), (e) => e.code === 'ai_hourly_limit');
  });

  it('o mesmo no teto diário', async () => {
    resetarTetoPorHora();
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 4, hourlyCallLimit: 0 } }));
    await asTenant(async () => {
      for (let i = 0; i < 3; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await WaAiUsageService.registrar({ task: 'conversa', model: 'm', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } });
      }
    });
    const solta = await conversa();
    const cliente = await conversa({ contract: 'C-4', bound_via: 'operator' });
    await assert.rejects(chat('conversa', solta), (e) => e.code === 'ai_daily_limit');
    await assert.rejects(chat('conversa', cliente), (e) => e.code !== 'ai_daily_limit');
  });
});
