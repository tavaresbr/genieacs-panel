# Menu Relatórios (etapa 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Um item "Relatórios" no menu lateral, com página-catálogo e três relatórios (Inadimplência, Base de clientes, Sinal óptico fora do padrão), todos com exportação CSV.

**Architecture:** Um endpoint por relatório em `/api/reports/*` (rota → controlador → serviço em `services/reports/`), sempre via `tdb` (escopo do provedor). No frontend, um catálogo único em `lib/reports.ts`, página `/reports` e página `/reports/:id`. Permissão nova `reports.read`.

**Tech Stack:** Node/Express + knex (`tdb`), `node:test`; React + react-router + vitest; i18n por chaves.

**Spec:** `docs/superpowers/specs/2026-12-16-menu-relatorios-design.md`

## Global Constraints

- Permissão `reports.read`: **somente `owner` e `admin`** (decisão minha, corrige o rascunho do spec: os relatórios listam clientes e valores; `contacts.export`/`devices.export` já são só de owner/admin). Registrar em `backend/src/config/permissions.js`, `frontend/src/lib/permissions.ts` e na tabela de `backend/test/role-reach.test.js`.
- CSV: usar `toCsvWith` de `backend/src/utils/csv.js` (BOM, `;`, anti-fórmula). Nunca exportar senha de Wi-Fi/portal/PPPoE (PPPoE só como login).
- Todo acesso a dados por `tdb`/`tinsert` (guarda `tenant-scoping.test.js`).
- Textos de tela por chaves i18n; `en.ts` é a fonte do tipo `TranslationKey`, e todo locale em `frontend/src/lib/i18n/locales/` precisa da chave (ver `i18n-locale.test.ts`).
- Faixas de atraso padrão: 1–7, 8–30, 31–60, +60 dias. Limite de sinal: RX < −27 dBm (faixa `Danger` de `DeviceService.rxBucket`); `?bucket=poor` inclui também `Poor` (−27 a −25).
- Nova tela autenticada exige entrada em `frontend/src/lib/screens.ts` (guarda `frontend/test/screens.test.ts`) e linha em `docs/mapa-do-painel.md`.

## Review Focus

- **SGP sem fatura guardada:** só existe `sgp_billing_status.oldest_due_date` por contrato, preenchida sob demanda. O relatório deve mostrar "cobertura: N de M contratos consultados" e nunca somar valor do SGP (sem valor guardado) nem apresentar a lista como completa.
- Provedor sem Asaas e sem SGP: resposta vazia com `sources: { asaas: false, sgp: false }`, não erro 500.
- Aparelho sem leitura de RX (`Unknown`) **não** entra em "sinal fora do padrão".
- Tenant B nunca vê linhas do tenant A (teste em cada serviço).
- Célula começando com `=`/`@` no nome do cliente sai neutralizada no CSV (coberto por `csvCell`; teste de ponta a ponta no relatório de clientes).
- `viewer`/`operator` recebem 403 em `/api/reports/*`.

---

### Task 1: Permissão `reports.read` e rota-base

**Files:**
- Modify: `backend/src/config/permissions.js`, `frontend/src/lib/permissions.ts`, `backend/test/role-reach.test.js`, `backend/src/app.js`
- Create: `backend/src/routes/reports.js`, `backend/src/controllers/reportsController.js`
- Test: `backend/test/reports-access.test.js`

**Interfaces:**
- Produces: `reportsRouter` montado em `/api/reports`; `ReportsController.catalog(req,res)` → `GET /api/reports` devolve `{ success:true, data:[{ id, group, available }] }`. Cada tarefa seguinte adiciona uma rota ao `routes/reports.js`.

- [ ] **Step 1: Write failing test** `reports-access.test.js` (harness de `audit-log.test.js`): `GET /api/reports` com token de owner → 200 e `data` contém os ids `delinquency`, `customers`, `weak-signal`; com token `viewer` → 403; sem token → 401.
- [ ] **Step 2: Run** `cd backend && node --test test/reports-access.test.js` — Expected: FAIL (404).
- [ ] **Step 3:** adicionar `'reports.read'` às listas de capacidades dos dois arquivos de permissões (ao lado de `audit.read`, mesma matriz `['owner','admin']`) e uma linha na tabela de `role-reach.test.js` (`cap: 'reports.read', label: 'GET /api/reports', path: () => '/api/reports', aceito: [200]`). Criar `routes/reports.js` (`authenticateToken` + `requirePermission('reports.read')`) e `reportsController.catalog`; montar `app.use('/api/reports', reportsRoutes)` junto de `/api/audit`.
- [ ] **Step 4: Run** `node --test test/reports-access.test.js test/role-reach.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(reports): permissão reports.read e rota-base`.

### Task 2: Relatório Sinal óptico fora do padrão

