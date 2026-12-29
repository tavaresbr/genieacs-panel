import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// O balde de envios (30 por minuto) é multiplicado só aqui; só vale com APP_ENV=test.
process.env.APP_ENV = 'test';
process.env.RATE_LIMIT_SCALE = '10';

import fs from 'node:fs/promises';
import path from 'node:path';
const { authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } = await import('./helpers/harness.js');

const { DATA_DIR } = await import('../src/config/paths.js');
const { PROOF_MAX_BYTES } = await import('../src/services/paymentProofService.js');
const { default: PayableAttachmentService, resolveAttachmentPath, payableAttachmentRoot } =
  await import('../src/services/finance/payableAttachmentService.js');
const { default: PayablesService } = await import('../src/services/finance/payablesService.js');

let panelUrl; let token; let leitor; let alfa; let beta;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);

const url = (id) => `${panelUrl}/api/finance/payables/${id}/attachment`;
async function send(id, bytes, { query = '', tk = token, type = 'application/octet-stream' } = {}) {
  const response = await fetch(`${url(id)}${query}`, {
    method: 'POST', headers: { ...authHeaders(tk), 'Content-Type': type }, body: bytes
  });
  return { status: response.status, body: await response.json() };
}
const download = (id, tk = token) => fetch(url(id), { headers: authHeaders(tk) });
const detach = (id, tk = token) => call(url(id), { method: 'DELETE', headers: authHeaders(tk) });
const exists = (p) => fs.access(p).then(() => true, () => false);
const linha = (id) => getDb()('finance_payables').where({ id }).first();
const arquivoDe = async (id) => path.resolve(DATA_DIR, (await linha(id)).attachment_path);

const criar = async (extra = {}) => {
  const { status, body } = await call(`${panelUrl}/api/finance/payables`, {
    method: 'POST',
    headers: authHeaders(token),
    body: {
      supplier: 'Fornecedor', category: 'other', description: 'Conta', amountCents: 1000,
      dueDate: '2027-01-31', recurrence: 'none', ...extra
    }
  });
  assert.equal(status, 201, JSON.stringify(body));
  return body.data.rows;
};
const apagar = async (id, scope) => {
  const { status, body } = await call(`${panelUrl}/api/finance/payables/${id}${scope ? `?scope=${scope}` : ''}`, {
    method: 'DELETE', headers: authHeaders(token)
  });
  assert.equal(status, 200, JSON.stringify(body));
  return body.data;
};

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  const criado = await call(`${panelUrl}/api/users`, {
    method: 'POST', headers: authHeaders(token),
    body: { username: 'leitor', password: 'senha-da-dona-1', role: 'viewer', email: 'leitor@exemplo.test' }
  });
  assert.equal(criado.status, 201);
  const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: 'leitor', password: 'senha-da-dona-1' } });
  leitor = login.body.data.token;
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  await getDb()('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await getDb()('tenants').where({ slug: 'beta' }).first()).id;
});
after(async () => { await stopTestServers(); });

