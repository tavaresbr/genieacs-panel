# Menu Financeiro (etapa 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bloco "Financeiro" no menu lateral com Contas a receber (Asaas do provedor + lançamentos manuais) e Contas a pagar (cadastro manual com repetição, anexo e baixa).

**Architecture:** `/api/finance/*` (rota → controlador → serviços em `services/finance/`), duas tabelas novas por provedor, sempre via `tdb`/`tinsert`. Contas a receber é lida na hora: `asaas_charges` + `finance_receivables`, mescladas em memória. No frontend, duas páginas (`/finance/receivables`, `/finance/payables`) e componentes em `components/finance/`.

**Tech Stack:** Node/Express + knex, `node:test`; React + react-router + vitest; i18n por chaves (13 idiomas).

**Spec:** `docs/superpowers/specs/2026-12-29-menu-financeiro-design.md`

## Global Constraints

- Permissão única `finance.manage`, só `owner` e `admin`. Em `backend/src/config/permissions.js`, `frontend/src/lib/permissions.ts` (mesma ordem) e `backend/test/role-reach.test.js` (`QUEM_TEM`, `CASOS`, contagens +1).
- Guarda escrita em cada rota: `const guard = [authenticateToken, requirePermission('finance.manage')];` na coluna 0, `router.<método>('/x', ...guard, ...)`. Nada de `router.use`. Caminhos fixos antes de `/:id`. Toda rota com `:id` entra em `backend/test/route-coverage.test.js` (`POR_ID`, `'varredura'`) e ganha caso em `backend/test/helpers/idSweepCases.js`.
- Dinheiro em centavos inteiros (`bigInteger`); datas `string(10)` `AAAA-MM-DD`; "hoje" = `hojeNoFuso()` de `backend/src/utils/wa/waCobranca.js`. Schema builder do knex com nomes de índice explícitos (CI roda SQLite, Postgres e MySQL).
- Nunca usar `billing_charges` nem a chave Asaas da plataforma. Cobranças do provedor = `asaas_charges` com `deleted = false`.
- Baixa = quitação inteira: guarda data e valor efetivo; não existe saldo parcial.
- Categorias (código → pt-BR): `link` Link, `poles` Postes, `energy` Energia, `rent` Aluguel, `payroll` Folha, `taxes` Impostos, `equipment` Equipamentos, `vehicles` Veículos, `services` Serviços, `other` Outros. Formas: `boleto`, `pix`, `transfer`, `card`, `cash`, `auto_debit`.
- Toda escrita chama `AuditLog.fromRequest` com ação nova em `backend/src/models/AuditLog.js`; cada ação tem linha em `frontend/src/lib/audit-actions.ts` e chave `audit.action.*` nos 13 idiomas (`frontend/test/audit-actions.test.ts`).
- Textos por chave i18n nos 13 idiomas das duas metades, **traduzidos** (não copiar inglês). Mensagens de erro da API em `backend/src/i18n/locales/*`.
- CSV com `toCsvWith` (`backend/src/utils/csv.js`), teto de 20 000 linhas.
- Não editar `CHANGELOG.md`, versões nem `frontend/src/generated/release.json`. Commits convencionais em português. Antes de cada commit: testes da tarefa; no fim, `npm run verify`.
- Frontend: sem `.replace(',', '.')` fora de `lib/utils.ts` (usar `parseAmountToCents`), sem `min-[..px]:`.

## Review Focus

- **Provedor sem Asaas configurado:** `GET /receivables` responde 200 só com manuais e `asaas.configured=false` — nunca 500. Teste na Task 5.
- **Atraso antigo fora do período:** com `from/to` no mês corrente, `status=overdue` ainda devolve conta vencida de meses atrás, e `summary.overdue` a conta. Testes nas Tasks 2 e 5.
- **Dia 31 em mês curto:** conta mensal de 31/01 gera 28/02 (ou 29) e depois 31/03 — o dia original não se perde. Teste na Task 3.
- **Rotina diária rodando duas vezes:** não cria a conta do mês seguinte em dobro. Teste na Task 3.
- **Anexo que mente o tipo:** `.pdf` com bytes de executável é recusado (415); arquivo de 10 MiB + 1 byte é recusado (413). Teste na Task 4.
- **Provedor B não vê nem altera conta do provedor A** (lista, `:id`, anexo). Varredura de ids nas Tasks 2, 4 e 5.

---

### Task 1: Permissão, tabelas e rota-base

