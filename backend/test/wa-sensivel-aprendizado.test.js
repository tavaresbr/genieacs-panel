import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mascararParaAprendizado, mascararSegredos, mascararSensivel } from '../src/utils/wa/sensivel.js';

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
    assert.equal(mascararParaAprendizado('moro na Rua A, 10, CEP 68000-000'), 'moro na [endereço omitido], CEP [CEP omitido]');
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

describe('mascararParaAprendizado: celular sem DDD, com espaços e endereço de rua', () => {
  it('mascara celular sem DDD ou com espaço entre todos os grupos', () => {
    for (const tel of ['99999 8888', '11 9 9999 8888', '(11) 9 9999-8888', '+55 11 9 9999 8888', '99999.8888']) {
      const saida = mascararParaAprendizado(`zap ${tel} obrigado`);
      assert.equal(saida, 'zap [telefone omitido] obrigado', tel);
    }
  });

  it('mascara endereço de rua com número e complemento', () => {
    assert.equal(mascararParaAprendizado('moro na Rua das Flores, 123, apto 4 ok'), 'moro na [endereço omitido] ok');
    assert.equal(mascararParaAprendizado('Avenida Paulista, nº 1000'), '[endereço omitido]');
    assert.equal(mascararParaAprendizado('Av. Brasil 45 bloco B'), '[endereço omitido]');
    assert.equal(mascararParaAprendizado('Travessa Dom Pedro 12'), '[endereço omitido]');
    assert.equal(mascararParaAprendizado('Alameda dos Anjos, 7'), '[endereço omitido]');
    assert.equal(mascararParaAprendizado('Rodovia Santos Dumont, 2000'), '[endereço omitido]');
    assert.equal(mascararParaAprendizado('Estrada Velha 55'), '[endereço omitido]');
  });

  it('não toca preço, velocidade, data, protocolo nem número solto', () => {
    const intactos = [
      'plano de 500 mega por R$ 99,90',
      'fatura de R$ 1.299,90 com vencimento 10/05/2026',
      'protocolo 20261234 aberto',
      'em 2026 2027 e 500 mega 2 pontos',
      'são 12 roteadores e 3 câmeras na rua',
      'a rua está ok',
      'segunda via 2 do boleto'
    ];
    for (const texto of intactos) assert.equal(mascararParaAprendizado(texto), texto);
  });
});

describe('entrada longa e dígitos de largura total', () => {
  const tempo = (fn) => { const t0 = process.hrtime.bigint(); const r = fn(); return { r, ms: Number(process.hrtime.bigint() - t0) / 1e6 }; };

  it('200 mil caracteres sem "@" na máscara ampla leva bem menos de 1 s', () => {
    for (const lixo of ['a'.repeat(200_000), 'a.'.repeat(100_000), `${'1'.repeat(100_000)} ${'Rua '.repeat(25_000)}`, '0002'.repeat(50_000)]) {
      const { ms } = tempo(() => mascararParaAprendizado(lixo));
      assert.ok(ms < 500, `levou ${ms} ms`);
    }
  });

  it('o e-mail com partes dentro do limite continua mascarado, mesmo no meio de um texto grande', () => {
    const saida = mascararParaAprendizado(`${'x '.repeat(5000)}fulano.tal@exemplo.com.br`);
    assert.ok(!saida.includes('fulano'), 'o e-mail do começo do corte não importa; o do fim foi cortado');
    assert.equal(mascararParaAprendizado('fale em fulano.tal@exemplo.com.br já'), 'fale em [e-mail omitido] já');
  });

  it('CPF e telefone em dígitos de largura total são mascarados', () => {
    const cpf = '１２３.４５６.７８９-０９';
    assert.equal(mascararSensivel(`cpf ${cpf}`), 'cpf [documento omitido]');
    assert.equal(mascararParaAprendizado(`cpf ${cpf}`), 'cpf [documento omitido]');
    assert.equal(mascararParaAprendizado('liga (１１) ９９９９９-８８８８'), 'liga [telefone omitido]');
  });
});

describe('senhas e códigos digitados pelo cliente', () => {
  it('mascara o valor depois da palavra-chave (pt, en, es)', () => {
    const casos = {
      'minha senha do wifi é girassol': 'minha senha do wifi é [senha omitida]',
      'senha: abc': 'senha: [senha omitida]',
      'password hunter22': 'password [senha omitida]',
      'password: swordfish': 'password: [senha omitida]',
      'mi contraseña es gato': 'mi contraseña es [senha omitida]',
      'código 123456 chegou': 'código [senha omitida] chegou',
      'token ab9f8e7d': 'token [senha omitida]',
      'a senha do meu wifi da rede 2.4g é casa2024': 'a senha do meu wifi da rede 2.4g é [senha omitida]'
    };
    for (const [entra, sai] of Object.entries(casos)) {
      assert.equal(mascararSegredos(entra), sai);
      assert.equal(mascararParaAprendizado(entra), sai);
    }
  });

  it('não estraga frases comuns', () => {
    for (const texto of [
      'esqueci a senha', 'a senha não funciona', 'a senha está errada', 'a senha é muito difícil', 'qual é a senha?',
      'quero trocar a senha do wifi', 'o código do contrato é 4321', 'senha do wifi desde 10/12/2026',
      'o código é enviado por SMS', 'senha do wifi 5ghz não pega', 'my password is wrong'
    ]) assert.equal(mascararSegredos(texto), texto);
  });

  it('entrada longa termina depressa', () => {
    for (const lixo of ['senha '.repeat(20_000), 'senha a a a a a a a '.repeat(5_000), 'a'.repeat(200_000), `senha${' '.repeat(100_000)}`, 'senha: '.repeat(20_000)]) {
      const t0 = Date.now();
      mascararSegredos(lixo);
      assert.ok(Date.now() - t0 < 500, `levou ${Date.now() - t0} ms`);
    }
  });
});
