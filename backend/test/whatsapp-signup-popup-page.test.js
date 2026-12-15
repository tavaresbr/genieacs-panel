/**
 * A página do popup (`frontend/public/whatsapp-signup.js`): só entrega o `code`
 * depois de o servidor confirmar o `state` para o `return`/`app`/`config` da URL.
 * O script clássico roda aqui num `vm`, com `document`, `window` e `fetch` falsos.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SCRIPT = fs.readFileSync(new URL('../../frontend/public/whatsapp-signup.js', import.meta.url), 'utf8');
const STATE = 'a'.repeat(64);

function rodar({ search, resposta }) {
  const posted = [];
  const fetched = [];
  const handlers = {};
  const el = () => ({
    hidden: false, disabled: false, className: '', textContent: '', addEventListener: (t, fn) => { handlers[t] = fn; }
  });
  const elements = { btn: el(), status: el(), result: el(), raw: el(), rawpre: el() };
  let fbLogin = 0;
  const win = {
    location: { search },
    opener: { closed: false, postMessage: (...args) => posted.push(args) },
    addEventListener: () => {},
    setTimeout: () => 0,
    close: () => {}
  };
  const context = {
    window: win,
    document: { getElementById: (id) => elements[id] },
    URL,
    URLSearchParams,
    JSON,
    Object,
    Boolean,
    String,
    Promise,
    fetch: async (url) => { fetched.push(String(url)); return { ok: true, json: async () => resposta }; },
    FB: { init() {}, login() { fbLogin += 1; } }
  };
  vm.createContext(context);
  vm.runInContext(SCRIPT, context);
  return { elements, posted, fetched, handlers, fbLogins: () => fbLogin };
}

const url = (over = {}) => `?${new URLSearchParams({
  app: '2151827142378177', config: '1477066904263675', state: STATE, return: 'https://painel.provedor.test', ...over
})}`;
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

describe('página do popup do Embedded Signup', () => {
  it('pergunta ao servidor com state, return, app e config, e só então liga o botão', async () => {
    const page = rodar({ search: url(), resposta: { ok: true } });
    assert.equal(page.elements.btn.disabled, true, 'desligado enquanto confere');
    await tick();
    assert.equal(page.fetched.length, 1);
    const q = new URL(page.fetched[0], 'https://x.test');
    assert.equal(q.pathname, '/api/whatsapp-signup/verify');
    assert.equal(q.searchParams.get('return'), 'https://painel.provedor.test');
    assert.equal(q.searchParams.get('state'), STATE);
    assert.equal(q.searchParams.get('app'), '2151827142378177');
    assert.equal(q.searchParams.get('config'), '1477066904263675');
    assert.equal(page.elements.btn.disabled, false);
    page.handlers.click();
    assert.equal(page.fbLogins(), 1);
  });

  it('o servidor disse não: o botão fica desligado e o login da Meta nunca abre', async () => {
    const page = rodar({ search: url({ return: 'https://attacker.example' }), resposta: { ok: false } });
    await tick();
    assert.equal(page.elements.btn.disabled, true);
    page.handlers.click();
    assert.equal(page.fbLogins(), 0);
    assert.equal(page.posted.length, 0, 'nada vai ao opener');
  });
});
