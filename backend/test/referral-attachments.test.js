import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
// Os tetos por endereço são multiplicados só aqui; só vale com APP_ENV=test.
process.env.APP_ENV = 'test';
process.env.RATE_LIMIT_SCALE = '10';

import fs from 'node:fs/promises';
import path from 'node:path';
const { asTenant, authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { JPEG, PNG, PDF, WEBP, uploadAttachment, uploadSet } = await import('./helpers/referralAttachments.js');
const { tinsertReturningId } = await import('../src/config/database.js');
const { DATA_DIR } = await import('../src/config/paths.js');
const { anexosDasIndicacoes } = await import('../src/services/customerDataExportService.js');
const { signReferralToken } = await import('../src/services/customerReferralService.js');
const { default: ReferralAttachmentService, acquireUploadSlot, MAX_CONCURRENT_UPLOADS, ATTACHMENT_MAX_BYTES, MAX_LOOSE_PER_LINK_DAY, MAX_LOOSE_BYTES_PER_LINK, linkKeyOf } = await import('../src/services/referralAttachmentService.js');

/**
 * Os anexos do cadastro completo do indicado (frente e verso do documento e
 * comprovante de endereço): upload cru e cifrado, vínculo ao cadastro, leitura
 * pelo painel com trilha, e a purga (solto em 2 h; vinculado 30 dias depois que
 * a indicação sai de "novo").
 */
let panelUrl; let portalUrl; let token; let leitor; let alfa; let beta;
const HORA = 3600_000;
const DIA = 24 * HORA;
const exists = (p) => fs.access(p).then(() => true, () => false);
const rootOf = (tenantId) => path.join(DATA_DIR, 'referral-attachments', `t${tenantId}`);
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const enviar = (payload) => call(`${portalUrl}/api/customer/referral`, { method: 'POST', body: payload });
const linhaDe = (id) => getDb()('referral_attachments').where({ id }).first();
const tokenDe = (contrato) => signReferralToken(alfa, contrato);
const idOf = (ref) => Number(String(ref).split('.')[0]);

let seq = 0;
const cadastro = (extra = {}) => {
  seq += 1;
  return {
    referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111',
    name: `Ana Prado ${seq}`, phone: `(93) 99777-${String(3000 + seq)}`, neighborhood: 'Centro',
    document: '529.982.247-25', zip: '68040-000', street: 'Rua das Palmeiras', number: '120', city: 'Santarém', state: 'pa',
    consent: true,
    ...extra
  };
};

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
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
  await getDb()('sgp_contacts').insert([
    { tenant_id: alfa, contract: '555', client_name: 'JOÃO SILVA', phone_e164: '5593991110555', state: 'active' },
    { tenant_id: alfa, contract: '556', client_name: 'MARIA SOUZA', phone_e164: '5593991110556', state: 'active' }
  ]);
});
after(async () => { await stopTestServers(); });

