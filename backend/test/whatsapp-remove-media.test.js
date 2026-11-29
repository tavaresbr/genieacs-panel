/**
 * Remover um número do WhatsApp apaga a mídia dele do disco.
 *
 * Antes, remover o número apagava as linhas (conversas e mensagens, em cascata) e
 * deixava os arquivos: a varredura de retenção só apaga por idade e, por padrão,
 * nunca roda — então um pedido de exclusão deixava para trás exatamente o que o
 * cliente mandou. Esta suíte roda contra um disco de verdade (o `DATA_DIR` que o
 * harness criou) e olha com `fs.existsSync`: stubar o `fs` seria stubar o que se
 * está testando, que é QUAIS bytes de QUAL disco podem sair.
 *
 * O que ela prende: os arquivos do número saem (as duas formas de pasta e os anexos
 * de saída); o que outro número, outro provedor ou uma campanha ainda aponta fica;
 * nada fora de `wa-media` é tocado, nem por caminho forjado; link simbólico não é
 * seguido; e nada disso pode impedir a remoção.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  asTenant, authHeaders, call, getDb, insertReturningId, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';
import { rotearBase } from './helpers/evolutionRoute.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { default: WaBroadcast } = await import('../src/models/WaBroadcast.js');

const DATA_DIR = process.env.DATA_DIR;
const EVO_BASE = 'https://evo-remover.provedor.test';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let panelUrl;
let token;
let evoServer;
let desfazer;
let tenantId;
let betaTenant;
const ids = {};

const abs = (relative) => path.join(DATA_DIR, relative);
const existe = (relative) => fs.existsSync(abs(relative));

function gravar(relative, bytes = PNG) {
  fs.mkdirSync(path.dirname(abs(relative)), { recursive: true });
  fs.writeFileSync(abs(relative), bytes);
  return relative;
}

async function conta(name, tenant = null) {
  const create = () => WhatsAppAccount.create({
    name,
    purpose: 'support',
    flavor: 'v2',
    base_url: EVO_BASE,
    status: 'connected',
    is_default: false,
    ...WhatsAppConfigService.encryptInstanceToken(`token-${name}`),
    ...WhatsAppConfigService.encryptWebhookToken(`webhook-${name}`)
  });
  return tenant ? runInTenant(tenant, create) : asTenant(create);
}

async function conversa(accountId, phone, tenant = null) {
  const ensure = () => WaConversation.ensure({
    accountId, externalThreadId: `${phone}@s.whatsapp.net`, waPhone: phone, waLid: null, pushName: 'Cliente'
  });
  return tenant ? runInTenant(tenant, ensure) : asTenant(ensure);
}

async function mensagem(conversationId, attachmentPath, { direction = 'in', tenant = null } = {}) {
  const create = () => WaMessage.create({
    conversation_id: conversationId,
    direction,
    body: 'texto',
    attachment_path: attachmentPath,
    attachment_type: attachmentPath ? 'image/png' : null,
    attachment_name: attachmentPath ? 'foto.png' : null,
    is_note: false,
    delivery_status: direction === 'out' ? 'sent' : null,
    source: 'operator'
  });
  return tenant ? runInTenant(tenant, create) : asTenant(create);
}

const remover = (accountId) => call(`${panelUrl}/api/whatsapp/accounts/${accountId}`, {
  method: 'DELETE', headers: authHeaders(token), body: { adminKey: 'chave-global' }
});

before(async () => {
  ({ panelUrl } = await startTestServers());
  evoServer = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'SUCCESS' }));
    });
  });
  await new Promise((resolve) => evoServer.listen(0, '127.0.0.1', resolve));
  desfazer = rotearBase(EVO_BASE, `http://127.0.0.1:${evoServer.address().port}`);

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true, webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook'
  }));
  tenantId = (await getDb()('tenants').orderBy('id').first()).id;
  betaTenant = await insertReturningId('tenants', { slug: 'beta-remover', name: 'Provedor Beta', status: 'active' });
});

beforeEach(async () => {
  // Cada caso começa com os números e o disco vazios.
  await asTenant(async () => {
    for (const row of await WhatsAppAccount.getAll()) await WhatsAppAccount.remove(row.id);
  });
  fs.rmSync(abs('wa-media'), { recursive: true, force: true });
  fs.rmSync(abs('fora-da-midia.txt'), { force: true });
  fs.rmSync(abs('fora-por-traversal.txt'), { force: true });
  ids.a = (await conta('skygp_remover_a')).id;
  ids.b = (await conta('skygp_remover_b')).id;
  ids.convA = (await conversa(ids.a, '5593981110001')).id;
  ids.convB = (await conversa(ids.b, '5593981110002')).id;
});

after(async () => {
  desfazer?.();
  await new Promise((resolve) => evoServer.close(resolve));
  await stopTestServers();
});

describe('remover o número apaga a mídia dele', () => {
  it('apaga os arquivos das duas formas de pasta de conversa e os anexos de saída, e a pasta vazia some', async () => {
    const novo = gravar(`wa-media/t${tenantId}/${ids.convA}/recebida.png`);
    const antigo = gravar(`wa-media/${ids.convA + 1000}/antiga.png`);
    const saida = gravar(`wa-media/t${tenantId}/out/enviada.png`);
    await mensagem(ids.convA, novo);
    // A forma antiga: a pasta é a do id da conversa. Aqui a conversa é a de A de verdade.
    const legado = gravar(`wa-media/${ids.convA}/legado.png`);
    await mensagem(ids.convA, legado);
    await mensagem(ids.convA, saida, { direction: 'out' });

    const res = await remover(ids.a);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.media.files, 3);
    assert.equal(res.body.data.media.failed, 0);
    assert.ok(res.body.data.media.bytes >= 3 * PNG.length);

    assert.equal(existe(novo), false);
    assert.equal(existe(legado), false);
    assert.equal(existe(saida), false);
    assert.equal(existe(`wa-media/t${tenantId}/${ids.convA}`), false, 'a pasta da conversa sai');
    assert.equal(existe(`wa-media/${ids.convA}`), false);
    assert.equal(existe(`wa-media/t${tenantId}/out`), true, 'a pasta out/ é de todos os números e nunca sai');
    assert.equal(existe(antigo), true, 'pasta de outra conversa não é tocada');
    assert.equal(await asTenant(() => WhatsAppAccount.getById(ids.a)), null);
  });

  it('não toca na mídia de outro número do mesmo provedor', async () => {
    const deB = gravar(`wa-media/t${tenantId}/${ids.convB}/do-b.png`);
    const deBsaida = gravar(`wa-media/t${tenantId}/out/do-b-saida.png`);
    await mensagem(ids.convB, deB);
    await mensagem(ids.convB, deBsaida, { direction: 'out' });
    await mensagem(ids.convA, gravar(`wa-media/t${tenantId}/${ids.convA}/do-a.png`));

    const res = await remover(ids.a);
    assert.equal(res.status, 200);
    assert.equal(existe(deB), true);
    assert.equal(existe(deBsaida), true);
    assert.equal(existe(`wa-media/t${tenantId}/${ids.convA}/do-a.png`), false);
  });

  it('não toca na mídia de outro provedor', async () => {
    const beta = await conta('skygp_remover_beta', betaTenant);
    const convBeta = await conversa(beta.id, '5593981119999', betaTenant);
    const doBeta = gravar(`wa-media/t${betaTenant}/${convBeta.id}/do-beta.png`);
    await mensagem(convBeta.id, doBeta, { tenant: betaTenant });
    await mensagem(ids.convA, gravar(`wa-media/t${tenantId}/${ids.convA}/do-a.png`));

    assert.equal((await remover(ids.a)).status, 200);
    assert.equal(existe(doBeta), true);
  });
});

describe('o que ainda é apontado por outra coisa fica', () => {
  it('um arquivo que outro número também usa (anexo reaproveitado)', async () => {
    const compartilhado = gravar(`wa-media/t${tenantId}/out/compartilhado.png`);
    await mensagem(ids.convA, compartilhado, { direction: 'out' });
    await mensagem(ids.convB, compartilhado, { direction: 'out' });

    const res = await remover(ids.a);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.media.files, 0);
    assert.equal(existe(compartilhado), true, 'o número B ainda o usa');
  });

  it('o anexo de uma campanha, mesmo encerrada: o registro dela continua apontando', async () => {
    const campanha = gravar(`wa-media/t${tenantId}/out/promocao.png`);
    await asTenant(() => WaBroadcast.create({ title: 'Promo', body: 'x', status: 'done', attachment_path: campanha }));
    await mensagem(ids.convA, campanha, { direction: 'out' });

    assert.equal((await remover(ids.a)).status, 200);
    assert.equal(existe(campanha), true);
  });
});

describe('só o que é nosso, dentro de wa-media', () => {
  it('uma linha que aponta para fora de wa-media (o banco, um caminho forjado) não apaga nada', async () => {
    gravar('fora-da-midia.txt', Buffer.from('não é mídia'));
    gravar('fora-por-traversal.txt', Buffer.from('não é mídia'));
    await mensagem(ids.convA, 'fora-da-midia.txt');
    await mensagem(ids.convA, 'wa-media/../fora-por-traversal.txt');
    await mensagem(ids.convA, '../../etc/passwd');
    const marca = fs.existsSync(abs('panel.sqlite')) ? 'panel.sqlite' : null;
    if (marca) await mensagem(ids.convA, marca);

    const res = await remover(ids.a);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.media.files, 0);
    assert.equal(existe('fora-da-midia.txt'), true);
    assert.equal(existe('fora-por-traversal.txt'), true);
    if (marca) assert.equal(existe(marca), true, 'o banco do painel nunca é mídia');
  });

  it('link simbólico dentro da pasta da conversa: o link sai, o que ele apontava fica', async () => {
    const alvo = gravar('fora-da-midia.txt', Buffer.from('não é mídia'));
    const dir = abs(`wa-media/t${tenantId}/${ids.convA}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(abs(alvo), path.join(dir, 'atalho.png'));
    await mensagem(ids.convA, gravar(`wa-media/t${tenantId}/${ids.convA}/normal.png`));

    assert.equal((await remover(ids.a)).status, 200);
    assert.equal(existe(alvo), true, 'o alvo do link não foi seguido');
    assert.equal(fs.existsSync(dir), false);
  });

  it('um link para pasta no lugar da pasta da conversa não é seguido', async () => {
    const fora = abs('fora-da-midia-dir');
    fs.mkdirSync(fora, { recursive: true });
    fs.writeFileSync(path.join(fora, 'segredo.txt'), 'fica');
    fs.mkdirSync(abs(`wa-media/t${tenantId}`), { recursive: true });
    fs.symlinkSync(fora, abs(`wa-media/t${tenantId}/${ids.convA}`));
    try {
      assert.equal((await remover(ids.a)).status, 200);
      assert.equal(fs.existsSync(path.join(fora, 'segredo.txt')), true);
    } finally {
      fs.rmSync(fora, { recursive: true, force: true });
    }
  });

  it('uma subpasta inesperada na pasta da conversa fica, e a pasta também (nada de rm -r)', async () => {
    gravar(`wa-media/t${tenantId}/${ids.convA}/solto.png`);
    gravar(`wa-media/t${tenantId}/${ids.convA}/estranha/dentro.png`);

    assert.equal((await remover(ids.a)).status, 200);
    assert.equal(existe(`wa-media/t${tenantId}/${ids.convA}/solto.png`), false);
    assert.equal(existe(`wa-media/t${tenantId}/${ids.convA}/estranha/dentro.png`), true);
  });
});

describe('nada disso pode impedir a remoção', () => {
  it('arquivo que a linha cita e já não existe: a remoção segue e não conta como falha', async () => {
    await mensagem(ids.convA, `wa-media/t${tenantId}/${ids.convA}/sumiu.png`);
    const res = await remover(ids.a);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.media.failed, 0);
    assert.equal(await asTenant(() => WhatsAppAccount.getById(ids.a)), null);
  });

  it('número sem mídia nenhuma: media zerada', async () => {
    const res = await remover(ids.a);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.media, { files: 0, bytes: 0, failed: 0 });
  });

  it('a trilha de auditoria diz quantos arquivos saíram', async () => {
    await mensagem(ids.convA, gravar(`wa-media/t${tenantId}/${ids.convA}/a.png`));
    await mensagem(ids.convA, gravar(`wa-media/t${tenantId}/${ids.convA}/b.png`));
    await remover(ids.a);
    const rows = await getDb()('audit_log').where({ subject_id: String(ids.a) }).orderBy('id', 'desc');
    const linha = rows.find((row) => String(row.detail ?? '').includes('mediaFiles'));
    assert.ok(linha, 'a remoção deixou rastro com mediaFiles');
    assert.match(String(linha.detail), /"mediaFiles":2/);
  });
});
