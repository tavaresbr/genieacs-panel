/**
 * As decisões do envio na conversa que não dependem de tela: para qual
 * conversa o lote vai, o rascunho que cada conversa guarda e a chave de
 * idempotência (`clientToken`) de cada item.
 */

/**
 * O lote para? Para quando a conversa aberta deixou de ser a que começou o
 * envio: o resto (anexos e legenda) não pode sair sem o atendente ver para
 * quem, e muito menos cair na conversa que ele abriu depois.
 */
export function batchShouldStop(sendingTo: number, openNow: number | null, boxOnScreen = true): boolean {
  // A caixa que começou o lote saiu da tela (o atendente foi a outra conversa
  // e voltou, ou a tela foi remontada): a caixa nova não mostra este lote, e
  // continuar enviando às cegas é o atendente reanexar e duplicar.
  return !boxOnScreen || openNow !== sendingTo
}

/**
 * O que a caixa devolve como rascunho ao sair da tela. O texto que está em
 * voo (num envio em curso) NÃO é rascunho: ele vai sair, e guardá-lo seria a
 * caixa nova nascer com o que já foi enviado. Só se o envio falhar depois é
 * que quem enviava grava o rascunho.
 */
export function draftOnLeave(text: string, isNote: boolean, flying: string | null): ComposerDraft {
  if (flying !== null && text.trim() === flying) return { text: '', isNote: false }
  return { text, isNote }
}

/** O que a caixa de uma conversa tinha quando o atendente saiu dela. */
export interface ComposerDraft {
  text: string
  /** Texto escrito como nota interna volta como nota: não pode virar resposta ao cliente. */
  isNote: boolean
}

/**
 * O rascunho de texto de cada conversa, em memória. Só o texto (e se era
 * nota): anexo e gravação não atravessam conversas.
 */
export interface DraftStore {
  /** Guarda o que a caixa tinha; caixa vazia em modo resposta apaga o rascunho (o modo nota ligado fica). */
  save(conversationId: number, text: string, isNote?: boolean): void
  /** O rascunho da conversa, sem tirá-lo do mapa (a caixa o devolve ao sair). */
  read(conversationId: number): ComposerDraft | null
  size(): number
}

export function createDraftStore(): DraftStore {
  const drafts = new Map<number, ComposerDraft>()
  return {
    save(conversationId, text, isNote = false) {
      if (text.trim().length === 0 && !isNote) drafts.delete(conversationId)
      else drafts.set(conversationId, { text: text.trim().length === 0 ? '' : text, isNote })
    },
    read(conversationId) {
      return drafts.get(conversationId) ?? null
    },
    size() {
      return drafts.size
    }
  }
}

/** Um identificador novo; `randomUUID` só existe em contexto seguro (HTTPS). */
export function newClientToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // cai no gerador simples abaixo
  }
  return `ct-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`
}

/**
 * O que identifica um item a enviar: o arquivo (pelo id dele na caixa), o
 * texto que vai junto e se é nota. Mudou o texto, é outra mensagem.
 */
export function sendItemKey(step: { body: string; fileId: number | null; isNote: boolean }): string {
  return `${step.fileId ?? 'text'}|${step.isNote ? 'n' : 'r'}|${step.body}`
}

/** O começo da chave de um item que é só texto (sem arquivo). */
export const TEXT_ITEM_PREFIX = 'text|'

/**
 * Os `clientToken` dos itens que ainda não têm envio confirmado. Reenviar o
 * MESMO item depois de uma falha reusa o token, e o servidor devolve a
 * mensagem que já gravou em vez de gravar outra. Confirmado o envio, o token
 * é esquecido: a mesma frase digitada de novo é uma mensagem nova.
 */
export interface ClientTokens {
  tokenFor(key: string): string
  confirm(key: string): void
  /**
   * A mensagem deste token apareceu no fio: o envio está confirmado, por mais
   * que a resposta dele tenha se perdido.
   */
  confirmToken(token: string): void
  /**
   * Esquece os pendentes cuja chave começa assim. É o que acontece com os de
   * TEXTO quando o atendente edita a caixa: um reenvio de verdade não passa
   * por redigitar, então a mesma frase digitada de novo é mensagem nova — e
   * não pode ser engolida por um token velho que o servidor já conhece.
   */
  forgetPrefix(prefix: string): void
}

export function createClientTokens(make: () => string = newClientToken): ClientTokens {
  const pending = new Map<string, string>()
  return {
    tokenFor(key) {
      const held = pending.get(key)
      if (held) return held
      const token = make()
      pending.set(key, token)
      return token
    },
    confirm(key) {
      pending.delete(key)
    },
    confirmToken(token) {
      for (const [key, held] of pending) if (held === token) pending.delete(key)
    },
    forgetPrefix(prefix) {
      for (const key of pending.keys()) if (key.startsWith(prefix)) pending.delete(key)
    }
  }
}

/**
 * O envio ficou sem confirmação? Rede cortada, prazo estourado ou resposta que
 * não é a do painel (um 502 do proxy): o servidor PODE ter gravado a
 * mensagem. Uma recusa com código, ou um 4xx, é resposta de verdade: não saiu.
 */
export function sendOutcomeUnknown(res: { success: boolean; data?: unknown; code?: string; status?: number } | null): boolean {
  if (res === null) return true
  if (res.success) return !res.data
  if (res.status === undefined) return !res.code
  return res.status >= 500 && !res.code
}

/** A mensagem que o servidor gravou para este `clientToken`, se ela está no fio recarregado. */
export function findByClientToken<M extends { clientToken?: string | null }>(messages: readonly M[], token: string | undefined): M | null {
  if (!token) return null
  return messages.find((message) => message.clientToken === token) ?? null
}
