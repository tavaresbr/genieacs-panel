import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServers, stopTestServers } from './helpers/harness.js';

/**
 * SEC-07: `style-src` sem `https:` nem `'unsafe-inline'` para ELEMENTOS.
 *
 * O que sobrou de `'unsafe-inline'` é só `style-src-attr`, para os
 * `style="…"` dos marcadores do Leaflet (HTML montado como texto). Nenhuma
 * página estática pode depender de `<style>` embutido, e nenhuma fonte ou
 * folha de outro host é liberada.
 */
let panelUrl;
let portalUrl;

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
});

after(async () => {
  await stopTestServers();
});

const diretiva = (csp, nome) => csp.split(';').map((parte) => parte.trim()).find((parte) => parte.startsWith(`${nome} `)) ?? null;

describe('a CSP de estilos e fontes', () => {
  for (const [rotulo, base, caminho] of [
    ['o painel', () => panelUrl, '/api/health'],
    ['o portal do assinante', () => portalUrl, '/api/health']
  ]) {
    it(`${rotulo}: elementos só da própria origem, atributo inline, fonte própria ou data:`, async () => {
      const csp = (await fetch(`${base()}${caminho}`)).headers.get('content-security-policy');
      assert.equal(diretiva(csp, 'style-src'), "style-src 'self'");
      assert.equal(diretiva(csp, 'style-src-elem'), "style-src-elem 'self'");
      assert.equal(diretiva(csp, 'style-src-attr'), "style-src-attr 'unsafe-inline'");
      assert.equal(diretiva(csp, 'font-src'), "font-src 'self' data:");
      assert.doesNotMatch(csp, /style-src[^;]*https:/);
    });
  }
});

describe('as páginas estáticas do painel', () => {
  const PUBLICO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'public');

  it('nenhuma tem <style> embutido nem atributo style=: o CSS é arquivo externo, servido da própria origem', () => {
    const paginas = fs.readdirSync(PUBLICO).filter((nome) => nome.endsWith('.html'));
    assert.ok(paginas.length >= 6, 'as páginas estáticas sumiram?');
    for (const nome of paginas) {
      const html = fs.readFileSync(path.join(PUBLICO, nome), 'utf8');
      assert.doesNotMatch(html, /<style[\s>]/i, `${nome} tem <style> embutido`);
      assert.doesNotMatch(html, /\sstyle\s*=/i, `${nome} tem atributo style=`);
      for (const [, href] of html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)) {
        assert.ok(href.startsWith('/') && !href.startsWith('//'), `${nome} carrega folha de fora: ${href}`);
        assert.ok(fs.existsSync(path.join(PUBLICO, href)), `${nome} aponta para ${href}, que não existe`);
      }
    }
  });

  it('o service worker guarda a folha da página offline junto com ela', () => {
    const sw = fs.readFileSync(path.join(PUBLICO, 'sw.js'), 'utf8');
    assert.match(sw, /const SHELL = \[[^\]]*'\/offline\.css'/);
  });
});
