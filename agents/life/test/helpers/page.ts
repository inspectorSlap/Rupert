import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (name: string): string => readFileSync(join(__dirname, `../../hosting/modules/${name}.js`), 'utf8');
const plain = (module: string): string => module.replace(/^import [^;]*;$/gm, '').replace(/^export /gm, '');

/** A dashboard module as a plain script, after the converter every page uses (agents/local-time.ts), for a page made of stand-ins. */
export function pageScript(name: string): string {
  const clock = read('local-time');
  const names = [...clock.matchAll(/^export (?:const|function) (\w+)/gm)].map(m => m[1]).join(', ');
  return `const { ${names} } = (() => { ${plain(clock)}\nreturn { ${names} }; })();\n${plain(read(name))}`;
}
