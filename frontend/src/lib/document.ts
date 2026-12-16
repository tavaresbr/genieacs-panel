/**
 * Um CPF ou CNPJ como se lê: 12345678900 → 123.456.789-00 e
 * 12345678000199 → 12.345.678/0001-99. Qualquer outro tamanho sai como veio.
 */
export function formatDocument(value: string | null | undefined): string {
  const raw = String(value ?? '')
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 11) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`
  if (digits.length === 14) return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
  return raw
}

/**
 * O campo "CPF ou e-mail" do portal: e-mail como foi digitado; números ganham
 * a máscara de CPF (até 11 dígitos) ou de CNPJ (até 14) enquanto se digita.
 */
export function maskIdentifier(value: string): string {
  const raw = String(value ?? '').slice(0, 254)
  if (/[^\d.\-/\s]/.test(raw)) return raw
  const d = raw.replace(/\D/g, '').slice(0, 14)
  if (d.length <= 3) return d
  if (d.length <= 11) {
    const a = d.slice(0, 3); const b = d.slice(3, 6); const c = d.slice(6, 9); const e = d.slice(9)
    return [a, b && `.${b}`, c && `.${c}`, e && `-${e}`].join('')
  }
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}${d.length > 12 ? `-${d.slice(12)}` : ''}`
}
