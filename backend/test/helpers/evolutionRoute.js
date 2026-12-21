import { EvolutionClient } from '../../src/services/evolutionClient.js';

/**
 * Leva as chamadas do `EvolutionClient` a um dublê em loopback.
 *
 * O cliente conecta por `PinnedTransport`, ao endereço que ele mesmo resolveu e
 * conferiu — é o que fecha o DNS rebinding. Trocar `globalThis.fetch`, que era
 * como as suítes faziam isso, não alcança mais nada. Então os dois encaixes do
 * cliente são trocados, um de cada vez:
 *
 * - `lookup` responde um endereço de TEST-NET-3 para os nomes que a suíte
 *   roteia, e a guarda de endereço roda de verdade sobre ele — é público, passa;
 * - `connect` recebe a chamada JÁ conferida e a manda para o dublê pelo `fetch`
 *   real, com o esquema rebaixado para `http:` pela mesma razão que o dublê de
 *   `whatsapp-lifecycle` sempre deu: falar TLS com ele exigiria desligar a
 *   conferência do certificado, que é o que este código nunca faz.
 *
 * `rota(url)` devolve a URL do dublê para aquela chamada, ou `null` para deixar
 * passar ao transporte real. Devolve a função que desfaz a troca.
 */
export function rotearEvolution(rota) {
  const lookupReal = EvolutionClient.lookup;
  const connectReal = EvolutionClient.connect;
  const fetchReal = globalThis.fetch;

  EvolutionClient.lookup = (hostname) => {
    const alvo = rota(new URL(`https://${hostname}/`));
    return alvo ? [{ address: '203.0.113.250', family: 4 }] : lookupReal.call(EvolutionClient, hostname);
  };

  EvolutionClient.connect = (opcoes) => {
    const alvo = rota(opcoes.url);
    if (!alvo) return connectReal.call(EvolutionClient, opcoes);
    return fetchReal(alvo, {
      method: opcoes.method,
      headers: opcoes.headers,
      body: opcoes.body,
      signal: opcoes.signal,
      redirect: 'manual'
    });
  };

  return () => {
    EvolutionClient.lookup = lookupReal;
    EvolutionClient.connect = connectReal;
  };
}

/** O caso comum: tudo que começa com `base` vai para `local`, caminho preservado. */
export function rotearBase(base, local) {
  const origem = new URL(base).origin;
  return rotearEvolution((url) => (url.origin === origem
    ? `${local}${url.pathname}${url.search}`
    : null));
}

/**
 * Como `rotearBase`, mas pelo TRANSPORTE REAL (`PinnedTransport`), só com o destino trocado
 * para o dublê em loopback. `rotearBase` usa `fetch`, que não tem o teto de resposta nem a
 * marca "pedido entregue" do transporte — e foi por isso que nenhuma suíte viu a resposta do
 * `sendMedia` acima de 1 MiB virar "falha" depois de o servidor enviar.
 */
export function rotearBaseReal(base, local) {
  const origem = new URL(base).origin;
  const alvo = new URL(local);
  const lookupReal = EvolutionClient.lookup;
  const connectReal = EvolutionClient.connect;
  EvolutionClient.lookup = (hostname) => (`https://${hostname}` === origem
    ? [{ address: '203.0.113.250', family: 4 }]
    : lookupReal.call(EvolutionClient, hostname));
  EvolutionClient.connect = async (opcoes) => {
    if (opcoes.url.origin !== origem) return connectReal.call(EvolutionClient, opcoes);
    const { PinnedTransport } = await import('../../src/utils/net/pinnedFetch.js');
    return PinnedTransport.request({
      ...opcoes,
      url: new URL(`${alvo.origin}${opcoes.url.pathname}${opcoes.url.search}`),
      hostname: alvo.hostname,
      port: Number(alvo.port),
      addresses: [{ address: alvo.hostname, family: 4 }]
    });
  };
  return () => {
    EvolutionClient.lookup = lookupReal;
    EvolutionClient.connect = connectReal;
  };
}
