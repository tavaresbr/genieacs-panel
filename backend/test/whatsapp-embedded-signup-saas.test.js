import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * O retorno do cadastro incorporado no SaaS: o endereço do provedor é o
 * subdomínio dele, e só ele. A exceção do self-hosted (aceitar a origem do
 * pedido quando é o `Host` do próprio servidor) não vale aqui — ver
 * `legitimatePanelOrigins`.
 */
process.env.EDITION = 'saas';

const {
  asTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');

before(async () => {
  process.env.META_APP_ID = '2151827142378177';
  process.env.META_APP_SECRET = 'segredo-do-app-de-teste';
  process.env.META_WA_CONFIG_ID = '1477066904263675';
  process.env.PUBLIC_BASE_URL = 'https://painel.provedor.test';
  await startTestServers();
});

after(async () => {
  delete process.env.META_APP_ID;
  delete process.env.META_APP_SECRET;
  delete process.env.META_WA_CONFIG_ID;
  delete process.env.PUBLIC_BASE_URL;
  await stopTestServers();
});

describe('cadastro incorporado no SaaS', () => {
  it('Origin igual ao Host do pedido NÃO amplia o que vale', async () => {
    const { default: svc } = await import('../src/services/whatsappEmbeddedSignupService.js');
    await assert.rejects(
      asTenant(() => svc.start({
        userId: null,
        returnOrigin: 'https://192.168.0.10:8443',
        requestOrigin: 'https://192.168.0.10:8443',
        requestHost: '192.168.0.10:8443'
      })),
      { code: 'signup_return_origin_invalid' }
    );
  });

  it('o painel configurado segue valendo', async () => {
    const { default: svc } = await import('../src/services/whatsappEmbeddedSignupService.js');
    const ok = await asTenant(() => svc.start({
      userId: null, returnOrigin: 'https://painel.provedor.test', requestOrigin: 'https://painel.provedor.test'
    }));
    assert.equal(ok.returnOrigin, 'https://painel.provedor.test');
  });
});
