import http from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * O cadastro público não é um remetente de WhatsApp, e o nome de usuário não é
 * um e-mail.
 *
 * 1. `POST /api/auth/signup` é anônima. A boas-vindas saía do número oficial da
 *    plataforma para QUALQUER telefone digitado, com o nome do provedor (texto
 *    livre de quem chamou) dentro — um phishing com a cara da plataforma, a
 *    vinte por quinze minutos por IP. Agora só sai depois que o e-mail do dono
 *    foi provado, uma única vez, e com texto fixo.
 * 2. Nome com `@` casa, em `User.loginConflict`, com o e-mail de outra pessoa:
 *    quem se renomeia para o endereço de um colega o declara "tomado" no deploy
 *    inteiro. Só o cadastro recusava; agora toda porta de escrita recusa, e a
 *    troca de nome pede a senha atual.
 */
process.env.EDITION = 'saas';
process.env.TENANT_BASE_DOMAIN = 'painel.test';

const { getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { smtpDeMentira, decodificarQuotedPrintable } = await import('./helpers/fakeSmtp.js');
const { default: PlatformNotifyService } = await import('../src/services/platformNotifyService.js');
const { usernameProblem } = await import('../src/utils/helpers.js');
const { resetMailTransport } = await import('../src/services/mail/index.js');
const { authLimiter } = await import('../src/middleware/rateLimit.js');

function callAs(host, url, { method = 'GET', headers = {}, body } = {}) {
  const target = new URL(url);
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method,
      headers: {
        Host: host,
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        resolve({ status: response.statusCode, body: parsed });
      });
    });
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

let panelUrl;
let smtp;
let recebidas;
let enviosWhatsapp = [];
const originalSendWhatsapp = PlatformNotifyService.sendWhatsapp;

const CASA = 'default.painel.test';
const casa = (path, options) => callAs(CASA, `${panelUrl}${path}`, options);

let contador = 0;
const cadastro = (extra = {}) => {
  contador += 1;
  return {
    providerName: `ISP ${contador}`,
    slug: `hard-${contador}`,
    username: `dono-hard-${contador}`,
    password: 'senha-do-dono-1',
    email: `dono-hard-${contador}@exemplo.test`,
    ...extra
  };
};

before(async () => {
  ({ panelUrl } = await startTestServers());
  await casa('/api/auth/setup', {
    method: 'POST',
    body: { username: 'owner', password: 'owner-senha-1', email: 'owner@exemplo.test' }
  });
  ({ server: smtp, recebidas } = smtpDeMentira());
  await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
  process.env.SMTP_URL = `smtp://usuario:senha@127.0.0.1:${smtp.address().port}?ignoreTLS=true`;
  process.env.MAIL_FROM = 'painel@exemplo.test';
  resetMailTransport();
  PlatformNotifyService.sendWhatsapp = async (phone, text) => {
    enviosWhatsapp.push({ phone, text });
    return true;
  };
});

after(async () => {
  PlatformNotifyService.sendWhatsapp = originalSendWhatsapp;
  resetMailTransport();
  delete process.env.SMTP_URL;
  delete process.env.MAIL_FROM;
  await new Promise((resolve) => smtp.close(resolve));
  await stopTestServers();
});

beforeEach(async () => {
  recebidas.length = 0;
  enviosWhatsapp = [];
  await authLimiter.resetKey('default|127.0.0.1');
});

