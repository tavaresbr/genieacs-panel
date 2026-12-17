# Menu Relatórios — desenho (etapa 1)

## Intenção
O operador do provedor hoje procura números em lugares diferentes (aba WhatsApp, planilha de
inventário, telas de contato). Um menu **Relatórios** reúne tudo num só lugar, com a mesma
forma: período, busca, cartões de resumo, tabela e exportação em CSV.

## Metas
- Item "Relatórios" no menu lateral (bloco *Controle*), página com o catálogo agrupado
  (Clientes, Cobranças, Equipamentos, Atendimento e rede).
- Etapa 1 entrega o menu, o catálogo e três relatórios: **Inadimplência**, **Base de clientes**,
  **Sinal óptico fora do padrão**. Os demais aparecem no catálogo como "em breve".
- Bot do WhatsApp e Vendas da IA passam a ter atalho no catálogo (links para as telas atuais).

## Não-metas
- Não refazer os relatórios que já existem (inventário CSV, bot, vendas da IA).
- Sem agendamento/envio por e-mail, sem gráficos configuráveis pelo usuário.
- Sem relatórios da plataforma (console) — isso já tem `platformReports`.

## Anti-metas
- Vazar segredos (senha de Wi-Fi/PPPoE) em exportação; vazar dados entre provedores.

## Abordagens consideradas
1. **Um endpoint por relatório + catálogo no frontend** (escolhida): segue o padrão do painel
   (`routes/` + `controllers/` + `services/`), cada relatório evolui sozinho, permissão por rota.
2. Um endpoint genérico `/reports/:id` com definição declarativa: menos código por relatório,
   mas esconde regras específicas (faixas de atraso, limites de dBm) numa configuração opaca.
3. Só frontend sobre as APIs atuais: não serve — cobranças e clientes não têm a agregação pronta.

## Desenho
- **Frontend**: `MENU_SCREENS` ganha `/reports` (`navGroup: 'control'`, ícone `invoice`/novo).
  Rotas `/reports` (catálogo) e `/reports/:id`. Catálogo em `lib/reports.ts` (id, grupo,
  permissão, disponível sim/não) — única fonte da lista, como `screens.ts`. Textos em i18n.
  Página de relatório reutiliza o padrão visual de `sales-report-panel.tsx` (cartões + período).
- **Backend**: `routes/reports.js` → `controllers/reportsController.js` → `services/reports/*`.
  `GET /api/reports/:id?days=&q=` e `?format=csv` (reaproveita `utils/csv.js`, BOM + `;`).
  Sempre dentro do escopo do tenant (mesmo mecanismo das demais consultas).
- **Permissão**: nova `reports.read` (administrador e operador), registrada em
  `backend/src/config/permissions.js` e `frontend/src/lib/permissions.ts`.
- **Mapa do painel**: atualizar `docs/mapa-do-painel.md` e o teste `screens.test.ts`.

## Fontes de dados (a confirmar no plano)
Inadimplência: `billing_invoices` / faturas do SGP e Asaas. Clientes: contatos sincronizados do
SGP. Sinal óptico: cache de aparelhos do GenieACS (`rxpower`).

## Fica para quem construir
Nomes exatos de colunas, faixas padrão (1–7, 8–30, 31–60, +60 dias) e limite de RX (−27 dBm)
como padrões ajustáveis — decisões do plano, marcadas como minhas.
