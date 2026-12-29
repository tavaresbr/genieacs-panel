import { financeAPI, type Payable } from '@/lib/api'
import { safeProofMime } from '@/lib/payment-proof'

/**
 * Abre o anexo numa aba nova, como `openPaymentProof`: a rota autentica por
 * cabeçalho, então os bytes vêm como blob. A aba abre antes do download para o
 * bloqueador de pop-up ver o clique.
 */
export async function openPayableAttachment(payable: Pick<Payable, 'id'>) {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  const res = await financeAPI.payableAttachment(payable.id)
  const mime = res.blob ? safeProofMime(res.blob.type) : null
  if (!res.success || !res.blob || !mime) {
    tab?.close()
    return { ok: false as const, message: res.message }
  }
  const url = URL.createObjectURL(new Blob([res.blob], { type: mime }))
  if (tab) {
    tab.location.href = url
  } else {
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000)
  return { ok: true as const }
}
