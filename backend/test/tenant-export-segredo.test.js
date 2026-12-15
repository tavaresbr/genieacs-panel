import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { semSegredoAninhado } from '../src/services/tenantExportService.js';

describe('export: segredo dentro de um valor JSON', () => {
  it('a chave cifrada da IA não sai na configuração do bot', () => {
    const valor = JSON.stringify({ enabled: true, ai: { enabled: true, model: 'm', apiKey: { v: 1, ciphertext: 'abc', iv: 'x', tag: 'y' } } });
    const saida = semSegredoAninhado('app_state', { key: 'wa_bot_config', value: valor });
    const config = JSON.parse(saida.value);
    assert.equal(config.ai.apiKey, null);
    assert.equal(config.ai.model, 'm', 'o resto da configuração segue');
    assert.equal(saida.value.includes('ciphertext'), false);
  });

  it('outras linhas e tabelas passam como estão; valor ilegível da config do bot não sai', () => {
    const semSegredo = { key: 'outra', value: '{"ai":{"model":"m"},"n":1}' };
    assert.equal(semSegredoAninhado('app_state', semSegredo), semSegredo);
    const carimbo = { key: 'last_run', value: '2026-01-02T03:04:05.000Z' };
    assert.equal(semSegredoAninhado('app_state', carimbo), carimbo);
    const linha = { id: 1, value: 'x' };
    assert.equal(semSegredoAninhado('wa_messages', linha), linha);
    assert.equal(semSegredoAninhado('app_state', { key: 'wa_bot_config', value: '{quebrado' }).value, null);
  });

  it('segredo cifrado em QUALQUER configuração e em qualquer profundidade não sai', () => {
    const envelope = { v: 1, password_ciphertext: 'c', password_iv: 'i', password_tag: 't', password_key_version: 2 };
    const config = {
      host: 'sgp.exemplo.test',
      token: envelope,
      webhookSecret: envelope,
      telegram: { enabled: true, botToken: envelope },
      cloudVerifyToken: 'em-claro',
      lista: [{ apiKey: 'k', nome: 'ok' }],
      maxTokens: 10,
      hasToken: true
    };
    for (const chave of ['sgp_integration_config', 'whatsapp_alert_settings', 'qualquer_coisa_nova']) {
      const saida = JSON.parse(semSegredoAninhado('app_state', { key: chave, value: JSON.stringify(config) }).value);
      assert.equal(saida.token, null);
      assert.equal(saida.webhookSecret, null);
      assert.equal(saida.telegram.botToken, null);
      assert.equal(saida.cloudVerifyToken, null);
      assert.equal(saida.lista[0].apiKey, null);
      assert.equal(saida.lista[0].nome, 'ok');
      assert.equal(saida.host, 'sgp.exemplo.test');
      assert.equal(saida.maxTokens, 10, 'número não é credencial');
      assert.equal(saida.hasToken, true, 'booleano não é credencial');
      assert.equal(saida.telegram.enabled, true);
    }
  });
});
