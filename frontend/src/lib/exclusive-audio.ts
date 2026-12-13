/**
 * Um áudio por vez. O cliente manda vários áudios seguidos e cada um é um
 * `<audio>` próprio: começar o segundo com o primeiro ainda tocando deixava as
 * duas vozes juntas. Quem começa a tocar pausa o que estava tocando.
 *
 * O "que está tocando" é um só por página (nível do módulo): os players das
 * mensagens e o do rascunho do compositor entram na mesma regra.
 * `Pausável` é só o que precisamos do elemento, para a função ter teste (o
 * vitest do projeto roda em `node`, sem DOM).
 */
export interface Pausable { pause: () => void }

let current: Pausable | null = null

/** Chamado quando `next` começa a tocar: pausa o anterior e passa a ser o atual. */
export function playExclusive(next: Pausable): void {
  if (current && current !== next) current.pause()
  current = next
}

/** Chamado quando `ended` pausa ou termina: se era o atual, ninguém está tocando. */
export function stoppedPlaying(ended: Pausable): void {
  if (current === ended) current = null
}
