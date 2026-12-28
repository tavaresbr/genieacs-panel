import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  catalogSaveErrorKey,
  cityNameError,
  copyCityPlans,
  draftToPayload,
  finalCents,
  findOfferCity,
  formatBRL,
  normalizeCityName,
  parseReaisToCents,
  planErrors,
  planSubmitErrorKey,
  reaisInput,
  setFeatured,
  toDraft,
  type CatalogCity,
  type DraftCity,
  type OfferCity,
} from '@/lib/referral-plan-catalog'
import { AUDIT_ACTION_LABEL_KEYS } from '@/lib/audit-actions'
import ptBR from '@/lib/i18n/locales/pt-BR'
import en from '@/lib/i18n/locales/en'
import ar from '@/lib/i18n/locales/ar'

const ler = (caminho: string) => readFileSync(new URL(`../src/${caminho}`, import.meta.url), 'utf8')

describe('normalizeCityName', () => {
  it('ignora caixa, acento e espaços repetidos', () => {
    expect(normalizeCityName('  Canaã   dos Carajás ')).toBe('canaa dos carajas')
    expect(normalizeCityName('ITAITUBA')).toBe('itaituba')
    expect(normalizeCityName(null)).toBe('')
  })
})

describe('parseReaisToCents', () => {
  it('aceita vírgula, ponto decimal, milhar e R$', () => {
    expect(parseReaisToCents('99,90')).toBe(9990)
    expect(parseReaisToCents('99')).toBe(9900)
    expect(parseReaisToCents('99,9')).toBe(9990)
    expect(parseReaisToCents('1.234,50')).toBe(123450)
    expect(parseReaisToCents('R$ 79.90')).toBe(7990)
    expect(parseReaisToCents('0,00')).toBe(0)
  })
  it('é exato (sem float)', () => {
    expect(parseReaisToCents('19,99')).toBe(1999)
    expect(parseReaisToCents('0,29')).toBe(29)
    expect(parseReaisToCents('1,15')).toBe(115)
  })
  it('rejeita lixo, negativo, 3 casas e acima do teto', () => {
    for (const bad of ['', ' ', 'abc', '-5', '1,234', '1,2,3', '9,9a', '1e3', '10000,01']) {
      expect(parseReaisToCents(bad), bad).toBeNull()
    }
    expect(parseReaisToCents('10000,00')).toBe(1_000_000)
  })
})

describe('valores', () => {
  it('reaisInput e finalCents', () => {
    expect(reaisInput(9990)).toBe('99,90')
    expect(reaisInput(5)).toBe('0,05')
    expect(finalCents(9990, 1000)).toBe(8990)
    expect(finalCents(1000, 2000)).toBe(0)
  })
  it('formatBRL mostra reais e não lança com locale ruim', () => {
    expect(formatBRL(8990, 'pt-BR').replace(/\s/g, ' ')).toBe('R$ 89,90')
    expect(() => formatBRL(100, 'locale inválido!!')).not.toThrow()
  })
})

const city = (name: string, plans: Partial<DraftCity['plans'][number]>[] = []): DraftCity => ({
  name,
  plans: plans.map((p, i) => ({ planId: `p${i}`, label: `Plano ${i}`, description: '', price: '99,90', discount: '10,00', featured: false, ...p })),
})

