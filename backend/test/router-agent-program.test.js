import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { AGENT_VERSION, startAgent } from '../agent/skygenpanel-agent.mjs';
import { startGenieAcsStub } from './helpers/genieacs-stub.js';

/**
 * O alvo `router` do agente (1.2.0): pedidos do painel para RBs MikroTik.
 *
 * O que estes testes guardam é a recusa. O agente é um pé dentro da rede do
 * provedor; se o painel for comprometido, ele não pode virar proxy. Por isso
 * cada caso de `bad_request` confere também que a RB falsa NÃO recebeu nada:
 * recusar depois de já ter feito a requisição seria recusa só no nome.
 */

const AGENT_FILE = fileURLToPath(new URL('../agent/skygenpanel-agent.mjs', import.meta.url));
const TOKEN = `sgpa_${'A'.repeat(20)}${'b'.repeat(23)}`;
const CONNECT_PATH = '/api/genieacs-agent/connect';
const FAST = { minMs: 20, maxMs: 200 };
const BASIC = `Basic ${Buffer.from('admin:SENHA-DA-RB-SECRETA').toString('base64')}`;

const cleanups = [];
after(async () => {
  for (const fn of cleanups.reverse()) await fn();
});

function within(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`tempo esgotado: ${label}`)), ms); })
  ]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const b64 = (value) => Buffer.from(value).toString('base64');
const fromB64 = (value) => Buffer.from(value, 'base64').toString('utf8');

function captureLogger() {
  const lines = [];
  const push = (level) => (...args) => lines.push(`${level} ${args.map(String).join(' ')}`);
  return { lines, logger: { info: push('info'), warn: push('warn'), error: push('error') }, text: () => lines.join('\n') };
}

/** O painel falso: o mesmo do teste do programa, reduzido ao que se usa aqui. */
async function startPanel() {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
  const wss = new WebSocketServer({ noServer: true });
  const panel = { connections: [], waiters: [] };
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== CONNECT_PATH || req.headers.authorization !== `Bearer ${TOKEN}`) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = { ws, messages: [], waiters: [] };
      ws.on('message', (data, isBinary) => {
        let message = null;
        try { message = isBinary ? null : JSON.parse(data.toString('utf8')); } catch { message = null; }
        conn.messages.push(message);
        for (const waiter of [...conn.waiters]) waiter();
      });
      conn.next = (predicate, label = 'mensagem') => within(new Promise((resolve) => {
        const check = () => {
          const found = conn.messages.find((message) => message && predicate(message));
          if (found) {
            conn.waiters = conn.waiters.filter((waiter) => waiter !== check);
            resolve(found);
          }
        };
        conn.waiters.push(check);
        check();
      }), 10_000, label);
      conn.request = (request) => {
        ws.send(JSON.stringify({ type: 'request', headers: {}, body: null, timeoutMs: 5000, ...request }));
        return conn.next((message) => message.id === request.id && message.type !== 'hello', `resposta ${request.id}`);
      };
      panel.connections.push(conn);
      for (const waiter of panel.waiters.splice(0)) waiter();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  panel.url = `http://127.0.0.1:${server.address().port}`;
  panel.connection = (index) => within(new Promise((resolve) => {
    const check = () => (panel.connections[index] ? resolve(panel.connections[index]) : panel.waiters.push(check));
    check();
  }), 5000, `conexão #${index}`);
  cleanups.push(async () => {
    for (const client of wss.clients) client.terminate();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return panel;
}

/**
 * Uma "RB" falsa: guarda cada requisição recebida (com o corpo) e responde com
 * `rb.handler`. `bind` permite um endereço diferente do 127.0.0.1 do painel, para
 * os testes que conferem que o endereço da RB não aparece no log.
 */
async function startRb({ tls = false, bind = '127.0.0.1' } = {}) {
  const rb = { hits: [], handler: null, tls };
  const onRequest = (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      rb.hits.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (rb.handler) { rb.handler(req, res); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'x=1' });
      res.end(JSON.stringify({ ok: true }));
    });
  };
  let server;
  if (tls) {
    const dir = mkdtempSync(join(tmpdir(), 'rb-tls-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'),
      '-subj', '/CN=127.0.0.1', '-days', '2', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    server = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, onRequest);
    rmSync(dir, { recursive: true, force: true });
  } else {
    server = http.createServer(onRequest);
  }
  await new Promise((resolve) => server.listen(0, bind, resolve));
  rb.host = bind;
  rb.port = server.address().port;
  rb.endpoint = `${bind}:${rb.port}`;
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return rb;
}

function launch(panel, extra = {}) {
  const log = captureLogger();
  const agent = startAgent({ panelUrl: panel.url, token: TOKEN, logger: log.logger, backoff: FAST, ...extra });
  cleanups.push(() => agent.stop());
  return { agent, log };
}

/** Painel + RB + agente só de RBs, com a primeira conexão pronta. */
async function setup({ rbOptions, agentOptions } = {}) {
  const panel = await startPanel();
  const rb = await startRb(rbOptions);
  const { agent, log } = launch(panel, { routerHosts: [rb.endpoint], ...agentOptions });
  const conn = await panel.connection(0);
  await conn.next((message) => message.type === 'hello');
  return { panel, rb, agent, log, conn };
}

/** O frame de pedido de RB, com o contrato do painel; `over` sobrescreve qualquer campo. */
function frame(rb, over = {}) {
  return {
    id: `r${Math.random().toString(36).slice(2, 8)}`,
    target: 'router',
    router: { host: rb.host, port: rb.port, tls: rb.tls, verifyTls: false },
    method: 'GET',
    path: '/rest/system/resource?.proplist=version,board-name,uptime',
    headers: { Authorization: BASIC, Accept: 'application/json' },
    body: null,
    ...over
  };
}