**Files:**
- Create: `backend/src/services/reports/weakSignalReport.js`
- Modify: `backend/src/routes/reports.js`, `backend/src/controllers/reportsController.js`
- Test: `backend/test/reports-weak-signal.test.js`

**Interfaces:**
- Produces: `weakSignalReport(devices: object[], { bucket?: 'danger'|'poor', now?: number }) → { summary: { total:number, danger:number, poor:number }, rows: Array<{ serial, model, pppoe, rxPower:number, lastInform, customerId }> }` (puro, ordenado do pior RX para o melhor). Rotas: `GET /api/reports/weak-signal?bucket=` e `...&format=csv`.
- Consumes: `DeviceService.rxBucket(value)`, `DeviceService.getDevicesForExport(query)` (mesmo recorte e teto `DEVICE_EXPORT_MAX` do inventário; 413 se estourar), `toCsvWith`.

- [ ] **Step 1: Write failing tests** (função pura, sem rede): lista com RX `-28.5`, `-30`, `-26`, `-19`, `''` e `undefined` → `rows` só com `-30` e `-28.5` (nessa ordem), `summary.danger===2`, aparelho `-26` só entra com `bucket:'poor'`, os sem leitura nunca entram (Review Focus). Teste de rota: owner 200; `?format=csv` → `content-type` text/csv e cabeçalho com `Série`.
- [ ] **Step 2: Run** `node --test test/reports-weak-signal.test.js` — Expected: FAIL (módulo inexistente).
- [ ] **Step 3: Implement** `weakSignalReport` (filtro por `rxBucket`) e a rota (busca aparelhos como `exportDevicesCsv`, aplica o relatório, devolve JSON ou CSV). Colunas CSV: Série, Modelo, PPPoE, RX (dBm, vírgula decimal como `deviceExport.medida`), Último contato, ID do cliente.
- [ ] **Step 4: Run** o teste — Expected: PASS.
- [ ] **Step 5: Commit** `feat(reports): sinal óptico fora do padrão`.

### Task 3: Relatório Base de clientes

**Files:**
- Create: `backend/src/services/reports/customerBaseReport.js`
- Modify: `backend/src/routes/reports.js`, `backend/src/controllers/reportsController.js`
- Test: `backend/test/reports-customers.test.js`

**Interfaces:**
- Produces: `customerBaseReport({ status?, plan?, q? }) → Promise<{ summary:{ total, byStatus: Record<string,number>, byPlan: Array<{plan,count}> }, rows: Array<{ contract, name, status, plan, city, login }> }>`. Rotas: `GET /api/reports/customers?status=&plan=&q=` e `&format=csv`.
- Consumes: tabela `sgp_contacts` via `tdb` (colunas `contract, client_name, status_label, plan, login, address_parts`; `city` vem do JSON de `address_parts`, vazio se ausente).

- [ ] **Step 1: Write failing tests** (harness com `runInTenant`): dois tenants com contratos distintos → cada um só vê os seus; `byStatus` conta por `status_label`; `q` filtra por nome/contrato; nome `=HYPERLINK("x")` sai com apóstrofo no CSV; tenant sem contratos → `total:0` e linhas vazias (não erro).
- [ ] **Step 2: Run** `node --test test/reports-customers.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `customerBaseReport` e as rotas. Teto de 20 000 linhas no CSV, depois disso 413 `export_too_large` (mesma convenção dos aparelhos).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(reports): base de clientes`.

### Task 4: Relatório Inadimplência

**Files:**
- Create: `backend/src/services/reports/delinquencyReport.js`
- Modify: `backend/src/routes/reports.js`, `backend/src/controllers/reportsController.js`
- Test: `backend/test/reports-delinquency.test.js`

**Interfaces:**
- Produces: `delinquencyReport({ today?: string /* YYYY-MM-DD */, range?: '1-7'|'8-30'|'31-60'|'60+', q? }) → Promise<{ sources:{ asaas:boolean, sgp:boolean }, coverage:{ contracts:number, checked:number }, summary:{ openCents:number, customers:number, avgDaysLate:number, byRange: Record<'1-7'|'8-30'|'31-60'|'60+', { count:number, cents:number }> }, rows: Array<{ source:'asaas'|'sgp', name, document, contract?, dueDate, daysLate:number, cents:number|null }> }>`.
- Consumes: `asaas_charges` (status `OVERDUE`, `deleted=false`, `value_cents`, `due_date`, `document`), `sgp_billing_status` (`contract`, `oldest_due_date`), `sgp_contacts` (nome do contrato). Linhas do SGP têm `cents:null` e **não entram** em `openCents`, só na contagem por faixa e em `customers`.

