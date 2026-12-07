# Programa de indicação (cliente e revenda) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cliente que indica ganha uma mensalidade grátis a conceder; revenda (cliente marcado como revenda) ganha bônus e 5% da mensalidade paga por 24 meses dos clientes vinculados, e vê a situação de pagamento deles.

**Architecture:** Estende `customer_referrals` (modalidade 1) e cria três tabelas por provedor: `reseller_accounts`, `reseller_links`, `reseller_ledger` (modalidade 2). Uma regra pura (`resellerRules.js`) decide o que conta; um serviço grava o razão de forma idempotente, chamado pelo evento `payment_confirmed` do SGP e por uma conferência diária no agendador. O painel da revenda é uma aba do portal do cliente. Nada altera o SGP e nada paga automaticamente.

**Tech Stack:** Node 22 (ESM) + Express + knex (SQLite/MySQL/Postgres) + `node --test`; React 19 + vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-programa-de-indicacao-design.md` (aprovado). Mockups aprovados na conversa: tela do operador (Indicações com Confirmar, aba Revendas, botão Tornar revenda) e aba "Minha revenda" do portal.

## Global Constraints

- Padrões: bônus **R$ 50,00 (5000 centavos)**, comissão **5% (500 bp)**, janela **24 meses**; os três editáveis pelo provedor (padrão do provedor e valor próprio por revenda).
- Comissão só de fatura **paga**, só **mensalidade**, sobre o valor da mensalidade **sem multa e juros** (`invoice.amount`), `floor(valor × bp / 10000)` em centavos.
- Janela começa na **confirmação** do operador; pagamento anterior a ela não conta.
- O painel **não escreve no SGP** e não paga ninguém; só registra "a conceder" / "a pagar" e marca como concedida/paga.
- Revenda vê **primeiro nome + inicial do sobrenome**, situação, valor e vencimento da fatura, meses restantes. Nunca telefone, endereço, CPF.
- Percentual fixado no vínculo quando ele nasce. Um contrato tem **um só vínculo** (vale o primeiro).
- Cliente trazido por revenda **não** gera mensalidade grátis. Revenda suspensa: lançamentos ficam `held`.
- Todo acesso a dados por `tdb`/`tinsert` (isolamento por provedor); tabelas novas entram em `SCOPED_TABLES` (`config/tenantScope.js`) e em `config/retention.js`.
- Migração nova no fim de `migrations` (`config/migrations.js`), id `0161_…`, com `isApplied` + `up` idempotentes, seguindo `0160_wa_groups`.
- Textos em pt-BR e en (chaves i18n); as demais línguas caem no padrão já usado pelo repositório.
- Fase 2 (botão de contato com cliente atrasado) **fora** deste plano.

## Review Focus

- Mesmo pagamento chega pelo evento **e** pela conferência diária, duas vezes cada: um só lançamento. (Task 4)
- Fatura que não é mensalidade (instalação, multa) paga: nenhum lançamento. (Task 2/4)
- Pagamento feito **antes** da confirmação do vínculo: nenhum lançamento. (Task 2/4)
- Fatura paga que volta a não paga: lançamento não pago vira `reversed`; já pago vira lançamento negativo. (Task 4)
- Indicado que já era cliente (contrato criado antes da indicação) ou o próprio indicador: confirmação recusada. (Task 3)
- Revenda de outro provedor/outro contrato tentando ler vínculo alheio pela API do portal. (Task 6)

---

### Task 1: Esquema e modelos

**Files:**
- Modify: `backend/src/config/migrations.js` (colunas novas de `customer_referrals`, três tabelas, migração `0161_resellers`)
- Modify: `backend/src/config/tenantScope.js`, `backend/src/config/retention.js`
- Modify: `backend/src/models/CustomerReferral.js`
- Create: `backend/src/models/Reseller.js`
- Test: `backend/test/reseller-schema.test.js`

**Interfaces:**
- Produces:
  - `customer_referrals` ganha: `contract` (string 64, null), `confirmed_at`, `confirmed_by` (string 120), `reward_status` (`none|due|granted`, padrão `none`), `granted_at`, `reseller_id` (int, null).
  - `reseller_accounts`: `id`, `tenant_id`, `contract` (unique por tenant), `status` (`active|suspended|ended`), `bonus_cents`, `commission_bp`, `window_months`, `created_at`, `updated_at`.
  - `reseller_links`: `id`, `tenant_id`, `reseller_id`, `client_contract` (unique por tenant), `referral_id`, `started_at`, `ends_at`, `commission_bp`, `bonus_cents`, `window_months`.
  - `reseller_ledger`: `id`, `tenant_id`, `reseller_id`, `link_id`, `kind` (`bonus|commission|clawback`), `invoice_key` (string 64, null para bônus), `amount_cents` (negativo em `clawback`), `status` (`accrued|held|reversed|paid`), `paid_at`, `paid_by`, `created_at`. Único `(tenant_id, link_id, kind, invoice_key)`.
  - `Reseller` (modelo): `getById(id)`, `getByContract(contract)`, `create(row)`, `update(id, patch)`, `list()`, `linkByClient(contract)`, `linksOf(resellerId)`, `createLink(row)`, `ledgerOf(resellerId, {status})`, `insertLedger(row)` (retorna `null` na colisão do único), `updateLedger(id, patch)`.

- [ ] **Step 1: Write the failing test** `reseller-schema.test.js`: sobe o harness, afirma que as colunas e as três tabelas existem; `Reseller.insertLedger` duas vezes com a mesma chave `(link, 'commission', 'F1')` devolve a linha na primeira e `null` na segunda; um segundo `createLink` para o mesmo `client_contract` lança violação de único.
- [ ] **Step 2: Run** `cd backend && node --test test/reseller-schema.test.js` → FAIL (tabelas ausentes).
- [ ] **Step 3: Implement** a migração (`createTableIfMissing` + `missingColumns`, como nas migrações vizinhas), o modelo `Reseller` e os campos novos em `CustomerReferral.publicRow`-fonte (`CustomerReferral.update` já aceita patch). Registrar as tabelas em `SCOPED_TABLES` e `retention.js` (descrição LGPD: nome/contrato de revenda e vínculos).
- [ ] **Step 4: Run** `node --test test/reseller-schema.test.js test/customer-referrals.test.js` → PASS (a segunda confere que nada quebrou).
- [ ] **Step 5: Commit** `feat(indicacao): esquema das indicações com confirmação e das revendas`

---

### Task 2: Regras puras

**Files:**
- Create: `backend/src/services/resellerRules.js`
- Test: `backend/test/reseller-rules.test.js`

**Interfaces:**
- Consumes: forma da fatura de `normalizeInvoice` (`sgpService.js`): `{ id, sgpId, description, amount, dueDate, paidAt, paid }`.
- Produces:
  - `commissionCents(amount: number, bp: number): number` — `amount` em reais, devolve centavos, `Math.floor`.
  - `windowEnd(startedAt: Date, months: number): Date` — reaproveita `addMonths` de `affiliateService.js` (importar, não copiar).
  - `invoiceKey(invoice): string` — `sgpId` se houver, senão `id`.
  - `countsForLink(invoice, link, { pattern }): boolean` — verdadeiro se `paid`, `paidAt >= link.started_at`, `paidAt < link.ends_at`, `description` casa `pattern` (RegExp, sem diferenciar acento/caixa) e `amount > 0`.
  - `DEFAULT_INVOICE_PATTERN = /mensalidade/`.

- [ ] **Step 1: Write the failing test**: `commissionCents(99.9, 500) === 499` (floor de 4,995); `commissionCents(100, 500) === 500`; fatura "Taxa de instalação" paga → `countsForLink` falso; "Mensalidade 12/2026" paga dentro da janela → verdadeiro; paga um dia **antes** de `started_at` → falso; paga no dia de `ends_at` → falso; não paga → falso.
- [ ] **Step 2: Run** `node --test test/reseller-rules.test.js` → FAIL.
- [ ] **Step 3: Implement** as funções acima. Normalizar acentos com `normalize('NFD')` como `stripAccents` do `sgpService.js`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(indicacao): regras puras de comissão e janela`