describe('rascunho do painel', () => {
  it('toDraft converte centavos em reais digitáveis', () => {
    const cities: CatalogCity[] = [{ name: 'Itaituba', plans: [{ planId: '1', label: 'A', description: 'd', priceCents: 9990, discountCents: 1000, featured: true }] }]
    expect(toDraft(cities)[0].plans[0]).toMatchObject({ price: '99,90', discount: '10,00', featured: true })
  })
  it('valida nome, valor e desconto por campo', () => {
    expect(planErrors(city('x', [{}]).plans[0])).toEqual({})
    expect(planErrors(city('x', [{ label: ' ' }]).plans[0]).label).toBeTruthy()
    expect(planErrors(city('x', [{ price: '' }]).plans[0]).price).toBeTruthy()
    expect(planErrors(city('x', [{ discount: 'x' }]).plans[0]).discount).toBe('whatsapp.planCatalog.err.discount')
    expect(planErrors(city('x', [{ discount: '100,00' }]).plans[0]).discount).toBe('whatsapp.planCatalog.err.discountTooHigh')
    expect(planErrors(city('x', [{ discount: '' }]).plans[0])).toEqual({})
  })
  it('nome de cidade: vazio e duplicada (normalizada)', () => {
    const draft = [city('Santarém'), city('santarem'), city(' ')]
    expect(cityNameError(draft, 0)).toBe('whatsapp.planCatalog.err.cityDuplicate')
    expect(cityNameError(draft, 2)).toBe('whatsapp.planCatalog.err.cityName')
    expect(cityNameError([city('Itaituba')], 0)).toBeNull()
  })
  it('payload em centavos, com um destaque só por cidade; nulo se há erro', () => {
    const payload = draftToPayload([city('  Itaituba ', [{ featured: true }, { featured: true, discount: '' }])])
    expect(payload?.cities[0].name).toBe('Itaituba')
    expect(payload?.cities[0].plans.map((p) => p.featured)).toEqual([true, false])
    expect(payload?.cities[0].plans[0]).toMatchObject({ priceCents: 9990, discountCents: 1000 })
    expect(payload?.cities[0].plans[1].discountCents).toBe(0)
    expect(draftToPayload([city('A', [{ price: 'x' }])])).toBeNull()
  })
  it('setFeatured deixa um destaque; copyCityPlans substitui o destino sem alterar a origem', () => {
    const marked = setFeatured(city('A', [{}, {}]), 'p1', true)
    expect(marked.plans.map((p) => p.featured)).toEqual([false, true])
    expect(setFeatured(marked, 'p1', false).plans.some((p) => p.featured)).toBe(false)
    const draft = [city('A', [{}, {}]), city('B', [{ planId: 'zz' }])]
    const copied = copyCityPlans(draft, 0, 1)
    expect(copied[1].plans.map((p) => p.planId)).toEqual(['p0', 'p1'])
    expect(copied[1].plans[0]).not.toBe(copied[0].plans[0])
    expect(draft[1].plans).toHaveLength(1)
  })
})

describe('erros por código', () => {
  it('salvar e enviar viram chaves traduzíveis, e o resto é nulo', () => {
    expect(catalogSaveErrorKey('duplicate_city')).toBe('whatsapp.planCatalog.error.duplicate_city')
    expect(catalogSaveErrorKey('sgp_unavailable')).toBe('whatsapp.planCatalog.error.sgp_unavailable')
    expect(catalogSaveErrorKey('toString')).toBeNull()
    expect(planSubmitErrorKey('city_not_served')).toBe('portal.referral.error.cityNotServed')
    expect(planSubmitErrorKey('plan_not_available')).toBe('portal.referral.error.planNotAvailable')
    expect(planSubmitErrorKey('constructor')).toBeNull()
    expect(planSubmitErrorKey(undefined)).toBeNull()
  })
})

describe('findOfferCity', () => {
  const cities: OfferCity[] = [{ name: 'Canaã dos Carajás', plans: [] }, { name: 'Itaituba', plans: [] }]
  it('casa pela regra normalizada e devolve nulo fora do catálogo', () => {
    expect(findOfferCity(cities, 'canaa dos  carajas')?.name).toBe('Canaã dos Carajás')
    expect(findOfferCity(cities, 'Santarém')).toBeNull()
    expect(findOfferCity(cities, '  ')).toBeNull()
  })
})

