import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mascararParaAprendizado, mascararSensivel } from '../src/utils/wa/sensivel.js';

describe('mascararParaAprendizado', () => {
  it('mascara telefones brasileiros em vários formatos', () => {
    const amostras = [
      '(11) 99999-8888', '11 99999-8888', '11 99999 8888', '+55 11 99999-8888', '+55 (11) 99999-8888',
      '5511999998888', '11999998888', '(11) 3333-4444', '11 3333-4444', '1133334444', '551133334444',
      '99999-8888', '3333-4444', '999998888', '(91) 98888.7777'
    ];
    for (const tel of amostras) {
      const saida = mascararParaAprendizado(`meu zap é ${tel} pode chamar`);
      assert.match(saida, /\[(telefone|documento) omitido\]/, tel);
      assert.doesNotMatch(saida, /\d{4}/, `sobrou número em: ${saida}`);
      assert.match(saida, /^meu zap é .* pode chamar$/);
    }
    assert.equal(mascararParaAprendizado('liga no (11) 99999-8888 ou 3333-4444'), 'liga no [telefone omitido] ou [telefone omitido]');
  });

  it('mascara e-mail e CEP com marcadores próprios', () => {
    assert.equal(mascararParaAprendizado('manda para joao.silva+net@gmail.com.br ok'), 'manda para [e-mail omitido] ok');
    assert.equal(mascararParaAprendizado('moro na Rua A, 10, CEP 68000-000'), 'moro na Rua A, 10, CEP [CEP omitido]');
    assert.equal(mascararParaAprendizado('CEP: 68000000'), 'CEP: [CEP omitido]');
    assert.equal(mascararParaAprendizado('68.000-000'), '[CEP omitido]');
  });

  it('continua mascarando CPF, CNPJ e PIX como antes', () => {
    assert.equal(mascararParaAprendizado('cpf 123.456.789-09'), 'cpf [documento omitido]');
    assert.equal(mascararParaAprendizado('12.345.678/0001-95'), '[documento omitido]');
  });

  it('não toca em preço, velocidade, data, hora nem quantidades', () => {
    const intactos = [
      'o plano de 500 mega custa R$ 99,90 por mês',
      'R$ 1.299,90 à vista ou 12x de R$ 108,33',
      'plano de 1000 mega por R$ 149,90',
      'instalação em 15/12/2026 às 14:30',
      'vence em 05-01-2027',
      'de 2026 2027 não muda',
      'são 3 pontos, 2 roteadores e 10 dias',
      'Wi-Fi 6 com 300 Mbps'
    ];
    for (const texto of intactos) assert.equal(mascararParaAprendizado(texto), texto);
  });

  it('a máscara estreita segue sem mexer em telefone e e-mail (o assistente ao vivo precisa deles)', () => {
    const texto = 'meu e-mail é a@b.com e meu zap (11) 99999-8888, CEP 68000-000';
    assert.equal(mascararSensivel(texto), texto);
  });
});
