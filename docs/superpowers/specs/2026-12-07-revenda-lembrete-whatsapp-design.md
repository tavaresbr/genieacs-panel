# Revenda: lembrete ao cliente atrasado (fase 2)

Data: 2026-12-07. Status: aprovado pelo dono ("sai na hora, siga com a sua escolha").
Complementa `2026-12-07-programa-de-indicacao-design.md` (fase 2).

## Intenção
A revenda vê no portal um cliente atrasado e toca em **Lembrar cliente**. O cliente recebe
na hora uma mensagem de WhatsApp, enviada pelo número do provedor, com um **modelo do
provedor**. A revenda nunca vê nem digita telefone, nem escreve o texto.

## Decisões (do dono)
- A mensagem **sai na hora**, sem aprovação do operador.

## Minhas escolhas (para conferência)
- **Modelo:** novo ajuste `resellerReminderTemplateId` (modelo ativo de `wa_templates`),
  escolhido no cartão de padrões da aba Revendas. Sem modelo escolhido, o botão não aparece.
  Variáveis: as da régua (`variaveisDeCobranca`: nome, valor, vencimento…). Modelo incompleto é recusado.
- **Quem pode:** revenda ativa, vínculo dentro da janela, cliente atrasado (fatura em aberto vencida, lida do SGP na hora).
- **Limites:** no máximo 1 lembrete a cada **7 dias** por vínculo; não sai se a régua automática
  cobrou esse contrato nos últimos **3 dias**; respeita o não-perturbe do cliente (`WaOptOut`, finalidade
  billing) e a janela de horário da régua (quando configurada). A resposta ao cliente que recusou é genérica
  ("não foi possível enviar"), para não revelar a escolha dele.
- **Sem duplicidade:** linha em `reseller_reminders` gravada ANTES de enfileirar; índice único
  `(tenant, link, invoice_key, seq)` com `seq` = quantos lembretes aquela fatura já teve, então dois toques
  simultâneos não mandam duas mensagens.
- **Privacidade:** o portal passa a devolver, por vínculo, um `id` (do próprio vínculo da revenda, validado
  no servidor), `canRemind` e `nextRemindAt`. Telefone e contrato continuam fora da resposta.
- **Fila e envio:** reaproveita `WaDunningService.enqueue` (fila de saída com teto e novas tentativas).
- **Trilha:** cada envio fica em `reseller_reminders` (e aparece como nota na conversa do cliente, como a régua).

## Fora do escopo
Texto livre da revenda, resposta do cliente para a revenda, lembretes em lote, aprovação do operador.
