import { settings } from '../../src/profile/settings';
import { renderHosting, renderRules } from '../../../scripts/render-installation.cjs';

export const hostingFile = (name: string): string => renderHosting(name, settings);
export const firestoreRules = (): string => renderRules(settings);

/** Dashboard modules as one plain script, for a page made of stand-ins. Name a module after the ones it uses. */
export const hostingScript = (names: string[], profile: unknown = settings): string =>
  names.map(name => renderHosting(`modules/${name}.js`, profile).replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '')).join('\n');
