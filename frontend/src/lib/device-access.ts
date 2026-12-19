/** Porta do painel web embutido nos equipamentos (ONT/roteador). */
const DEVICE_PANEL_PORT = 8080

/**
 * Endereço do painel do equipamento, a partir do IP que ele informou.
 *
 * Só aceita IPv4 puro (4 octetos de 0 a 255, sem 0.0.0.0): o valor vem do
 * equipamento e vira `href`, então qualquer texto, `@`, `/` ou espaço no meio
 * é recusado em vez de montar um link para outro destino.
 */
export function deviceAccessUrl(ip: string | null | undefined): string | null {
  if (typeof ip !== 'string') return null
  const value = ip.trim()
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  if (octets.some((octet) => octet > 255)) return null
  if (octets.every((octet) => octet === 0)) return null
  return `http://${octets.join('.')}:${DEVICE_PANEL_PORT}`
}
