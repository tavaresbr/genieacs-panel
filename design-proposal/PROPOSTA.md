# Proposta de redesenho — TR69 Controle

Status: **somente proposta visual. Nada do código do produto foi alterado.**
As telas estão em `design-proposal/telas/` (16 imagens).

## Diagnóstico do que existe hoje
- Visual escuro verde-musgo, igual em todas as telas; sem hierarquia entre "tudo bem" e "preciso agir".
- Menu com 9 itens soltos, nomes técnicos ("Inventário", "Trilha"), sem busca global.
- Configuração com 15 abas planas; Console da plataforma com 11.
- Cada tela mostra dados; poucas dizem **o que fazer**.

## Ideia central
O sinal óptico (dBm) e as cores de fibra viram a linguagem do produto:
verde = saudável, laranja = atenção, vermelho = crítico, em tudo (lista, detalhe, mapa, WhatsApp, portal).

## Front-end
1. Tema claro como padrão (escuro continua como opção), menu em tinta azul-petróleo, ação em cobalto.
2. Busca global Ctrl K (cliente, serial, PPPoE, MAC, endereço).
3. Menu em 4 grupos: Operar, Atender, Controlar, Ajustes.
4. Operação abre com "o que pede atenção agora", com botão de ação em cada item.
5. Componentes novos: régua de sinal, tapete de ONTs por PON, diagnóstico automático no detalhe e no WhatsApp.
6. Configuração agrupada em 5 grupos (de 15 abas planas), com teste de conexão antes de salvar.
7. Portal do assinante mobile-first, com linguagem leve ("Sinal fraco", "Pedir visita técnica").
8. Primeiro acesso em 4 passos com validação ao vivo do GenieACS.

## Back-end (para sustentar as telas)
1. `GET /api/overview/problems`: agrupa falhas por PON/ODP (ONTs sem sinal na mesma porta viram 1 incidente).
2. `GET /api/search?q=`: busca unificada com índice por serial, PPPoE, MAC, nome e endereço.
3. `GET /api/devices/:id/optical-trend`: tendência de 30 dias + detecção de queda lenta (dB/30 dias).
4. Filtros de Equipamentos serializados em query string (links compartilháveis).
5. Ação em lote (reiniciar, Wi-Fi, avisar no WhatsApp) com fila e trilha.
6. Evento "incidente de PON" que alimenta mapa, WhatsApp (avisar 14 clientes) e portal do assinante.

## Fora de escopo (não muda)
Regras de permissão, multi-tenant, integração SGP, fluxo de cobrança, portas 5890/5891.

## Ordem sugerida de implantação
1. Tokens de design + shell (menu, busca, topo)
2. Operação + Equipamentos + Detalhe
3. Portal do assinante
4. WhatsApp, Mapa, Contatos
5. Vitrine, login, cadastro, onboarding
6. Configuração, Plano, Trilha, Console
