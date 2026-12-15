import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * A trava por CONTA contra força bruta — ver `src/models/AccountLockout.js`.
 *
 * O limitador do login conta por (provedor do host, endereço), e quem distribui
 * os palpites por muitos endereços nunca esbarra nele. O que este arquivo
 * prende é a contagem pelo ALVO: dez tentativas erradas travam a conta venham
 * de onde vierem; travada, a senha certa é recusada igual à errada; a trava
 * vence sozinha; entrar zera a contagem; e o código do 2FA, a troca de senha e
 * o aceite de convite contam na mesma trava.
 *
 * "Venham de onde vierem" é simulado esvaziando o balde do `authLimiter` antes
 * de cada tentativa: cada uma chega como se fosse de um (host, IP) novo. É
 * também o que deixa esta suíte entrar dezenas de vezes sem esbarrar nos vinte
 * por quarto de hora do limitador.
 */
const {
  authHeaders, call, getDb, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const {
  authLimiter, inviteAcceptLimiter, mfaLimiter, tenantIpKey
} = await import('../src/middleware/rateLimit.js');
const { totpCode, totpStep } = await import('../src/utils/totp.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const {
  default: AccountLockout, LOCKOUT_MAX_ATTEMPTS
} = await import('../src/models/AccountLockout.js');

const DONA = { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' };
const ERRADA = 'senha-errada-000';

let panelUrl;
let donaToken;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, { method: 'POST', body: DONA });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  donaToken = setup.body.data.token;
});

after(async () => {
  await stopTestServers();
});

/** Cada tentativa como se viesse de um (host, IP) que o limitador nunca viu. */
async function baldeNovo() {
  const host = new URL(panelUrl).host;
  const chave = tenantIpKey({ ip: '127.0.0.1', headers: { host } });
  await authLimiter.resetKey(chave);
  // O aceite de convite tem o balde dele, com a mesma chave: os casos do
  // convite abaixo passam das trinta tentativas somados.
  await inviteAcceptLimiter.resetKey(chave);
}
beforeEach(baldeNovo);

async function entrar(username, password, extra = {}) {
  await baldeNovo();
  return call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username, password, ...extra } });
}

let seq = 0;
/** Uma pessoa nova da equipe, com senha conhecida — cada caso trava a sua. */
async function pessoa() {
  seq += 1;
  const dados = {
    username: `alvo${seq}`,
    password: `senha-do-alvo-${seq}`,
    email: `alvo${seq}@exemplo.test`,
    role: 'admin'
  };
  const { status, body } = await call(`${panelUrl}/api/users`, {
    method: 'POST', headers: authHeaders(donaToken), body: dados
  });
  assert.equal(status, 201, JSON.stringify(body));
  return { ...dados, id: body.data.user.id };
}

async function linha(subject) {
  return getDb()('account_lockouts').where({ subject }).first();
}

/**
 * As linhas da conta E dos pares (conta, endereço): o login informa o endereço,
 * então a trava de quem erra vive na linha do par, e a da conta só fecha com o
 * triplo de palpites.
 */
const daConta = (subject) => getDb()('account_lockouts')
  .where((q) => q.where({ subject }).orWhere('subject', 'like', `${subject}@%`));

async function travasNaTrilha(userId) {
  return getDb()('audit_log')
    .where({ action: AuditLog.ACTIONS.USER_ACCOUNT_LOCKED, subject_id: String(userId) });
}

function assertTravada({ status, body, response }) {
  assert.equal(status, 429, JSON.stringify(body));
  assert.equal(body.code, 'account_locked');
  assert.equal(body.success, false);
  assert.ok(!body.data?.token, 'travada, e mesmo assim saiu token');
  assert.ok(Number(response.headers.get('retry-after')) > 0);
}

async function errarSenha(alvo, vezes = LOCKOUT_MAX_ATTEMPTS) {
  for (let i = 0; i < vezes; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { status, body } = await entrar(alvo.username, ERRADA);
    assert.equal(status, 401, `tentativa ${i + 1}: ${JSON.stringify(body)}`);
    assert.notEqual(body.code, 'account_locked');
  }
}