async function refused(conn, rb, over, pattern, hitsBefore = rb.hits.length) {
  const reply = await conn.request(frame(rb, over));
  assert.equal(reply.type, 'error', JSON.stringify(reply));
  assert.equal(reply.code, 'bad_request');
  assert.match(reply.message, pattern);
  assert.equal(rb.hits.length, hitsBefore, 'a RB não pode ter recebido nada');
  return reply;
}

describe('agente de RB: execução', () => {
  it('a versão sobe para 1.2.0 e o hello a anuncia', async () => {
    assert.equal(AGENT_VERSION, '1.2.0');
    const { conn } = await setup();
    const hello = await conn.next((message) => message.type === 'hello');
    assert.deepEqual(hello, { type: 'hello', version: '1.2.0' });
  });

  it('GET system/resource: URL montada pelo agente, só os cabeçalhos permitidos, resposta limpa', async () => {
    const { rb, conn } = await setup();
    const reply = await conn.request(frame(rb, {
      id: 'g1',
      headers: { Authorization: BASIC, Accept: 'application/json', Cookie: 'painel=1', Host: 'outro.exemplo', 'X-Forwarded-For': '10.9.9.9' }
    }));
    assert.equal(reply.type, 'response');
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(fromB64(reply.body)), { ok: true });
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.equal(rb.hits.length, 1);
    const [hit] = rb.hits;
    assert.equal(hit.method, 'GET');
    assert.equal(hit.url, '/rest/system/resource?.proplist=version,board-name,uptime');
    assert.equal(hit.headers.authorization, BASIC);
    assert.equal(hit.headers.accept, 'application/json');
    assert.equal(hit.headers.cookie, undefined);
    assert.equal(hit.headers['x-forwarded-for'], undefined);
    assert.equal(hit.headers.host, `${rb.host}:${rb.port}`);
  });

  it('as três listas do PPPoE, com .proplist', async () => {
    const { rb, conn } = await setup();
    for (const path of ['/rest/ppp/secret?.proplist=.id,name', '/rest/ppp/active?.proplist=name', '/rest/ppp/profile?.proplist=.id,name', '/rest/ppp/secret?.proplist=.id,name,profile', '/rest/ppp/active?.proplist=name,address', '/rest/ppp/active?.proplist=name%2Caddress%2Cuptime']) {
      const reply = await conn.request(frame(rb, { path }));
      assert.equal(reply.type, 'response', path);
      assert.equal(reply.status, 200, path);
    }
    assert.deepEqual(rb.hits.map((hit) => hit.url), [
      '/rest/ppp/secret?.proplist=.id,name', '/rest/ppp/active?.proplist=name', '/rest/ppp/profile?.proplist=.id,name',
      '/rest/ppp/secret?.proplist=.id,name,profile', '/rest/ppp/active?.proplist=name,address', '/rest/ppp/active?.proplist=name%2Caddress%2Cuptime'
    ]);
  });

  it('PUT/PATCH com corpo JSON íntegro; DELETE de segredo e de sessão ativa; id com * e com %2A', async () => {
    const { rb, conn } = await setup();
    const novo = JSON.stringify({ name: 'cliente.01', password: 'SENHA-PPPOE', service: 'pppoe', profile: 'plano-100' });
    const put = await conn.request(frame(rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64(novo), headers: { Authorization: BASIC, 'Content-Type': 'application/json' } }));
    assert.equal(put.type, 'response');
    const patch = await conn.request(frame(rb, { method: 'PATCH', path: '/rest/ppp/secret/*1A', body: b64('{"disabled":"true"}') }));
    assert.equal(patch.type, 'response');
    const delSecret = await conn.request(frame(rb, { method: 'DELETE', path: '/rest/ppp/secret/%2A1f' }));
    assert.equal(delSecret.type, 'response');
    const delActive = await conn.request(frame(rb, { method: 'DELETE', path: '/rest/ppp/active/*ABCDEF0123456789' }));
    assert.equal(delActive.type, 'response');

    assert.deepEqual(rb.hits.map((hit) => `${hit.method} ${hit.url}`), [
      'PUT /rest/ppp/secret', 'PATCH /rest/ppp/secret/*1A', 'DELETE /rest/ppp/secret/%2A1f', 'DELETE /rest/ppp/active/*ABCDEF0123456789'
    ]);
    assert.equal(rb.hits[0].body, novo);
    assert.equal(rb.hits[0].headers['content-type'], 'application/json');
    assert.equal(rb.hits[1].body, '{"disabled":"true"}');
    assert.equal(rb.hits[1].headers['content-type'], 'application/json', 'o agente completa o content-type quando há corpo');
    assert.equal(rb.hits[2].body, '');
  });

  it('o status de erro da RB volta como resposta (o painel decide o que fazer)', async () => {
    const { rb, conn } = await setup();
    rb.handler = (req, res) => { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":404,"message":"no such item"}'); };
    const reply = await conn.request(frame(rb, { method: 'DELETE', path: '/rest/ppp/secret/*FF' }));
    assert.equal(reply.type, 'response');
    assert.equal(reply.status, 404);
  });

  it('redirecionamento NÃO é seguido: o 3xx volta ao painel e o destino não recebe nada', async () => {
    const { rb, conn } = await setup();
    const alvo = await startRb();
    rb.handler = (req, res) => { res.writeHead(302, { Location: `http://${alvo.endpoint}/rest/system/resource` }); res.end(); };
    const reply = await conn.request(frame(rb));
    assert.equal(reply.type, 'response');
    assert.equal(reply.status, 302);
    assert.match(reply.headers.location, /^http:\/\//);
    await sleep(100);
    assert.equal(alvo.hits.length, 0);
  });

  it('RB fora do ar → upstream_unreachable; RB muda → timeout (limitado a 30 s, aqui 300 ms pelo painel)', async () => {
    const { rb, conn } = await setup();
    rb.handler = () => { /* nunca responde */ };
    const lento = await conn.request(frame(rb, { id: 'lento', timeoutMs: 300 }));
    assert.equal(lento.type, 'error');
    assert.equal(lento.code, 'timeout');
    assert.match(lento.message, /a RB/);

    const panel2 = await startPanel();
    // Porta onde ninguém escuta: abre e fecha um servidor para descobrir uma livre.
    const livre = await new Promise((resolve) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
    launch(panel2, { routerHosts: `127.0.0.1:${livre}` });
    const conn2 = await panel2.connection(0);
    await conn2.next((message) => message.type === 'hello');
    const reply = await conn2.request(frame({ host: '127.0.0.1', port: livre, tls: false }));
    assert.equal(reply.type, 'error');
    assert.equal(reply.code, 'upstream_unreachable');
    assert.match(reply.message, /ECONNREFUSED/);
    assert.ok(!reply.message.includes('127.0.0.1'), 'a mensagem de erro não carrega o endereço da RB');
  });

  it('o prazo do painel é limitado a 30 s no alvo router (um timeoutMs de horas não prende a vaga)', async () => {
    const { rb, conn } = await setup();
    rb.handler = () => {};
    // Não dá para esperar 30 s: confere só que o pedido absurdo é aceito (clamp, não recusa).
    const pending = conn.request(frame(rb, { id: 'horas', timeoutMs: 3_600_000 }));
    await sleep(150);
    assert.equal(rb.hits.length, 1, 'o pedido foi aceito e enviado');
    pending.catch(() => {});
  });
});

describe('agente de RB: o que ele recusa', () => {
  it('host fora de ROUTER_HOSTS, porta diferente, outro IP — sem revelar a lista', async () => {
    const { rb, conn } = await setup();
    const reply = await refused(conn, rb, { router: { host: rb.host, port: rb.port + 1, tls: false, verifyTls: false } }, /RB fora de ROUTER_HOSTS/);
    assert.ok(!reply.message.includes(rb.endpoint) && !reply.message.includes(String(rb.port)), 'a mensagem não repete a lista');
    await refused(conn, rb, { router: { host: '127.0.0.2', port: rb.port, tls: false, verifyTls: false } }, /fora de ROUTER_HOSTS/);
    await refused(conn, rb, { router: { host: 'localhost', port: rb.port, tls: false, verifyTls: false } }, /fora de ROUTER_HOSTS/);
    await refused(conn, rb, { router: { host: '169.254.169.254', port: 80, tls: false, verifyTls: false } }, /fora de ROUTER_HOSTS/);
  });

  it('host/porta malformados: esquema, caminho, espaço, controle, @, porta fora de faixa ou não inteira', async () => {
    const { rb, conn } = await setup();
    const ruins = [
      { host: `http://${rb.host}`, port: rb.port },
      { host: `${rb.host}/x`, port: rb.port },
      { host: `${rb.host} `, port: rb.port },
      { host: `${rb.host}\r\nX: y`, port: rb.port },
      { host: `user@${rb.host}`, port: rb.port },
      { host: `${rb.host}:${rb.port}`, port: rb.port },
      { host: '*.exemplo.com', port: rb.port },
      { host: '', port: rb.port },
      { host: 10, port: rb.port },
      { host: rb.host, port: 0 },
      { host: rb.host, port: 65536 },
      { host: rb.host, port: String(rb.port) },
      { host: rb.host, port: rb.port + 0.5 },
      { host: rb.host }
    ];
    for (const router of ruins) {
      await refused(conn, rb, { router: { tls: false, verifyTls: false, ...router } }, /RB inválida|fora de ROUTER_HOSTS/);
    }
    await refused(conn, rb, { router: null }, /RB ausente/);
    await refused(conn, rb, { router: [rb.host, rb.port] }, /RB ausente/);
    await refused(conn, rb, { router: { host: rb.host, port: rb.port, tls: 'false', verifyTls: false } }, /tls precisa ser booleano/);
    await refused(conn, rb, { router: { host: rb.host, port: rb.port, tls: false, verifyTls: 'true' } }, /verifyTls precisa ser booleano/);
  });

  it('caminho fora da tabela e método errado no caminho certo', async () => {
    const { rb, conn } = await setup();
    const fora = [
      ['GET', '/rest/system/script'], ['GET', '/rest/user'], ['GET', '/rest/file'], ['POST', '/rest/execute'],
      ['GET', '/rest/ip/address'], ['GET', '/rest'], ['GET', '/'], ['GET', '/rest/system/resource/'],
      ['GET', '/rest/system/resource/extra'], ['GET', '/rest/ppp/secret/'], ['GET', '/rest/ppp/secret/*1'],
      ['GET', '/REST/system/resource'], ['GET', '/rest/ppp/Secret'], ['GET', '/rest//ppp/secret'],
      ['GET', '/rest/./ppp/secret'], ['GET', 'rest/system/resource'], ['GET', 'http://x/rest/system/resource'],
      ['GET', '/rest/system/resource;x'], ['GET', '/rest/ppp/secret/*1/extra'], ['PUT', '/rest/ppp/secret/*1'],
      ['PATCH', '/rest/ppp/secret'], ['DELETE', '/rest/ppp/secret'], ['DELETE', '/rest/ppp/profile/*1'],
      ['PATCH', '/rest/ppp/active/*1'], ['PUT', '/rest/ppp/active'], ['POST', '/rest/ppp/secret'],
      ['POST', '/rest/system/resource'], ['PUT', '/rest/system/resource'], ['DELETE', '/rest/system/resource']
    ];
    for (const [method, path] of fora) {
      const body = method === 'PUT' || method === 'PATCH' ? b64('{}') : null;
      await refused(conn, rb, { method, path, body }, /não permitido|fora da tabela|não relativo|inválido|canônico|\/\//);
    }
    await refused(conn, rb, { method: 'get' }, /método não permitido/);
    await refused(conn, rb, { method: undefined }, /método não permitido/);
    await refused(conn, rb, { path: undefined }, /caminho ausente/);
    await refused(conn, rb, { path: 42 }, /caminho ausente/);
  });

  it('.., %2e%2e, //, \\, controle, # e caminho longo demais', async () => {
    const { rb, conn } = await setup();
    const maus = [
      '/rest/../system/resource', '/rest/ppp/secret/../../user', '/rest/%2e%2e/user', '/rest/%2E%2e/user', '/rest/.%2E/user',
      '/rest/ppp/..%2f..%2fuser', '/rest/ppp/%252e%252e/user',
      '//rb2.exemplo/rest/system/resource', '/rest//system/resource',
      '/rest\\system\\resource', '/\\rb2.exemplo/rest/system/resource',
      '/rest/system/resource\n', '/rest/system/resource\u0000', '/rest/system/\u0007resource',
      '/rest/system/resource#x', '/rest/ppp/secret?.proplist=name#x',
      `/rest/ppp/secret?.proplist=${'a'.repeat(2000)}`
    ];
    for (const path of maus) {
      await refused(conn, rb, { path }, /./);
    }
    await refused(conn, rb, { path: '/rest/ppp/..%2f..%2fuser' }, /'\.\.'|canônico|fora da tabela/);
    await refused(conn, rb, { path: '/rest/system/resource#x' }, /'#'/);
  });

  it('id inválido: sem *, não hexa, vazio, longo demais, com escape, %2A duplo', async () => {
    const { rb, conn } = await setup();
    for (const id of ['1A', '*', '*G1', '*1 ', '*-1', '*12345678901234567', '%2a', '%2A', '*%31', '%2A%31', '%252A1', '**1', '*1%00', '%2B1', '*1.5', '*1,*2']) {
      await refused(conn, rb, { method: 'DELETE', path: `/rest/ppp/secret/${id}` }, /./);
    }
    await refused(conn, rb, { method: 'DELETE', path: '/rest/ppp/secret/1A' }, /fora da tabela/);
  });

  it('query: só .proplist, só em GET, valor restrito, sem repetir, sem outras chaves', async () => {
    const { rb, conn } = await setup();
    const ruins = [
      '/rest/ppp/secret?name=fulano', '/rest/ppp/secret?.query=name', '/rest/ppp/secret?.proplist=name&name=x',
      '/rest/ppp/secret?.proplist=name&.proplist=password', '/rest/ppp/secret?.proplist=', '/rest/ppp/secret?',
      '/rest/ppp/secret?.proplist', '/rest/ppp/secret?.proplist=name%2Fpassword', '/rest/ppp/secret?.proplist=name%20password', '/rest/ppp/secret?.proplist=name%252Cpassword', '/rest/ppp/secret?.proplist=name password',
      '/rest/ppp/secret?%2Eproplist=name', '/rest/ppp/secret?.PROPLIST=name', '/rest/ppp/secret?.proplist=a&',
      '/rest/ppp/secret?&.proplist=name', `/rest/ppp/secret?.proplist=${'a'.repeat(301)}`, '/rest/system/resource?.proplist=a=b'
    ];
    for (const path of ruins) await refused(conn, rb, { path }, /query não permitida|fora da tabela|caminho|\.\./);
    await refused(conn, rb, { method: 'DELETE', path: '/rest/ppp/secret/*1?.proplist=name' }, /query só é aceita em GET/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret?.proplist=name', body: b64('{}') }, /query só é aceita em GET/);
    // O limite exato (300) passa.
    const ok = await conn.request(frame(rb, { path: `/rest/ppp/secret?.proplist=${'a'.repeat(300)}` }));
    assert.equal(ok.type, 'response');
  });

  it('cabeçalhos: authorization que não é Basic, content-type que não é JSON, valor com quebra de linha', async () => {
    const { rb, conn } = await setup();
    await refused(conn, rb, { headers: { Authorization: 'Bearer abc' } }, /authorization precisa ser Basic/);
    await refused(conn, rb, { headers: { Authorization: 'basic abc' } }, /authorization precisa ser Basic/);
    await refused(conn, rb, { headers: { Authorization: `${BASIC}\r\nX-Evil: 1` } }, /cabeçalho inválido/);
    await refused(conn, rb, { headers: { Authorization: 42 } }, /cabeçalho inválido/);
    await refused(conn, rb, { headers: { Accept: 'a\nb' } }, /cabeçalho inválido/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('{}'), headers: { 'Content-Type': 'text/plain' } }, /content-type precisa ser application\/json/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('{}'), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, /content-type/);
    await refused(conn, rb, { headers: [['authorization', BASIC]] }, /cabeçalhos inválidos/);
  });

  it('cabeçalho que não está na lista é descartado, nunca repassado à RB (nem os do GenieACS)', async () => {
    const { rb, conn } = await setup();
    const reply = await conn.request(frame(rb, {
      headers: { Authorization: BASIC, Cookie: 'a=1', 'X-Custom': '1', Host: 'outro', fileType: '1 Firmware Upgrade Image', oui: 'ABCDEF', 'Transfer-Encoding': 'chunked' }
    }));
    assert.equal(reply.type, 'response');
    const sent = rb.hits[0].headers;
    for (const name of ['cookie', 'x-custom', 'filetype', 'oui']) assert.equal(sent[name], undefined, name);
    assert.equal(sent['transfer-encoding'], undefined);
    assert.equal(sent.host, `${rb.host}:${rb.port}`);
  });

  it('corpo: GET/DELETE com corpo, corpo não-JSON, não-objeto, base64 inválido, acima de 64 KiB', async () => {
    const { rb, conn } = await setup();
    await refused(conn, rb, { method: 'GET', body: b64('{}') }, /GET com corpo/);
    await refused(conn, rb, { method: 'GET', body: '' }, /GET com corpo/);
    await refused(conn, rb, { method: 'DELETE', path: '/rest/ppp/secret/*1', body: b64('{}') }, /DELETE com corpo/);
    await refused(conn, rb, { method: 'DELETE', path: '/rest/ppp/active/*1', body: b64('{}') }, /DELETE com corpo/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('isto não é json') }, /não é JSON/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('{"a":') }, /não é JSON/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('[1,2]') }, /objeto JSON/);
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('null') }, /objeto JSON/);
    await refused(conn, rb, { method: 'PATCH', path: '/rest/ppp/secret/*1', body: b64('"texto"') }, /objeto JSON/);
    await refused(conn, rb, { method: 'PATCH', path: '/rest/ppp/secret/*1', body: '@@@@' }, /não é base64/);
    await refused(conn, rb, { method: 'PATCH', path: '/rest/ppp/secret/*1', body: 123 }, /não é base64/);
    const limite = `{"a":"${'x'.repeat(64 * 1024 - 8)}"}`;
    assert.equal(Buffer.byteLength(limite), 64 * 1024);
    // Exatamente 64 KiB passa pelo teto de tamanho e cai na lista de chaves (que também o recusa).
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64(limite) }, /campo não permitido no corpo/);
    const antes = rb.hits.length;
    await refused(conn, rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64(`{"a":"${'x'.repeat(64 * 1024)}"}`) }, /acima de 64 KiB/, antes);
  });

  it('alvo desconhecido → bad_request, e a RB e o GenieACS não recebem nada', async () => {
    const panel = await startPanel();
    const rb = await startRb();
    const acs = await startGenieAcsStub();
    cleanups.push(acs.close);
    launch(panel, { routerHosts: rb.endpoint, genieacsUrl: acs.url });
    const conn = await panel.connection(0);
    await conn.next((message) => message.type === 'hello');
    for (const target of ['nbi', 'ROUTER', 'Acs', '', null, 7, ['router'], { x: 1 }]) {
      const reply = await conn.request({ ...frame(rb), id: `t-${JSON.stringify(target)}`, target });
      assert.equal(reply.type, 'error', JSON.stringify(target));
      assert.equal(reply.code, 'bad_request');
      assert.match(reply.message, /alvo desconhecido/);
    }
    assert.equal(rb.hits.length, 0);
    assert.equal(acs.state.requests.length, 0);
  });

  it('resposta acima de 4 MiB → too_large (declarada e em streaming); 4 MiB exatos passam', async () => {
    const { rb, conn } = await setup();
    const MiB4 = 4 * 1024 * 1024;
    rb.handler = (req, res) => { res.writeHead(200, { 'Content-Length': String(MiB4 + 1) }); res.end(Buffer.alloc(MiB4 + 1, 97)); };
    const declarada = await conn.request(frame(rb));
    assert.equal(declarada.type, 'error');
    assert.equal(declarada.code, 'too_large');
    assert.match(declarada.message, /4 MiB/);

    rb.handler = (req, res) => {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
      const chunk = Buffer.alloc(256 * 1024, 98);
      let sent = 0;
      const push = () => {
        if (res.destroyed) return;
        res.write(chunk);
        sent += chunk.length;
        if (sent <= MiB4 + chunk.length) setTimeout(push, 1); else res.end();
      };
      push();
    };
    const streaming = await conn.request(frame(rb, { id: 'stream' }));
    assert.equal(streaming.type, 'error');
    assert.equal(streaming.code, 'too_large');

    rb.handler = (req, res) => { res.writeHead(200); res.end(Buffer.alloc(MiB4, 99)); };
    const exato = await conn.request(frame(rb, { id: 'exato' }));
    assert.equal(exato.type, 'response');
    assert.equal(Buffer.from(exato.body, 'base64').length, MiB4);
  });
});

