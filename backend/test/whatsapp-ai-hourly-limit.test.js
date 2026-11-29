import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WaBotConfigService } = await import('../src/services/waBotConfigService.js');
const { default: WaAiClient } = await import('../src/services/waAiClient.js');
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
    resetarTetoPorHora();
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 0, hourlyCallLimit: 0 } }));
    for (let i = 0; i < 60; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(chat('conversa', 77), (e) => e.code !== 'ai_hourly_limit');
    }
    await assert.rejects(chat('conversa', 77), (e) => e.code === 'ai_hourly_limit');
    await assert.rejects(chat('conversa', 78), (e) => e.code !== 'ai_hourly_limit');
  });
});
