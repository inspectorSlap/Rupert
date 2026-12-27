import { vi } from 'vitest';
import defaults from '../src/profile/defaults.json';

// The tests describe an installation with every agent. exchange-absent.test.ts covers one without an Exchange.
defaults.exchangeUrl = 'https://exchange.example.invalid';

vi.mock('../src/skills/always', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/skills/always')>()),
  alwaysSkills: async () => '',
}));
