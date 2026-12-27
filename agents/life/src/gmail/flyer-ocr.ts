import { google } from 'googleapis';

export const FLYER_PDF_PAGES = [1, 2, 3];

let visionApi: ReturnType<typeof google.vision> | null = null;
function vision() {
  visionApi ??= google.vision({
    version: 'v1',
    auth: new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }),
  });
  return visionApi;
}

export async function ocrFlyer(bytes: Buffer, mimeType: string): Promise<string> {
  const content = bytes.toString('base64');
  const features = [{ type: 'DOCUMENT_TEXT_DETECTION' }];
  if (mimeType === 'application/pdf') {
    const res = await vision().files.annotate({
      requestBody: { requests: [{ inputConfig: { mimeType, content }, features, pages: FLYER_PDF_PAGES }] },
    });
    const file = res.data.responses?.[0];
    const pages = file?.responses ?? [];
    const err = pages.find(p => p.error?.message)?.error?.message;
    if (err && !pages.some(p => p.fullTextAnnotation?.text)) throw new Error(`Vision: ${err}`);
    return pages.map(p => p.fullTextAnnotation?.text ?? '').filter(Boolean).join('\n\n');
  }
  const res = await vision().images.annotate({
    requestBody: { requests: [{ image: { content }, features }] },
  });
  const r = res.data.responses?.[0];
  if (r?.error?.message) throw new Error(`Vision: ${r.error.message}`);
  return r?.fullTextAnnotation?.text ?? '';
}
