import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { hostingScript } from './helpers/installation';

const script = hostingScript(['clock', 'config']);

it('sends only changed settings and retains failed edits for a second save', async () => {
  const legacyHours = { value: '12.5' };
  const receipt = { checked: true };
  const responseMode = { value: 'draft-only' };
  const saveMessage = { textContent: '', style: {} };
  const listeners = { addEventListener: () => {} };
  const fields: Record<string, unknown> = {
    'add-sender-btn': listeners,
    'add-brand-btn': listeners,
    'add-list-btn': listeners,
    'settings-form': {},
    'save-settings-btn': {},
    'settings-save-msg': saveMessage,
    'setting-unrespondedAlertHours': legacyHours,
    'setting-receiptAckEnabled': receipt,
    'setting-responseMode': responseMode,
  };
  const getAppConfig = vi.fn().mockResolvedValue({
    data: { unrespondedAlertHours: 12.5, receiptAckEnabled: true, responseMode: 'draft-only' },
  });
  const updateAppConfig = vi.fn().mockResolvedValue(undefined);
  const context = createContext({
    esc: String,
    window: {},
    document: { getElementById: (id: string) => fields[id] },
    firebase: {
      functions: () => ({ httpsCallable: (name: string) => name === 'getAppConfig' ? getAppConfig : updateAppConfig }),
    },
    setTimeout: () => {},
  });
  runInContext(script, context);
  await runInContext('window.loadSettingsTab()', context);
  await runInContext('window.saveSettings()', context);
  expect(updateAppConfig).not.toHaveBeenCalled();

  receipt.checked = false;
  await runInContext('window.saveSettings()', context);
  expect(updateAppConfig).toHaveBeenNthCalledWith(1, { receiptAckEnabled: false });

  responseMode.value = 'test-client-only';
  updateAppConfig.mockRejectedValueOnce(new Error('Fixture rejected save'));
  await runInContext('window.saveSettings()', context);
  expect(saveMessage.textContent).toContain('Fixture rejected save');
  await runInContext('window.saveSettings()', context);
  expect(updateAppConfig.mock.calls.slice(1)).toEqual([
    [{ responseMode: 'test-client-only' }],
    [{ responseMode: 'test-client-only' }],
  ]);

  legacyHours.value = '12';
  await runInContext('window.saveSettings()', context);
  expect(updateAppConfig).toHaveBeenLastCalledWith({ unrespondedAlertHours: 12 });
});
