import { describe, expect, it } from 'vitest'
import { escapeShouldClose, nextTabIndex } from '@/lib/use-dialog-focus'

describe('foco das janelas', () => {
  it('Tab dá a volta nas pontas e deixa o meio ao navegador', () => {
    expect(nextTabIndex(2, 3, false)).toBe(0)
    expect(nextTabIndex(0, 3, true)).toBe(2)
    expect(nextTabIndex(1, 3, false)).toBeNull()
    expect(nextTabIndex(1, 3, true)).toBeNull()
    expect(nextTabIndex(-1, 3, false)).toBe(0)
    expect(nextTabIndex(-1, 3, true)).toBe(2)
    expect(nextTabIndex(0, 0, false)).toBeNull()
  })

  it('Esc não fecha com texto digitado, evento já tratado ou dentro de um select', () => {
    expect(escapeShouldClose({ defaultPrevented: false }, { tagName: 'DIV' }, false)).toBe(true)
    expect(escapeShouldClose({ defaultPrevented: true }, { tagName: 'DIV' }, false)).toBe(false)
    expect(escapeShouldClose({ defaultPrevented: false }, { tagName: 'SELECT' }, false)).toBe(false)
    expect(escapeShouldClose({ defaultPrevented: false }, { tagName: 'TEXTAREA' }, true)).toBe(false)
    expect(escapeShouldClose({ defaultPrevented: false }, null, false)).toBe(true)
  })
})