describe('agente de RB: TLS', () => {
  let hasOpenssl = true;
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { hasOpenssl = false; }
  const tlsIt = hasOpenssl ? it : (name) => it(name, { skip: 'openssl indisponível neste ambiente: teste de TLS pulado' });

  tlsIt('RB https autoassinada: falha com routerTlsStrict e com verifyTls:true; passa com verifyTls:false', async () => {
    const strict = await setup({ rbOptions: { tls: true }, agentOptions: { routerTlsStrict: true } });
    const ignorado = await strict.conn.request(frame(strict.rb, { id: 'strict' }));
    assert.equal(ignorado.type, 'error', 'routerTlsStrict ignora o verifyTls:false do painel');
    assert.equal(ignorado.code, 'upstream_unreachable');
    assert.match(ignorado.message, /SELF_SIGNED|CERT/);
    assert.equal(strict.rb.hits.length, 0, 'a credencial não chegou a sair');

    const frouxo = await setup({ rbOptions: { tls: true } });
    const pedeConferir = await frouxo.conn.request(frame(frouxo.rb, { router: { ...frame(frouxo.rb).router, verifyTls: true } }));
    assert.equal(pedeConferir.type, 'error');
    assert.match(pedeConferir.message, /SELF_SIGNED|CERT/);
    assert.equal(frouxo.rb.hits.length, 0);

    const naoConfere = await frouxo.conn.request(frame(frouxo.rb));
    assert.equal(naoConfere.type, 'response');
    assert.equal(naoConfere.status, 200);
    assert.equal(frouxo.rb.hits.length, 1);
    assert.equal(frouxo.rb.hits[0].headers.authorization, BASIC);
  });

  it('tls:false fala http puro e tls:true numa RB http falha (nada vaza em texto claro)', async () => {
    const { rb, conn } = await setup();
    const reply = await conn.request(frame(rb, { router: { host: rb.host, port: rb.port, tls: true, verifyTls: false } }));
    assert.equal(reply.type, 'error');
    assert.equal(reply.code, 'upstream_unreachable');
    assert.equal(rb.hits.length, 0);
  });
});