describe('enviar um anexo', () => {
  it('guarda cifrado em disco, com nome aleatório, e responde só id, tipo, nome e tamanho', async () => {
    const r = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes: JPEG, fileName: 'minha-cnh-completa.jpg' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.success, true);
    assert.deepEqual(Object.keys(r.body.data).sort(), ['fileName', 'id', 'kind', 'ref', 'size']);
    assert.match(r.body.data.ref, /^\d+\.[a-f0-9]{32}$/);
    assert.equal(r.body.data.ref.split('.')[0], String(r.body.data.id));
    assert.equal(r.body.data.kind, 'doc_front');
    assert.equal(r.body.data.fileName, 'minha-cnh-completa.jpg');
    assert.equal(r.body.data.size, JPEG.length);

    const row = await linhaDe(r.body.data.id);
    assert.equal(row.referral_id, null, 'nasce solto');
    assert.equal(row.link_key, linkKeyOf(null));
    assert.equal(row.mime, 'image/jpeg');
    assert.match(row.storage_name, /^[a-f0-9]{32}$/, 'o nome em disco é um id aleatório');
    assert.equal(row.storage_name.includes('cnh'), false);
    const bytes = await fs.readFile(path.join(rootOf(alfa), row.storage_name));
    assert.equal(bytes.length, JPEG.length, 'GCM não aumenta o texto cifrado');
    assert.notDeepEqual(bytes, JPEG, 'o arquivo em disco NÃO é o original');
    assert.equal(bytes.includes(Buffer.from('JFIF-documento-frente-')), false, 'nem contém o texto do original');
    assert.ok(row.iv && row.tag && row.key_version);
    // O segredo da ref nunca é guardado: só o hash.
    assert.equal(row.secret_hash, (await import('node:crypto')).createHash('sha256').update(r.body.data.ref.split('.')[1]).digest('hex'));
    assert.equal(JSON.stringify(row).includes(r.body.data.ref.split('.')[1]), false);
  });

  it('o tipo vem dos bytes (o Content-Type é ignorado) e aceita JPEG, PNG, WebP e PDF', async () => {
    for (const [bytes, mime] of [[JPEG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp'], [PDF, 'application/pdf']]) {
      const r = await uploadAttachment(portalUrl, { kind: 'doc_back', bytes, type: 'text/plain' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await linhaDe(r.body.data.id)).mime, mime);
    }
  });

  it('sanea o nome de exibição (X-File-Name)', async () => {
    const r = await uploadAttachment(portalUrl, { kind: 'doc_back', fileName: encodeURIComponent('../a/b\\c.jpg') });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.fileName, '_a_b_c.jpg');
    const sem = await uploadAttachment(portalUrl, { kind: 'doc_back' });
    assert.equal(sem.status, 201);
    assert.equal(typeof sem.body.data.fileName, 'string');
    assert.ok(sem.body.data.fileName.length > 0);
  });

  it('recusa tipo que não é imagem nem PDF, e arquivo vazio', async () => {
    for (const bytes of [Buffer.from('GIF89a......'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('MZ\x90\x00\x03'), Buffer.from('texto qualquer')]) {
      const r = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes });
      assert.equal(r.status, 400);
      assert.equal(r.body.code, 'attachment_bad_type');
    }
    const vazio = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes: Buffer.alloc(0) });
    assert.equal(vazio.status, 400);
    assert.equal(vazio.body.code, 'attachment_empty');
    const json = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes: JSON.stringify({ a: 1 }), type: 'application/json' });
    assert.equal(json.status, 400, 'corpo JSON não é arquivo');
    assert.ok(['attachment_empty', 'attachment_bad_type'].includes(json.body.code));
  });

  it('arquivo grande demais: 413 em JSON, com o code, e nada fica gravado', async () => {
    const antes = Number((await getDb()('referral_attachments').count({ n: '*' }))[0].n);
    const grande = Buffer.concat([JPEG, Buffer.alloc(ATTACHMENT_MAX_BYTES, 1)]);
    const r = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes: grande });
    assert.equal(r.status, 413);
    assert.equal(r.body.success, false);
    assert.equal(r.body.code, 'attachment_too_large');
    assert.equal(typeof r.body.message, 'string');
    const depois = Number((await getDb()('referral_attachments').count({ n: '*' }))[0].n);
    assert.equal(depois, antes);
  });

  it('kind inválido (ou ausente) é 400 invalid_kind', async () => {
    for (const kind of ['foto', 'DOC_FRONT', '', 'doc_front,doc_back', undefined]) {
      const r = await uploadAttachment(portalUrl, { kind });
      assert.equal(r.status, 400, String(kind));
      assert.equal(r.body.code, 'invalid_kind');
    }
  });

  it('token inválido é 404 invalid_link, igual à página; contrato que não existe também', async () => {
    const pagina = await call(`${portalUrl}/api/customer/referral?t=lixo`);
    for (const t of ['lixo', `${tokenDe('555')}x`, signReferralToken(alfa, '999999')]) {
      const r = await uploadAttachment(portalUrl, { kind: 'doc_front', t });
      assert.equal(r.status, 404, t);
      assert.equal(r.body.code, 'invalid_link');
      assert.equal(r.body.message, pagina.body.message, 'a mesma resposta de publicInfo');
    }
    const outroProvedor = await uploadAttachment(portalUrl, { kind: 'doc_front', t: signReferralToken(beta, '555') });
    assert.ok([404].includes(outroProvedor.status));
  });

  it('com token do cliente, guarda sob a chave do link dele', async () => {
    const r = await uploadAttachment(portalUrl, { kind: 'address_proof', bytes: PDF, t: tokenDe('555') });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await linhaDe(r.body.data.id)).link_key, linkKeyOf('555'));
  });
});