const tokenDaProva = () => {
  const mensagem = decodificarQuotedPrintable(recebidas[recebidas.length - 1]);
  return mensagem.match(/\/verify-email#([0-9a-f]{64})/)[1];
};

const esperarEnvio = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('boas-vindas pelo WhatsApp da plataforma', () => {
  it('não sai no cadastro: o número ainda não é de ninguém provado', async () => {
    const corpo = cadastro({ phone: '11999990000', providerName: 'Provedor Alfa' });
    const res = await casa('/api/auth/signup', { method: 'POST', body: corpo });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await esperarEnvio();
    assert.equal(
      enviosWhatsapp.filter((e) => String(e.phone).includes('11999990000')).length,
      0,
      'nada pode sair para o número digitado antes da prova do e-mail'
    );
  });

  it('sai uma vez, depois da prova, com texto fixo (sem nome do provedor nem usuário)', async () => {
    const corpo = cadastro({ phone: '11999990001', providerName: 'Provedor Beta Ltda.' });
    const res = await casa('/api/auth/signup', { method: 'POST', body: corpo });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const token = tokenDaProva();
    const confirmado = await callAs(`${corpo.slug}.painel.test`, `${panelUrl}/api/auth/email/verify/confirm`, {
      method: 'POST', body: { token }
    });
    assert.equal(confirmado.status, 200, JSON.stringify(confirmado.body));
    await esperarEnvio();
    const enviados = enviosWhatsapp.filter((e) => String(e.phone).includes('11999990001'));
    assert.equal(enviados.length, 1, JSON.stringify(enviosWhatsapp));
    assert.ok(!enviados[0].text.includes('Provedor Beta'), 'texto livre do chamador fora da mensagem');
    assert.ok(!enviados[0].text.includes(corpo.username), 'o usuário também');
    assert.ok(enviados[0].text.includes(`${corpo.slug}.painel.test`), 'o painel, que vem do subdomínio validado');

    // Idempotente: a marca é consumida ao enviar, então uma nova prova (troca
    // de e-mail, por exemplo) não repete a boas-vindas.
    const tenant = await getDb()('tenants').where({ slug: corpo.slug }).first();
    assert.equal(tenant.signup_welcome_phone, null);
  });

  it('sem telefone no cadastro, a prova não manda nada', async () => {
    const corpo = cadastro();
    await casa('/api/auth/signup', { method: 'POST', body: corpo });
    await callAs(`${corpo.slug}.painel.test`, `${panelUrl}/api/auth/email/verify/confirm`, {
      method: 'POST', body: { token: tokenDaProva() }
    });
    await esperarEnvio();
    assert.equal(enviosWhatsapp.length, 0);
  });
});

describe('nome do provedor no cadastro', () => {
  const recusados = [
    'Veja https://golpe.example/x',
    'http://golpe.example',
    'visite www.golpe.com',
    'evil.example/login',
    'bit.ly/x',
    'golpe.com?x=1',
    'golpe.com:8080',
    '10.0.0.1',
    'Linha um\nLinha dois',
    'Com\u0007controle',
    'Pague <b>agora</b>',
    'Fale no @golpe'
  ];
  for (const nome of recusados) {
    it(`recusa ${JSON.stringify(nome)}`, async () => {
      const res = await casa('/api/auth/signup', { method: 'POST', body: cadastro({ providerName: nome }) });
      assert.equal(res.status, 400, JSON.stringify(res.body));
    });
  }

  const aceitos = [
    'Fibra & Cia Ltda.',
    'Telecomunicações São João S/A',
    "D'Ávila Net - ME",
    'Internet (Centro) EIRELI',
    'Conexão Ação 2000',
    'Провайдер Север',
    '光纤网络',
    'Giga.net Telecom',
    'Vero.com',
    'Norte.Net',
    'golpe.com',
    'Net+ Fibra',
    'Wi_Fi Link',
    'Alô Internet!',
    'Fibra 100% Rápida',
    'Telecom #1',
    'Provedor "Top"',
    'Net:Fibra'
  ];
  for (const nome of aceitos) {
    it(`aceita ${JSON.stringify(nome)}`, async () => {
      const res = await casa('/api/auth/signup', { method: 'POST', body: cadastro({ providerName: nome }) });
      assert.equal(res.status, 201, JSON.stringify(res.body));
    });
  }
});

describe('nome de usuário sem @ em toda porta de escrita', () => {
  let adminToken;
  let adminId;
  let adminHost;
  const comoAdmin = (path, options = {}) => callAs(adminHost, `${panelUrl}${path}`, {
    ...options, headers: { Authorization: `Bearer ${adminToken}`, ...(options.headers || {}) }
  });

  before(async () => {
    const corpo = cadastro({ username: 'admin-renomeia', password: 'senha-do-admin-9' });
    await casa('/api/auth/signup', { method: 'POST', body: corpo });
    adminHost = `${corpo.slug}.painel.test`;
    const login = await callAs(adminHost, `${panelUrl}/api/auth/login`, {
      method: 'POST', body: { username: corpo.username, password: corpo.password }
    });
    adminToken = login.body?.data?.token;
    assert.ok(adminToken, JSON.stringify(login.body));
    adminId = (await getDb()('users').where({ username: corpo.username }).first()).id;
  });

  it('change-username recusa @ no nome novo', async () => {
    const res = await comoAdmin('/api/auth/change-username', {
      method: 'POST',
      body: { currentUsername: 'admin-renomeia', newUsername: 'vitima@exemplo.test', currentPassword: 'senha-do-admin-9' }
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal((await getDb()('users').where({ id: adminId }).first()).username, 'admin-renomeia');
  });

  it('change-username exige a senha atual', async () => {
    const sem = await comoAdmin('/api/auth/change-username', {
      method: 'POST', body: { currentUsername: 'admin-renomeia', newUsername: 'novo-nome-1' }
    });
    assert.equal(sem.status, 400, JSON.stringify(sem.body));
    const errada = await comoAdmin('/api/auth/change-username', {
      method: 'POST', body: { currentUsername: 'admin-renomeia', newUsername: 'novo-nome-1', currentPassword: 'senha-errada-99' }
    });
    assert.equal(errada.status, 401, JSON.stringify(errada.body));
    assert.equal((await getDb()('users').where({ id: adminId }).first()).username, 'admin-renomeia');
    const certa = await comoAdmin('/api/auth/change-username', {
      method: 'POST', body: { currentUsername: 'admin-renomeia', newUsername: 'novo-nome-1', currentPassword: 'senha-do-admin-9' }
    });
    assert.equal(certa.status, 200, JSON.stringify(certa.body));
    await getDb()('users').where({ id: adminId }).update({ username: 'admin-renomeia' });
  });

  it('POST /api/users recusa @ no nome', async () => {
    const res = await comoAdmin('/api/users', {
      method: 'POST',
      body: { username: 'novo@exemplo.test', password: 'senha-do-novo-10', email: 'novo-op@exemplo.test', role: 'viewer' }
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
  });

  it('PATCH /api/users/:id recusa @ no nome novo', async () => {
    const criado = await comoAdmin('/api/users', {
      method: 'POST',
      body: { username: 'operador-sem-arroba', password: 'senha-do-novo-10', email: 'op-sem@exemplo.test', role: 'viewer' }
    });
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    const { id } = await getDb()('users').where({ username: 'operador-sem-arroba' }).first();
    const res = await comoAdmin(`/api/users/${id}`, { method: 'PATCH', body: { username: 'vitima@exemplo.test' } });
    assert.equal(res.status, 400, JSON.stringify(res.body));
  });

  it('quem já tem @ no nome continua entrando; só o valor novo é recusado', async () => {
    const antigo = cadastro({ username: 'legado-sem-arroba', password: 'senha-do-legado-1' });
    await casa('/api/auth/signup', { method: 'POST', body: antigo });
    await getDb()('users').where({ username: antigo.username }).update({ username: 'legado@antigo' });
    const login = await callAs(`${antigo.slug}.painel.test`, `${panelUrl}/api/auth/login`, {
      method: 'POST', body: { username: 'legado@antigo', password: antigo.password }
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(usernameProblem('legado@antigo'), 'auth.signupUsernameAt');
    assert.equal(usernameProblem('legado-antigo'), null);
  });
});