describe('agente de RB: configuração e partida', () => {
  const quiet = { info() {}, warn() {}, error() {} };
  const base = { panelUrl: 'https://painel.exemplo', token: TOKEN, WebSocketImpl: class { addEventListener() {} }, logger: quiet };

  it('ROUTER_HOSTS inválida derruba a partida com AgentConfigError claro', () => {
    const invalidas = [
      '10.0.0.1', '10.0.0.1:', ':443', '10.0.0.1:0', '10.0.0.1:65536', '10.0.0.1:44a', '10.0.0.1:-1', '10.0.0.1:443,', ',10.0.0.1:443',
      '10.0.0.0/24:443', '10.0.0.*:443', '*.rb.exemplo.com:443', '*:443', 'https://10.0.0.1:443', '10.0.0.1:443/rest', '10.0.0.1:443 10.0.0.2:443',
      'user@10.0.0.1:443', 'fd00::1:443', '[fd00::1]', '[fd00::1]443', '[10.0.0.1]:443', '[fd00::zz]:443', '[fd00::1]:99999',
      'rb_1.exemplo:443', '-rb.exemplo:443', 'rb..exemplo:443', '10.0.1:443', '999.0.0.1:443', '010.0.0.1:443', 'exemplo.10:443', ' :443'
    ];
    for (const lista of invalidas) {
      assert.throws(() => startAgent({ ...base, genieacsUrl: 'http://127.0.0.1:7557', routerHosts: lista }), (error) => error.code === 'AGENT_CONFIG' && /ROUTER_HOSTS/.test(error.message), lista);
    }
    assert.throws(() => startAgent({ ...base, routerHosts: [10] }), /ROUTER_HOSTS/);
    assert.throws(() => startAgent({ ...base, routerHosts: 42 }), /ROUTER_HOSTS/);
    assert.throws(() => startAgent({ ...base, routerHosts: ['10.0.0.1:443', ''] }), /ROUTER_HOSTS/);
  });

  it('ROUTER_HOSTS válida: IPv4, IPv6 entre colchetes, nome, maiúsculas, espaços; CSV ou array', () => {
    for (const lista of [
      '10.0.0.1:443', '[fd00::1]:443', 'rb1.exemplo.com.br:8729', 'RB1.Exemplo.com:443', ' 10.0.0.1:443 , [FD00::1]:8443 ',
      ['10.0.0.1:443', 'rb2:80'], '[::1]:443'
    ]) {
      const log = captureLogger();
      const agent = startAgent({ ...base, routerHosts: lista, logger: log.logger });
      agent.stop();
      assert.match(log.text(), /\d+ RB\(s\) liberada\(s\)/, String(lista));
    }
  });

  it('sem GENIEACS_URL e sem ROUTER_HOSTS → AgentConfigError; um dos dois basta', () => {
    assert.throws(() => startAgent({ ...base }), (error) => error.code === 'AGENT_CONFIG' && /GENIEACS_URL e\/ou ROUTER_HOSTS/.test(error.message));
    assert.throws(() => startAgent({ ...base, genieacsUrl: '  ', routerHosts: '' }), /GENIEACS_URL e\/ou ROUTER_HOSTS/);
    assert.throws(() => startAgent({ ...base, routerHosts: [] }), /GENIEACS_URL e\/ou ROUTER_HOSTS/);
    startAgent({ ...base, genieacsUrl: 'http://127.0.0.1:7557' }).stop();
    startAgent({ ...base, routerHosts: '10.0.0.1:443' }).stop();
    // GENIEACS_URL presente mas ruim continua sendo erro, mesmo com RBs.
    assert.throws(() => startAgent({ ...base, genieacsUrl: 'ftp://x', routerHosts: '10.0.0.1:443' }), /GENIEACS_URL/);
  });

  it('o log de partida conta as RBs sem dizê-las e avisa quando a conferência de certificado não é forçada', () => {
    const solto = captureLogger();
    startAgent({ ...base, routerHosts: ['10.77.88.99:8729', 'rb-secreta.exemplo:443'], logger: solto.logger }).stop();
    assert.match(solto.text(), /2 RB\(s\) liberada\(s\)/);
    assert.match(solto.text(), /ROUTER_TLS_STRICT não está ativo/);
    assert.ok(!/10\.77\.88\.99|rb-secreta|8729/.test(solto.text()), 'nem o endereço nem a porta da RB vão para o log');

    const firme = captureLogger();
    startAgent({ ...base, routerHosts: '10.77.88.99:8729', routerTlsStrict: true, logger: firme.logger }).stop();
    assert.ok(!/ROUTER_TLS_STRICT não está ativo/.test(firme.text()));

    const semRb = captureLogger();
    startAgent({ ...base, genieacsUrl: 'http://127.0.0.1:7557', logger: semRb.logger }).stop();
    assert.match(semRb.text(), /0 RB\(s\) liberada\(s\)/);
    assert.ok(!/ROUTER_TLS_STRICT/.test(semRb.text()), 'sem RB listada não há o que avisar');
  });

  it('agente só de RBs: pedido de alvo acs → bad_request "agente sem GenieACS configurado"', async () => {
    const { rb, conn } = await setup();
    for (const extra of [{}, { target: 'acs' }]) {
      const reply = await conn.request({ id: `acs-${JSON.stringify(extra)}`, method: 'GET', path: '/devices/', ...extra });
      assert.equal(reply.type, 'error');
      assert.equal(reply.code, 'bad_request');
      assert.match(reply.message, /agente sem GenieACS configurado/);
    }
    assert.equal(rb.hits.length, 0);
  });

  it('agente só de GenieACS: pedido de alvo router → bad_request "agente sem roteadores configurados"; acs segue igual', async () => {
    const panel = await startPanel();
    const acs = await startGenieAcsStub();
    cleanups.push(acs.close);
    const rb = await startRb();
    launch(panel, { genieacsUrl: acs.url });
    const conn = await panel.connection(0);
    await conn.next((message) => message.type === 'hello');
    const reply = await conn.request(frame(rb));
    assert.equal(reply.type, 'error');
    assert.equal(reply.code, 'bad_request');
    assert.match(reply.message, /agente sem roteadores configurados/);
    assert.equal(rb.hits.length, 0);
    const nbi = await conn.request({ id: 'nbi', method: 'GET', path: '/devices/' });
    assert.equal(nbi.type, 'response');
    assert.equal(nbi.status, 200);
  });

  it('agente com os dois alvos: o acs (sem target e com target:acs) segue como na 1.1.0', async () => {
    const panel = await startPanel();
    const acs = await startGenieAcsStub();
    cleanups.push(acs.close);
    const rb = await startRb();
    launch(panel, { genieacsUrl: acs.url, routerHosts: rb.endpoint });
    const conn = await panel.connection(0);
    await conn.next((message) => message.type === 'hello');
    for (const extra of [{}, { target: 'acs' }]) {
      const reply = await conn.request({ id: `ok-${JSON.stringify(extra)}`, method: 'GET', path: '/devices/', ...extra });
      assert.equal(reply.type, 'response');
      assert.equal(reply.status, 200);
    }
    assert.equal(acs.state.requests.length, 2);
    const rbReply = await conn.request(frame(rb));
    assert.equal(rbReply.type, 'response');
    assert.equal(acs.state.requests.length, 2, 'o pedido de RB não passou pelo GenieACS');
  });

  /** O arquivo do agente como programa, com só o ambiente dado. */
  function run(env) {
    const child = spawn(process.execPath, [AGENT_FILE], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    cleanups.push(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    let out = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { out += data; });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve({ code, out })));
    return { child, exited: within(exited, 10_000, 'saída do processo') };
  }

  it('como programa: só ROUTER_HOSTS (sem GENIEACS_URL) sobe e anuncia 1.2.0; lista inválida sai com 2; nada de ambos sai com 2', async () => {
    const panel = await startPanel();
    const { child, exited } = run({ PANEL_URL: panel.url, AGENT_TOKEN: TOKEN, ROUTER_HOSTS: '10.77.88.99:443', ROUTER_TLS_STRICT: '1' });
    const conn = await panel.connection(0);
    const hello = await conn.next((message) => message.type === 'hello');
    assert.equal(hello.version, '1.2.0');
    child.kill('SIGTERM');
    const { code, out } = await exited;
    assert.equal(code, 0);
    assert.match(out, /1 RB\(s\) liberada\(s\)/);
    assert.ok(!/ROUTER_TLS_STRICT não está ativo/.test(out), 'ROUTER_TLS_STRICT=1 chegou ao agente');
    assert.ok(!out.includes('10.77.88.99'));

    const ruim = await run({ PANEL_URL: panel.url, AGENT_TOKEN: TOKEN, ROUTER_HOSTS: '10.0.0.0/24:443' }).exited;
    assert.equal(ruim.code, 2);
    assert.match(ruim.out, /ROUTER_HOSTS/);

    const nenhum = await run({ PANEL_URL: panel.url, AGENT_TOKEN: TOKEN }).exited;
    assert.equal(nenhum.code, 2);
    assert.match(nenhum.out, /faltando no ambiente: GENIEACS_URL \(ou ROUTER_HOSTS\)/);
  });
});