describe('o painel (fonte)', () => {
  const fonte = ler('components/whatsapp/plan-catalog-settings.tsx')
  it('fica em Configurações, só edita com campaigns.manage e salva com um PUT', () => {
    expect(ler('components/whatsapp/resellers-panel.tsx')).toMatch(/<PlanCatalogSettings \/>/)
    expect(fonte).toMatch(/can\('campaigns\.manage'\)/)
    expect(fonte).toMatch(/whatsappAPI\.referralPlanCatalog\(\)/)
    expect(fonte).toMatch(/whatsappAPI\.saveReferralPlanCatalog\(payload\.cities\)/)
  })
  it('a11y: rótulos reais, erro em role=alert, foco no campo novo e confirmação ao remover', () => {
    expect(fonte).toMatch(/htmlFor="plan-catalog-new-city"/)
    expect(fonte).toMatch(/role="alert"/)
    expect(fonte).toMatch(/aria-invalid/)
    expect(fonte).toMatch(/confirmDialog\(t\('whatsapp\.planCatalog\.removeConfirm'/)
    expect(fonte).toMatch(/<caption className="sr-only">/)
  })
  it('não recarrega ao trocar de idioma, avisa ao sair com alterações e mostra os descartados', () => {
    expect(fonte).toMatch(/\}, \[\]\)\n\n {2}useEffect\(\(\) => \{ void load\(\) \}/)
    expect(fonte).toMatch(/beforeunload/)
    expect(fonte).toMatch(/dropped/)
    expect(fonte).toMatch(/aria-invalid="true"/)
  })
  it('sem HTML montado de texto', () => {
    expect(fonte).not.toMatch(/dangerouslySetInnerHTML|innerHTML/)
  })
  it('a API fala com as rotas do contrato', () => {
    const api = ler('lib/api.ts')
    expect(api).toMatch(/get<PlanCatalog>\('\/whatsapp\/referrals\/plan-catalog'\)/)
    expect(api).toMatch(/put<PlanCatalog>\('\/whatsapp\/referrals\/plan-catalog', \{ cities \}\)/)
  })
})

describe('o formulário público (fonte)', () => {
  const fonte = ler('pages/referral.tsx')
  it('com catálogo troca o select por cartões num radiogroup', () => {
    expect(fonte).toMatch(/role="radiogroup"/)
    expect(fonte).toMatch(/type="radio"/)
    expect(fonte).toMatch(/!hasCatalog && \(info\?\.signup\?\.plans\.length/)
    expect(fonte).toMatch(/findOfferCity\(catalogCities, city\)/)
  })
  it('mostra o aviso de cidade fora, desabilita o envio e manda só o plano da cidade', () => {
    expect(fonte).toMatch(/cityNotServed && cityConfirmed && \(/)
    expect(fonte).toMatch(/portal\.referral\.cityNotServed/)
    expect(fonte).toMatch(/catalogReady = !hasCatalog \|\| chosenPlan !== null/)
    expect(fonte).toMatch(/planId: effectivePlanId/)
    expect(fonte).toMatch(/portal\.referral\.planNeedCity/)
  })
  it('quadro "Você escolheu", riscado só com desconto, selo e erros do servidor', () => {
    expect(fonte).toMatch(/portal\.referral\.planChosen'/)
    expect(fonte).toMatch(/chosenPlan\.discountCents > 0/)
    expect(fonte).toMatch(/plan\.discountCents > 0 && \(\s*<s /)
    expect(fonte).toMatch(/portal\.referral\.planFeatured/)
    expect(fonte).toMatch(/planSubmitErrorKey\(res\.code\)/)
  })
  it('ajuda do botão, alerta só após blur/CEP e ids sem texto do servidor', () => {
    expect(fonte).toMatch(/referral-submit-plan-help/)
    expect(fonte).toMatch(/cityNotServed && cityConfirmed/)
    expect(fonte).toMatch(/onBlur=\{\(\) => setCityConfirmed\(true\)\}/)
    expect(fonte).toMatch(/referral-plan-desc-\$\{planIndex\}/)
    expect(fonte).not.toMatch(/referral-plan-desc-\$\{plan\.id\}/)
  })
  it('a página pública não usa toast nem monta HTML de texto', () => {
    expect(fonte).not.toMatch(/useToast/)
    expect(fonte).not.toMatch(/dangerouslySetInnerHTML|innerHTML/)
  })
})

describe('textos', () => {
  it('a ação de auditoria tem frase', () => {
    expect(AUDIT_ACTION_LABEL_KEYS['whatsapp.referral_plan_catalog_updated']).toBe('audit.action.whatsappReferralPlanCatalogUpdated')
    expect(ptBR['audit.action.whatsappReferralPlanCatalogUpdated']).toBeTruthy()
  })
  it('as chaves existem em pt-BR, en e ar, com os mesmos {marcadores}', () => {
    const keys = Object.keys(ptBR).filter((k) => k.startsWith('whatsapp.planCatalog.') || /^portal\.referral\.(planNeedCity|cityNotServed|planFeatured|planNormal|perMonth|planChosen|planChosenDiscount|error\.)/.test(k))
    expect(keys.length).toBeGreaterThan(50)
    const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join()
    for (const key of keys) {
      const k = key as keyof typeof ptBR
      expect(en[k], key).toBeTruthy()
      expect(ar[k], key).toBeTruthy()
      expect(vars(en[k]), key).toBe(vars(ptBR[k]))
    }
  })
  it('pt-BR tem as frases do desenho aprovado', () => {
    expect(ptBR['portal.referral.planChosen']).toBe('Você escolheu')
    expect(ptBR['portal.referral.cityNotServed']).toBe('Ainda não atendemos esta cidade pelo formulário. Fale com a revenda.')
    expect(ptBR['portal.referral.planNeedCity']).toBe('Informe o CEP para ver os planos da sua cidade')
    expect(ptBR['whatsapp.planCatalog.copy']).toBe('Copiar para outra cidade…')
  })
})
