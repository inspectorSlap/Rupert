import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

export interface RenderedContract {

  contract: Record<string, unknown>;

  contentHash: string;

  templatePath: string;
}

export function renderContract(templatePath?: string): RenderedContract {
  const resolvedTemplatePath = templatePath ?? process.env.APERTURE_CONTRACT_TEMPLATE ?? _defaultTemplatePath();
  const raw = fs.readFileSync(resolvedTemplatePath, 'utf-8');
  const contract = JSON.parse(raw) as Record<string, unknown>;

  for (const key of Object.keys(contract)) {
    if (key.startsWith('$')) delete contract[key];
  }

  const contentHash = createHash('sha256').update(JSON.stringify(contract)).digest('hex');

  return { contract, contentHash, templatePath: resolvedTemplatePath };
}

function _defaultTemplatePath(): string {
  const candidates = [
    path.resolve(__dirname, 'contract.template.json'),
    path.resolve(__dirname, '..', '..', '..', 'aperture', 'contract.template.json'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    `Swarm contract template not found. Looked in:\n  ${candidates.join('\n  ')}\n` +
    `Either include it in the function bundle (copy:aperture-template build step) ` +
    `or set APERTURE_CONTRACT_TEMPLATE to an absolute path.`
  );
}