---

### Task 3: Modalidade 1 — Confirmar e Concedida (backend)

**Files:**
- Modify: `backend/src/services/customerReferralService.js`, `backend/src/controllers/referralController.js`, `backend/src/routes/whatsappBilling.js`, `backend/src/models/SgpContact.js` (busca de contrato para o seletor, se faltar)
- Test: `backend/test/referral-confirm.test.js`

**Interfaces:**
- Consumes: `Reseller.getByContract`, `Reseller.linkByClient`, `Reseller.createLink` (Task 1), `windowEnd` (Task 2).
- Produces (rotas sob `/api/whatsapp`, mesmas guardas de `gestao`/`leitura` de `/referrals`):
  - `GET /referrals/contracts?q=` → `{ contracts: [{ contract, name }] }` (busca em `sgp_contacts`, no máximo 20).
  - `POST /referrals/:id/confirm` body `{ contract }` → referral atualizado. Efeitos: `status='won'`, `contract`, `confirmed_at=now`, `confirmed_by`=operador; se `referrer_contract` é revenda **ativa**, cria `reseller_link` (início `now`, `ends_at = windowEnd`, taxas copiadas da revenda no momento), `reseller_id` preenchido, `reward_status='none'`; senão `reward_status='due'`.
  - `POST /referrals/:id/grant` → `status='rewarded'`, `reward_status='granted'`, `granted_at`. Só vale com `reward_status==='due'`.
  - Erros (`WaError`, chaves i18n `whatsapp.referral.*`): `contract_is_referrer` (400), `contract_already_client` (409; `sgp_contacts.contract_created_at` anterior a `referral.created_at`), `contract_already_linked` (409), `already_confirmed` (409), `contract_not_found` (404).
  - `publicRow` passa a expor `contract`, `confirmedAt`, `rewardStatus`, `grantedAt`, `resellerId`.

