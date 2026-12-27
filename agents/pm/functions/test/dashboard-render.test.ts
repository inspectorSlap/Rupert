import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderHosting } from '../../scripts/render-installation.cjs';

const example = () => JSON.parse(readFileSync(join(__dirname, '..', 'pm-profile.example.json'), 'utf8'));

describe('rendered dashboard', () => {
  it('leaves no placeholder behind', () => {
    for (const name of ['index.html', 'manifest.json', 'app.js', ...readdirSync(join(__dirname, '..', '..', 'hosting', 'modules')).map(file => `modules/${file}`)]) {
      expect(renderHosting(name, example())).not.toMatch(/\{\{[\w. ]+\}\}/);
    }
  });
});
