/** Entregar ao navegador bytes que vieram como blob: abrir numa aba ou baixar. */
import { safeProofMime } from '@/lib/payment-proof'

type BlobResponse = { success: boolean; blob?: Blob; code?: string; message?: string }

/**
 * Abre o arquivo numa aba nova. A rota autentica por cabeçalho, então os bytes
 * vêm como blob e a aba recebe uma URL de objeto (solta depois). A aba abre
 * antes do download para o bloqueador de pop-up ver o clique, e só um tipo
 * aceito vai ao navegador como tal; `fallbackMime` vale quando o do blob não
 * serve.
 */
export async function openBlobInTab(fetchBlob: () => Promise<BlobResponse>, fallbackMime?: string) {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  const res = await fetchBlob()
  if (!res.success || !res.blob) {
    tab?.close()
    return { ok: false as const, code: res.code, message: res.message }
  }
  const mime = safeProofMime(res.blob.type) ?? safeProofMime(fallbackMime)
  if (!mime) {
    tab?.close()
    return { ok: false as const, code: 'unsupported_type', message: undefined }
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

/** Baixa o blob como arquivo de nome `filename`. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
