/**
 * "Falhou" sozinho não diz o motivo. A resposta da API já traz a razão
 * (`message`, do servidor ou, na falta dela, a frase por status); o aviso junta
 * as duas — "Não foi possível enviar o teste: Sua sessão expirou." — sem repetir
 * quando a razão é a própria frase.
 */
export function failureText(base: string, res?: { message?: string | null } | null): string {
  const frase = base.trim()
  const reason = typeof res?.message === 'string' ? res.message.trim() : ''
  if (!reason || reason === frase) return base
  return /[.:!?]$/.test(frase) ? `${frase} ${reason}` : `${frase}: ${reason}`
}
