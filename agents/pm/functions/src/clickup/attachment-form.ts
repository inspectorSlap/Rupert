export function createAttachmentForm(data: Buffer, filename: string, mimeType: string): FormData {
  const bytes = data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : Uint8Array.from(data);
  const form = new FormData();
  form.append('attachment', new Blob([bytes], { type: mimeType }), filename);
  return form;
}
