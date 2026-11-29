import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: WaAiUsageService, diaDe } = await import('../src/services/waAiUsageService.js');
const { default: WaBotConfigService } = await import('../src/services/waBotConfigService.js');
const { default: WaAiClient } = await import('../src/services/waAiClient.js');

/** Teto diário de chamadas da IA: só as tarefas automáticas, no dia do fuso do provedor. */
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

const uso = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const chat = (task) => asTenant(() => WaAiClient.chat({
  provider: 'openai', baseUrl: 'https://ia.invalido.test', apiKey: 'chave-de-teste-123456', model: 'm', messages: [{ role: 'user', content: 'oi' }], task
}));

describe('teto diário da IA', () => {
  it('o dia vira no fuso de São Paulo, não em UTC', () => {
    // 01:30 UTC de 29/11 ainda é 28/11 em São Paulo (UTC-3).
    assert.equal(diaDe(new Date('2026-11-29T01:30:00Z')), '2026-11-28');
    assert.equal(diaDe(new Date('2026-11-29T03:30:00Z')), '2026-11-29');
  });

  it('a configuração valida o teto (0 a 100000, inteiro)', async () => {
    const salvar = (dailyCallLimit) => call(`${panelUrl}/api/whatsapp/bot-config`, {
      method: 'PUT', headers: authHeaders(token), body: { ai: { dailyCallLimit } }
    });
    assert.equal((await salvar(-1)).status, 400);
    assert.equal((await salvar(1.5)).status, 400);
    assert.equal((await salvar(100001)).status, 400);
    const ok = await salvar(2);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.ai.dailyCallLimit, 2);
  });

  it('bloqueia a tarefa automática ao atingir o teto, sem chamar o provedor; a do atendente não', async () => {
    await asTenant(async () => {
      await WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 2 } });
      await WaAiUsageService.registrar({ task: 'conversa', model: 'm', usage: uso });
      await WaAiUsageService.registrar({ task: 'classificar', model: 'm', usage: uso });
      assert.equal(await WaAiUsageService.chamadasDeHoje(['conversa', 'visao', 'classificar']), 2);
    });
    await assert.rejects(chat('conversa'), (e) => e.code === 'ai_daily_limit' && e.status === 429);
    // O resumo pedido por um atendente só conta: não é barrado (falha depois, por outro motivo).
    await assert.rejects(chat('resumo'), (e) => e.code !== 'ai_daily_limit');
  });

  it('0 = sem teto', async () => {
    await asTenant(() => WaBotConfigService.saveConfig({ ai: { dailyCallLimit: 0 } }));
    await assert.rejects(chat('conversa'), (e) => e.code !== 'ai_daily_limit');
  });
});