describe('a senha', () => {
  it('dez erros, de endereços diferentes, travam a conta — e a senha certa é recusada', async () => {
    const alvo = await pessoa();
    await errarSenha(alvo);

    const certa = await entrar(alvo.username, alvo.password);
    assertTravada(certa);

    // A errada recebe exatamente a mesma resposta: a trava não confere nada.
    const errada = await entrar(alvo.username, ERRADA);
    assertTravada(errada);
    assert.deepEqual(errada.body, certa.body);

    // Pelo e-mail é a mesma conta, e a mesma trava.
    assertTravada(await entrar(alvo.email, alvo.password));

    // Todos os palpites vieram de um endereço só: quem fechou foi o par dele.
    const travada = await daConta(AccountLockout.forUser(alvo.id)).whereNotNull('locked_until').first();
    assert.ok(Number(travada.locked_until) > Date.now());
  });

  it('a trava deixa UMA linha na trilha, sem nada do que foi digitado', async () => {
    const alvo = await pessoa();
    await errarSenha(alvo);
    assertTravada(await entrar(alvo.username, alvo.password));
    assertTravada(await entrar(alvo.username, ERRADA));

    const linhas = await travasNaTrilha(alvo.id);
    assert.equal(linhas.length, 1);
    assert.equal(linhas[0].actor_kind, 'system');
    const detalhe = JSON.parse(linhas[0].detail);
    assert.equal(detalhe.via, 'login');
    assert.equal(detalhe.username, alvo.username);
    assert.ok(!linhas[0].detail.includes(ERRADA));
    assert.ok(!linhas[0].detail.includes(alvo.password));
  });

  it('a trava vence sozinha', async () => {
    const alvo = await pessoa();
    await errarSenha(alvo);
    assertTravada(await entrar(alvo.username, alvo.password));

    // Em vez de esperar quinze minutos, o relógio da linha anda para trás.
    await daConta(AccountLockout.forUser(alvo.id)).update({ locked_until: Date.now() - 1000 });

    const { status, body } = await entrar(alvo.username, alvo.password);
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(body.data.token);
    assert.equal(await linha(AccountLockout.forUser(alvo.id)), undefined);
  });

  it('entrar zera a contagem', async () => {
    const alvo = await pessoa();
    await errarSenha(alvo, LOCKOUT_MAX_ATTEMPTS - 1);
    assert.equal((await entrar(alvo.username, alvo.password)).status, 200);
    assert.equal(await linha(AccountLockout.forUser(alvo.id)), undefined);

    // Mais nove erros não travam: a conta dos nove de antes sumiu.
    await errarSenha(alvo, LOCKOUT_MAX_ATTEMPTS - 1);
    assert.equal((await entrar(alvo.username, alvo.password)).status, 200);
  });

  it('a janela vencida recomeça a contagem', async () => {
    const alvo = await pessoa();
    await errarSenha(alvo, LOCKOUT_MAX_ATTEMPTS - 1);
    await daConta(AccountLockout.forUser(alvo.id)).update({ window_started_at: Date.now() - 16 * 60 * 1000 });
    // Nove erros velhos não somam aos de agora.
    await errarSenha(alvo, LOCKOUT_MAX_ATTEMPTS - 1);
    assert.equal((await entrar(alvo.username, alvo.password)).status, 200);
  });

  it('login que não existe trava do mesmo jeito, e a resposta não diz quem tem conta', async () => {
    const alvo = await pessoa();
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await entrar('ninguem-com-este-nome', ERRADA)).status, 401);
    }
    const inventado = await entrar('ninguem-com-este-nome', ERRADA);
    assertTravada(inventado);

    await errarSenha(alvo);
    const real = await entrar(alvo.username, ERRADA);
    assertTravada(real);
    assert.deepEqual(inventado.body, real.body);

    // O que foi digitado não fica em texto na tabela.
    const linhas = await getDb()('account_lockouts').select('subject');
    assert.ok(linhas.every((l) => !l.subject.includes('ninguem')));
  });

  it('uma rajada simultânea não ganha mais que os dez palpites', async () => {
    const alvo = await pessoa();
    await baldeNovo();
    const respostas = await Promise.all(Array.from({ length: 15 }, () => call(
      `${panelUrl}/api/auth/login`, { method: 'POST', body: { username: alvo.username, password: ERRADA } }
    )));
    const conferidas = respostas.filter((r) => r.status === 401).length;
    const travadas = respostas.filter((r) => r.status === 429 && r.body.code === 'account_locked').length;
    assert.ok(conferidas <= LOCKOUT_MAX_ATTEMPTS, `${conferidas} palpites conferidos`);
    assert.equal(conferidas + travadas, 15);
    assertTravada(await entrar(alvo.username, alvo.password));
  });

  it('a trava de uma conta não toca na outra', async () => {
    const alvo = await pessoa();
    const vizinho = await pessoa();
    await errarSenha(alvo);
    assertTravada(await entrar(alvo.username, alvo.password));
    assert.equal((await entrar(vizinho.username, vizinho.password)).status, 200);
  });

  it('trocar a senha pelo administrador destrava', async () => {
    const alvo = await pessoa();
    await errarSenha(alvo);
    assertTravada(await entrar(alvo.username, alvo.password));

    const nova = 'senha-nova-do-alvo-1';
    const { status, body } = await call(`${panelUrl}/api/users/${alvo.id}`, {
      method: 'PATCH', headers: authHeaders(donaToken), body: { password: nova }
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal((await entrar(alvo.username, nova)).status, 200);
  });
});

