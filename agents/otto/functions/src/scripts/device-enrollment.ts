import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { formatEnrollmentCode, issueDeviceEnrollment, revokeDeviceEnrollment } from '../lib/device-enrollment';
import { settings } from '../profile/settings';

/**
 * The operator's enrollment command (Application Default Credentials for the settings' project):
 *   issue    a setup code for a kiosk showing the setup screen; an enrolled kiosk stays enrolled
 *            until the code is used.
 *   reissue  un-enroll the kiosk now and print a code for it: the kiosk shows the setup screen within
 *            a minute (its next heartbeat), and the code puts it back. This is the parent-only
 *            "use a new setup code".
 *   revoke   un-enroll the kiosk and invalidate any unused code.
 */
async function main(): Promise<void> {
  const [command, projectFlag, projectId, ...rest] = process.argv.slice(2);
  if (rest.length || projectFlag !== '--project' || projectId !== settings.projectId
    || !['issue', 'reissue', 'revoke'].includes(command ?? '') || process.env.FIRESTORE_EMULATOR_HOST) {
    console.error(`Usage with project administrator credentials: node lib/scripts/device-enrollment.js issue|reissue|revoke --project ${settings.projectId}`);
    process.exitCode = 1;
    return;
  }

  const db = getFirestore(initializeApp({ projectId }));
  if (command === 'revoke') {
    await revokeDeviceEnrollment(db);
    console.log('Kiosk access revoked and outstanding enrollment code invalidated.');
    return;
  }
  if (command === 'reissue') await revokeDeviceEnrollment(db);
  const { code, expiresAtMs } = await issueDeviceEnrollment(db);
  console.log(formatEnrollmentCode(code));
  console.log(`Type it on the kiosk's setup screen before ${new Date(expiresAtMs).toLocaleTimeString()}. It works once.`);
}

main().catch(() => {
  console.error('Device enrollment command failed. Verify administrator credentials and project access.');
  process.exitCode = 1;
});
