import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ATTACHMENT_ERROR_KEYS,
  ATTACHMENT_KINDS,
  EMPTY_ATTACHMENT_SLOTS,
  attachmentErrorKey,
  attachmentIds,
  cepDigits,
  fitWithin,
  headerFileName,
  maskCep,
  missingAttachment,
  registerClientLink,
  resizedFileName,
  shouldResize,
  submitAttachmentErrorKey,
} from '@/lib/referral-attachments'
import ptBR from '@/lib/i18n/locales/pt-BR'
import en from '@/lib/i18n/locales/en'
import ar from '@/lib/i18n/locales/ar'
import de from '@/lib/i18n/locales/de'
import { AUDIT_ACTION_LABEL_KEYS } from '@/lib/audit-actions'

const ler = (caminho: string) => readFileSync(new URL(`../src/${caminho}`, import.meta.url), 'utf8')

describe('link "Cadastrar cliente" da revenda', () => {
  it('acrescenta cadastro=1 ao link que já tem ?t=', () => {
    const href = registerClientLink('https://portal.exemplo.com/indique?t=abc123')
    const url = new URL(href as string)
    expect(url.searchParams.get('t')).toBe('abc123')
    expect(url.searchParams.get('cadastro')).toBe('1')
  })
  it('sem link ou link que não é URL, nada', () => {
    expect(registerClientLink(null)).toBeNull()
    expect(registerClientLink('')).toBeNull()
    expect(registerClientLink('não é url')).toBeNull()
  })
  it('o botão é um <a> em nova aba, só quando há link', () => {
    const fonte = ler('components/reseller-portal-tab.tsx')
    expect(fonte).toMatch(/registerClientLink\(data\.link\)/)
    expect(fonte).toMatch(/\{registerHref && \(/)
    expect(fonte).toMatch(/target="_blank" rel="noopener"/)
    expect(fonte).toMatch(/portal\.reseller\.link\.register'/)
  })
})

describe('CEP', () => {
  it('máscara 00000-000 e só dígitos', () => {
    expect(maskCep('68900123')).toBe('68900-123')
    expect(maskCep('68900-1234567')).toBe('68900-123')
    expect(maskCep('689')).toBe('689')
    expect(cepDigits('68.900-123')).toBe('68900123')
  })
  it('a página consulta o servidor, guarda contra resposta atrasada e leva o foco ao número', () => {
    const fonte = ler('pages/referral.tsx')
    expect(fonte).toMatch(/request<CepAddress>\(`\/cep\/\$\{digits\}`\)/)
    expect(fonte).toMatch(/ticket !== zipRun\.current/)
    expect(fonte).toMatch(/numberRef\.current\?\.focus\(\)/)
    expect(fonte).toMatch(/touched\.current\.has/)
  })
})

describe('anexos', () => {
  it('três tipos, cada um com frase; erro desconhecido cai na genérica', () => {
    expect(ATTACHMENT_KINDS).toEqual(['doc_front', 'doc_back', 'address_proof'])
    for (const code of Object.keys(ATTACHMENT_ERROR_KEYS)) {
      expect(attachmentErrorKey(code)).toBe(ATTACHMENT_ERROR_KEYS[code as keyof typeof ATTACHMENT_ERROR_KEYS])
    }
    expect(attachmentErrorKey('qualquer')).toBe('portal.referral.attach.error.generic')
    expect(attachmentErrorKey(undefined)).toBe('portal.referral.attach.error.generic')
    expect(attachmentErrorKey('__proto__')).toBe('portal.referral.attach.error.generic')
  })
  it('erros do envio final', () => {
    expect(submitAttachmentErrorKey('attachments_required')).toBe('portal.referral.attach.error.required')
    expect(submitAttachmentErrorKey('invalid_attachment')).toBe('portal.referral.attach.error.invalidAttachment')
    expect(submitAttachmentErrorKey('outro')).toBeNull()
  })
  it('o corpo do envio só sai com os três ids', () => {
    const file = (ref: number) => ({ ref: String(ref), fileName: 'a.jpg', size: 1, mime: 'image/jpeg', uploadedAt: 0 })
    expect(missingAttachment(EMPTY_ATTACHMENT_SLOTS)).toBe('doc_front')
    expect(attachmentIds({ ...EMPTY_ATTACHMENT_SLOTS, doc_front: file(1) })).toBeNull()
    const all = { doc_front: file(1), doc_back: file(2), address_proof: file(3) }
    expect(missingAttachment(all)).toBeNull()
    expect(attachmentIds(all)).toEqual({ docFront: '1', docBack: '2', addressProof: '3' })
  })
  it('reduz só imagem acima de 1,5 MB; lado maior 2000 px, sem ampliar', () => {
    expect(shouldResize({ type: 'image/jpeg', size: 2 * 1024 * 1024 })).toBe(true)
    expect(shouldResize({ type: 'image/jpeg', size: 1024 * 1024 })).toBe(false)
    expect(shouldResize({ type: 'application/pdf', size: 7 * 1024 * 1024 })).toBe(false)
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500 })
    expect(fitWithin(1000, 800)).toEqual({ width: 1000, height: 800 })
    expect(resizedFileName('RG frente.png')).toBe('RG frente.jpg')
  })
  it('o nome do cabeçalho vai codificado, sem perder acento, e cabe em 255', () => {
    expect(decodeURIComponent(headerFileName('comprovante João.pdf'))).toBe('comprovante João.pdf')
    expect(headerFileName('a'.repeat(400)).length).toBeLessThanOrEqual(255)
    expect(headerFileName('日本語'.repeat(50)).length).toBeLessThanOrEqual(255)
    expect(/^[\x20-\x7e]*$/.test(headerFileName('日本語.jpg'))).toBe(true)
  })
  it('upload_busy tem frase; o envio final manda as refs (strings)', () => {
    expect(attachmentErrorKey('upload_busy')).toBe('portal.referral.attach.error.busy')
    const file = (ref: string) => ({ ref, fileName: 'a.jpg', size: 1, mime: 'image/jpeg', uploadedAt: 0 })
    expect(attachmentIds({ doc_front: file('a'), doc_back: file('b'), address_proof: file('c') })).toEqual({ docFront: 'a', docBack: 'b', addressProof: 'c' })
  })
})

describe('página pública de indicação', () => {
  const pagina = ler('pages/referral.tsx')
  const campo = ler('components/referral-attachment-field.tsx')

  it('não usa useToast (sem provedor do painel)', () => {
    expect(pagina).not.toMatch(/useToast/)
    expect(campo).not.toMatch(/useToast/)
  })
  it('cadastro=1 liga o cadastro completo e o envio carrega os ids dos anexos', () => {
    expect(pagina).toMatch(/get\('cadastro'\) === '1'/)
    expect(pagina).toMatch(/const fullMode = cadastro \|\|/)
    expect(pagina).toMatch(/attachments: ids/)
  })
  it('Enviar fica desabilitado sem anexo, com envio em andamento ou sem aceite', () => {
    expect(pagina).toMatch(/!sending && !anyUploading && \(!fullMode \|\| \(!attachmentsMissing && consent && catalogReady\)\)/)
    expect(pagina).toMatch(/disabled=\{!canSubmit\}/)
  })
  it('invalid_attachment limpa os anexos; erros em role="alert"', () => {
    expect(pagina).toMatch(/invalid_attachment'\) setAttachments\(EMPTY_ATTACHMENT_SLOTS\)/)
    expect(pagina).toMatch(/role="alert"/)
    expect(campo).toMatch(/role="alert"/)
  })
  it('o upload tem timeout de 60 s, cancelamento e trava anti-duplo-envio', () => {
    expect(campo).toMatch(/UPLOAD_TIMEOUT_MS = 60_000/)
    expect(campo).toMatch(/new AbortController\(\)/)
    expect(campo).toMatch(/portal\.referral\.attach\.cancel/)
    expect(campo).not.toMatch(/disabled=\{busy\}/)
    expect(campo).toMatch(/fillStyle = '#fff'/)
    expect(campo).toMatch(/resizeWidth: width/)
    expect(pagina).toMatch(/sendingRef\.current/)
    expect(pagina).toMatch(/active\.id === 'referral-zip'/)
    expect(pagina).toMatch(/fullMode && !consent && !attachmentsMissing \? 'referral-submit-help'/)
    expect(pagina).toMatch(/onChange=\{\(\) => error && setError\(''\)\}/)
  })
  it('o campo envia o arquivo cru, com o token só quando existe, e tem label de verdade', () => {
    expect(campo).toMatch(/\/api\/customer\/referral\/attachments\?/)
    expect(campo).toMatch(/if \(token\) query\.set\('t', token\)/)
    expect(campo).toMatch(/'X-File-Name'/)
    expect(campo).toMatch(/body: file/)
    expect(campo).toMatch(/htmlFor=\{inputId\}/)
    expect(campo).toMatch(/accept="image\/\*,application\/pdf"/)
  })
})

describe('painel: anexos da indicação', () => {
  const painel = ler('components/whatsapp/referrals-panel.tsx')
  it('baixa como blob autenticado, abre em nova aba e revoga a URL', () => {
    expect(painel).toMatch(/whatsappAPI\.referralAttachmentFile\(referralId, attachment\.id\)/)
    expect(painel).toMatch(/URL\.createObjectURL/)
    expect(painel).toMatch(/URL\.revokeObjectURL/)
    expect(painel).toMatch(/30 \* 60 \* 1000/)
    expect(painel).toMatch(/popup_blocked/)
    expect(ler('lib/api.ts')).toMatch(/\/whatsapp\/referrals\/\$\{referralId\}\/attachments\/\$\{attachmentId\}/)
  })
  it('"Ver" só para quem pode gerir campanhas; sem anexos mostra aviso discreto', () => {
    expect(painel).toMatch(/canView=\{canManage\}/)
    expect(painel).toMatch(/referral-no-attachments/)
  })
  it('a auditoria da consulta tem frase', () => {
    expect(AUDIT_ACTION_LABEL_KEYS['whatsapp.referral_attachment_viewed']).toBe('audit.action.whatsappReferralAttachmentViewed')
  })
})

describe('textos novos', () => {
  const chaves = [
    'portal.referral.cadastroTitle', 'portal.referral.zipLooking', 'portal.referral.zipNotFound',
    'portal.referral.attach.docFront', 'portal.referral.attach.lgpd', 'portal.referral.attach.error.invalidAttachment',
    'portal.reseller.link.register', 'whatsapp.referral.attachments.view', 'audit.action.whatsappReferralAttachmentViewed',
  ] as const
  it('existem em pt-BR, en, de e nos que caem em inglês', () => {
    for (const chave of chaves) {
      for (const dicionario of [ptBR, en, ar, de] as Record<string, string>[]) expect(dicionario[chave], chave).toBeTruthy()
    }
    expect((ptBR as Record<string, string>)['portal.referral.zipNotFound']).toBe('Não encontramos esse CEP, preencha o endereço')
  })
})
