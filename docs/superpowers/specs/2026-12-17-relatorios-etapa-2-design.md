# Relatórios — etapa 2 (7 relatórios)

Continua `2026-12-16-menu-relatorios-design.md`: mesmo padrão (rota → controlador → serviço em
`services/reports/`, `reports.read`, CSV com `toCsvWith`, exportação na trilha).

## Escopo aprovado
Offline há dias · Modelos e firmwares · Trocas de aparelho · Clientes sem equipamento ·
Novos e cancelamentos · Quedas e incidentes. ("Clientes sem equipamento" cobre os dois
sentidos — contrato ativo sem ONT, e ONT presa a contrato cancelado.)

Correção de contagem: a proposta falou em "7", mas a lista tem **6** relatórios (3 de equipamentos,
2 de clientes, 1 de rede). O usuário aprovou "os 7" referindo-se a essa lista; entregam-se os 6.

## Fora (por limite dos dados, já combinado)
Recebimentos, Previsão de receita, Régua de cobrança, NPS de assinante.

## Decisões minhas (o plano não as fixou)
- **Offline**: `?days=` (padrão 7, 1–365). Aparelho que nunca informou entra no fim, como "nunca visto".
- **Modelos e firmwares**: "desatualizado" = firmware diferente do mais comum DAQUELE modelo
  (o painel não conhece o firmware "oficial"); o texto da tela diz isso.
- **Trocas**: `?days=` (padrão 90) sobre `device_swaps.occurred_at`.
- **Sem equipamento**: "ativo" = `sgp_contacts.state = 'active'`; "ONT em contrato cancelado" =
  `sgp_links` cujo contrato tem `state = 'cancelled'`.
- **Novos e cancelamentos**: `?months=` (padrão 12, 1–36), por mês de `contract_created_at` /
  `contract_cancelled_at` (texto do SGP, lido em `AAAA-MM-DD` ou `DD/MM/AAAA`); motivos vêm de `status_reason`.
- **Quedas**: `?days=` (padrão 30) sobre `outage_incidents.started_at`; incidente aberto não entra na média
  de duração; aparelhos afetados = linhas de `outage_incident_devices`.
- Teto de 20 000 linhas na planilha, como na etapa 1.