describe('o segundo fator', () => {
  it('códigos errados contam, e a senha certa que vem junto não zera nada', async () => {
    const alvo = await pessoa();
    const sessao = await entrar(alvo.username, alvo.password);
    const token = sessao.body.data.token;
    const setup = await call(`${panelUrl}/api/auth/mfa/setup`, {
      method: 'POST', headers: authHeaders(token), body: {}
    });
    const segredo = setup.body.data.secret;
    const ligado = await call(`${panelUrl}/api/auth/mfa/enable`, {
      method: 'POST', headers: authHeaders(token), body: { password: alvo.password, code: totpCode(segredo, totpStep()) }
    });
    assert.equal(ligado.status, 200, JSON.stringify(ligado.body));

    const agora = totpCode(segredo, totpStep());
    const errado = String((Number(agora) + 500_000) % 1_000_000).padStart(6, '0');
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await entrar(alvo.username, alvo.password, { totpCode: errado });
      assert.equal(status, 401, JSON.stringify(body));
      assert.equal(body.code, 'mfa_invalid');
    }

    // Senha e código certos, e mesmo assim não: a conta está travada.
    assertTravada(await entrar(alvo.username, alvo.password, { totpCode: totpCode(segredo, totpStep()) }));
    const linhas = await travasNaTrilha(alvo.id);
    assert.equal(linhas.length, 1);
    assert.equal(JSON.parse(linhas[0].detail).via, 'login_mfa');
  });
});

describe('ativar o 2FA', () => {
  /**
   * A senha pedida na ativação é um oráculo para quem só tem a sessão — e é
   * exatamente quem ela existe para parar: uma sessão sequestrada que cadastra
   * o autenticador do atacante tranca a dona fora da própria conta. Os
   * palpites daqui têm que somar aos do login, como os da troca de senha.
   *
   * O limitador do 2FA é esvaziado a cada tentativa pelo mesmo motivo do
   * `authLimiter` lá em cima: o que este caso prende é a trava por conta, e não
   * o limite por pessoa que vem antes dela.
   */
  it('a senha errada conta na mesma trava do login, e travada não liga nem com a certa', async () => {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    const setup = await call(`${panelUrl}/api/auth/mfa/setup`, {
      method: 'POST', headers: authHeaders(token), body: {}
    });
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    const segredo = setup.body.data.secret;
    const ativar = async (password) => {
      await mfaLimiter.resetKey(`user:${alvo.id}`);
      return call(`${panelUrl}/api/auth/mfa/enable`, {
        method: 'POST', headers: authHeaders(token), body: { password, code: totpCode(segredo, totpStep()) }
      });
    };

    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await ativar(ERRADA);
      assert.equal(status, 401, JSON.stringify(body));
      assert.equal(body.code, 'invalid_password');
    }
    assertTravada(await ativar(alvo.password));
    assertTravada(await entrar(alvo.username, alvo.password));
    const { totp_enabled_at: ligadoEm } = await getDb()('users').where({ id: alvo.id }).first('totp_enabled_at');
    assert.equal(ligadoEm, null, 'travada, a ativação não pode ter acontecido');
    const linhas = await travasNaTrilha(alvo.id);
    assert.equal(JSON.parse(linhas[0].detail).via, 'mfa_enable');
  });

  it('a senha certa zera a contagem, mesmo que o código venha errado', async () => {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    await call(`${panelUrl}/api/auth/mfa/setup`, { method: 'POST', headers: authHeaders(token), body: {} });
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await mfaLimiter.resetKey(`user:${alvo.id}`);
      // eslint-disable-next-line no-await-in-loop
      await call(`${panelUrl}/api/auth/mfa/enable`, {
        method: 'POST', headers: authHeaders(token), body: { password: ERRADA, code: '000000' }
      });
    }
    await mfaLimiter.resetKey(`user:${alvo.id}`);
    const { status, body } = await call(`${panelUrl}/api/auth/mfa/enable`, {
      method: 'POST', headers: authHeaders(token), body: { password: alvo.password, code: 'nao-e-codigo' }
    });
    // O código é do autenticador que a própria pessoa acabou de ler: errá-lo
    // não é palpite em segredo dela, e não pode deixá-la a um passo da trava.
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(body.code, 'mfa_invalid');
    assert.equal(await linha(AccountLockout.forUser(alvo.id)), undefined);
  });
});

