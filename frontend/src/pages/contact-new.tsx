'use client'

import { Link, useNavigate } from 'react-router'
import { NewContactModal } from '@/components/whatsapp/new-contact-modal'
import { Icon } from '@/components/ui/icon'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'

/**
 * "Novo cliente" as a page of its own: the same form the windows open, but
 * with an address of its own, so it can be bookmarked and sent to the team.
 */
export default function ContactNewPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { can } = useAuth()

  return (
    <div className="page-shell">
      <div className="page-frame">
        <nav className="mb-4 text-sm">
          <Link to="/contacts" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <Icon name="chevron-left" size={14} /> {t('sidebar.nav.contacts')}
          </Link>
        </nav>
        {can('contacts.edit')
          ? <NewContactModal variant="page" onClose={() => navigate('/contacts')} />
          : <p className="text-sm text-muted-foreground">{t('api.missingPermission')}</p>}
      </div>
    </div>
  )
}
