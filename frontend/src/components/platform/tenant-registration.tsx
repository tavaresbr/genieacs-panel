'use client'

import { useRef, useState } from 'react'
import { platformAPI, type Tenant, type TenantBilling } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import {
  ADDRESS_FIELDS, CLASSE_LARGURA, CONTACT_FIELDS, IDENTITY_FIELDS, type BillingField
} from '@/components/billing-profile'
import { panelLink } from '@/lib/panel-link'
import { whatsappShareUrl } from '@/lib/whatsapp-share'
import {
  billingChanges, billingPayload, emptyRegistration, isValidCnpj, maskCep, maskCnpj, onlyDigits, slugFromName, suggestedName,
  withCepAddress,
  type RegistrationForm
} from '@/lib/tenant-registration'

interface Props {
  /** O provedor novo entra na lista da aba Provedores, que é da página. */
  onCreated: () => void
  onViewTenants: () => void
}

type Consulta =
  | { estado: 'idle' | 'checking' }
  | { estado: 'found'; nome: string }
  | { estado: 'failed'; motivo: string }

interface Criado {
  tenant: Tenant
  /** O convite do dono, quando um e-mail foi informado e o convite saiu. */
  convite: { link: string; emailed: boolean; fromThisAddress: boolean } | null
  /** Por que o convite não saiu — o provedor já existe de qualquer jeito. */
  conviteFalhou: string | null
}

/** Um provedor que já tem o CNPJ digitado, com o cadastro de hoje. */
interface Existente {
  id: number
  name: string
  slug: string
  billing: TenantBilling | null
}

/** O rótulo de cada campo do cadastro, para a tabela do que vai mudar. */
const ROTULOS = Object.fromEntries(
  [...IDENTITY_FIELDS, ...ADDRESS_FIELDS, ...CONTACT_FIELDS].map((campo) => [campo.chave, campo.label])
) as Record<keyof TenantBilling, BillingField['label']>

/** A razão social e a inscrição: o CNPJ tem campo próprio, no topo. */
const CAMPOS_EMPRESA = IDENTITY_FIELDS.filter((campo) => campo.chave !== 'taxId')

/**
 * O cadastro completo de um provedor, a partir do CNPJ.
 *
 * O formulário rápido da aba Provedores cria com subdomínio e nome, e o
 * cadastro fiscal ficava para o próprio provedor preencher depois — o que
 * deixava a primeira cobrança sem razão social nem endereço. Aqui quem opera
 * o console digita o CNPJ, a Receita preenche o resto, e o provedor nasce com
 * o cadastro, o painel e (se houver e-mail) o convite do dono.
 *
 * A consulta só SUGERE: tudo o que ela preenche continua editável, e sem ela
 * (Receita fora do ar, ISP sem CNPJ) o cadastro termina digitado à mão.
 *
 * Quando o CNPJ já é de um provedor, a tela oferece ATUALIZAR o cadastro dele
 * em vez de criar outro: mostra campo a campo o que mudaria (o gravado e o do
 * formulário) e só grava depois da confirmação.
 */
