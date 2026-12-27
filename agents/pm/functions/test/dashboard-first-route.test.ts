import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { hostingFile } from './helpers/installation';

const html = hostingFile('index.html');
const routerScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('function route()'));
const app = hostingFile('app.js');

function pageOn(hash: string) {
  const el = () => ({ classList: { toggle: () => {}, add: () => {}, remove: () => {} }, dataset: {}, style: {} });
  const window: Record<string, any> = { location: { hash }, addEventListener: () => {}, scrollTo: () => {} };
  const context = createContext({
    window,
    document: { querySelectorAll: () => [], getElementById: el, documentElement: { getAttribute: () => null, setAttribute: () => {} } },
    localStorage: { getItem: () => null, setItem: () => {} },
    setTimeout: () => {},
  });
  runInContext(routerScript!, context);
  window.route = runInContext('route', context);
  return window;
}

describe('a page opened on a tab loads that tab', () => {
  it('the router script is found in index.html', () => expect(routerScript).toBeTruthy());

  it('the first route() runs before the tab module exists, so it cannot load the tab', () => {
    const window = pageOn('#attention');
    window.loadAttentionTab = vi.fn();
    expect(window.loadAttentionTab).not.toHaveBeenCalled();
  });

  it('routing again once the modules are loaded loads the tab', () => {
    const window = pageOn('#attention');
    window.loadAttentionTab = vi.fn();
    window.route();
    expect(window.loadAttentionTab).toHaveBeenCalledTimes(1);
  });

  it('app.js routes again in the signed-in branch, and no tab keeps its own hash self-trigger', () => {
    const signedIn = app.slice(app.indexOf('auth.onAuthStateChanged'), app.indexOf('} else {', app.indexOf('auth.onAuthStateChanged')));
    expect(signedIn).toContain('window.route()');
    expect(app).not.toMatch(/location\.hash[^\n]*===\s*'(digest|configure|attention)'/);
  });
});
