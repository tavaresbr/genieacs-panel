import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// O balde de envios (30 por minuto) é multiplicado só aqui; só vale com APP_ENV=test.
process.env.APP_ENV = 'test';
process.env.RATE_LIMIT_SCALE = '10';

import fs from 'node:fs/promises';
import path from 'node:path';
const { asTenant, authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } = await import('./helpers/harness.js');

const { tinsertReturningId } = await import('../src/config/database.js');
const { DATA_DIR } = await import('../src/config/paths.js');
const { PROOF_MAX_BYTES, PROOFS_PER_CLIENT, sniffProof } = await import('../src/services/paymentProofService.js');
const { default: PaymentProofService } = await import('../src/services/paymentProofService.js');

let panelUrl; let token; let leitor; let alfa; let beta;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([40, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(40, 3)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

const base = (key) => `${panelUrl}/api/contacts/${encodeURIComponent(key)}/payment-proofs`;
const headersOf = (tk, type = 'application/octet-stream') => ({ ...authHeaders(tk), 'Content-Type': type });
async function send(key, bytes, { query = '', tk = token, type = 'application/octet-stream' } = {}) {
  const response = await fetch(`${base(key)}${query}`, { method: 'POST', headers: headersOf(tk, type), body: bytes });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { response, status: response.status, body };
}
const list = (key, query = '', tk = token) => call(`${base(key)}${query}`, { headers: authHeaders(tk) });
const download = (key, id, tk = token) => fetch(`${base(key)}/${id}/file`, { headers: authHeaders(tk) });
const remove = (key, id, tk = token) => call(`${base(key)}/${id}`, { method: 'DELETE', headers: authHeaders(tk) });
const exists = (p) => fs.access(p).then(() => true, () => false);
const absOf = (storagePath) => path.resolve(DATA_DIR, storagePath);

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
  await asTenant(async () => {
    await tinsertReturningId('sgp_contacts', { contract: 'PC-1', client_name: 'Elane', client_ref: '77' });
    await tinsertReturningId('sgp_contacts', { contract: 'PC-2', client_name: 'Elane', client_ref: '77' });
    await tinsertReturningId('sgp_contacts', { contract: 'PC-3', client_name: 'Outro', client_ref: '88' });
  });
});
after(async () => { await stopTestServers(); });