**Files:**
- Modify: `backend/src/config/permissions.js`, `backend/src/config/migrations.js`, `backend/src/config/tenantScope.js`, `backend/src/config/retention.js`, `backend/src/services/customerDataExportService.js`, `backend/src/services/customerErasureService.js`, `backend/src/app.js`, `backend/test/role-reach.test.js`, `frontend/src/lib/permissions.ts`, `docs/lgpd-inventario-de-dados.md` (gerado)
- Create: `backend/src/routes/finance.js`, `backend/src/controllers/financeController.js`
- Test: `backend/test/finance-access.test.js`

**Interfaces — Produces:**
- Migração `0183_finance` (próxima livre) com:
  - `finance_payables`: `id`, `tenant_id`, `supplier(160)`, `category(24)`, `description(255)`, `amount_cents`, `due_date`, `payment_method(24)?`, `notes text?`, `paid_at?`, `paid_amount_cents?`, `recurrence(16)` (`none|monthly|installments`), `series_id(36)?`, `series_day int?`, `series_ended bool=false`, `installment_no int?`, `installment_total int?`, `attachment_name(255)?`, `attachment_mime(64)?`, `attachment_size int?`, `attachment_path(255)?`, `created_by(255)?`, `created_at`, `updated_at`. Índices `finance_payables_due_idx (tenant_id, due_date)`, `finance_payables_series_idx (tenant_id, series_id)`.
  - `finance_receivables`: `id`, `tenant_id`, `customer_name(160)`, `document(20)?` (só dígitos), `description(255)`, `amount_cents`, `due_date`, `notes text?`, `received_at?`, `received_amount_cents?`, `created_by(255)?`, `created_at`, `updated_at`. Índices `finance_receivables_due_idx (tenant_id, due_date)`, `finance_receivables_doc_idx (tenant_id, document)`.
- Ambas em `SCOPED_TABLES`. LGPD: `finance_payables` em `SEM_DADO_DE_ASSINANTE` (motivo: "despesas do provedor com fornecedores"); `finance_receivables` lida com `tdb('finance_receivables'` no dossiê (por `document`), apagada na exclusão do titular (por `document`) e em `SEM_PRAZO` de `retention.js` (registro financeiro do provedor). Regenerar o doc com `node backend/scripts/render-retention-doc.js`.
- `GET /api/finance` → `{ success:true, data:{ categories:string[], paymentMethods:string[] } }`.

- [ ] **Step 1: Teste que falha** `finance-access.test.js` (harness de `reports-access.test.js`): owner → 200 com as 10 categorias e 6 formas; `tech` e `viewer` → 403; sem token → 401.
- [ ] **Step 2:** `cd backend && node --test test/finance-access.test.js` — FAIL (404).
- [ ] **Step 3:** implementar o listado acima; montar `app.use('/api/finance', financeRoutes);` junto de `/api/reports`.
- [ ] **Step 4:** `node --test test/finance-access.test.js test/role-reach.test.js test/permissions.test.js test/lgpd-inventario.test.js test/retention-registry.test.js test/tenant-scoping.test.js test/tenant-export.test.js` — PASS. `cd ../frontend && npx vitest run test/permissions.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(financeiro): permissão finance.manage, tabelas e rota-base`.

### Task 2: Contas a pagar — API

**Files:**
- Create: `backend/src/services/finance/financeDates.js`, `backend/src/services/finance/payablesService.js`
- Modify: `backend/src/routes/finance.js`, `backend/src/controllers/financeController.js`, `backend/src/models/AuditLog.js`, `backend/src/i18n/locales/*.js`, `backend/test/route-coverage.test.js`, `backend/test/helpers/idSweepCases.js`
- Test: `backend/test/finance-dates.test.js`, `backend/test/finance-payables.test.js`