describe('agente de RB: log', () => {
  it('NENHUM log contém endereço da RB, credencial, corpo nem query; o resumo tem só `ROUTER <método> /rest/<recurso>`', async () => {
    // A RB em 127.0.0.2 (o painel está em 127.0.0.1): dá para procurar o endereço dela no log.
    const { rb, agent, log, conn } = await setup({ rbOptions: { bind: '127.0.0.2' } });
    rb.handler = (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"resp":"RESPOSTA-SECRETA-DA-RB"}'); };
    await conn.request(frame(rb, { path: '/rest/ppp/secret?.proplist=name,SERIAL-SECRETO' }));
    await conn.request(frame(rb, { method: 'PUT', path: '/rest/ppp/secret', body: b64('{"name":"CORPO-SECRETO","password":"SENHA-PPPOE","service":"pppoe"}') }));
    await conn.request(frame(rb, { method: 'PATCH', path: '/rest/ppp/secret/*1A', body: b64('{"comment":"CORPO-SECRETO"}') }));
    await conn.request(frame(rb, { method: 'DELETE', path: '/rest/ppp/active/*1F' }));
    // Recusas (host fora, caminho fora, query ruim) também entram só como contagem.
    await conn.request(frame(rb, { router: { host: '127.0.0.9', port: 4321, tls: false, verifyTls: false } }));
    await conn.request(frame(rb, { path: '/rest/user?name=ADMIN-SECRETO' }));
    await conn.request(frame(rb, { path: '/rest/ppp/secret?name=QUERY-SECRETA' }));
    await agent.stop();

    const text = log.text();
    for (const segredo of [rb.host, '127.0.0.9', String(rb.port), BASIC, BASIC.slice(6), 'SENHA-DA-RB-SECRETA', 'CORPO-SECRETO', 'SENHA-PPPOE', 'RESPOSTA-SECRETA', 'SERIAL-SECRETO', 'QUERY-SECRETA', 'ADMIN-SECRETO', 'proplist=', 'query=', TOKEN, TOKEN.slice(5)]) {
      assert.ok(!text.includes(segredo), `o log contém ${segredo}:\n${text}`);
    }
    // E o resumo existe (sem isto a conferência acima passaria com um log vazio).
    assert.match(text, /ROUTER GET \/rest\/ppp\/secret ×1/);
    assert.match(text, /ROUTER PUT \/rest\/ppp\/secret ×1/);
    assert.match(text, /ROUTER PATCH \/rest\/ppp\/secret ×1/);
    assert.match(text, /ROUTER DELETE \/rest\/ppp\/active ×1/);
    assert.match(text, /3 recusado/);
  });

  it('falha de rede e TLS: o log fica só com a contagem, sem endereço', async () => {
    const { rb, agent, log, conn } = await setup({ rbOptions: { bind: '127.0.0.2' } });
    rb.handler = () => {};
    await conn.request(frame(rb, { timeoutMs: 100 }));
    await conn.request(frame(rb, { router: { host: rb.host, port: rb.port, tls: true, verifyTls: false } }));
    await agent.stop();
    assert.ok(!log.text().includes('127.0.0.2'), log.text());
    assert.match(log.text(), /com prazo esgotado/);
    assert.match(log.text(), /inalcançável/);
  });
});