describe('detecção pelos bytes', () => {
  it('reconhece JPEG, PNG, WebP e PDF e nada além', () => {
    assert.equal(sniffProof(JPEG), 'image/jpeg');
    assert.equal(sniffProof(PNG), 'image/png');
    assert.equal(sniffProof(WEBP), 'image/webp');
    assert.equal(sniffProof(PDF), 'application/pdf');
    assert.equal(sniffProof(Buffer.from('GIF89a....')), null);
    assert.equal(sniffProof(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
    assert.equal(sniffProof(Buffer.from('MZ\x90\x00')), null);
  });
});

describe('anexar', () => {
  it('guarda JPEG, PNG, WebP e PDF e devolve o Proof', async () => {
    for (const [bytes, mime] of [[JPEG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp'], [PDF, 'application/pdf']]) {
      const r = await send('PC-1', bytes, { query: `?fileName=pix.bin&contract=PC-1&invoiceId=F-9&amount=89,90&paidAt=2026-01-10` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.success, true);
      const proof = r.body.data.proof;
      assert.deepEqual(Object.keys(proof).sort(), ['amount', 'contract', 'fileName', 'id', 'invoiceId', 'mime', 'paidAt', 'size', 'uploadedAt', 'uploadedBy']);
      assert.equal(proof.mime, mime);
      assert.equal(proof.size, bytes.length);
      assert.equal(proof.amount, 89.9);
      assert.equal(proof.paidAt, '2026-01-10');
      assert.equal(proof.contract, 'PC-1');
      assert.equal(proof.invoiceId, 'F-9');
      assert.equal(proof.uploadedBy, 'dona');
      assert.match(proof.uploadedAt, /^\d{4}-\d\d-\d\dT/);
    }
  });

  it('os metadados são opcionais', async () => {
    const r = await send('PC-3', PNG);
    assert.equal(r.status, 201);
    const p = r.body.data.proof;
    assert.deepEqual([p.contract, p.invoiceId, p.amount, p.paidAt, p.fileName], [null, null, null, null, 'comprovante']);
  });

  it('ignora o Content-Type declarado: outro tipo é 415 mesmo dizendo ser imagem', async () => {
    for (const bytes of [Buffer.from('MZ executavel'), Buffer.from('<svg onload=alert(1)/>'), Buffer.from('GIF89a1234'), Buffer.from('texto qualquer')]) {
      const r = await send('PC-1', bytes, { type: 'image/jpeg' });
      assert.equal(r.status, 415);
      assert.equal(r.body.code, 'unsupported_type');
    }
    // e o contrário: JPEG de verdade declarado como texto é aceito.
    assert.equal((await send('PC-1', JPEG, { type: 'text/plain' })).status, 201);
  });

  it('arquivo vazio é 400 empty_file', async () => {
    const r = await send('PC-1', Buffer.alloc(0));
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'empty_file');
  });

  it('acima de 10 MiB é 413 file_too_large em JSON, e só nesta rota', async () => {
    const grande = Buffer.concat([JPEG, Buffer.alloc(PROOF_MAX_BYTES, 7)]);
    const r = await send('PC-1', grande);
    assert.equal(r.status, 413);
    assert.equal(r.body.code, 'file_too_large');
    assert.equal(r.body.success, false);
    // O limite do resto não mudou: um JSON de 2 MB continua recusado.
    const resto = await call(`${panelUrl}/api/contacts/PC-1/notice`, {
      method: 'PUT', headers: authHeaders(token), body: { message: 'x'.repeat(2 * 1024 * 1024) }
    });
    assert.equal(resto.status, 413);
    // Exatamente 10 MiB passa.
    const justo = Buffer.concat([JPEG, Buffer.alloc(PROOF_MAX_BYTES - JPEG.length, 7)]);
    assert.equal((await send('PC-3', justo)).status, 201);
  });

  it('metadado inválido é 400 invalid_field e nada é gravado', async () => {
    const antes = await getDb()('payment_proofs').count({ n: '*' });
    for (const query of ['?amount=0', '?amount=-5', '?amount=abc', '?amount=1000000.01', '?paidAt=2026-02-30', '?paidAt=2999-01-01', '?paidAt=ontem', `?contract=${'a'.repeat(65)}`, `?invoiceId=${'b'.repeat(65)}`, '?contract=a&contract=b']) {
      const r = await send('PC-1', JPEG, { query });
      assert.equal(r.status, 400, query);
      assert.equal(r.body.code, 'invalid_field', query);
    }
    assert.deepEqual(await getDb()('payment_proofs').count({ n: '*' }), antes);
  });

  it('nome malicioso só é texto de exibição: o caminho em disco é aleatório', async () => {
    const r = await send('PC-2', PDF, { query: `?fileName=${encodeURIComponent('../../etc/x\r\n\u0000.pdf')}` });
    assert.equal(r.status, 201);
    const proof = r.body.data.proof;
    assert.equal(/[\\/\u0000-\u001f]/.test(proof.fileName), false);
    const row = await getDb()('payment_proofs').where({ id: proof.id }).first();
    assert.match(row.storage_path, new RegExp(`^payment-proofs/t${alfa}/[0-9a-f]{32}\\.pdf$`));
    assert.equal(row.storage_path.includes('etc'), false);
    assert.equal(await exists(absOf(row.storage_path)), true);
    const longo = await send('PC-2', PDF, { query: `?fileName=${'n'.repeat(400)}` });
    assert.equal(longo.body.data.proof.fileName.length, 255);
  });

  it('o leitor não anexa; sem token é 401', async () => {
    assert.equal((await send('PC-1', JPEG, { tk: leitor })).status, 403);
    const sem = await fetch(base('PC-1'), { method: 'POST', body: JPEG });
    assert.equal(sem.status, 401);
  });

  it('cliente que não existe é 404', async () => {
    const r = await send('NAO-EXISTE', JPEG);
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'not_found');
  });
});

describe('listar e baixar', () => {
  it('lista do mais novo ao mais antigo, e do cliente (os contratos do mesmo cliente dividem)', async () => {
    const a = await list('PC-1');
    assert.equal(a.status, 200);
    const ids = a.body.data.proofs.map((p) => p.id);
    assert.deepEqual(ids, [...ids].sort((x, y) => y - x));
    // PC-1 e PC-2 são o mesmo cliente (ref 77).
    const b = await list('PC-2');
    assert.deepEqual(b.body.data.proofs.map((p) => p.id), ids);
    assert.ok(ids.length >= 5);
    // PC-3 é outro cliente.
    const c = await list('PC-3');
    assert.equal(c.body.data.proofs.every((p) => !ids.includes(p.id)), true);
  });

  it('filtra por invoiceId e por contract', async () => {
    const porFatura = await list('PC-1', '?invoiceId=F-9');
    assert.ok(porFatura.body.data.proofs.length >= 4);
    assert.equal(porFatura.body.data.proofs.every((p) => p.invoiceId === 'F-9'), true);
    assert.equal((await list('PC-1', '?invoiceId=outra')).body.data.proofs.length, 0);
    const porContrato = await list('PC-1', '?contract=PC-1');
    assert.equal(porContrato.body.data.proofs.every((p) => p.contract === 'PC-1'), true);
    assert.equal((await list('PC-1', '?contract=PC-2')).body.data.proofs.length, 0);
  });

  it('quem não tem `contacts.read` (o leitor) não lista nem baixa', async () => {
    // Nenhum papel hoje tem `contacts.read` sem `contacts.settle`: o leitor (`viewer`) não tem nenhum dos dois.
    const id = (await list('PC-1')).body.data.proofs[0].id;
    assert.equal((await list('PC-1', '', leitor)).status, 403);
    assert.equal((await download('PC-1', id, leitor)).status, 403);
  });

  it('baixa os bytes com os cabeçalhos de segurança', async () => {
    const enviado = await send('PC-3', PNG, { query: `?fileName=${encodeURIComponent("Comprovante João (1)'*.png")}` });
    const { id } = enviado.body.data.proof;
    const r = await download('PC-3', id);
    assert.equal(r.status, 200);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.match(r.headers.get('content-disposition'), /^inline; filename\*=UTF-8''Comprovante%20Jo%C3%A3o%20%281%29%27%2A\.png$/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('content-security-policy'), "sandbox; default-src 'none'");
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
  });

  it('o comprovante de outro cliente é 404 (baixar e apagar), sem revelar existência', async () => {
    const meu = (await list('PC-1')).body.data.proofs[0];
    const dele = await download('PC-3', meu.id);
    assert.equal(dele.status, 404);
    const apagar = await remove('PC-3', meu.id);
    assert.equal(apagar.status, 404);
    assert.equal(apagar.body.code, 'not_found');
    const inexistente = await download('PC-1', 99999999);
    assert.equal(inexistente.status, 404);
    assert.equal((await download('PC-1', 'abc')).status, 404);
    assert.equal((await list('PC-1')).body.data.proofs.some((p) => p.id === meu.id), true);
  });

  it('isolamento entre provedores: o outro provedor não vê o arquivo, mesmo com a chave igual', async () => {
    const meu = (await list('PC-1')).body.data.proofs[0];
    await runInTenant(beta, async () => {
      await tinsertReturningId('sgp_contacts', { contract: 'PC-1', client_name: 'Elane', client_ref: '77' });
      assert.deepEqual(await PaymentProofService.list('PC-1'), []);
      await assert.rejects(() => PaymentProofService.file('PC-1', meu.id), (e) => e.status === 404 && e.code === 'not_found');
      await assert.rejects(() => PaymentProofService.remove('PC-1', meu.id), (e) => e.status === 404);
    });
    assert.equal((await download('PC-1', meu.id)).status, 200);
  });
});

describe('apagar', () => {
  it('apaga a linha e o arquivo do disco, e o leitor não apaga', async () => {
    const criado = await send('PC-2', JPEG, { query: '?contract=PC-2&invoiceId=F-del&amount=10' });
    const { id } = criado.body.data.proof;
    const row = await getDb()('payment_proofs').where({ id }).first();
    const arquivo = absOf(row.storage_path);
    assert.equal(await exists(arquivo), true);
    assert.equal((await remove('PC-2', id, leitor)).status, 403);
    assert.equal(await exists(arquivo), true);
    const r = await remove('PC-2', id);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { id });
    assert.equal(await exists(arquivo), false);
    assert.equal(await getDb()('payment_proofs').where({ id }).first(), undefined);
    assert.equal((await remove('PC-2', id)).status, 404);
  });
});

describe('auditoria', () => {
  it('registra só ids, contrato, tamanho e tipo — nunca o nome nem o conteúdo', async () => {
    const segredo = 'NOME-SECRETO-DO-ARQUIVO.jpg';
    const criado = await send('PC-3', JPEG, { query: `?fileName=${segredo}&contract=PC-3&invoiceId=F-aud` });
    const { id } = criado.body.data.proof;
    await remove('PC-3', id);
    const anexou = await getDb()('audit_log').where({ action: 'contact_proof.attached' }).orderBy('id', 'desc').first();
    const apagou = await getDb()('audit_log').where({ action: 'contact_proof.deleted' }).orderBy('id', 'desc').first();
    assert.deepEqual(JSON.parse(anexou.detail), { proofId: id, contract: 'PC-3', invoiceId: 'F-aud', size: JPEG.length, mime: 'image/jpeg' });
    assert.deepEqual(JSON.parse(apagou.detail), { proofId: id, contract: 'PC-3', invoiceId: 'F-aud', size: JPEG.length, mime: 'image/jpeg' });
    const tudo = JSON.stringify(await getDb()('audit_log'));
    assert.equal(tudo.includes('SECRETO'), false);
  });
});

describe('auditoria de leitura', () => {
  it('ver um comprovante entra na trilha, só com ids e tipo', async () => {
    const criado = await send('PC-3', PNG, { query: '?fileName=NOME-SECRETO.png&contract=PC-3' });
    const { id } = criado.body.data.proof;
    assert.equal((await download('PC-3', id)).status, 200);
    const viu = await getDb()('audit_log').where({ action: 'contact_proof.viewed' }).orderBy('id', 'desc').first();
    assert.equal(viu.subject_id, String(id));
    assert.deepEqual(JSON.parse(viu.detail), { proofId: id, contract: 'PC-3', mime: 'image/png' });
    assert.equal(JSON.stringify(viu).includes('SECRETO'), false);
    await remove('PC-3', id);
  });
});

describe('limite por cliente', () => {
  it('200 por cliente; o 201º é 409 proof_limit e não deixa arquivo órfão', async () => {
    const { default: CustomerService } = await import('../src/services/customerService.js');
    void CustomerService;
    await asTenant(() => tinsertReturningId('sgp_contacts', { contract: 'LIM-1', client_name: 'Limite', client_ref: '500' }));
    const agora = new Date();
    const rows = Array.from({ length: PROOFS_PER_CLIENT }, (_, i) => ({
      tenant_id: alfa, client_key: 'client:500', file_name: `p${i}.jpg`, mime: 'image/jpeg', size_bytes: 1,
      storage_path: `payment-proofs/t${alfa}/fake${i}.jpg`, uploaded_at: agora
    }));
    for (let i = 0; i < rows.length; i += 50) await getDb()('payment_proofs').insert(rows.slice(i, i + 50));
    const dir = path.resolve(DATA_DIR, `payment-proofs/t${alfa}`);
    const antes = (await fs.readdir(dir)).length;
    const r = await send('LIM-1', JPEG);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'proof_limit');
    assert.equal((await fs.readdir(dir)).length, antes);
  });
});

describe('LGPD: dossiê e exclusão do art. 18', () => {
  it('os metadados entram no dossiê e linhas E arquivos saem na exclusão', async () => {
    const { default: CustomerService } = await import('../src/services/customerService.js');
    const { default: CustomerDataExportService, alcanceDoAssinante } = await import('../src/services/customerDataExportService.js');
    const { default: CustomerErasureService } = await import('../src/services/customerErasureService.js');
    await asTenant(() => tinsertReturningId('sgp_contacts', { contract: 'LG-1', client_name: 'Titular', client_ref: '900' }));
    const conta = await asTenant(() => CustomerService.ensureAccount({ _id: 'ONT-PROVA', softwareId: 'V1', pppoe: 'assinante-prova' }));
    await asTenant(() => tinsertReturningId('sgp_links', {
      account_id: conta.id, device_id: 'ONT-PROVA', contract: 'LG-1', document: '52998224725', client_name: 'Titular'
    }));
    const a = (await send('LG-1', JPEG, { query: '?contract=LG-1&invoiceId=F-1&amount=50' })).body.data.proof;
    const b = (await send('LG-1', PDF)).body.data.proof;
    const linhas = await getDb()('payment_proofs').whereIn('id', [a.id, b.id]);
    const arquivos = linhas.map((l) => absOf(l.storage_path));
    for (const f of arquivos) assert.equal(await exists(f), true);

    const dossie = await asTenant(() => CustomerDataExportService.build(conta.id));
    assert.equal(dossie.data.payment_proofs.length, 2);
    assert.equal(dossie.data.payment_proofs.every((p) => p.storage_path && p.client_key === 'client:900'), true);

    const alcance = await asTenant(() => alcanceDoAssinante(conta));
    const { rowCounts } = await asTenant(() => CustomerErasureService.survey(conta));
    assert.equal(rowCounts.payment_proofs, 2);
    const anexos = await asTenant(() => CustomerErasureService.apagarAnexos(alcance.conversaIds, alcance.messengerConversaIds, alcance.comprovantes));
    assert.equal(anexos.files, 2);
    await asTenant(() => CustomerErasureService.erase(conta, { alcance }));
    assert.equal((await getDb()('payment_proofs').where({ client_key: 'client:900' })).length, 0);
    for (const f of arquivos) assert.equal(await exists(f), false);
  });
});