**Interfaces — Produces:**
- `financeDates.js` (puro): `statusOf({ dueDate, settledAt }, today) → 'open'|'due_today'|'overdue'|'settled'`; `addMonths(isoDate, n, day) → isoDate` (usa `day` como dia desejado, recuando para o último dia do mês); `monthRange(today) → { from, to }`; `summarize(rows, today) → { open:{cents,count}, dueToday:{cents,count}, overdue:{cents,count}, settledMonth:{cents,count} }` — `open` inclui `due_today` e `overdue`; `settledMonth` soma `settledAmountCents` de quem tem `settledAt` no mês de `today`.
- Rotas (corpo/resposta em camelCase, `{ success, data }`):
  - `GET /payables?status=all|open|overdue|paid&from=&to=&category=&q=&page=` → `{ rows: Payable[], total, page, pageSize: 25, summary, suppliers: string[] }`. `open` = não pagas dentro de `from..to`; `overdue` ignora `from..to`; `summary` ignora todos os filtros. `q` busca em `supplier` e `description`. Ordem: `due_date` asc, `id` asc. `&format=csv` → colunas Vencimento, Fornecedor, Descrição, Categoria, Valor (R$), Situação, Pago em, Valor pago (R$).
  - `POST /payables` `{ supplier, category, description, amountCents, dueDate, paymentMethod?, notes?, recurrence, installments?, paid? }` → 201 `{ rows: Payable[] }`. `installments` 2–60 só com `recurrence='installments'`: cria N linhas mensais (`addMonths`), mesmo `series_id`, `installment_no/total`, valor informado por parcela. `monthly`: uma linha com `series_id` e `series_day`. `paid=true` quita a primeira com hoje e o valor cheio.
  - `PATCH /payables/:id` (campos editáveis: supplier, category, description, amountCents, dueDate, paymentMethod, notes) · `DELETE /payables/:id?scope=one|following` (`following` apaga as não pagas da série com `due_date >=` a desta e marca `series_ended`) · `POST /payables/:id/pay` `{ paidAt?, paidAmountCents? }` (padrão hoje / valor da conta; data futura → 400) · `POST /payables/:id/unpay`.
  - `Payable = { id, supplier, category, description, amountCents, dueDate, paymentMethod, notes, status, paidAt, paidAmountCents, recurrence, installmentNo, installmentTotal, hasAttachment, attachmentName }`.
- Validação → 400 com chave `finance.error.*`: supplier/description vazios, `amountCents` não inteiro ou ≤ 0, data que não é dia real, categoria/forma fora da lista.
- Ações de auditoria: `FINANCE_PAYABLE_CREATED|UPDATED|DELETED|PAID|UNPAID`, `FINANCE_EXPORTED`.

- [ ] **Step 1: Testes que falham.** `finance-dates.test.js`: `addMonths('2027-01-31',1,31)==='2027-02-28'`, `addMonths('2027-02-28',1,31)==='2027-03-31'`; `statusOf` nos quatro casos; `summarize` com uma vencida de 3 meses atrás, uma de hoje, uma futura e uma paga este mês → `open.count===3`, `overdue.count===1`, `dueToday.count===1`, `settledMonth.count===1`. `finance-payables.test.js`: criar simples; parcelada 3× gera 3 vencimentos mensais "1 de 3".."3 de 3"; `status=overdue` com `from/to` do mês corrente ainda traz a de 3 meses atrás (Review Focus); pagar com valor diferente guarda `paidAmountCents` e `status==='settled'`; `unpay` reabre; `scope=following` não apaga parcela paga; CSV com `content-type` text/csv e fornecedor `=cmd` neutralizado; provedor B recebe 404 em `:id` do A; cada escrita deixa linha na trilha.
- [ ] **Step 2:** `node --test test/finance-dates.test.js test/finance-payables.test.js` — FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** os dois testes + `test/route-coverage.test.js test/tenant-id-sweep.test.js test/i18n.test.js` — PASS.
- [ ] **Step 5: Commit** `feat(financeiro): API de contas a pagar`.

### Task 3: Contas a pagar — repetição mensal

**Files:**
- Modify: `backend/src/services/finance/payablesService.js`, `backend/src/services/schedulerService.js`
- Test: `backend/test/finance-recurrence.test.js`

**Interfaces — Produces:** `PayablesService.rollMonthly(today = hojeNoFuso()) → number` (dentro de `runInTenant`): para cada série `monthly` não encerrada cuja conta mais recente está paga **ou** vencida (`due_date < today`), cria a seguinte com `addMonths(últimoVencimento, 1, series_day)`, copiando fornecedor, categoria, descrição, valor, forma e notas (sem anexo). No máximo uma criação por série por chamada. O agendador chama uma vez por dia por provedor, no mesmo ponto das rotinas diárias existentes.

- [ ] **Step 1: Teste que falha:** série de 31/01 paga → `rollMonthly` cria 28/02; chamar de novo no mesmo dia cria 0 (Review Focus); após 28/02 vencer, cria 31/03; série com `series_ended` não cria; pagar a conta também dispara a criação imediata (`POST /pay` devolve a próxima em `data.next`).
- [ ] **Step 2:** `node --test test/finance-recurrence.test.js` — FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS (+ `test/finance-payables.test.js`).
- [ ] **Step 5: Commit** `feat(financeiro): contas a pagar que se repetem todo mês`.

