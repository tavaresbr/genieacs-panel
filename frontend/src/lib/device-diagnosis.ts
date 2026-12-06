import { rxBand } from '@/lib/rx-signal'

/**
 * O diagnóstico automático do detalhe do equipamento: o que olhar primeiro,
 * em frases de quem atende. Só lê o que a tela já tem (último inform, sinal,
 * temperatura e estado da WAN) — nada novo no servidor.
 */
export type DiagnosisKey = 'offline' | 'rxCritical' | 'rxWeak' | 'wanDown' | 'hot' | 'allGood'
export type DiagnosisTone = 'danger' | 'warning' | 'success'
export interface Diagnosis { key: DiagnosisKey; tone: DiagnosisTone }

/** Sem inform há mais que isto, o equipamento é dado como sem contato. */
export const OFFLINE_AFTER_MS = 60 * 60 * 1000
/** Acima disto (°C) o equipamento está quente demais. */
export const HOT_ABOVE_C = 70

export interface DiagnosisInput {
  lastInform: string | null | undefined
  rxPower: unknown
  temperature: unknown
  /** `Connected`, `Disconnected`… como o equipamento informa; `null` se não há WAN. */
  wanStatus: string | null | undefined
  now?: number
}

export function diagnoseDevice({ lastInform, rxPower, temperature, wanStatus, now = Date.now() }: DiagnosisInput): Diagnosis[] {
  const quando = lastInform ? new Date(lastInform).getTime() : NaN
  // Sem data nenhuma não dá para afirmar que caiu: não alarma.
  if (Number.isFinite(quando) && now - quando > OFFLINE_AFTER_MS) {
    // As leituras de um equipamento sem contato são velhas: só o que importa.
    return [{ key: 'offline', tone: 'danger' }]
  }
  const found: Diagnosis[] = []
  const band = rxBand(rxPower)
  if (band === 'danger') found.push({ key: 'rxCritical', tone: 'danger' })
  else if (band === 'poor') found.push({ key: 'rxWeak', tone: 'warning' })
  if (wanStatus && wanStatus.toLowerCase() === 'disconnected') found.push({ key: 'wanDown', tone: 'warning' })
  const temp = typeof temperature === 'string' && temperature.trim() === '' ? NaN : Number(temperature)
  if (Number.isFinite(temp) && temp > HOT_ABOVE_C) found.push({ key: 'hot', tone: 'warning' })
  return found.length ? found : [{ key: 'allGood', tone: 'success' }]
}
