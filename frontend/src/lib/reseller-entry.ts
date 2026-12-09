/**
 * O que a revenda digitou no campo "Código do provedor", reduzido ao slug.
 *
 * Aceita o que a pessoa de fato cola: o código puro (`tavaresfibra`), com
 * maiúsculas ou espaço nas pontas, ou o endereço inteiro que recebeu
 * (`https://tavaresfibra.portal.tr69.com.br/…`) — nesse caso vale o primeiro
 * rótulo do host. Quem decide se o código existe é o servidor; aqui só se limpa.
 */
export function providerCodeFromInput(value: string): string {
  let text = String(value ?? '').trim().toLowerCase()
  if (!text) return ''
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  text = text.split(/[/?#]/)[0] ?? ''
  text = text.split(':')[0] ?? ''
  return (text.split('.')[0] ?? '').replace(/[^a-z0-9-]/g, '')
}

const STORAGE_KEY = 'tr69.resellerEntry.code'

/** O último código usado neste navegador, para a próxima visita já vir preenchida. */
export function rememberProviderCode(code: string) {
  try { window.localStorage.setItem(STORAGE_KEY, code) } catch { /* modo privado: sem lembrar */ }
}

export function recalledProviderCode(): string {
  try { return window.localStorage.getItem(STORAGE_KEY) ?? '' } catch { return '' }
}
