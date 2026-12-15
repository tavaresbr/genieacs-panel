import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectOutages, mapsLink, outageMinimum } from '../src/services/outageDetector.js';

/**
 * A regra de "provável rompimento", sozinha: quantos offline bastam numa
 * caixa, e a quem cada cliente pertence.
 */
describe('outageMinimum', () => {
  it('caixa grande segue o número da regra; caixa pequena, a maioria; nunca menos de 2', () => {
    assert.equal(outageMinimum(5, 16), 5);
    assert.equal(outageMinimum(5, 8), 5);
    assert.equal(outageMinimum(5, 5), 3);
    assert.equal(outageMinimum(5, 4), 3);
    assert.equal(outageMinimum(5, 2), 2);
    assert.equal(outageMinimum(5, 1), 2);
    assert.equal(outageMinimum(3, 16), 3);
  });
});

describe('detectOutages', () => {
  const nodes = [
    { node_id: 'olt', type: 'olt', name: 'OLT' },
    { node_id: 'cto', type: 'odp', name: 'CTO', latitude: -4.27, longitude: -55.98 },
    ...['a', 'b', 'c', 'd'].map((id) => ({ node_id: id, type: 'ont', name: id }))
  ];
  const edges = [
    { source: 'olt', target: 'cto' },
    { source: 'cto', target: 'a' },
    { source: 'b', target: 'cto' },
    { source: 'cto', target: 'c' },
    // Ligado à CTO e à OLT: vale a caixa mais próxima, a CTO.
    { source: 'cto', target: 'd' },
    { source: 'olt', target: 'd' }
  ];

  it('3 de 4 na mesma caixa: caiu, desde o primeiro sinal perdido', () => {
    const offline = new Map([['a', 3000], ['b', 1000], ['c', 2000]]);
    const [outage] = detectOutages({ nodes, edges, offline, threshold: 5 });
    assert.equal(outage.box.node_id, 'cto');
    assert.equal(outage.count, 3);
    assert.equal(outage.total, 4);
    assert.equal(outage.since, 1000);
  });

  it('1 de 4 não é rompimento; cliente sem caixa não conta', () => {
    assert.deepEqual(detectOutages({ nodes, edges, offline: new Map([['a', 1]]), threshold: 5 }), []);
    assert.deepEqual(detectOutages({ nodes, edges, offline: new Map([['solto', 1], ['outro', 1]]), threshold: 2 }), []);
  });

  it('link do mapa', () => {
    assert.equal(mapsLink({ latitude: -4.27, longitude: -55.98 }), 'https://maps.google.com/?q=-4.270000,-55.980000');
    assert.equal(mapsLink({}), '');
  });
});

import { summarizeBoxes } from '../src/services/outageDetector.js';

describe('summarizeBoxes', () => {
  const nodes = [
    { node_id: 'olt', type: 'olt', name: 'OLT' },
    { node_id: 'cto1', type: 'odp', name: 'CTO 1' },
    { node_id: 'cto2', type: 'odp', name: 'CTO 2' },
    ...['a', 'b', 'c', 'd', 'e'].map((id) => ({ node_id: id, type: 'ont', name: id }))
  ];
  const edges = [
    { source: 'olt', target: 'cto1' }, { source: 'olt', target: 'cto2' },
    { source: 'cto1', target: 'a' }, { source: 'cto1', target: 'b' }, { source: 'cto1', target: 'c' },
    { source: 'cto2', target: 'd' }, { source: 'cto2', target: 'e' }
  ];
  const items = [
    { node_id: 'a', state: 'online' }, { node_id: 'b', state: 'offline' }, { node_id: 'c', state: 'weak' },
    { node_id: 'd', state: 'online' }, { node_id: 'e', state: 'online' }
  ];

  it('conta cada caixa e põe primeiro a que tem mais problema', () => {
    const r = summarizeBoxes({ nodes, edges, items });
    assert.deepEqual(r.map((b) => b.node_id), ['cto1', 'cto2']);
    assert.equal(r[0].total, 3);
    assert.deepEqual(r[0].counts, { online: 1, weak: 1, offline: 1, unknown: 0 });
    assert.equal(r[0].cells.length, 3);
  });

  it('cliente sem estado ao vivo não entra na conta, e a OLT sem cliente não vira caixa', () => {
    const r = summarizeBoxes({ nodes, edges, items: items.filter((i) => i.node_id !== 'e') });
    assert.equal(r.find((b) => b.node_id === 'cto2').total, 1);
    assert.equal(r.find((b) => b.node_id === 'olt'), undefined);
  });

  it('respeita o limite de caixas', () => {
    assert.equal(summarizeBoxes({ nodes, edges, items, limit: 1 }).length, 1);
  });

  it('sem nada no mapa devolve lista vazia', () => {
    assert.deepEqual(summarizeBoxes({ nodes: [], edges: [], items: [] }), []);
  });
});
