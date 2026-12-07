# Revenda: lembrete ao cliente atrasado — plano

Spec: `docs/superpowers/specs/2026-12-07-revenda-lembrete-whatsapp-design.md` (e a do programa de indicação).

## Global Constraints
- Padrões do repositório: `tdb`/`tinsert` (isolamento por provedor), tabela nova em `SCOPED_TABLES`
  (`config/tenantScope.js`) e `config/retention.js`, migração apensada em `config/migrations.js`
  (idempotente), i18n em TODOS os locales (pt-BR e en reais), testes `node --test` e vitest.
- Logs com valores do usuário passam por `logSafe` (CodeQL). Inserts nos testes: `insertReturningId`
  (portável) e datas dentro do limite do TIMESTAMP do MySQL (antes de 2038).
- O painel nunca devolve telefone nem contrato do cliente à revenda. Nada escreve no SGP.
- `backend`: `npm test` e `npm run check`; `frontend`: `npx vitest run`, `npm run lint`, `npm run typecheck`, `npm run build`.

## Task 1: Backend do lembrete
Migração `0162_reseller_reminders` (tabela `reseller_reminders`: id, tenant_id, reseller_id, link_id,
contract, invoice_key, seq, template_id, message_id, status queued|skipped, reason, created_at;
único (tenant_id, link_id, invoice_key, seq); índice (tenant_id, link_id, created_at)); retenção
(registro financeiro/operacional, descrever no `retention.js` e regerar `docs/lgpd-inventario-de-dados.md`).
`services/resellerReminderService.js`: `remind({ resellerId, linkId })` com as regras do spec
(ordem das recusas, códigos 409: `no_template`, `not_late`, `too_soon` com `nextRemindAt`,
`dunning_recent`, `outside_hours`, `cannot_send` para opt-out/sem telefone/modelo incompleto/sem conta);
lê a fatura em aberto vencida do SGP na hora; claim antes de enfileirar; `canRemind`/`nextRemindAt`
para o portal. Ajuste `resellerReminderTemplateId` em `resellerService` (leitura/gravação dos padrões,
validando que é modelo ativo) e rota. Portal: `resellerPortalService` devolve `id`, `canRemind`,
`nextRemindAt` por vínculo; `POST /api/customer/reseller/remind` em `customerPortal` (sessão do cliente;
o vínculo precisa pertencer à revenda da sessão). Testes cobrindo cada recusa, o limite de 7 dias, a
trava da régua, a corrida de dois toques, opt-out, isolamento entre provedores e que a resposta não vaza telefone/contrato.

## Task 2: Frontend e documentação
Portal (`reseller-portal-tab.tsx` + `customer-portal.tsx`): botão "Lembrar cliente" nas linhas
atrasadas com `canRemind`, estado "Lembrete enviado · próximo em N dias", tratamento dos 409 com
mensagens claras e i18n (13 locales, pt-BR/en reais). Aba Revendas: seletor do modelo de lembrete no
cartão de padrões. Testes (helpers puros). `docs/mapa-do-painel.md`: botão, limites, ajuste do modelo.