describe('anexar e baixar', () => {
  it('PDF e PNG sobem e voltam byte a byte, com os cabeçalhos de segurança', async () => {
    for (const [bytes, mime] of [[PDF, 'application/pdf'], [PNG, 'image/png']]) {
      const [{ id }] = await criar();
      const r = await send(id, bytes, { query: `?name=${encodeURIComponent("Boleto João (1)'*.pdf")}` });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.data, { hasAttachment: true, attachmentName: "Boleto João (1)'*.pdf" });
      const row = await linha(id);
      assert.match(row.attachment_path, new RegExp(`^finance-attachments/t${alfa}/[0-9a-f]{32}\\.(pdf|png)$`));
      assert.equal(row.attachment_mime, mime);
      assert.equal(row.attachment_size, bytes.length);

      const baixado = await download(id);
      assert.equal(baixado.status, 200);
      assert.deepEqual(Buffer.from(await baixado.arrayBuffer()), bytes);
      assert.equal(baixado.headers.get('content-type'), mime);
      assert.equal(baixado.headers.get('content-disposition'),
        "inline; filename*=UTF-8''Boleto%20Jo%C3%A3o%20%281%29%27%2A.pdf");
      assert.equal(baixado.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(baixado.headers.get('content-security-policy'), "sandbox; default-src 'none'");
      assert.equal(baixado.headers.get('cache-control'), 'private, no-store');
    }
  });

  it('bytes de executável com nome .pdf são 415 e nada é gravado', async () => {
    const [{ id }] = await criar();
    const r = await send(id, Buffer.from('MZ\x90\x00 executavel'), { query: '?name=boleto.pdf', type: 'application/pdf' });
    assert.equal(r.status, 415);
    assert.equal(r.body.code, 'unsupportedType');
    assert.equal((await linha(id)).attachment_path, null);
  });

  it('vazio é 400; 10 MiB + 1 é 413 em JSON; 10 MiB exatos passa', async () => {
    const [{ id }] = await criar();
    const vazio = await send(id, Buffer.alloc(0));
    assert.equal(vazio.status, 400);
    assert.equal(vazio.body.code, 'emptyFile');
    const grande = await send(id, Buffer.concat([PDF, Buffer.alloc(PROOF_MAX_BYTES + 1 - PDF.length, 7)]));
    assert.equal(grande.status, 413);
    assert.equal(grande.body.code, 'fileTooLarge');
    assert.equal(grande.body.success, false);
    assert.equal((await linha(id)).attachment_path, null);
    const justo = await send(id, Buffer.concat([PDF, Buffer.alloc(PROOF_MAX_BYTES - PDF.length, 7)]));
    assert.equal(justo.status, 200);
  });

  it('o segundo envio substitui o anterior e apaga o primeiro arquivo do disco', async () => {
    const [{ id }] = await criar();
    await send(id, PDF, { query: '?name=a.pdf' });
    const primeiro = await arquivoDe(id);
    const r = await send(id, PNG, { query: '?name=b.png' });
    assert.equal(r.body.data.attachmentName, 'b.png');
    assert.equal(await exists(primeiro), false);
    assert.equal(await exists(await arquivoDe(id)), true);
  });

  it('dois envios ao mesmo tempo não deixam arquivo órfão', async () => {
    const [{ id }] = await criar();
    const dir = payableAttachmentRoot(alfa);
    await fs.mkdir(dir, { recursive: true });
    const antes = (await fs.readdir(dir)).length;
    const [a, b] = await Promise.all([send(id, PDF), send(id, PNG)]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal((await fs.readdir(dir)).length, antes + 1);
  });

  it('remove o anexo: linha limpa e arquivo apagado; sem anexo é 404', async () => {
    const [{ id }] = await criar();
    await send(id, PDF);
    const arquivo = await arquivoDe(id);
    const r = await detach(id);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { hasAttachment: false, attachmentName: null });
    assert.equal(await exists(arquivo), false);
    const row = await linha(id);
    assert.deepEqual([row.attachment_name, row.attachment_mime, row.attachment_size, row.attachment_path],
      [null, null, null, null]);
    assert.equal((await detach(id)).status, 404);
    const baixar = await download(id);
    assert.equal(baixar.status, 404);
    assert.equal((await baixar.json()).code, 'noAttachment');
  });

  it('o leitor não anexa, não baixa nem remove', async () => {
    const [{ id }] = await criar();
    await send(id, PDF);
    assert.equal((await send(id, PDF, { tk: leitor })).status, 403);
    assert.equal((await download(id, leitor)).status, 403);
    assert.equal((await detach(id, leitor)).status, 403);
  });

  it('caminho que escapa da pasta do provedor não resolve', () => {
    assert.equal(resolveAttachmentPath('../segredo', alfa), null);
    assert.equal(resolveAttachmentPath(`finance-attachments/t${beta}/x.pdf`, alfa), null);
  });
});

describe('provedor B', () => {
  it('recebe 404 na conta do provedor A (anexar, baixar, remover)', async () => {
    const [{ id }] = await criar();
    await send(id, PDF);
    const antes = await linha(id);
    await runInTenant(beta, async () => {
      const naoAchou = (e) => e.status === 404 && e.code === 'notFound';
      await assert.rejects(() => PayableAttachmentService.attach(id, PNG, 'x.png'), naoAchou);
      await assert.rejects(() => PayableAttachmentService.file(id), naoAchou);
      await assert.rejects(() => PayableAttachmentService.detach(id), naoAchou);
    });
    assert.deepEqual(await linha(id), antes);
    assert.equal(await exists(await arquivoDe(id)), true);
  });
});

describe('excluir a conta apaga o arquivo', () => {
  it('scope=one', async () => {
    const [{ id }] = await criar();
    await send(id, PDF);
    const arquivo = await arquivoDe(id);
    await apagar(id);
    assert.equal(await exists(arquivo), false);
  });

  it('scope=following apaga o de cada linha excluída e guarda o da paga', async () => {
    const rows = await criar({ recurrence: 'installments', installments: 3 });
    const arquivos = [];
    for (const { id } of rows) {
      await send(id, PDF);
      arquivos.push(await arquivoDe(id));
    }
    await runInTenant(alfa, () => PayablesService.pay(rows[2].id));
    assert.equal((await apagar(rows[0].id, 'following')).deleted, 2);
    assert.deepEqual(await Promise.all(arquivos.map(exists)), [false, false, true]);
  });

  it('a sucessora da mensal não herda o anexo', async () => {
    const [{ id }] = await criar({ recurrence: 'monthly' });
    await send(id, PDF);
    const arquivo = await arquivoDe(id);
    await apagar(id);
    assert.equal(await exists(arquivo), false);
    const sobra = await getDb()('finance_payables').where({ due_date: '2027-02-28' })
      .orderBy('id', 'desc').first();
    assert.equal(sobra.attachment_path, null);
    assert.equal(sobra.attachment_name, null);
  });
});

describe('auditoria', () => {
  it('registra anexar e remover, sem o nome do arquivo', async () => {
    const [{ id }] = await criar();
    await send(id, PDF, { query: '?name=NOME-SECRETO.pdf' });
    await detach(id);
    for (const action of ['finance.payable_attached', 'finance.payable_detached']) {
      const row = await getDb()('audit_log').where({ action, subject_id: String(id) }).first();
      assert.ok(row, action);
      const detail = JSON.parse(row.detail);
      assert.equal(detail.size, PDF.length);
      assert.equal(detail.mime, 'application/pdf');
    }
    assert.equal(JSON.stringify(await getDb()('audit_log')).includes('SECRETO'), false);
  });
});