### Task 4: Contas a pagar — anexo

**Files:**
- Create: `backend/src/services/finance/payableAttachmentService.js`
- Modify: `backend/src/routes/finance.js`, `backend/src/controllers/financeController.js`, `backend/src/app.js` (parser cru **antes** do `express.json`, como `paymentProofRawBody`), `backend/src/controllers/platformController.js` (pasta na exclusão do provedor), `backend/src/services/finance/payablesService.js` (apagar o arquivo ao excluir a conta), `route-coverage` e `idSweepCases`
- Test: `backend/test/finance-attachment.test.js` (modelo `payment-proofs.test.js`)

**Interfaces — Produces:** pasta `DATA_DIR/finance-attachments/t<tenant>/<aleatório>`; reutiliza `sniffProof`, `sanitizeFileName`, `PROOF_MAX_BYTES` de `paymentProofService.js`. `POST /payables/:id/attachment?name=` (corpo cru; substitui o anterior) → `{ hasAttachment:true, attachmentName }` · `GET /payables/:id/attachment` (mesmos cabeçalhos de `ContactController.proofFile`) · `DELETE /payables/:id/attachment`. Ações `FINANCE_PAYABLE_ATTACHED|DETACHED`.

- [ ] **Step 1: Teste que falha:** PDF e PNG sobem e voltam byte a byte; bytes de executável com nome `.pdf` → 415; 10 MiB + 1 → 413; segundo envio apaga o primeiro arquivo do disco; excluir a conta apaga o arquivo; provedor B → 404.
- [ ] **Step 2–4:** rodar (FAIL), implementar, rodar (PASS, com `route-coverage` e `tenant-id-sweep`).
- [ ] **Step 5: Commit** `feat(financeiro): anexo na conta a pagar`.

### Task 5: Contas a receber — API

**Files:**
- Create: `backend/src/services/finance/receivablesService.js`
- Modify: `backend/src/routes/finance.js`, `backend/src/controllers/financeController.js`, `backend/src/models/AuditLog.js`, `backend/src/i18n/locales/*.js`, `route-coverage`, `idSweepCases`
- Test: `backend/test/finance-receivables.test.js`

**Interfaces:**
- Consumes: `financeDates.js`; `tdb('asaas_charges')` + `asaas_customers` (nome) + `sgp_contacts` por `document` (contrato e chave do contato — mesma junção de `services/reports/delinquencyReport.js`); `PAID_STATUSES` de `receiptsReport.js`; `AsaasProviderCustomerService.settleCharge(key, chargeId, { paymentDate })`; `AsaasImportService.getStatus()` / `.start()`; configuração do provedor em `AsaasProviderService`.
- Produces:
  - `GET /receivables?status=all|open|overdue|received&from=&to=&source=all|asaas|manual&q=&page=` → `{ rows: Receivable[], total, page, pageSize: 25, summary, asaas: { configured, lastReadAt, webhookEnabled, canRefresh, canSettle } }`. Mesmas regras de período/resumo da Task 2. Asaas: abertas = `PENDING|OVERDUE`; recebidas = `PAID_STATUSES` (`settledAt = payment_date`); demais status fora. Mescla em memória (teto 20 000 por fonte), ordem `dueDate` asc. `q` busca nome, documento (só dígitos) e descrição. `&format=csv` → Vencimento, Cliente, Documento, Descrição, Origem, Valor (R$), Situação, Recebido em, Valor recebido (R$).
  - `Receivable = { id: 'asaas:<asaas_id>' | 'manual:<n>', source, dueDate, customerName, document, contract, description, amountCents, status, settledAt, settledAmountCents, invoiceUrl, canSettle }`. Para Asaas, `canSettle` = aberta **e** documento casa com contato **e** `allowWriteCharges` **e** o usuário tem `asaas.act`.
  - Manuais: `POST /receivables` `{ customerName, document?, description, amountCents, dueDate, notes? }` · `PATCH /receivables/:id` · `DELETE /receivables/:id` · `POST /receivables/:id/receive` `{ receivedAt?, receivedAmountCents? }` · `POST /receivables/:id/unreceive`.
  - Asaas: `POST /receivables/asaas/:chargeId/receive` `{ paymentDate? }` — guarda extra `requirePermission('asaas.act')` na linha; resolve a chave do contato pelo documento da cobrança e chama `settleCharge`; sem contato → 409 `finance.error.chargeWithoutContact`. `POST /receivables/asaas/refresh` — guarda extra `requirePermission('asaas.config')`; dispara a importação existente.
  - Ações: `FINANCE_RECEIVABLE_CREATED|UPDATED|DELETED|RECEIVED|UNRECEIVED`; a baixa Asaas reutiliza a ação que `settleCharge` já grava.

