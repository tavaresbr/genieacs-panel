import { beforeEach, describe, expect, it } from 'vitest'
import { playExclusive, stoppedPlaying, type Pausable } from '@/lib/exclusive-audio'

const player = () => {
  const p = { paused: 0, pause() { this.paused += 1 } }
  return p as Pausable & { paused: number }
}

describe('um áudio por vez', () => {
  beforeEach(() => {
    // Zera o "atual" entre testes: um player qualquer que para.
    const limpa = player()
    playExclusive(limpa)
    stoppedPlaying(limpa)
  })

  it('o segundo áudio pausa o primeiro', () => {
    const a = player()
    const b = player()
    playExclusive(a)
    playExclusive(b)
    expect(a.paused).toBe(1)
    expect(b.paused).toBe(0)
  })

  it('o mesmo áudio voltando a tocar não se pausa', () => {
    const a = player()
    playExclusive(a)
    playExclusive(a)
    expect(a.paused).toBe(0)
  })

  it('quem já parou não é pausado de novo', () => {
    const a = player()
    const b = player()
    playExclusive(a)
    stoppedPlaying(a)
    playExclusive(b)
    expect(a.paused).toBe(0)
  })

  it('o que parou depois de outro assumir não apaga o atual', () => {
    const a = player()
    const b = player()
    playExclusive(a)
    playExclusive(b)
    stoppedPlaying(a)
    const c = player()
    playExclusive(c)
    expect(b.paused).toBe(1)
  })
})