- [ ] **Step 1: Write the failing test** (harness de `customer-referrals.test.js`): indicado novo → confirm com contrato válido → `won` + `rewardStatus 'due'`; grant → `rewarded`/`granted`; grant sem confirmar → 409; confirm com o contrato do próprio indicador → 400 `contract_is_referrer`; confirm com contrato criado antes da indicação → 409; segundo confirm do mesmo indicado → 409; indicador revenda ativa → cria vínculo com `ends_at` = início + 24 meses e `rewardStatus 'none'`; outro indicado apontando o mesmo contrato já vinculado → 409.
- [ ] **Step 2: Run** `node --test test/referral-confirm.test.js` → FAIL.
- [ ] **Step 3: Implement** `CustomerReferralService.confirm(id, { contract, actor })`, `grant(id)`, `searchContracts(q)`, os handlers e as rotas. A confirmação e a criação do vínculo numa só transação.
- [ ] **Step 4: Run** `node --test test/referral-confirm.test.js test/customer-referrals.test.js test/referrals.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(indicacao): confirmar indicado e conceder mensalidade grátis`

---

### Task 4: Motor de comissão (evento + conferência diária)

**Files:**
- Create: `backend/src/services/resellerCommissionService.js`
- Modify: `backend/src/services/sgpEventService.js` (gancho em `processEvent`, junto do `WaDunningService.onPayment`), `backend/src/services/schedulerService.js` (nova passada diária, no molde de `AffiliatePayoutService.schedulerPass`)
- Test: `backend/test/reseller-commission.test.js`

