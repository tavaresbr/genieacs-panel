/**
 * A força da senha do Wi-Fi, em 0–4, para a barrinha da tela "Meu Wi-Fi".
 * A regra de aceitar ou não é a do portal (8 a 63 caracteres ASCII visíveis);
 * isto só diz o quão boa a senha é, sem recusar nada.
 */
export type WifiStrength = 'empty' | 'short' | 'ok' | 'good' | 'strong'

export function wifiPasswordStrength(password: string): { level: 0 | 1 | 2 | 3 | 4; label: WifiStrength } {
  if (!password) return { level: 0, label: 'empty' }
  if (password.length < 8) return { level: 1, label: 'short' }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length
  let score = 2
  if (password.length >= 12) score += 1
  if (classes >= 3) score += 1
  // Uma letra só repetida não ganha pontos por tamanho.
  if (new Set(password).size <= 2) score = 2
  const level = Math.min(4, score) as 2 | 3 | 4
  return { level, label: level === 2 ? 'ok' : level === 3 ? 'good' : 'strong' }
}