- [ ] **Step 1: Teste que falha:** provedor sem Asaas → 200, só manuais, `asaas.configured===false` (Review Focus); com cobranças semeadas em `asaas_charges` (uma `PENDING` futura, uma `OVERDUE` de 3 meses atrás, uma `RECEIVED` este mês, uma `REFUNDED`, uma `deleted`) + um manual: `source=all` traz 4 linhas (sem estornada nem apagada), `summary.open.count`, `overdue.count===1` mesmo com `from/to` do mês, `settledMonth` soma a recebida; `source=manual` filtra; `canSettle===false` com `allowWriteCharges` desligado e para cobrança sem contato; receber/desfazer manual; `receive` de cobrança sem contato → 409; `refresh` sem `asaas.config` → 403; uma linha de `billing_charges` semeada **não** aparece; provedor B não vê nada do A; CSV neutraliza `=`.
- [ ] **Step 2–4:** rodar (FAIL), implementar, rodar (PASS, com `route-coverage`, `tenant-id-sweep`, `role-reach`, `i18n`).
- [ ] **Step 5: Commit** `feat(financeiro): API de contas a receber`.

### Task 6: Frontend — menu, rotas e cliente da API

**Files:**
- Modify: `frontend/src/lib/screens.ts`, `frontend/src/app.tsx`, `frontend/src/lib/api.ts`, `frontend/src/lib/audit-actions.ts`, `frontend/src/components/ui/icon.tsx`, `frontend/src/lib/i18n/locales/*.ts` (13), `frontend/test/nav-groups.test.ts`, `frontend/test/screens.test.ts`
- Create: `frontend/src/lib/finance.ts`, `frontend/src/pages/finance-receivables.tsx`, `frontend/src/pages/finance-payables.tsx` (cascas com cabeçalho), `frontend/test/finance.test.ts`

**Interfaces — Produces:**
- `NavGroup` com `'finance'`; `NAV_GROUP_ORDER = ['operate','attend','finance','control','settings']`; chave `sidebar.group.finance` ("Financeiro").
- `MENU_SCREENS` (entre Contatos e Relatórios na ordem do arquivo): `/finance/receivables` (`sidebar.nav.receivables` "Contas a receber", descrição "O que entra", ícone `cash-in`) e `/finance/payables` (`sidebar.nav.payables` "Contas a pagar", "O que sai", ícone `cash-out`); ambos `permission:'finance.manage'`, `group:'administration'`, `navGroup:'finance'`. Ícones novos `cash-in`, `cash-out`, `plus`, `download` em `icon.tsx` (heroicons outline).
- Rotas em `app.tsx` sob `<PermissionRoute permission="finance.manage">`.
- `financeAPI` em `api.ts` com um método por rota das Tasks 1–5 e os tipos `Payable`, `Receivable`, `FinanceSummary`, `FinanceList<T>`.
- `lib/finance.ts`: `FINANCE_CATEGORIES`, `PAYMENT_METHODS`, `categoryLabelKey(code)`, `methodLabelKey(code)`, `statusBadge(status) → { className, labelKey }` (`open` info, `due_today` warning, `overdue` error, `settled` success).

- [ ] **Step 1: Testes que falham:** `nav-groups.test.ts` com a ordem nova; `finance.test.ts`: os dois itens existem com `finance.manage` e `navGroup 'finance'`, `visibleMenuScreens` os esconde de quem não tem a permissão, `statusBadge` nos quatro casos, toda categoria/forma tem chave em `en` e `pt-BR`.
- [ ] **Step 2:** `cd frontend && npx vitest run test/nav-groups.test.ts test/finance.test.ts` — FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** `npx vitest run` e `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(financeiro): bloco Financeiro no menu e rotas`.

### Task 7: Frontend — tela Contas a pagar