**Interfaces:**
- Consumes: `Reseller.*` (Task 1), `countsForLink`/`commissionCents`/`invoiceKey` (Task 2), `SgpService.listInvoices({ contract, onlyOpen: false, includeClosed: true })`.
- Produces:
  - `ResellerCommissionService.reconcileContract(contract: string): Promise<{ accrued: number, reversed: number }>` — lê as faturas do contrato no SGP; para cada uma que `countsForLink`, grava `commission` (`status 'accrued'`, ou `'held'` se revenda suspensa) via `Reseller.insertLedger` (a colisão do único é "já registrado", ignora); na **primeira** comissão do vínculo grava também o `bonus` (`bonus_cents` do vínculo). Para cada lançamento `commission` existente cuja fatura agora **não** está paga: `accrued|held` → `reversed`; `paid` → novo `clawback` negativo (chave `invoice_key` + sufixo `:rev`).
  - `ResellerCommissionService.onPayment(contract: string): Promise<void>` — chamado pelo evento; não lança (engole e registra, como `WaDunningService.onPayment`); chama `reconcileContract` só se o contrato tem vínculo.
  - `ResellerCommissionService.schedulerPass({ now, force } = {}): Promise<void>` — uma vez por dia por provedor (estado em `app_state`, como as outras passadas); percorre os vínculos com janela aberta, no máximo `RECONCILE_BATCH = 50` contratos por passada, retomando de onde parou; falha de um contrato não derruba os demais.
  - Quando a revenda é reativada: `ResellerCommissionService.releaseHeld(resellerId)` volta `held` → `accrued` (só lançamentos de fatura dentro da janela).

- [ ] **Step 1: Write the failing test** com `SgpService.listInvoices` substituído por um stub: (a) duas chamadas a `onPayment` para a mesma fatura → um só lançamento de comissão e um só bônus; (b) `onPayment` e depois `schedulerPass` → continua um só; (c) fatura "Taxa de instalação" paga → nenhum lançamento; (d) fatura paga antes de `started_at` → nenhum; (e) fatura paga de R$ 99,90 com 5% → `amount_cents 499`; (f) fatura que passa a não paga: lançamento `accrued` → `reversed`; lançamento `paid` → `clawback` de −499; (g) revenda suspensa → `held`, e `releaseHeld` → `accrued`; (h) contrato sem vínculo → `listInvoices` nem é chamado; (i) `listInvoices` lança → `onPayment` não lança.
- [ ] **Step 2: Run** `node --test test/reseller-commission.test.js` → FAIL.
- [ ] **Step 3: Implement** o serviço e os dois ganchos. O padrão da fatura vem de `Setting` `resellerInvoicePattern` (padrão `DEFAULT_INVOICE_PATTERN`); documentar na Task 8 que o texto da descrição varia por instalação do SGP.
- [ ] **Step 4: Run** `node --test test/reseller-commission.test.js test/sgp-events.test.js` (ajustar ao nome real do teste de eventos existente) → PASS.
- [ ] **Step 5: Commit** `feat(indicacao): comissão por fatura paga (evento e conferência diária)`

---

### Task 5: Revendas — gestão e acerto (backend)

**Files:**
- Create: `backend/src/services/resellerService.js`, `backend/src/controllers/resellerController.js`
- Modify: `backend/src/routes/whatsappBilling.js` (ou `tenant.js`, conforme onde `contacts` mora; manter as guardas `leitura`/`gestao`), `backend/src/models/Setting.js` uso para padrões
- Test: `backend/test/reseller-admin.test.js`

**Interfaces:**
- Consumes: `Reseller.*`, `ResellerCommissionService.releaseHeld`.
- Produces (sob `/api/whatsapp`):
  - `GET /resellers` → `{ resellers: [{ id, contract, name, status, bonusCents, commissionBp, windowMonths, linkCount, dueCents, paidCents }], defaults: { bonusCents, commissionBp, windowMonths }, totals }`.
  - `PUT /resellers/defaults` body `{ bonusCents, commissionBp, windowMonths }` (inteiros ≥ 0; `commissionBp ≤ 10000`; `windowMonths 1–60`).
  - `POST /resellers` body `{ contract }` → "Tornar revenda": exige o contrato em `sgp_contacts`; copia os padrões; 409 se já é revenda.
  - `PATCH /resellers/:id` body `{ status?, bonusCents?, commissionBp? }` (valores novos só valem para vínculos futuros); `status 'active'` a partir de `suspended` chama `releaseHeld`.
  - `POST /resellers/:id/pay` → marca como `paid` (com `paid_at`, `paid_by`) todos os lançamentos `accrued` e `clawback` pendentes da revenda; devolve o total pago. Lançamentos `held` não entram.
  - `DELETE /resellers/:id` → `status 'ended'` (reversível por `PATCH status 'active'`); vínculos e histórico ficam.

