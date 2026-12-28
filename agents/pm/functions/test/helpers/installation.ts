import { settings } from '../../src/profile/settings';
import { renderHosting, renderRules } from '../../../scripts/render-installation.cjs';

export const hostingFile = (name: string): string => renderHosting(name, settings);
export const firestoreRules = (): string => renderRules(settings);

const plain = (module: string): string => module.replace(/^import [\s\S]*?;$/gm, '').replace(/^export (\{[^}]*\};?)?/gm, '');

/** The pages' converter (agents/local-time.ts) as a plain script, with only its own names showing. */
export const converterScript = (): string => {
  const module = hostingFile('modules/local-time.js');
  const names = [...module.matchAll(/^export (?:const|function) (\w+)/gm)].map(m => m[1]).join(', ');
  return `const { ${names} } = (() => { ${plain(module)}\nreturn { ${names} }; })();\n`;
};

/** Dashboard modules as one plain script, for a page made of stand-ins. Name a module after the ones it uses. */
export const hostingScript = (names: string[], profile: unknown = settings): string =>
  converterScript() + names.map(name => plain(renderHosting(`modules/${name}.js`, profile))).join('\n');
