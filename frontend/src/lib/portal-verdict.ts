import { rxBand } from '@/lib/rx-signal'

/**
 * O veredito do topo do portal do assinante, em uma frase que quem não é
 * técnico entende. Offline vence tudo; sinal fraco ou crítico vira "fraco";
 * sem leitura de sinal, com o equipamento ligado, não alarma ninguém.
 */
export type PortalVerdict = 'ok' | 'weak' | 'offline'

export function portalVerdict(status: string | null | undefined, rxPower: unknown): PortalVerdict {
  if (status === 'offline') return 'offline'
  const band = rxBand(rxPower)
  if (band === 'poor' || band === 'danger') return 'weak'
  return 'ok'
}