- [ ] **Step 1: Write the failing test**: criar revenda duas vezes → 409; padrões editados → nova revenda usa os novos; `PATCH commissionBp` não altera vínculo já existente; `pay` soma `accrued` + `clawback` (negativo abate) e não toca `held`; suspender e reativar; operador sem permissão de gestão → 403.
- [ ] **Step 2: Run** `node --test test/reseller-admin.test.js` → FAIL.
- [ ] **Step 3: Implement** serviço, controlador e rotas, com `AuditLog` nas escritas (como `referralController`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(indicacao): gestão de revendas e acerto de comissões`

---

### Task 6: API do portal da revenda

**Files:**
- Modify: `backend/src/controllers/customerPortalController.js`, `backend/src/routes/customerPortal.js`
- Test: `backend/test/reseller-portal.test.js`

**Interfaces:**
- Consumes: contrato da sessão do portal (o mesmo caminho de `requestTrustUnlock`, nunca vindo do navegador), `Reseller.*`, tabela `sgp_billing_status` (data da fatura em aberto mais antiga) e `SgpService.listInvoices` (valor da fatura em aberto).
- Produces: `GET /api/portal/reseller` → `{ isReseller: boolean, summary: { linkCount, lateCount, dueCents, paidCents }, links: [{ displayName, state: 'ok'|'late'|'none'|'ended', daysLate, openAmount, dueDate, monthsLeft }] }`. `isReseller:false` (200, corpo mínimo) para quem não é revenda ativa; revenda `suspended` ou `ended` recebe `isReseller:false`. `displayName` = primeiro nome + inicial (`"Ana L."`). Nenhum telefone, endereço, CPF ou contrato na resposta. Valor da fatura lido só para os que estão `late`/com fatura aberta, no máximo 20 por chamada.

- [ ] **Step 1: Write the failing test**: sessão de cliente comum → `isReseller false`; revenda ativa → lista só os vínculos dela; um vínculo de **outra** revenda (mesmo provedor) não aparece; `JSON.stringify(resposta)` não contém o telefone, o endereço nem o contrato do cliente vinculado (valores plantados no teste); `daysLate` calculado a partir de `sgp_billing_status.oldest_due_date`; vínculo com `ends_at` passado → `state 'ended'`.
- [ ] **Step 2: Run** `node --test test/reseller-portal.test.js` → FAIL.
- [ ] **Step 3: Implement** o handler e a rota, pela mesma sessão e limitadores do portal.
- [ ] **Step 4: Run** `node --test test/reseller-portal.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(indicacao): API do painel da revenda no portal`

---

### Task 7: Telas do operador

**Files:**
- Modify: `frontend/src/components/whatsapp/referrals-panel.tsx` (botão Confirmar + janela de contrato; Marcar como concedida; colunas Mensalidade grátis), `frontend/src/lib/api.ts` (métodos novos junto de `listReferrals`), `frontend/src/types/index.ts` ou tipos locais de `WhatsAppReferral`, `frontend/src/pages/contact-detail.tsx` (botão Tornar revenda), `frontend/src/lib/i18n/locales/pt-BR.ts` e `en.ts`
- Create: `frontend/src/components/whatsapp/resellers-panel.tsx` (aba Revendas: padrões, lista, Marcar como pago, Suspender/Reativar)
- Test: `frontend/test/referrals-confirm.test.ts`

**Interfaces:**
- Consumes: rotas da Task 3 e Task 5.
- Produces: em `api.ts`: `confirmReferral(id, contract)`, `grantReferral(id)`, `searchReferralContracts(q)`, `listResellers()`, `saveResellerDefaults(d)`, `makeReseller(contract)`, `updateReseller(id, patch)`, `payReseller(id)`. Pura e testável: `referralActions(row): ('confirm'|'grant')[]` em `frontend/src/lib/referrals.ts`.

- [ ] **Step 1: Write the failing test** de `referralActions`: `new|contacted` sem `confirmedAt` → `['confirm']`; confirmado com `rewardStatus 'due'` → `['grant']`; `rewarded` → `[]`; confirmado com `resellerId` (`rewardStatus 'none'`) → `[]`.
- [ ] **Step 2: Run** `cd frontend && npx vitest run test/referrals-confirm.test.ts` → FAIL.
- [ ] **Step 3: Implement** `referralActions`, os métodos da API, as telas conforme os mockups aprovados (abas "Clientes que indicam" / "Revendas"; janela "Confirmar indicação" com seletor de contrato; valores em `formatMoney` de `@/lib/money`). Textos via `t()`; chaves em pt-BR e en.
- [ ] **Step 4: Run** `cd frontend && npx vitest run && npm run lint && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat(indicacao): telas do operador (confirmar, conceder, revendas)`

---

### Task 8: Aba "Minha revenda" no portal e documentação

**Files:**
- Modify: `frontend/src/pages/customer-portal.tsx` (aba condicional; tabs em `portal-tab-bar.tsx`), `frontend/src/lib/api.ts` (`portalResellerAPI.get()`), locales pt-BR/en
- Create: `frontend/src/components/reseller-portal-tab.tsx`
- Modify: `docs/mapa-do-painel.md`, `docs/lgpd-inventario-de-dados.md`, `CHANGELOG.md` (conforme `scripts/prepare-release.mjs`; só se o repositório exigir entrada manual)
- Test: `frontend/test/reseller-portal-tab.test.ts`

**Interfaces:**
- Consumes: `GET /api/portal/reseller` (Task 6).
- Produces: `resellerStateLabelKey(state): string` e `monthsLeftLabel(n): string` puros em `frontend/src/lib/referrals.ts`; a aba só existe quando `isReseller` é verdadeiro.

- [ ] **Step 1: Write the failing test**: `resellerStateLabelKey('late')` devolve a chave de "Atrasado"; `'ended'` → "Vínculo encerrado"; a lista de abas do portal inclui `reseller` só com `isReseller: true` (testar a função que monta `tabs`, extraindo-a se hoje for inline).
- [ ] **Step 2: Run** `cd frontend && npx vitest run test/reseller-portal-tab.test.ts` → FAIL.
- [ ] **Step 3: Implement** a aba como no mockup do celular (quatro totais, lista com selo de situação, nota de privacidade). Atualizar o mapa do painel e o inventário de dados (tabelas novas e o que a revenda vê). Anotar nos docs o ajuste `resellerInvoicePattern`.
- [ ] **Step 4: Run** `npm run verify` na raiz → PASS (backend check + testes + lint + typecheck + build).
- [ ] **Step 5: Commit** `feat(indicacao): aba Minha revenda no portal e documentação`

---

## Self-review

- **Cobertura da spec:** Confirmar/Concedida (T3, T7); Tornar revenda, padrões, suspender, reversível (T5, T7); vínculo 24 meses a partir da confirmação (T3); bônus na 1ª fatura paga, comissão só de mensalidade paga sem multa, estorno (T2, T4); conferência diária com teto por passada (T4); painel com privacidade (T6, T8); pagamento por fora com "Marcar como pago" (T5, T7); modalidade 1 sem mensalidade grátis para cliente de revenda (T3); autoindicação e "já era cliente" (T3); documentação (T8). Fase 2 ficou de fora, como na spec.
- **Pontos que o implementador deve confirmar no código antes de tocar:** onde as rotas `/contacts` e as guardas `leitura`/`gestao` realmente moram (T5); o nome do teste de eventos do SGP existente (T4); se `contract_created_at` de `sgp_contacts` vem preenchido nas instalações (T3: se vier nulo, a regra "já era cliente" não se aplica e o operador decide).
- **Risco real:** o texto da descrição da fatura que identifica "mensalidade" varia por instalação do SGP; por isso é o ajuste `resellerInvoicePattern`, com padrão `/mensalidade/`.