**Files:**
- Create: `frontend/src/components/finance/finance-summary.tsx`, `finance-filters.tsx`, `finance-pagination.tsx`, `payable-form.tsx`, `settle-dialog.tsx`, `frontend/src/lib/finance-form.ts`
- Modify: `frontend/src/pages/finance-payables.tsx`, locales (13)
- Test: `frontend/test/finance-form.test.ts`

**Interfaces — Produces:**
- `finance-form.ts` (puro): `validatePayable(form) → { ok:true, body } | { ok:false, errors: Record<campo, TranslationKey> }` (valor por `parseAmountToCents`; parcelas 2–60 só quando parcelada); `defaultPeriod(today) → { from, to }` (mês corrente).
- `<FinanceSummary summary kind="payables"|"receivables" onPick(status)>` — quatro cartões clicáveis; `<FinanceFilters>` (situação, de/até, select extra, busca); `<FinancePagination>`; `<SettleDialog kind title defaultAmountCents onConfirm({ date, amountCents })>` — reutilizados na Task 8.
- Tela conforme `docs/superpowers/specs/2026-12-29-menu-financeiro-telas/2-contas-a-pagar.png` e `3-nova-conta-a-pagar.png` (aprovadas): cabeçalho (kicker FINANCEIRO, Exportar CSV, Nova conta a pagar), resumos, filtros (situação · período · categoria · busca), tabela `modern-table` + `mobile-card-list`, ações por linha (Pagar, editar, anexo, desfazer, excluir com "só esta"/"esta e as próximas" quando há série). Modal no padrão de `components/contacts/contact-notice.tsx`; anexo no padrão de `ProofFileField`; `confirmDialog` e `useToast`. O subtítulo do modal é "Lance a despesa; ela entra na lista." (sem prometer avisos).

- [ ] **Step 1: Teste que falha** `finance-form.test.ts`: `"1.234,56"` → 123456; valor vazio, zero e `"1.234"` → erro; parcelas 1 e 61 → erro; não parcelada ignora `installments`; `defaultPeriod('2026-12-29')` → `2026-12-01..2026-12-31`.
- [ ] **Step 2–4:** rodar (FAIL), implementar, `npx vitest run && npm run lint && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(financeiro): tela de contas a pagar`.

### Task 8: Frontend — tela Contas a receber

**Files:**
- Create: `frontend/src/components/finance/receivable-form.tsx`, `asaas-freshness.tsx`
- Modify: `frontend/src/pages/finance-receivables.tsx`, `frontend/src/lib/finance-form.ts`, locales (13), `frontend/test/finance-form.test.ts`

**Interfaces:**
- Consumes: componentes da Task 7; `financeAPI`.
- Produces: `validateReceivable(form)` (documento opcional, só dígitos, 11 ou 14); `freshnessNotice(asaas) → 'not_configured'|'webhook_off'|null`. Tela conforme `docs/superpowers/specs/2026-12-29-menu-financeiro-telas/1-contas-a-receber.png`, com o filtro extra **Origem** (Todas, Asaas, Manual). Linha Asaas: clique abre `invoiceUrl` em nova aba; botão Receber só com `canSettle`. Linha manual: Receber, editar, desfazer, excluir. `<AsaasFreshness>`: "Asaas lido em <data>", botão "Atualizar do Asaas" só com `canRefresh`, aviso `webhook_off` ("Recebido no mês pode estar incompleto…") e `not_configured`, ambos com link para `/settings?tab=asaas`.

- [ ] **Step 1: Teste que falha:** `validateReceivable` (documento com 10 dígitos → erro; com máscara → só dígitos); `freshnessNotice` nos três casos.
- [ ] **Step 2–4:** rodar (FAIL), implementar, `npx vitest run && npm run lint && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(financeiro): tela de contas a receber`.

### Task 9: Mapa do painel e verificação de ponta a ponta

**Files:** Modify `docs/mapa-do-painel.md` (itens de menu, permissão `finance.manage` na tabela de papéis).

- [ ] **Step 1:** atualizar o mapa.
- [ ] **Step 2:** `npm run verify` na raiz — PASS inteiro.
- [ ] **Step 3:** subir o painel com dados de demonstração (`backend/scripts/seed-demo.js`), abrir as duas telas como proprietário, criar uma conta parcelada com anexo, pagar, desfazer, criar e receber um lançamento manual, exportar os dois CSV; conferir que `tech` não vê o bloco. Capturar as duas telas e comparar com as imagens aprovadas.
- [ ] **Step 4: Commit** `docs(financeiro): mapa do painel`.