describe('desligar o 2FA e trocar os códigos de recuperação', () => {
  /**
   * A senha pedida aqui é o mesmo oráculo da ativação: quem só tem a sessão
   * confere palpites nela sem esbarrar em nada além do limitador do 2FA, que
   * conta por pessoa. Tem que somar na mesma trava.
   */
  async function comDoisFatores() {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    const setup = await call(`${panelUrl}/api/auth/mfa/setup`, { method: 'POST', headers: authHeaders(token), body: {} });
    const segredo = setup.body.data.secret;
    const ligado = await call(`${panelUrl}/api/auth/mfa/enable`, {
      method: 'POST', headers: authHeaders(token), body: { password: alvo.password, code: totpCode(segredo, totpStep()) }
    });
    assert.equal(ligado.status, 200, JSON.stringify(ligado.body));
    return { alvo, token: ligado.body.data.token, segredo };
  }

  for (const [rota, via] of [['mfa/disable', 'mfa_disable'], ['mfa/recovery-codes', 'mfa_recovery']]) {
    it(`${rota}: a senha errada conta na trava, e travada não passa nem com a certa`, async () => {
      const { alvo, token, segredo } = await comDoisFatores();
      const tentar = async (password) => {
        await mfaLimiter.resetKey(`user:${alvo.id}`);
        return call(`${panelUrl}/api/auth/${rota}`, {
          method: 'POST', headers: authHeaders(token), body: { password, code: totpCode(segredo, totpStep() + 1) }
        });
      };
      for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const { status, body } = await tentar(ERRADA);
        assert.equal(status, 401, JSON.stringify(body));
        assert.equal(body.code, 'invalid_password');
      }
      const travada = await tentar(alvo.password);
      assert.equal(travada.status, 429, JSON.stringify(travada.body));
      assert.equal(travada.body.code, 'account_locked');
      // É a mesma trava do login.
      assertTravada(await entrar(alvo.username, alvo.password));
      const linhas = await travasNaTrilha(alvo.id);
      assert.equal(JSON.parse(linhas[0].detail).via, via);
    });
  }
});