export function TenantRegistration({ onCreated, onViewTenants }: Props) {
  const { t } = useTranslation()
  const toast = useToast()

  const [form, setForm] = useState<RegistrationForm>(emptyRegistration)
  const [painel, setPainel] = useState({ name: '', slug: '' })
  const [ownerEmail, setOwnerEmail] = useState('')
  const [consulta, setConsulta] = useState<Consulta>({ estado: 'idle' })
  const [existentes, setExistentes] = useState<Existente[]>([])
  // De qual provedor a confirmação de atualização está aberta.
  const [atualizandoId, setAtualizandoId] = useState<number | null>(null)
  const [gravandoAtualizacao, setGravandoAtualizacao] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [criado, setCriado] = useState<Criado | null>(null)
  // Nome e subdomínio seguem a sugestão até alguém digitar neles.
  const mexeu = useRef({ name: false, slug: false })
  // A resposta de um CNPJ que já foi trocado na tela não pode preencher nada.
  const pedido = useRef(0)

  // O endereço do CEP. Número e complemento ficam: o CEP não os conhece.
  const [buscandoCep, setBuscandoCep] = useState(false)
  const pedidoCep = useRef(0)

  const cnpjDigitos = onlyDigits(form.taxId)
  const cnpjCompleto = cnpjDigitos.length === 14
  const cnpjValido = cnpjCompleto && isValidCnpj(cnpjDigitos)

  const mudar = (chave: keyof RegistrationForm, valor: string) => {
    setForm((atual) => ({ ...atual, [chave]: valor }))
  }

  const consultar = async (digitos: string) => {
    const meu = ++pedido.current
    setConsulta({ estado: 'checking' })
    setExistentes([])
    setAtualizandoId(null)
    const res = await platformAPI.lookupCnpj(digitos)
    if (meu !== pedido.current) return
    if (!res.success || !res.data) {
      setConsulta({ estado: 'failed', motivo: res.message || t('signup.taxIdLookupFailed') })
      return
    }
    const { existing, tradeName, taxId: _taxId, ...dados } = res.data
    setExistentes(existing ?? [])
    // Um CNPJ novo substitui o que o anterior preencheu, campo a campo; a
    // inscrição estadual não vem da Receita e fica como está.
    pedidoCep.current += 1
    setBuscandoCep(false)
    setForm((atual) => {
      const novo = { ...emptyRegistration(), taxId: atual.taxId, stateRegistration: atual.stateRegistration }
      for (const [chave, valor] of Object.entries(dados)) {
        if (chave in novo && typeof valor === 'string') novo[chave as keyof RegistrationForm] = valor
      }
      return novo
    })
    const nome = suggestedName({ tradeName, legalName: dados.legalName })
    setPainel((atual) => {
      const name = mexeu.current.name ? atual.name : nome
      return { name, slug: mexeu.current.slug ? atual.slug : slugFromName(name) }
    })
    setConsulta({ estado: 'found', nome: dados.legalName ?? '' })
  }

  const cepDigitos = onlyDigits(form.postalCode)

  const consultarCep = async (digitos: string) => {
    const meu = ++pedidoCep.current
    setBuscandoCep(true)
    try {
      const res = await platformAPI.lookupCep(digitos)
      // O CEP mudou (ou o CNPJ preencheu outro) enquanto a consulta voltava.
      if (meu !== pedidoCep.current) return
      if (!res.success || !res.data) {
        toast.error(res.message || t('settings.providerAddress.cepLookupFailed'))
        return
      }
      const dados = res.data
      setForm((atual) => withCepAddress(atual, dados))
      toast.success(t('settings.providerAddress.cepFilled'))
    } finally {
      if (meu === pedidoCep.current) setBuscandoCep(false)
    }
  }

  // Só o CEP DIGITADO consulta sozinho: o que o CNPJ preenche já veio com o
  // endereço, e consultar de novo trocaria a rua da Receita pela dos Correios.
  const mudarCep = (valor: string) => {
    const mascarado = maskCep(valor)
    const digitos = onlyDigits(mascarado)
    mudar('postalCode', mascarado)
    if (digitos === cepDigitos) return
    pedidoCep.current += 1
    setBuscandoCep(false)
    if (digitos.length === 8) void consultarCep(digitos)
  }

  const mudarCnpj = (valor: string) => {
    const mascarado = maskCnpj(valor)
    mudar('taxId', mascarado)
    const digitos = onlyDigits(mascarado)
    if (digitos === cnpjDigitos) return
    // Qualquer mudança invalida a consulta em curso e o aviso de duplicado.
    pedido.current += 1
    setExistentes([])
    setAtualizandoId(null)
    setConsulta({ estado: 'idle' })
    if (digitos.length === 14 && isValidCnpj(digitos)) void consultar(digitos)
  }

  const limpar = () => {
    pedido.current += 1
    mexeu.current = { name: false, slug: false }
    setForm(emptyRegistration())
    setPainel({ name: '', slug: '' })
    setOwnerEmail('')
    setConsulta({ estado: 'idle' })
    setExistentes([])
    setAtualizandoId(null)
    setCriado(null)
  }

  const name = painel.name.trim()
  const slug = painel.slug.trim()
  const email = ownerEmail.trim()
  const cnpjErrado = cnpjDigitos.length > 0 && !cnpjValido
  const podeSalvar = !salvando && name !== '' && slug !== '' && !cnpjErrado

  const salvar = async () => {
    if (!podeSalvar) return
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error(t('settings.operators.emailInvalid'))
      return
    }
    setSalvando(true)
    try {
      const billing = billingPayload(form)
      const res = await platformAPI.createTenant({ slug, name, ...(billing ? { billing } : {}) })
      if (!res.success || !res.data) {
        // 400 para o subdomínio ou o cadastro inválido, 409 para o subdomínio
        // tomado: o backend diz qual.
        toast.error(res.message || t('platform.saveFailed'))
        return
      }
      const { tenant } = res.data
      let convite: Criado['convite'] = null
      let conviteFalhou: string | null = null
      if (email) {
        // Depois do provedor, e não junto: o convite é do escopo dele, e uma
        // falha aqui não desfaz um provedor que já existe — a tela diz onde
        // refazer.
        const convidado = await platformAPI.inviteMember(tenant.id, { role: 'owner', email })
        if (convidado.success && convidado.data) {
          convite = {
            link: panelLink(convidado.data.url, convidado.data.token, '/invite'),
            emailed: convidado.data.emailed,
            fromThisAddress: !convidado.data.url
          }
        } else {
          conviteFalhou = convidado.message || t('invite.createFailed')
        }
      }
      setCriado({ tenant, convite, conviteFalhou })
      onCreated()
    } finally {
      setSalvando(false)
    }
  }

  const alvo = existentes.find((p) => p.id === atualizandoId) ?? null
  const mudancas = alvo ? billingChanges(form, alvo.billing) : []

  const atualizar = async () => {
    if (!alvo || !mudancas.length || gravandoAtualizacao) return
    setGravandoAtualizacao(true)
    try {
      // Exatamente o que a tabela mostrou, e nada além.
      const res = await platformAPI.updateTenantBilling(
        alvo.id, Object.fromEntries(mudancas.map((m) => [m.key, m.to]))
      )
      if (!res.success || !res.data) {
        toast.error(res.message || t('platform.saveFailed'))
        return
      }
      const gravado = res.data.billing
      setExistentes((lista) => lista.map((p) => (p.id === alvo.id ? { ...p, billing: gravado } : p)))
      setAtualizandoId(null)
      toast.success(t('platform.register.updated', { provider: alvo.name }))
      onCreated()
    } finally {
      setGravandoAtualizacao(false)
    }
  }

  const copiar = async (texto: string) => {
    try {
      await navigator.clipboard.writeText(texto)
      toast.success(t('common.copied'))
    } catch {
      // Sem área de transferência o link fica na tela para ser selecionado.
    }
  }

  if (criado) {
    return (
      <div className="modern-card p-5 sm:p-6">
        <h2 className="section-heading">{t('platform.register.created', { provider: criado.tenant.name })}</h2>
        <p className="mt-1 break-all font-mono text-sm text-muted-foreground">{criado.tenant.slug}</p>

        {criado.conviteFalhou && (
          <p className="mt-4 text-sm text-amber-600 dark:text-amber-400">
            {t('platform.register.inviteFailed', { reason: criado.conviteFalhou })}
          </p>
        )}

        {criado.convite && (
          <div className="mt-4 rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-3">
            <p className="text-sm font-medium text-foreground">
              {t(criado.convite.emailed ? 'invite.mintedEmailed' : 'invite.minted')}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">{t('invite.onceOnly')}</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                className="modern-input flex-1 font-mono text-xs"
                readOnly
                value={criado.convite.link}
                aria-label={t('invite.minted')}
              />
              <button
                type="button"
                className="modern-button-secondary shrink-0"
                onClick={() => void copiar(criado.convite!.link)}
              >
                <Icon name="copy" size={17} />
                {t('common.copy')}
              </button>
              <a
                href={whatsappShareUrl(null, t('platform.member.whatsappInvite', {
                  provider: criado.tenant.name,
                  url: criado.convite.link
                }))}
                target="_blank"
                rel="noopener noreferrer"
                className="modern-button shrink-0"
              >
                <Icon name="chat" size={17} />
                {t('platform.member.sendWhatsapp')}
              </a>
            </div>
            {criado.convite.fromThisAddress && (
              <p className="field-hint">{t('platform.linkFromThisAddress')}</p>
            )}
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button type="button" className="modern-button" onClick={onViewTenants}>
            <Icon name="building" size={17} />
            {t('platform.register.viewTenants')}
          </button>
          <button type="button" className="modern-button-secondary" onClick={limpar}>
            {t('platform.register.another')}
          </button>
        </div>
      </div>
    )
  }

  const campos = (lista: BillingField[]) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
      {lista.map(({ chave, label, hint, largura, maxLength, inputMode }) => (
        <div key={chave} className={CLASSE_LARGURA[largura]}>
          <label htmlFor={`register-${chave}`} className="field-label">{t(label)}</label>
          <input
            id={`register-${chave}`}
            className="modern-input w-full"
            value={form[chave] ?? ''}
            maxLength={maxLength}
            inputMode={inputMode}
            disabled={salvando}
            autoComplete="off"
            onChange={(e) => (chave === 'postalCode' ? mudarCep(e.target.value) : mudar(chave, e.target.value))}
          />
          {chave === 'postalCode' && (
            <button
              type="button"
              className="modern-button-secondary mt-2"
              disabled={cepDigitos.length !== 8 || buscandoCep || salvando}
              onClick={() => void consultarCep(cepDigitos)}
            >
              <Icon name={buscandoCep ? 'refresh' : 'search'} size={17} className={buscandoCep ? 'animate-spin' : ''} />
              {t(buscandoCep ? 'settings.providerAddress.cepLooking' : 'settings.providerAddress.cepFill')}
            </button>
          )}
          {hint && <p className="field-hint">{t(hint)}</p>}
        </div>
      ))}
    </div>
  )

  return (
    <form
      className="modern-card p-5 sm:p-6"
      onSubmit={(e) => { e.preventDefault(); void salvar() }}
      noValidate
    >
      <h2 className="section-heading">{t('platform.register.title')}</h2>
      <p className="section-description mb-5">{t('platform.register.description')}</p>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="sm:w-72">
          <label htmlFor="register-taxId" className="field-label">{t('platform.register.cnpj')}</label>
          <input
            id="register-taxId"
            className="modern-input w-full font-mono"
            value={form.taxId}
            inputMode="numeric"
            placeholder="00.000.000/0000-00"
            autoComplete="off"
            autoFocus
            disabled={salvando}
            aria-describedby="register-taxId-status"
            aria-invalid={cnpjErrado && cnpjCompleto ? true : undefined}
            onChange={(e) => mudarCnpj(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="modern-button-secondary shrink-0"
          disabled={!cnpjValido || consulta.estado === 'checking' || salvando}
          onClick={() => void consultar(cnpjDigitos)}
        >
          <Icon name={consulta.estado === 'checking' ? 'refresh' : 'search'} size={17} className={consulta.estado === 'checking' ? 'animate-spin' : ''} />
          {t('platform.register.lookup')}
        </button>
      </div>
      <p id="register-taxId-status" className="field-hint" aria-live="polite">
        {cnpjCompleto && !cnpjValido ? <span className="text-destructive">{t('signup.taxIdInvalid')}</span>
          : consulta.estado === 'checking' ? t('signup.slugChecking')
            : consulta.estado === 'found' ? <span className="text-emerald-600 dark:text-emerald-400">✓ {t('signup.taxIdFound', { name: consulta.nome })}</span>
              : consulta.estado === 'failed' ? <span className="text-amber-600 dark:text-amber-400">{consulta.motivo}</span>
                : t('platform.register.cnpjHint')}
      </p>
      {existentes.length > 0 && (
        <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3" role="status">
          <p className="text-sm text-amber-700 dark:text-amber-400">
            {t('platform.register.existing', {
              providers: existentes.map((p) => `${p.name} (${p.slug})`).join(', ')
            })}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {existentes.map((p) => (
              <button
                key={p.id}
                type="button"
                className="modern-button-secondary"
                aria-expanded={atualizandoId === p.id}
                disabled={salvando || gravandoAtualizacao}
                onClick={() => setAtualizandoId((atual) => (atual === p.id ? null : p.id))}
              >
                <Icon name="refresh" size={17} />
                {t('platform.register.update', { provider: p.name })}
              </button>
            ))}
          </div>

          {alvo && (
            <div className="mt-3 rounded-md border border-border bg-card p-3">
              <h3 className="text-sm font-semibold text-foreground">
                {t('platform.register.updateTitle', { provider: alvo.name })}
              </h3>
              {mudancas.length === 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  {t('platform.register.updateNone', { provider: alvo.name })}
                </p>
              ) : (
                <>
                  <p className="mt-1 text-sm text-muted-foreground">{t('platform.register.updateHint')}</p>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                          <th scope="col" className="py-1 pr-4 font-semibold">{t('platform.register.updateField')}</th>
                          <th scope="col" className="py-1 pr-4 font-semibold">{t('platform.register.updateCurrent')}</th>
                          <th scope="col" className="py-1 font-semibold">{t('platform.register.updateNew')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {mudancas.map((m) => (
                          <tr key={m.key} className="border-t border-border align-top">
                            <th scope="row" className="py-1.5 pr-4 font-medium text-foreground">{t(ROTULOS[m.key])}</th>
                            <td className="break-words py-1.5 pr-4 text-muted-foreground">
                              {m.from || t('platform.register.updateEmpty')}
                            </td>
                            <td className="break-words py-1.5 font-medium text-foreground">{m.to}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {mudancas.length > 0 && (
                  <button
                    type="button"
                    className="modern-button"
                    disabled={gravandoAtualizacao}
                    onClick={() => void atualizar()}
                  >
                    {gravandoAtualizacao ? t('common.saving') : t('platform.register.updateConfirm')}
                  </button>
                )}
                <button
                  type="button"
                  className="modern-button-secondary"
                  disabled={gravandoAtualizacao}
                  onClick={() => setAtualizandoId(null)}
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <fieldset className="mt-6">
        <legend className="mb-3 text-sm font-semibold text-foreground">{t('platform.register.sectionCompany')}</legend>
        {campos(CAMPOS_EMPRESA)}
      </fieldset>

      <fieldset className="mt-6">
        <legend className="mb-3 text-sm font-semibold text-foreground">{t('platform.register.sectionAddress')}</legend>
        {campos(ADDRESS_FIELDS)}
      </fieldset>

      <fieldset className="mt-6">
        <legend className="mb-3 text-sm font-semibold text-foreground">{t('platform.register.sectionContact')}</legend>
        {campos(CONTACT_FIELDS)}
      </fieldset>

      <fieldset className="mt-6">
        <legend className="mb-3 text-sm font-semibold text-foreground">{t('platform.register.sectionPanel')}</legend>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="register-name" className="field-label">{t('platform.name')}</label>
            <input
              id="register-name"
              className="modern-input w-full"
              value={painel.name}
              maxLength={128}
              disabled={salvando}
              autoComplete="off"
              onChange={(e) => {
                mexeu.current.name = true
                const valor = e.target.value
                setPainel((atual) => ({
                  name: valor,
                  slug: mexeu.current.slug ? atual.slug : slugFromName(valor)
                }))
              }}
            />
          </div>
          <div>
            <label htmlFor="register-slug" className="field-label">{t('platform.slug')}</label>
            <input
              id="register-slug"
              className="modern-input w-full font-mono"
              value={painel.slug}
              maxLength={63}
              disabled={salvando}
              autoComplete="off"
              // Minúsculo à digitação: o slug vira um hostname.
              onChange={(e) => {
                mexeu.current.slug = true
                const valor = e.target.value.toLowerCase()
                setPainel((atual) => ({ ...atual, slug: valor }))
              }}
            />
            <p className="field-hint">{t('platform.slugHint')}</p>
          </div>
        </div>
      </fieldset>

      <fieldset className="mt-6">
        <legend className="mb-3 text-sm font-semibold text-foreground">{t('platform.register.sectionOwner')}</legend>
        <div className="md:w-1/2">
          <label htmlFor="register-owner-email" className="field-label">{t('platform.register.ownerEmail')}</label>
          <input
            id="register-owner-email"
            type="email"
            className="modern-input w-full"
            value={ownerEmail}
            maxLength={160}
            disabled={salvando}
            autoComplete="off"
            placeholder={t('settings.operators.emailPlaceholder')}
            onChange={(e) => setOwnerEmail(e.target.value)}
          />
        </div>
        <p className="field-hint">{t('platform.register.ownerEmailHint')}</p>
      </fieldset>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <button type="submit" className="modern-button" disabled={!podeSalvar}>
          {salvando ? t('common.saving') : t('platform.register.submit')}
        </button>
        <button type="button" className="modern-button-secondary" disabled={salvando} onClick={limpar}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  )
}

export default TenantRegistration