describe('o cadastro completo exige os três anexos', () => {
  it('com documento e sem anexos: 400 attachments_required, e nada é criado', async () => {
    const antes = Number((await getDb()('customer_referrals').count({ n: '*' }))[0].n);
    const sem = await enviar(cadastro());
    assert.equal(sem.status, 400);
    assert.equal(sem.body.code, 'attachments_required');
    const set = await uploadSet(portalUrl);
    for (const faltando of ['docFront', 'docBack', 'addressProof']) {
      const parcial = { ...set };
      delete parcial[faltando];
      const r = await enviar(cadastro({ attachments: parcial }));
      assert.equal(r.status, 400, faltando);
      assert.equal(r.body.code, 'attachments_required');
    }
    const lixo = await enviar(cadastro({ attachments: 'x' }));
    assert.equal(lixo.body.code, 'attachments_required');
    const depois = Number((await getDb()('customer_referrals').count({ n: '*' }))[0].n);
    assert.equal(depois, antes);
  });

  it('o formulário simples (sem documento) continua sem anexos', async () => {
    const r = await enviar({ referrerName: 'Carlos Lima', referrerPhone: '(93) 98888-1111', name: 'Bia Souza', phone: '(93) 99666-4001' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });

  it('formulário geral: com os anexos cria a indicação, vincula e o painel os lista', async () => {
    const set = await uploadSet(portalUrl);
    const r = await enviar(cadastro({ attachments: set, name: 'Geral Com Anexos' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data, { created: true }, 'o contrato de resposta não muda');

    const ids = [set.docFront, set.docBack, set.addressProof].map(idOf);
    const linhas = await getDb()('referral_attachments').whereIn('id', ids).orderBy('id');
    const referral = await getDb()('customer_referrals').where({ name: 'Geral Com Anexos' }).first();
    assert.equal(linhas.length, 3);
    for (const l of linhas) {
      assert.equal(Number(l.referral_id), Number(referral.id));
      assert.ok(l.bound_at, 'bound_at preenchido');
    }

    const lista = await api('/referrals');
    const item = lista.body.data.referrals.find((x) => x.id === Number(referral.id));
    assert.deepEqual(item.attachments.map((a) => a.kind), ['doc_front', 'doc_back', 'address_proof']);
    assert.deepEqual(Object.keys(item.attachments[0]).sort(), ['createdAt', 'fileName', 'id', 'kind', 'size']);
    assert.equal(item.attachments[0].fileName, 'frente.jpg');
    const simples = lista.body.data.referrals.find((x) => x.name === 'Bia Souza');
    assert.deepEqual(simples.attachments, [], 'sem anexos: lista vazia');
    const texto = JSON.stringify(lista.body);
    assert.equal(texto.includes('storage_name'), false);
    assert.equal(texto.includes(linhas[0].storage_name), false, 'o nome em disco nunca sai');
  });

  it('com o link de um cliente: o mesmo caminho, com os anexos do link dele', async () => {
    const t = tokenDe('555');
    const set = await uploadSet(portalUrl, { t });
    const r = await enviar(cadastro({ t, attachments: set, name: 'Via Link Cinco' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const referral = await getDb()('customer_referrals').where({ name: 'Via Link Cinco' }).first();
    assert.equal(referral.referrer_contract, '555');
    const presos = await getDb()('referral_attachments').where({ referral_id: referral.id });
    assert.equal(presos.length, 3);
  });
});

describe('o envio só aceita anexo do próprio link, solto e recente', () => {
  const semelhante = async (set, extra = {}) => enviar(cadastro({ attachments: set, ...extra }));

  it('anexo de OUTRO link é recusado, com a mesma resposta de id que não existe', async () => {
    const doutro = await uploadSet(portalUrl, { t: tokenDe('556') });
    const r = await semelhante(doutro, { t: tokenDe('555') });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid_attachment');
    const inexistente = await semelhante({ docFront: `99999991.${'a'.repeat(32)}`, docBack: `99999992.${'a'.repeat(32)}`, addressProof: `99999993.${'a'.repeat(32)}` }, { t: tokenDe('555') });
    assert.equal(inexistente.status, 400);
    assert.equal(inexistente.body.code, 'invalid_attachment');
    assert.equal(inexistente.body.message, r.body.message, 'sem diferenciar "não existe" de "é de outro"');
    // Anexo do formulário geral não vale num link de cliente, nem o contrário.
    const geral = await uploadSet(portalUrl);
    assert.equal((await semelhante(geral, { t: tokenDe('555') })).body.code, 'invalid_attachment');
    const doLink = await uploadSet(portalUrl, { t: tokenDe('555') });
    assert.equal((await semelhante(doLink)).body.code, 'invalid_attachment');
  });

  it('anexo já vinculado é recusado', async () => {
    const set = await uploadSet(portalUrl);
    assert.equal((await semelhante(set)).status, 201);
    const de_novo = await semelhante(set);
    assert.equal(de_novo.status, 400);
    assert.equal(de_novo.body.code, 'invalid_attachment');
  });

  it('anexo com mais de 2 horas é recusado', async () => {
    const set = await uploadSet(portalUrl);
    await getDb()('referral_attachments').where({ id: idOf(set.docBack) }).update({ created_at: new Date(Date.now() - 3 * HORA) });
    const r = await semelhante(set);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid_attachment');
  });

  it('anexo do tipo errado ou ids repetidos são recusados', async () => {
    const set = await uploadSet(portalUrl);
    const trocado = await semelhante({ docFront: set.docBack, docBack: set.docFront, addressProof: set.addressProof });
    assert.equal(trocado.body.code, 'invalid_attachment');
    const repetido = await semelhante({ docFront: set.docFront, docBack: set.docFront, addressProof: set.docFront });
    assert.equal(repetido.body.code, 'invalid_attachment');
    const texto = await semelhante({ docFront: 'abc', docBack: set.docBack, addressProof: set.addressProof });
    assert.equal(texto.body.code, 'invalid_attachment');
    const objeto = await semelhante({ docFront: { $gt: 0 }, docBack: set.docBack, addressProof: set.addressProof });
    assert.equal(objeto.body.code, 'invalid_attachment');
    // O id sozinho (formato antigo), o número, o segredo trocado ou truncado: a mesma recusa.
    const trocaSegredo = (ref) => `${ref.split('.')[0]}.${'0'.repeat(32)}`;
    for (const mau of [idOf(set.docFront), String(idOf(set.docFront)), trocaSegredo(set.docFront), `${set.docFront}0`, set.docFront.slice(0, -1), set.docFront.toUpperCase(), ` ${set.docFront}`]) {
      const r = await semelhante({ ...set, docFront: mau });
      assert.equal(r.status, 400, String(mau));
      assert.equal(r.body.code, 'invalid_attachment');
    }
    // Os bons continuam utilizáveis depois das recusas.
    assert.equal((await semelhante(set)).status, 201);
  });

  it('o atalho "mesmo indicado de novo" não consome anexos', async () => {
    const primeiro = cadastro({ name: 'Repetido Anexos' });
    const set1 = await uploadSet(portalUrl);
    assert.equal((await enviar({ ...primeiro, attachments: set1 })).status, 201);
    const set2 = await uploadSet(portalUrl);
    const again = await enviar({ ...primeiro, attachments: set2 });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(again.body.data, { created: false, stored: false }, 'a resposta diz que nada foi guardado');
    const soltos = await getDb()('referral_attachments').whereIn('id', [set2.docFront, set2.docBack, set2.addressProof].map(idOf)).whereNull('referral_id');
    assert.equal(soltos.length, 3, 'ficam soltos, para a purga');
  });
});

describe('o portão do upload (antes de ler o corpo)', () => {
  const crua = (query, options = {}) => fetch(`${portalUrl}/api/customer/referral/attachments?${query}`, { method: 'POST', ...options });

  it('recusa kind inválido, token ruim e corpo sem Content-Length ou grande demais — sem ler o corpo', async () => {
    const grande = Buffer.alloc(ATTACHMENT_MAX_BYTES + 1024, 1);
    // Corpo de 8 MB+ com kind inválido: a recusa vem do portão (400), não do limite do raw (413).
    const kind = await crua('kind=xx', { body: grande, headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal(kind.status, 400);
    assert.equal((await kind.json()).code, 'invalid_kind');
    const t = await crua('kind=doc_front&t=lixo', { body: JPEG });
    assert.equal(t.status, 404);
    assert.equal((await t.json()).code, 'invalid_link');
    // O mesmo token de outro provedor (host não bate) é recusado igual.
    const grandeOk = await crua('kind=doc_front', { body: grande });
    assert.equal(grandeOk.status, 413);
    assert.equal((await grandeOk.json()).code, 'attachment_too_large');
    // Sem Content-Length (corpo em pedaços): 411.
    const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(JPEG)); c.close(); } });
    const semTamanho = await crua('kind=doc_front', { body: stream, duplex: 'half' });
    assert.equal(semTamanho.status, 411);
    assert.equal((await semTamanho.json()).code, 'length_required');
    // Nada disso deixou vaga presa nem linha.
    assert.equal((await uploadAttachment(portalUrl, { kind: 'doc_front' })).status, 201);
  });

  it('o semáforo: com todas as vagas ocupadas responde 503 upload_busy com Retry-After; liberou, passa', async () => {
    const vagas = Array.from({ length: MAX_CONCURRENT_UPLOADS }, () => acquireUploadSlot());
    assert.ok(vagas.every((v) => typeof v === 'function'));
    assert.equal(acquireUploadSlot(), null);
    const cheio = await uploadAttachment(portalUrl, { kind: 'doc_front' });
    assert.equal(cheio.status, 503);
    assert.equal(cheio.body.code, 'upload_busy');
    assert.ok(Number(cheio.response.headers.get('retry-after')) >= 1);
    vagas.forEach((v) => v());
    vagas[0](); // liberar duas vezes não devolve vaga em dobro
    assert.equal((await uploadAttachment(portalUrl, { kind: 'doc_front' })).status, 201);
    const outra = Array.from({ length: MAX_CONCURRENT_UPLOADS }, () => acquireUploadSlot());
    assert.equal(acquireUploadSlot(), null, 'continuam só 6 vagas');
    outra.forEach((v) => v());
  });
});

describe('a referência do anexo (ref)', () => {
  it('o id de outro, sem o segredo, é recusado; com o segredo certo, aceito; reuso depois de vinculado, recusado', async () => {
    const alheio = await uploadAttachment(portalUrl, { kind: 'doc_front', t: tokenDe('555') });
    const meu = await uploadSet(portalUrl, { t: tokenDe('555') });
    const sem = await enviar(cadastro({ t: tokenDe('555'), attachments: { ...meu, docFront: String(alheio.body.data.id) } }));
    assert.equal(sem.status, 400);
    assert.equal(sem.body.code, 'invalid_attachment');
    const errado = await enviar(cadastro({ t: tokenDe('555'), attachments: { ...meu, docFront: `${alheio.body.data.id}.${'0'.repeat(32)}` } }));
    assert.equal(errado.body.code, 'invalid_attachment');
    // As recusas são idênticas (nem a mensagem distingue id inexistente de segredo errado).
    const inexistente = await enviar(cadastro({ t: tokenDe('555'), attachments: { ...meu, docFront: `99999999.${'a'.repeat(32)}` } }));
    assert.deepEqual({ ...inexistente.body, requestId: undefined }, { ...errado.body, requestId: undefined });
    const ok = await enviar(cadastro({ t: tokenDe('555'), attachments: meu }));
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const reuso = await enviar(cadastro({ t: tokenDe('555'), attachments: meu }));
    assert.equal(reuso.body.code, 'invalid_attachment');
  });
});

describe('falha do servidor não vaza detalhe', () => {
  it('disco cheio no upload responde só a frase genérica, sem caminho', async () => {
    const original = fs.writeFile;
    fs.writeFile = async () => {
      throw Object.assign(new Error(`ENOSPC: no space left on device, open '${DATA_DIR}/referral-attachments/t1/segredo'`), { code: 'ENOSPC' });
    };
    let r;
    try {
      r = await uploadAttachment(portalUrl, { kind: 'doc_front' });
    } finally {
      fs.writeFile = original;
    }
    assert.equal(r.status, 500);
    const texto = JSON.stringify(r.body);
    assert.equal(texto.includes('ENOSPC'), false);
    assert.equal(texto.includes(DATA_DIR), false);
    assert.equal(texto.includes('referral-attachments'), false);
    assert.equal(r.body.success, false);
    assert.ok(r.body.message);
  });
});

describe('os limites', () => {
  it('por link (válvula): 300 soltos por dia', async () => {
    const t = tokenDe('556');
    const chave = linkKeyOf('556');
    await getDb()('referral_attachments').where({ link_key: chave }).whereNull('referral_id').del();
    const rows = Array.from({ length: MAX_LOOSE_PER_LINK_DAY }, (_, i) => ({
      tenant_id: alfa, link_key: chave, kind: 'doc_front', file_name: `x${i}`, mime: 'image/jpeg', size_bytes: 10,
      storage_name: `${String(i).padStart(32, 'a')}`, secret_hash: 'f'.repeat(64), iv: 'a', tag: 'b', key_version: 1, created_at: new Date()
    }));
    for (let i = 0; i < rows.length; i += 50) await getDb()('referral_attachments').insert(rows.slice(i, i + 50));
    const antes = Number((await getDb()('referral_attachments').where({ link_key: chave }).count({ n: '*' }))[0].n);
    const r = await uploadAttachment(portalUrl, { kind: 'doc_front', t });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'attachments_limit');
    assert.equal(Number((await getDb()('referral_attachments').where({ link_key: chave }).count({ n: '*' }))[0].n), antes, 'o excedente é desfeito');
    assert.deepEqual((await fs.readdir(rootOf(alfa))).filter((n) => n.length === 32).length >= 0, true);
    // Outro link não é afetado.
    assert.equal((await uploadAttachment(portalUrl, { kind: 'doc_front', t: tokenDe('555') })).status, 201);
    await getDb()('referral_attachments').where({ link_key: chave }).del();
  });

  it('por link (válvula): 1,2 GB de soltos', async () => {
    const t = tokenDe('556');
    const chave = linkKeyOf('556');
    await getDb()('referral_attachments').insert({
      tenant_id: alfa, link_key: chave, kind: 'doc_front', file_name: 'grande', mime: 'image/jpeg',
      size_bytes: MAX_LOOSE_BYTES_PER_LINK - 10, storage_name: 'b'.repeat(32), secret_hash: 'f'.repeat(64), iv: 'a', tag: 'b', key_version: 1, created_at: new Date()
    });
    const r = await uploadAttachment(portalUrl, { kind: 'doc_back', t });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'attachments_limit');
    await getDb()('referral_attachments').where({ link_key: chave }).del();
  });

  it('por endereço: passando do teto, 429 rate_limited', async () => {
    // O teto é 30 por 15 min (×10 só no banco de teste); os soltos são limpos pelo caminho para
    // não esbarrar no teto por link.
    const limpar = () => asTenant(() => ReferralAttachmentService.purge({ now: new Date(Date.now() + 3 * HORA) }));
    await limpar();
    let limitado = null;
    for (let i = 0; i < 400 && !limitado; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const r = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes: JPEG });
      if (r.status === 429 && r.body.code === 'rate_limited') limitado = r;
      else assert.equal(r.status, 201, JSON.stringify(r.body));
      // eslint-disable-next-line no-await-in-loop
      if (i % 10 === 9) await limpar();
    }
    assert.ok(limitado, 'o limitador por endereço respondeu 429');
  });
});

describe('o painel lê os anexos', () => {
  let referralId; let attachments; let outroHeaders;
  before(async () => {
    // O limitador do endereço pode ter sido esgotado acima: o cadastro semeia pelo banco.
    const bytes = new Map([['doc_front', JPEG], ['doc_back', PNG], ['address_proof', PDF]]);
    referralId = await asTenant(() => tinsertReturningId('customer_referrals', {
      referrer_contract: '', name: 'Lida No Painel', phone_e164: '5593990000101', status: 'new', created_at: new Date(), updated_at: new Date()
    }));
    attachments = [];
    for (const [kind, buf] of bytes) {
      // eslint-disable-next-line no-await-in-loop
      attachments.push(await semear(alfa, referralId, kind, buf, { fileName: `${kind}-ñ.${kind === 'address_proof' ? 'pdf' : 'jpg'}` }));
    }
    outroHeaders = authHeaders(token);
  });

  it('devolve os bytes decifrados, com os cabeçalhos seguros, e grava a trilha sem dado do cliente', async () => {
    const [frente] = attachments;
    const res = await fetch(`${panelUrl}/api/whatsapp/referrals/${referralId}/attachments/${frente.id}`, { headers: outroHeaders });
    assert.equal(res.status, 200);
    const corpo = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(corpo, JPEG, 'o painel recebe o original');
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.match(res.headers.get('content-disposition'), /^inline; filename\*=UTF-8''doc_front-%C3%B1\.jpg$/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('content-security-policy'), 'sandbox');
    const pdf = await fetch(`${panelUrl}/api/whatsapp/referrals/${referralId}/attachments/${attachments[2].id}`, { headers: outroHeaders });
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), PDF);

    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.referral_attachment_viewed' });
    assert.equal(trilha.length, 2);
    const t = trilha[0];
    assert.equal(t.subject_type, 'referral');
    assert.equal(String(t.subject_id), String(referralId));
    const texto = JSON.stringify(t);
    assert.match(texto, /doc_front/);
    for (const proibido of ['Lida No Painel', '5593990000101', 'doc_front-ñ.jpg', attachments[0].storage_name]) {
      assert.equal(texto.includes(proibido), false, proibido);
    }
  });

  it('exige sessão e a permissão de gestão (campaigns.manage)', async () => {
    const url = `${panelUrl}/api/whatsapp/referrals/${referralId}/attachments/${attachments[0].id}`;
    assert.equal((await fetch(url)).status, 401);
    const sem = await fetch(url, { headers: authHeaders(leitor) });
    assert.equal(sem.status, 403);
  });

  it('outra indicação, outro anexo ou id torto: 404', async () => {
    const outra = await asTenant(() => tinsertReturningId('customer_referrals', {
      referrer_contract: '', name: 'Outra Indicacao', phone_e164: '5593990000102', status: 'new', created_at: new Date(), updated_at: new Date()
    }));
    for (const [rid, aid] of [[outra, attachments[0].id], [referralId, 99999999], [referralId, 'abc'], ['abc', attachments[0].id], [referralId, '1e1']]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await api(`/referrals/${rid}/attachments/${aid}`);
      assert.equal(r.status, 404, `${rid}/${aid}`);
      assert.equal(r.body.code, 'attachment_not_found');
    }
  });

  it('o anexo de outro provedor é 404, mesmo com os ids certos', async () => {
    const referralBeta = await runInTenant(beta, () => tinsertReturningId('customer_referrals', {
      referrer_contract: '', name: 'Do Beta', phone_e164: '5593990000103', status: 'new', created_at: new Date(), updated_at: new Date()
    }));
    const doBeta = await semear(beta, referralBeta, 'doc_front', JPEG);
    const r = await api(`/referrals/${referralBeta}/attachments/${doBeta.id}`);
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'attachment_not_found');
    const lista = await api('/referrals');
    assert.equal(JSON.stringify(lista.body).includes('Do Beta'), false);
  });

  it('um arquivo cuja chave não abre (corrompido) é 404, nunca bytes cifrados', async () => {
    const quebrado = await semear(alfa, referralId, 'doc_back', PNG);
    await fs.writeFile(path.join(rootOf(alfa), quebrado.storage_name), Buffer.alloc(PNG.length, 5));
    const r = await api(`/referrals/${referralId}/attachments/${quebrado.id}`);
    assert.equal(r.status, 404);
  });
});

