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

  it('outras linhas e tabelas passam como estão; valor ilegível não sai', () => {
    const outra = { key: 'outra', value: '{"ai":{"apiKey":"x"}}' };
    assert.equal(semSegredoAninhado('app_state', outra), outra);
    const linha = { id: 1, value: 'x' };
    assert.equal(semSegredoAninhado('wa_messages', linha), linha);
    assert.equal(semSegredoAninhado('app_state', { key: 'wa_bot_config', value: '{quebrado' }).value, null);
  });
});
