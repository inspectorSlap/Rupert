export async function getIdToken(audience: string): Promise<string> {
  if (process.env['LOCAL_ID_TOKEN'] && !process.env['K_SERVICE']) return process.env['LOCAL_ID_TOKEN'];
  const metaUrl = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(audience)}`;
  const res = await fetch(metaUrl, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!res.ok) throw new Error(`Metadata server error: ${res.status}`);
  return res.text();
}
