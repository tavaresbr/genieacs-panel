import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, startTestServers, stopTestServers } from './helpers/harness.js';

/** A marca do provedor no portal: nome, cor e logo, aberta só para ler. */
let panelUrl;
let portalUrl;
let token;
const painel = (rota, options = {}) => call(`${panelUrl}/api/settings/portal-brand${rota}`, { headers: authHeaders(token), ...options });
const portal = (rota) => call(`${portalUrl}/api/customer/brand${rota}`);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const enviar = (corpo, headers = authHeaders(token)) => fetch(`${panelUrl}/api/settings/portal-brand/logo`, {
  method: 'PUT',
  headers: { ...headers, 'Content-Type': 'application/octet-stream' },
  body: corpo
});

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
});

after(async () => {
  await stopTestServers();
});

describe('marca do provedor no portal', () => {
  it('sem marca salva, o portal não inventa cor nem logo', async () => {
    const r = await portal('');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.color, null);
    assert.equal(r.body.data.logoUrl, null);
  });

  it('salva nome e cor, e o portal mostra sem sessão', async () => {
    const r = await painel('', { method: 'PUT', body: { name: 'Fibra Verde', color: '#16A34A' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.color, '#16a34a');
    const aberto = await portal('');
    assert.equal(aberto.body.data.name, 'Fibra Verde');
    assert.equal(aberto.body.data.color, '#16a34a');
  });

  it('recusa cor que não é #RRGGBB, porque o valor vira CSS', async () => {
    for (const color of ['red', 'url(https://x)', '#fff', '#12345g', 'expression(1)']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await painel('', { method: 'PUT', body: { color } });
      assert.equal(r.status, 400, color);
      assert.equal(r.body.code, 'portal_brand_color_invalid');
    }
  });

  it('recusa nome longo demais', async () => {
    const r = await painel('', { method: 'PUT', body: { name: 'x'.repeat(61) } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'portal_brand_name_invalid');
  });

  it('envia a logo, serve os bytes e a remove', async () => {
    const ok = await enviar(PNG);
    assert.equal(ok.status, 200);
    const visto = await portal('');
    assert.match(visto.body.data.logoUrl, /^\/api\/customer\/brand\/logo\?v=/);
    const bytes = await fetch(`${portalUrl}${visto.body.data.logoUrl}`);
    assert.equal(bytes.status, 200);
    assert.equal(bytes.headers.get('content-type'), 'image/png');
    assert.equal(bytes.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), PNG);
    const fora = await painel('/logo', { method: 'DELETE' });
    assert.equal(fora.status, 200);
    assert.equal((await fetch(`${portalUrl}/api/customer/brand/logo`)).status, 404);
  });

  it('recusa SVG e outros tipos: o tipo vem dos bytes, não do cabeçalho', async () => {
    const svg = await enviar(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'));
    assert.equal(svg.status, 415);
    const mentiroso = await enviar(Buffer.from('GIF89a....'));
    assert.equal(mentiroso.status, 415);
  });

  it('recusa logo acima de 256 KB', async () => {
    const grande = Buffer.concat([PNG, Buffer.alloc(257 * 1024)]);
    const r = await enviar(grande);
    assert.equal(r.status, 413);
  });

  it('quem só lê configurações leva 403 ANTES de o servidor ler o corpo', async () => {
    const pessoa = { username: 'leitor', password: 'leitor-password-1', email: 'leitor@exemplo.test' };
    const criado = await call(`${panelUrl}/api/users`, {
      method: 'POST', headers: authHeaders(token), body: { ...pessoa, role: 'viewer' }
    });
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    const entrou = await call(`${panelUrl}/api/auth/login`, {
      method: 'POST', body: { username: pessoa.username, password: pessoa.password }
    });
    assert.equal(entrou.status, 200, JSON.stringify(entrou.body));
    const leitor = authHeaders(entrou.body.data.token);
    // Um corpo acima do teto: se o parser vier antes da permissão, a resposta é 413 e o corpo foi lido.
    const grande = Buffer.concat([PNG, Buffer.alloc(300 * 1024)]);
    assert.equal((await enviar(grande, leitor)).status, 403);
    assert.equal((await enviar(PNG, leitor)).status, 403);
    // Quem pode escrever segue com o teto de 256 KB.
    assert.equal((await enviar(grande)).status, 413);
  });

  it('trocar a marca, a logo ou tirá-la deixa rastro na trilha', async () => {
    const { getDb } = await import('./helpers/harness.js');
    await painel('', { method: 'PUT', body: { name: 'Marca Auditada', color: '#16A34A' } });
    assert.equal((await enviar(PNG)).status, 200);
    await painel('/logo', { method: 'DELETE' });
    const trilha = await getDb()('audit_log').where({ action: 'portal_brand.updated' });
    const oque = trilha.map((linha) => JSON.parse(linha.detail ?? linha.details ?? '{}').what);
    assert.ok(oque.includes('name_color') && oque.includes('logo_saved') && oque.includes('logo_removed'), oque.join(','));
  });

  it('sem sessão do painel, nada se grava', async () => {
    assert.equal((await enviar(PNG, {})).status, 401);
    const r = await call(`${panelUrl}/api/settings/portal-brand`, { method: 'PUT', body: { name: 'x' } });
    assert.equal(r.status, 401);
  });
});