- [ ] **Step 1: Write failing tests** com `today` fixo `2026-12-16`: carga Asaas vencida em `2026-12-10` (6 dias, faixa 1–7), `2026-11-02` (44 dias, 31–60) e uma paga/`deleted` (ignorada); contrato SGP com `oldest_due_date` `2026-11-20` (26 dias, 8–30, `cents:null`); `coverage.checked` conta só contratos com linha em `sgp_billing_status`; sem Asaas/SGP → `sources` falsos e `rows:[]`; tenant B isolado.
- [ ] **Step 2: Run** `node --test test/reports-delinquency.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** o cálculo de `daysLate` por diferença de datas (`YYYY-MM-DD`, sem fuso) e as faixas padrão; CSV com colunas Origem, Cliente, Documento, Contrato, Vencimento, Dias de atraso, Valor (R$, vírgula decimal; vazio para SGP).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(reports): inadimplência`.

### Task 5: Catálogo e menu no frontend

**Files:**
- Create: `frontend/src/lib/reports.ts`, `frontend/src/pages/reports.tsx`
- Modify: `frontend/src/lib/screens.ts`, `frontend/src/app.tsx`, `frontend/src/lib/api.ts` (`reportsAPI`), `frontend/src/lib/icons`/`components/ui/icon` se faltar ícone (usar `invoice` se não houver `chart`), os 13 arquivos em `frontend/src/lib/i18n/locales/`
- Test: `frontend/test/reports-catalog.test.ts`

**Interfaces:**
- Produces: `REPORTS: readonly { id: ReportId, group: 'customers'|'billing'|'equipment'|'service', labelKey, descriptionKey, available: boolean, href?: string }[]` e `groupReports()`. Ids disponíveis: `delinquency`, `customers`, `weak-signal`. Atalhos (`available:true` com `href` externo): `bot` → `/whatsapp`, `sales` → `/whatsapp`. Demais com `available:false` ("em breve").
- Consumes: `reports.read` (Task 1).

- [ ] **Step 1: Write failing test:** todo `labelKey`/`descriptionKey` do catálogo existe em `en.ts`; ids únicos; os três relatórios da etapa 1 estão `available`; `MENU_SCREENS` tem `/reports` com `permission:'reports.read'`, `navGroup:'control'`; `visibleMenuScreens` esconde para `viewer` e mostra para `admin` (padrão de `screens.test.ts`).
- [ ] **Step 2: Run** `cd frontend && npx vitest run test/reports-catalog.test.ts test/screens.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement:** entrada em `MENU_SCREENS` (`sidebar.nav.reports` / `sidebar.nav.reportsDescription`), rotas `/reports` e `/reports/:id` sob `PermissionRoute permission="reports.read"`, página-catálogo no visual do desenho aprovado (grupos + cartões; "em breve" sem link), chaves i18n em pt-BR e en reais e nos demais locales com o texto em inglês só se `i18n-locale.test.ts` permitir; senão traduzir.
- [ ] **Step 4: Run** os testes acima + `npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(reports): menu e catálogo`.

### Task 6: Telas dos três relatórios

**Files:**
- Create: `frontend/src/components/reports/report-shell.tsx` (cabeçalho, filtros, tiles, botão CSV), `frontend/src/components/reports/delinquency-report.tsx`, `customers-report.tsx`, `weak-signal-report.tsx`
- Modify: `frontend/src/pages/reports.tsx` (despacha `/reports/:id`), `frontend/src/lib/api.ts`, locales
- Test: `frontend/test/reports-format.test.ts`

**Interfaces:**
- Consumes: respostas das Tasks 2–4. `reportsAPI.get<T>(id, params)` e `reportsAPI.csvUrl(id, params)` (download autenticado como a exportação de contatos/aparelhos já faz — copiar o mecanismo de `contacts.tsx`).
- Produces: `formatCents(cents:number|null): string` ("R$ 99,90" / "—") e `coverageLabel(checked, contracts)` em `lib/reports.ts`.

- [ ] **Step 1: Write failing test** `formatCents(9990)==='R$ 99,90'`, `formatCents(null)==='—'`, `coverageLabel(40,100)` contém "40" e "100".
- [ ] **Step 2: Run** `npx vitest run test/reports-format.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** helpers e as três telas; Inadimplência mostra aviso fixo de cobertura do SGP; respostas lentas de filtro antigo não sobrescrevem a atual (padrão de `sales-report-panel.tsx`); estado vazio e erro explícitos.
- [ ] **Step 4: Run** `npm test && npm run lint && npm run typecheck && npm run build` em `frontend/` — Expected: tudo verde.
- [ ] **Step 5: Commit** `feat(reports): telas dos relatórios`.

### Task 7: Documentação e verificação final

**Files:** Modify `docs/mapa-do-painel.md` (item 10 do menu, `/reports`, `reports.read`), `CHANGELOG.md` (entrada "Relatórios").

- [ ] **Step 1:** atualizar o mapa e o changelog (seguir o estilo das entradas anteriores).
- [ ] **Step 2: Run** `npm run verify` na raiz — Expected: tudo verde.
- [ ] **Step 3: Commit** `docs(reports): mapa e changelog`.