describe('a troca de senha', () => {
  it('a senha atual errada conta, na mesma trava do login', async () => {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    const trocar = (currentPassword) => call(`${panelUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: authHeaders(token),
      body: { currentPassword, newPassword: 'outra-senha-boa-1' }
    });

    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await trocar(ERRADA);
      assert.equal(status, 401, JSON.stringify(body));
    }
    assertTravada(await trocar(alvo.password));
    // A mesma trava fecha o formulário de entrada.
    assertTravada(await entrar(alvo.username, alvo.password));
    // E a senha não mudou.
    const { password } = await getDb()('users').where({ id: alvo.id }).first('password');
    const bcrypt = (await import('bcryptjs')).default;
    assert.ok(await bcrypt.compare(alvo.password, password));
    const linhas = await travasNaTrilha(alvo.id);
    assert.equal(JSON.parse(linhas[0].detail).via, 'change_password');
  });

  it('a troca que dá certo zera a contagem', async () => {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await call(`${panelUrl}/api/auth/change-password`, {
        method: 'POST', headers: authHeaders(token), body: { currentPassword: ERRADA, newPassword: 'outra-senha-boa-1' }
      });
    }
    const ok = await call(`${panelUrl}/api/auth/change-password`, {
      method: 'POST', headers: authHeaders(token), body: { currentPassword: alvo.password, newPassword: 'outra-senha-boa-1' }
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(await linha(AccountLockout.forUser(alvo.id)), undefined);
  });
});

describe('o convite', () => {
  it('aceitar com a senha de uma conta que existe conta na mesma trava', async () => {
    const alvo = await pessoa();
    const convite = await call(`${panelUrl}/api/invites`, {
      method: 'POST', headers: authHeaders(donaToken), body: { role: 'tech' }
    });
    assert.equal(convite.status, 201, JSON.stringify(convite.body));
    const aceitar = (password) => call(`${panelUrl}/api/invites/token/join`, {
      method: 'POST', body: { token: convite.body.data.token, username: alvo.username, password }
    });

    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await aceitar(ERRADA);
      assert.equal(status, 401, JSON.stringify(body));
    }
    assertTravada(await aceitar(alvo.password));
    assertTravada(await entrar(alvo.username, alvo.password));
    const linhas = await travasNaTrilha(alvo.id);
    assert.equal(JSON.parse(linhas[0].detail).via, 'invite');
  });

  it('o pedido de conta nova com o nome de alguém não gasta a trava dessa pessoa', async () => {
    // A sonda antiga: nome da vítima, senha qualquer, sem e-mail. Cada uma
    // custava uma tentativa da trava DELA. Agora o pedido de conta nova não
    // confere senha de ninguém — esbarra no e-mail antes de olhar o banco.
    const alvo = await pessoa();
    const convite = await call(`${panelUrl}/api/invites`, {
      method: 'POST', headers: authHeaders(donaToken), body: { role: 'tech' }
    });
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await call(`${panelUrl}/api/invites/token/accept`, {
        method: 'POST', body: { token: convite.body.data.token, username: alvo.username, password: ERRADA }
      });
      assert.equal(status, 400, JSON.stringify(body));
    }
    assert.equal(await linha(AccountLockout.forUser(alvo.id)), undefined);
  });

  it('com "já tenho conta", um login inventado trava igual, como no /login', async () => {
    const convite = await call(`${panelUrl}/api/invites`, {
      method: 'POST', headers: authHeaders(donaToken), body: { role: 'tech' }
    });
    // Outro nome que o do caso do /login lá em cima: o sujeito é o mesmo nos
    // dois caminhos (é o ponto), e aquele já está travado.
    const inventado = 'ninguem-pelo-convite';
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status } = await call(`${panelUrl}/api/invites/token/join`, {
        method: 'POST', body: { token: convite.body.data.token, username: inventado, password: ERRADA }
      });
      assert.equal(status, 401);
    }
    assertTravada(await call(`${panelUrl}/api/invites/token/join`, {
      method: 'POST', body: { token: convite.body.data.token, username: inventado, password: ERRADA }
    }));
  });
});

describe('as telas que pedem a senha de novo', () => {
  const zerarMapa = (token, password) => call(`${panelUrl}/api/mapping-data/reset`, {
    method: 'DELETE', headers: authHeaders(token), body: { password }
  });

  it('a senha errada conta na mesma trava do login, e travada a certa não passa', async () => {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await zerarMapa(token, ERRADA);
      assert.equal(status, 400, JSON.stringify(body));
    }
    // Travada, a senha certa recebe a mesma recusa — a tela não vira oráculo.
    const travada = await zerarMapa(token, alvo.password);
    assert.equal(travada.status, 400, JSON.stringify(travada.body));
    assertTravada(await entrar(alvo.username, alvo.password));
    const linhas = await travasNaTrilha(alvo.id);
    assert.equal(JSON.parse(linhas[0].detail).via, 'mapping_reset');
  });

  it('a senha certa zera a contagem: quem confirma sempre não se tranca', async () => {
    const alvo = await pessoa();
    const token = (await entrar(alvo.username, alvo.password)).body.data.token;
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await zerarMapa(token, ERRADA);
    }
    const ok = await zerarMapa(token, alvo.password);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(await linha(AccountLockout.forUser(alvo.id)), undefined);
  });
});
