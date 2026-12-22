export type ChatAttachment = { mimeType: string; data: string };

export async function readAttachment(attachment: File): Promise<ChatAttachment> {
  if (!attachment.size || attachment.size > 10 * 1024 * 1024) {
    throw Error('Escolha um arquivo não vazio de até 10 MB.');
  }
  if (/\.(txt|md|json|csv|log)$/i.test(attachment.name)) {
    if (attachment.size > 96000) throw Error('Texto muito grande. Envie até 24 mil caracteres.');
    const data = new TextDecoder('utf-8', { fatal: true }).decode(await attachment.arrayBuffer());
    if (!data.trim() || data.includes('\0')) throw Error('O arquivo precisa conter texto UTF-8 legível.');
    if (data.length > 24000) throw Error('Texto muito grande. Envie até 24 mil caracteres.');
    return { mimeType: 'text/plain', data };
  }
  if (!['image/png','image/jpeg','image/webp'].includes(attachment.type)) {
    throw Error('Use PNG, JPEG, WebP ou texto UTF-8 (TXT, MD, JSON, CSV ou LOG).');
  }
  const bitmap = await createImageBitmap(attachment);
  try {
    const scale = Math.min(1, 1280 / bitmap.width, 720 / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas indisponível.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    if (!data) throw Error('Não foi possível converter a imagem.');
    return { mimeType: 'image/jpeg', data };
  } finally {
    bitmap.close();
  }
}
