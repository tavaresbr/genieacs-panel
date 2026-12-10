'use client'

import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { NewContactModal, type NewContactInitial, type NewContactReferral } from '@/components/whatsapp/new-contact-modal'
import { Icon } from '@/components/ui/icon'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'
import { whatsappAPI } from '@/lib/api'
import { referralToInitial } from '@/lib/referrals'

/**
 * "Novo cliente" as a page of its own: the same form the windows open, but
 * with an address of its own, so it can be bookmarked and sent to the team.
 *
 * `?pedido=<id>` opens it from the referral queue: the request's data fills the
 * form, and creating the client confirms the referral.
 */
export default function ContactNewPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { can } = useAuth()
  const [params] = useSearchParams()
  const requestId = Number(params.get('pedido'))
  const wantsRequest = Number.isInteger(requestId) && requestId > 0 && can('campaigns.manage')

  const [state, setState] = useState<'loading' | 'ready'>(wantsRequest ? 'loading' : 'ready')
  const [initial, setInitial] = useState<NewContactInitial | undefined>()
  const [referral, setReferral] = useState<NewContactReferral | undefined>()
  const [referrer, setReferrer] = useState<string | null>(null)

  useEffect(() => {
    if (!wantsRequest) return
    let alive = true
    void whatsappAPI.referralDocument(requestId).then((res) => {
      if (!alive) return
      const found = res.success ? res.data : null
      if (found) {
        const data = found.referral
        setInitial(referralToInitial(data))
        setReferral({ id: data.id, document: found.document, planId: data.planId ?? undefined, dueDayId: data.dueDayId ?? undefined })
        setReferrer(data.referrerName ?? null)
      }
      setState('ready')
    })
    return () => { alive = false }
  }, [wantsRequest, requestId])

  return (
    <div className="page-shell">
      <div className="page-frame">
        <nav className="mb-4 text-sm">
          <Link to="/contacts" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <Icon name="chevron-left" size={14} /> {t('sidebar.nav.contacts')}
          </Link>
        </nav>
        {!can('contacts.edit') && <p className="text-sm text-muted-foreground">{t('api.missingPermission')}</p>}
        {can('contacts.edit') && state === 'loading' && <p className="text-sm text-muted-foreground" aria-live="polite">{t('common.loading')}</p>}
        {can('contacts.edit') && state === 'ready' && (
          <>
            {referral && (
              <p className="mx-auto mb-3 w-full max-w-3xl rounded-md border border-primary/30 bg-primary/10 p-3 text-sm" data-testid="new-contact-from-referral">
                {t('contacts.new.fromReferral', { id: referral.id, referrer: referrer ?? '—' })}
              </p>
            )}
            <NewContactModal variant="page" initial={initial} referral={referral} onClose={() => navigate('/contacts')} />
          </>
        )}
      </div>
    </div>
  )
}