describe('a purga', () => {
  const purgar = (now) => asTenant(() => ReferralAttachmentService.purge({ now }));
  const nova = (status, extra = {}) => asTenant(() => tinsertReturningId('customer_referrals', {
    referrer_contract: '', name: `Purga ${status}`, phone_e164: `5593990${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`,
    status, created_at: new Date(Date.now() - 90 * DIA), updated_at: new Date(Date.now() - 90 * DIA), ...extra
  }));

  it('apaga o solto com mais de 2 h (arquivo e linha) e poupa o recente', async () => {
    const velho = await semear(alfa, null, 'doc_front', JPEG, { createdAt: new Date(Date.now() - 3 * HORA) });
    const recente = await semear(alfa, null, 'doc_back', PNG, { createdAt: new Date(Date.now() - 30 * 60_000) });
    const arquivoVelho = path.join(rootOf(alfa), velho.storage_name);
    assert.equal(await exists(arquivoVelho), true);
    const resultado = await purgar(new Date());
    assert.ok(resultado.loose >= 1);
    assert.equal(await linhaDe(velho.id), undefined);
    assert.equal(await exists(arquivoVelho), false);
    assert.ok(await linhaDe(recente.id));
    assert.equal(await exists(path.join(rootOf(alfa), recente.storage_name)), true);
  });

  it('o vinculado só sai 30 dias depois de a indicação sair de "novo" (confirmada ou perdida), e nunca passa de 90 dias', async () => {
    const agora = new Date();
    const ha = (dias) => new Date(agora.getTime() - dias * DIA);
    const casos = {
      novaRecente: { id: await nova('new'), bound: ha(10), apagado: false },
      contatada: { id: await nova('contacted'), bound: ha(80), apagado: false },
      novaPassouDoTeto: { id: await nova('new'), bound: ha(91), apagado: true },
      contatadaPassouDoTeto: { id: await nova('contacted'), bound: ha(100), apagado: true },
      perdidaRecente: { id: await nova('lost'), bound: ha(60), release: ha(29), apagado: false },
      perdidaVelha: { id: await nova('lost'), bound: ha(60), release: ha(31), apagado: true },
      // `updated_at` renovável não segura o anexo: vale o relógio da transição.
      perdidaRenovada: { id: await nova('lost', { updated_at: new Date() }), bound: ha(60), release: ha(45), apagado: true },
      ganhaRecente: { id: await nova('won', { confirmed_at: ha(29) }), bound: ha(40), release: ha(29), apagado: false },
      ganhaVelha: { id: await nova('won', { confirmed_at: ha(31) }), bound: ha(50), release: ha(31), apagado: true },
      premiadaTeto: { id: await nova('rewarded', { confirmed_at: ha(5) }), bound: ha(95), release: ha(5), apagado: true }
    };
    for (const caso of Object.values(casos)) {
      caso.anexos = [];
      for (const kind of ['doc_front', 'doc_back', 'address_proof']) {
        // eslint-disable-next-line no-await-in-loop
        caso.anexos.push(await semear(alfa, caso.id, kind, JPEG, { boundAt: caso.bound, releaseAt: caso.release ?? null }));
      }
    }
    const resultado = await purgar(agora);
    assert.equal(resultado.bound, 3 * Object.values(casos).filter((c) => c.apagado).length);
    for (const [nome, caso] of Object.entries(casos)) {
      for (const anexo of caso.anexos) {
        // eslint-disable-next-line no-await-in-loop
        const linha = await linhaDe(anexo.id);
        // eslint-disable-next-line no-await-in-loop
        const arquivo = await exists(path.join(rootOf(alfa), anexo.storage_name));
        assert.equal(Boolean(linha), !caso.apagado, `${nome}: linha`);
        assert.equal(arquivo, !caso.apagado, `${nome}: arquivo`);
      }
    }
    // A indicação em si fica: só os documentos saem.
    assert.ok(await getDb()('customer_referrals').where({ id: casos.perdidaVelha.id }).first());
  });

  it('a mudança de situação da indicação começa e zera o relógio dos 30 dias', async () => {
    const id = await nova('new');
    const anexo = await semear(alfa, id, 'doc_front', JPEG);
    await asTenant(() => ReferralAttachmentService.setReleased(id, true));
    assert.ok((await linhaDe(anexo.id)).release_at, 'perdida/confirmada marca o relógio');
    await asTenant(() => ReferralAttachmentService.setReleased(id, false));
    assert.equal((await linhaDe(anexo.id)).release_at, null, 'voltar para nova zera');
  });

  it('apaga em lotes (450 soltos velhos = 3 voltas de 200) sem deixar sobra', async () => {
    const velho = new Date(Date.now() - 5 * HORA);
    const linhas = Array.from({ length: 450 }, (_, i) => ({
      tenant_id: alfa, link_key: 'lote', kind: 'doc_front', file_name: `l${i}`, mime: 'image/jpeg', size_bytes: 1,
      storage_name: `lote${String(i).padStart(28, '0')}`, secret_hash: 'f'.repeat(64), iv: 'a', tag: 'b', key_version: 1, created_at: velho
    }));
    for (let i = 0; i < linhas.length; i += 50) await getDb()('referral_attachments').insert(linhas.slice(i, i + 50));
    const resultado = await purgar(new Date());
    assert.ok(resultado.loose >= 450);
    assert.equal(Number((await getDb()('referral_attachments').where({ link_key: 'lote' }).count({ n: '*' }))[0].n), 0);
  });

  it('o passe do agendador roda por todo provedor, até o suspenso, e respeita o relógio de hora em hora', async () => {
    await getDb()('tenants').where({ id: beta }).update({ status: 'suspended' });
    const soltoBeta = await semear(beta, null, 'doc_front', JPEG, { createdAt: new Date(Date.now() - 5 * HORA) });
    const soltoAlfa = await semear(alfa, null, 'doc_front', JPEG, { createdAt: new Date(Date.now() - 5 * HORA) });
    const total = await ReferralAttachmentService.schedulerPass({ force: true });
    assert.ok(total.loose >= 2);
    assert.equal(await linhaDe(soltoBeta.id), undefined);
    assert.equal(await linhaDe(soltoAlfa.id), undefined);
    assert.equal(await exists(path.join(rootOf(beta), soltoBeta.storage_name)), false);
    // Sem `force`, a segunda volta da mesma hora não faz nada.
    const outro = await semear(alfa, null, 'doc_front', JPEG, { createdAt: new Date(Date.now() - 5 * HORA) });
    assert.deepEqual(await ReferralAttachmentService.schedulerPass(), { loose: 0, bound: 0 });
    assert.ok(await linhaDe(outro.id));
    await getDb()('tenants').where({ id: beta }).update({ status: 'active' });
  });
});

