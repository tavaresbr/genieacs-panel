/** Porta do painel web embutido nos equipamentos (ONT/roteador). */
const DEVICE_PANEL_PORT = 8080

/**
 * Endereço do painel do equipamento, a partir do IP que ele informou.
 *
 * Só aceita IPv4 puro (4 octetos de 0 a 255): o valor vem do equipamento e
 * vira `href`, então qualquer texto, `@`, `/` ou espaço no meio é recusado em
 * vez de montar um link para outro destino. Faixas que nunca são o painel de
 * uma CPE também ficam sem link (0/8, loopback, link-local, multicast,
 * reservada e broadcast); privadas e CGNAT valem.
 */
export function deviceAccessUrl(ip: string | null | undefined): string | null {
  if (typeof ip !== 'string') return null
  const value = ip.trim()
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  if (octets.some((octet) => octet > 255)) return null
  const [a, b] = octets
  if (a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224) return null
  return `http://${octets.join('.')}:${DEVICE_PANEL_PORT}`
}
