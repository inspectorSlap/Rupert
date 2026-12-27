import { GoogleAuth } from 'google-auth-library';
import { GCLOUD_PROJECT_ID } from '../config';

const EMBEDDING_MODEL    = 'text-embedding-004';
const EMBEDDING_DIMS     = 768;
const MAX_INPUT_CHARS    = 2048;

let _auth: GoogleAuth | null = null;

function getAuth(): GoogleAuth {
  if (!_auth) {
    _auth = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });
  }
  return _auth;
}

export { EMBEDDING_DIMS };

export async function generateEmbedding(
  text:     string,
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY' = 'RETRIEVAL_DOCUMENT',
): Promise<number[]> {
  const projectId = GCLOUD_PROJECT_ID;

  const endpoint =
    `https://us-central1-aiplatform.googleapis.com/v1/projects/${projectId}` +
    `/locations/us-central1/publishers/google/models/${EMBEDDING_MODEL}:predict`;

  const client = await getAuth().getClient();
  const token  = await client.getAccessToken();

  const res = await fetch(endpoint, {
    method:  'POST',
    headers: {
      'Authorization': `Bearer ${token.token}`,
      'Content-Type':  'application/json',
    },
    body: JSON.stringify({
      instances: [{
        content:   text.slice(0, MAX_INPUT_CHARS),
        task_type: taskType,
      }],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Vertex AI embedding failed: ${res.status} ${body.slice(0, 200)}`);
  }

  const data = await res.json() as any;
  const values: number[] = data.predictions?.[0]?.embeddings?.values;

  if (!Array.isArray(values) || values.length !== EMBEDDING_DIMS) {
    throw new Error(`Unexpected embedding shape: got ${values?.length ?? 0}, expected ${EMBEDDING_DIMS}`);
  }

  return values;
}

export function buildPairEmbedText(subject: string, sentBody: string): string {
  return `${subject}\n${sentBody}`.slice(0, MAX_INPUT_CHARS);
}

export function buildQueryEmbedText(taskName: string, emailBody: string): string {
  return `${taskName}\n${emailBody}`.slice(0, MAX_INPUT_CHARS);
}