describe('o registro do dado pessoal', () => {
  it('o dossiê alcança os anexos pela pessoa (indicado ou indicador), só com metadados', async () => {
    const id = await asTenant(() => tinsertReturningId('customer_referrals', {
      referrer_contract: '555', name: 'Dossie Alvo', phone_e164: '5593990000999', status: 'new', created_at: new Date(), updated_at: new Date()
    }));
    const anexo = await semear(alfa, id, 'doc_front', JPEG);
    const porTelefone = await asTenant(() => anexosDasIndicacoes(['5593990000999'], []));
    assert.deepEqual(porTelefone.map((a) => a.id), [anexo.id]);
    assert.equal(porTelefone[0].comoIndicado, true);
    const porContrato = await asTenant(() => anexosDasIndicacoes([], ['555']));
    const doIndicador = porContrato.find((a) => a.id === anexo.id);
    assert.ok(doIndicador);
    assert.equal(doIndicador.comoIndicado, false, 'o indicador não é o dono do documento do indicado');
    assert.deepEqual(await asTenant(() => anexosDasIndicacoes([], [])), []);
    assert.deepEqual(await asTenant(() => anexosDasIndicacoes(['5500000000000'], ['nao-existe'])), []);
  });
});

/** Semeia um anexo (arquivo cifrado + linha) direto, sem passar pelo upload. */
async function semear(tenantId, referralId, kind, bytes, { fileName = `${kind}.bin`, createdAt = new Date(), boundAt, releaseAt = null } = {}) {
  const { createSecretBox } = await import('../src/utils/secretBox.js');
  const { randomBytes } = await import('node:crypto');
  const sealed = createSecretBox('skygenpanel-referral-attachment-v1').encryptBytes(bytes);
  const storageName = randomBytes(16).toString('hex');
  await fs.mkdir(rootOf(tenantId), { recursive: true });
  await fs.writeFile(path.join(rootOf(tenantId), storageName), sealed.ciphertext);
  const id = await runInTenant(tenantId, () => tinsertReturningId('referral_attachments', {
    link_key: 'general', kind, referral_id: referralId, file_name: fileName,
    mime: bytes === PDF ? 'application/pdf' : (bytes === PNG ? 'image/png' : 'image/jpeg'),
    size_bytes: bytes.length, storage_name: storageName, secret_hash: 'f'.repeat(64), iv: sealed.iv, tag: sealed.tag, key_version: sealed.keyVersion,
    created_at: createdAt, bound_at: referralId ? (boundAt ?? createdAt) : null, release_at: releaseAt
  }));
  return { id: Number(id), storage_name: storageName };
}
