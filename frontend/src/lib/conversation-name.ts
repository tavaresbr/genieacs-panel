/**
 * O nome que o botão "copiar nome do cliente" leva: o mesmo que o cabeçalho da
 * conversa mostra quando há um nome de verdade (o do grupo, o do cadastro ou o
 * que o cliente pôs no WhatsApp). Sem nome nenhum o título vira o telefone
 * mascarado ou `#id`, e copiar isso como "nome" não ajuda ninguém: devolve null
 * e o botão nem aparece.
 *
 * Função pura para ter teste: o vitest do projeto roda em `node`, sem DOM.
 */
export function nameToCopy(conversation: { isGroup?: boolean; groupName?: string | null; clientName?: string | null; pushName?: string | null }): string | null {
  const name = (conversation.isGroup ? conversation.groupName : null) || conversation.clientName || conversation.pushName || ''
  const clean = name.replace(/\s+/g, ' ').trim()
  return clean || null
}
