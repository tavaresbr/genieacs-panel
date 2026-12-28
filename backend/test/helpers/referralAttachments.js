/**
 * Os três anexos do cadastro completo do indicado, enviados como a página faz:
 * um por um, corpo cru, ANTES do envio do cadastro.
 */
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF-documento-frente-'), Buffer.alloc(64, 7)]);
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('PNG-verso-'), Buffer.alloc(64, 8)]);
export const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([40, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(64, 9)]);
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\ncomprovante de endereco\n');

/** `POST /api/customer/referral/attachments`, devolvendo `{ response, status, body }`. */
export async function uploadAttachment(portalUrl, { kind, bytes = JPEG, t, type = 'application/octet-stream', fileName, query = '' } = {}) {
  const params = new URLSearchParams();
  if (kind !== undefined) params.set('kind', kind);
  if (t !== undefined) params.set('t', t);
  const response = await fetch(`${portalUrl}/api/customer/referral/attachments?${params}${query}`, {
    method: 'POST',
    headers: { 'Content-Type': type, ...(fileName ? { 'X-File-Name': fileName } : {}) },
    body: bytes
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { response, status: response.status, body };
}

/**
 * Frente, verso e comprovante enviados; devolve o `attachments` do corpo do cadastro: as `ref`
 * (`<id>.<segredo>`) que o upload devolveu, e não mais o id.
 */
export async function uploadSet(portalUrl, { t } = {}) {
  const front = await uploadAttachment(portalUrl, { kind: 'doc_front', bytes: JPEG, t, fileName: 'frente.jpg' });
  const back = await uploadAttachment(portalUrl, { kind: 'doc_back', bytes: PNG, t, fileName: 'verso.png' });
  const proof = await uploadAttachment(portalUrl, { kind: 'address_proof', bytes: PDF, t, fileName: 'conta-de-luz.pdf' });
  for (const r of [front, back, proof]) {
    if (r.status !== 201) throw new Error(`upload de anexo falhou: ${r.status} ${JSON.stringify(r.body)}`);
  }
  return { docFront: front.body.data.ref, docBack: back.body.data.ref, addressProof: proof.body.data.ref };
}