describe('agente de RB: o que o painel pode escrever e ler (revisão de segurança)', () => {
  const put = (corpo) => ({ method: 'PUT', path: '/rest/ppp/secret', body: b64(JSON.stringify(corpo)) });
  const patch = (corpo) => ({ method: 'PATCH', path: '/rest/ppp/secret/*1A', body: b64(JSON.stringify(corpo)) });

  it('criar secret: só name, password, service=pppoe, profile e comment; nada de VPN, rotas ou endereços', async () => {
    const { rb, conn } = await setup();
    const bom = { name: 'cli.01', password: 'x', service: 'pppoe', profile: 'plano', comment: 'ok' };
    const ok = await conn.request(frame(rb, put(bom)));
    assert.equal(ok.type, 'response');
    for (const ruim of [
      { ...bom, service: 'any' }, { ...bom, service: 'l2tp' }, { ...bom, service: 'ovpn' },
      { ...bom, routes: '0.0.0.0/0 10.0.0.1' }, { ...bom, 'remote-address': '10.1.1.1' }, { ...bom, 'local-address': '10.9.9.9' },
      { ...bom, '.id': '*1' }, { ...bom, '.proplist': 'password' }, { ...bom, __proto__x: 'a' }
    ]) await refused(conn, rb, put(ruim), /campo não permitido|valor inválido/);
    // obrigatórios e tipos
    await refused(conn, rb, put({ name: 'a', password: 'x' }), /obrigatório ausente no corpo \(service\)/);
    await refused(conn, rb, put({ ...bom, name: 'com espaço' }), /valor inválido no corpo \(name\)/);
    await refused(conn, rb, put({ ...bom, name: 'a/../b' }), /valor inválido no corpo \(name\)/);
    await refused(conn, rb, put({ ...bom, password: 123 }), /valor inválido no corpo \(password\)/);
    await refused(conn, rb, put({ ...bom, profile: 'x'.repeat(65) }), /valor inválido no corpo \(profile\)/);
    await refused(conn, rb, put({ ...bom, comment: 'x'.repeat(129) }), /valor inválido no corpo \(comment\)/);
    await refused(conn, rb, put({}), /corpo vazio/);
  });

  it('trocar secret: só disabled (true/false), profile e comment; trocar senha ou nome não', async () => {
    const { rb, conn } = await setup();
    for (const bom of [{ disabled: 'true' }, { disabled: 'false' }, { profile: 'plano-2' }, { comment: 'x', disabled: 'true' }]) {
      const ok = await conn.request(frame(rb, patch(bom)));
      assert.equal(ok.type, 'response', JSON.stringify(bom));
    }
    for (const ruim of [
      { password: 'hacked' }, { name: 'admin-vpn' }, { service: 'any' }, { disabled: 'yes' }, { disabled: true },
      { disabled: 'TRUE' }, { profile: 'a b' }, { routes: 'x' }, {}
    ]) await refused(conn, rb, patch(ruim), /campo não permitido|valor inválido|corpo vazio/);
  });

  it('GET sem .proplist é recusado, e .proplist com password também (a senha PPPoE dos clientes não sai)', async () => {
    const { rb, conn } = await setup();
    for (const path of ['/rest/ppp/secret', '/rest/ppp/active', '/rest/ppp/profile', '/rest/system/resource']) {
      await refused(conn, rb, { path }, /GET sem \.proplist/);
    }
    for (const path of [
      '/rest/ppp/secret?.proplist=password', '/rest/ppp/secret?.proplist=name,password', '/rest/ppp/secret?.proplist=name%2Cpassword',
      '/rest/ppp/secret?.proplist=Password', '/rest/ppp/secret?.proplist=PASSWORD,name'
    ]) await refused(conn, rb, { path }, /campo não permitido em \.proplist/);
    const ok = await conn.request(frame(rb, { path: '/rest/ppp/secret?.proplist=.id,name,passwordx' }));
    assert.equal(ok.type, 'response', 'só o campo exatamente `password` é barrado');
  });

  it('ROUTER_TLS_STRICT também recusa HTTP puro (a credencial da RB viaja em todo pedido)', async () => {
    const { rb, conn } = await setup({ agentOptions: { routerTlsStrict: true } });
    await refused(conn, rb, { router: { host: rb.host, port: rb.port, tls: false, verifyTls: false } }, /ROUTER_TLS_STRICT exige TLS/);
  });
});
