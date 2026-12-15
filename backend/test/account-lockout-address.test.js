import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * A trava por conta como arma de negação de serviço — ver `AccountLockout`.
 *
 * Com a trava só por conta, onze senhas erradas de UM endereço trancavam a dona
 * para todo mundo, e repetir isso a cada quinze minutos a deixava fora para
 * sempre. Agora o endereço de quem erra trava a si mesmo nos dez palpites
 * (IPv6 colapsado em /64, o mesmo `ipKey` dos limitadores), e a conta só trava
 * com o triplo somando todos os endereços: quem distribui os palpites continua
 * com teto.
 *
 * `trust proxy` ligado no app depois de o harness subir (ele fixa
 * `TRUST_PROXY=0` ao carregar), para o `X-Forwarded-For` valer e o teste poder
 * ter endereços diferentes.
 */
const {
  app, authHeaders, call, getDb, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { authLimiter, tenantIpKey } = await import('../src/middleware/rateLimit.js');
const {
  default: AccountLockout, LOCKOUT_ACCOUNT_MAX_ATTEMPTS, LOCKOUT_MAX_ATTEMPTS
} = await import('../src/models/AccountLockout.js');

const ERRADA = 'senha-errada-000';

let panelUrl;
let donaToken;
let seq = 0;

before(async () => {
  ({ panelUrl } = await startTestServers());
  app.set('trust proxy', 1);
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  donaToken = setup.body.data.token;
});

after(async () => {
  await stopTestServers();
});

async function pessoa() {
  seq += 1;
  const dados = {
    username: `alvo${seq}`, password: `senha-do-alvo-${seq}`, email: `alvo${seq}@exemplo.test`, role: 'admin'
  };
  const { status, body } = await call(`${panelUrl}/api/users`, {
    method: 'POST', headers: authHeaders(donaToken), body: dados
  });
  assert.equal(status, 201, JSON.stringify(body));
  return { ...dados, id: body.data.user.id };
}

/** Entra como se viesse de `ip`; o balde do limitador de entrada é esvaziado. */
async function entrar(ip, username, password) {
  const host = new URL(panelUrl).host;
  await authLimiter.resetKey(tenantIpKey({ ip, headers: { host } }));
  return call(`${panelUrl}/api/auth/login`, {
    method: 'POST', headers: { 'X-Forwarded-For': ip }, body: { username, password }
  });
}

const travada = (r) => r.status === 429 && r.body.code === 'account_locked';

describe('a trava por endereço', () => {
  it('um endereço só, errando à vontade, não tranca a dona de outro endereço', async () => {
    const alvo = await pessoa();
    const atacante = '203.0.113.9';
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await entrar(atacante, alvo.username, ERRADA)).status, 401);
    }
    // O atacante bate na trava, e a senha certa dele também é recusada.
    assert.ok(travada(await entrar(atacante, alvo.username, alvo.password)));
    // Insistir não soma na conta.
    for (let i = 0; i < 40; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await entrar(atacante, alvo.username, ERRADA);
    }
    // A dona, de outro endereço, entra.
    const dona = await entrar('198.51.100.7', alvo.username, alvo.password);
    assert.equal(dona.status, 200, JSON.stringify(dona.body));
  });

  it('o mesmo /64 de IPv6 é um endereço só', async () => {
    const alvo = await pessoa();
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await entrar(`2001:db8:aa:bb::${i + 1}`, alvo.username, ERRADA);
    }
    // Outro endereço do mesmo /64: o par já está travado.
    assert.ok(travada(await entrar('2001:db8:aa:bb::ffff', alvo.username, alvo.password)));
    // E a dona, de fora do /64, entra.
    assert.equal((await entrar('2001:db8:cc:dd::1', alvo.username, alvo.password)).status, 200);
  });

  it('quem distribui os palpites por muitos endereços continua com teto: a conta trava', async () => {
    const alvo = await pessoa();
    const enderecos = ['192.0.2.1', '192.0.2.2', '192.0.2.3'];
    assert.equal(enderecos.length * LOCKOUT_MAX_ATTEMPTS, LOCKOUT_ACCOUNT_MAX_ATTEMPTS);
    for (const ip of enderecos) {
      for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        assert.equal((await entrar(ip, alvo.username, ERRADA)).status, 401);
      }
    }
    // Um quarto endereço, com a senha certa, já encontra a conta travada.
    assert.ok(travada(await entrar('192.0.2.4', alvo.username, alvo.password)));
  });

  it('entrar zera a conta e os pares', async () => {
    const alvo = await pessoa();
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await entrar('192.0.2.50', alvo.username, ERRADA);
    }
    assert.equal((await entrar('192.0.2.51', alvo.username, alvo.password)).status, 200);
    // Os nove de antes sumiram: mais nove do mesmo endereço não travam.
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await entrar('192.0.2.50', alvo.username, ERRADA)).status, 401);
    }
  });

  it('sem endereço (dentro da sessão, convite, script) o teto da conta segue sendo o de sempre', async () => {
    const alvo = await pessoa();
    const sujeito = AccountLockout.forUser(alvo.id);
    let ultima;
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS + 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      ultima = await AccountLockout.attempt(sujeito);
    }
    assert.equal(ultima.allowed, false);
    await AccountLockout.clear(sujeito);
    assert.equal((await AccountLockout.attempt(sujeito)).allowed, true);
  });
  it('onze erros espalhados por dois endereços não trancam a conta na confirmação de senha da sessão', async () => {
    const alvo = await pessoa();
    // Antes da cadeia de erros: o login que dá certo zera a contagem.
    const token = (await entrar('192.0.2.60', alvo.username, alvo.password)).body.data.token;
    for (let i = 0; i < 6; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await entrar('192.0.2.61', alvo.username, ERRADA)).status, 401);
    }
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await entrar('192.0.2.62', alvo.username, ERRADA)).status, 401);
    }
    // 11 palpites na conta, todos permitidos (o teto dela é 30). A confirmação de
    // senha de quem tem a sessão conta no PAR do endereço dela, e não contra o
    // teto de dez da conta inteira: a troca com a senha certa passa.
    const trocar = await call(`${panelUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'X-Forwarded-For': '192.0.2.63' },
      body: { currentPassword: alvo.password, newPassword: 'outra-senha-boa-1' }
    });
    assert.equal(trocar.status, 200, JSON.stringify(trocar.body));
    // E a conta seguiu aberta para os demais endereços.
    assert.equal((await entrar('192.0.2.64', alvo.username, 'outra-senha-boa-1')).status, 200);
  });

  it('o 429 do 2FA (desligar/recuperação) carrega o tempo da trava para o Retry-After', async () => {
    const alvo = await pessoa();
    const { default: MfaService } = await import('../src/services/mfaService.js');
    const user = await getDb()('users').where({ id: alvo.id }).first();
    const address = '192.0.2.71';
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS + 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await AccountLockout.attempt(AccountLockout.forUser(alvo.id), Date.now(), { address });
    }
    await assert.rejects(
      MfaService.confirmIdentity(user, alvo.password, '000000', 'mfa_disable', { address }),
      (erro) => erro.code === 'account_locked' && erro.status === 429 && erro.retryAfter > 0
    );
  });
});

