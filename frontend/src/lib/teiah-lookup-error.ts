import type { TranslationKey } from '@/lib/i18n'

/** Por que a TeiaH não respondeu à consulta do Novo cliente (o que o servidor diz em `teiahError`). */
export type TeiahLookupErrorCode = 'no_credit' | 'unauthorized' | 'unreachable' | 'timeout' | 'other'

/**
 * A frase do aviso para cada motivo. Sem isto a tela dizia "a TeiaH não trouxe
 * dados" também quando a TeiaH nem chegou a consultar (sem crédito, chave
 * recusada, fora do ar), e parecia que o CPF não existia.
 *
 * Função pura para ter teste: o vitest do projeto roda em `node`, sem DOM.
 */
export function teiahLookupErrorKey(code: TeiahLookupErrorCode | string): TranslationKey {
  switch (code) {
    case 'no_credit': return 'contacts.new.teiahNoCredit'
    case 'unauthorized': return 'contacts.new.teiahUnauthorized'
    case 'unreachable':
    case 'timeout': return 'contacts.new.teiahUnreachable'
    default: return 'contacts.new.teiahOther'
  }
}
