import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mascararEndereco } from '../src/utils/wa/sensivel.js';

describe('mascararEndereco', () => {
  it('deixa só o tipo e o nome da rua, sem número, bairro ou CEP', () => {
    assert.equal(mascararEndereco('Rua das Flores, 123 - Centro, 68000-000'), 'Rua das …');
    assert.equal(mascararEndereco('Av. Brasil 45 Bairro Novo'), 'Av. Brasil …');
    assert.equal(mascararEndereco('  '), '');
    assert.equal(mascararEndereco(null), '');
  });
});
