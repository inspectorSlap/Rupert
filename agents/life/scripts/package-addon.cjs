// Copies the installation's private server add-on into a Life package. With none set, removes an earlier copy.
const { cpSync, existsSync, rmSync } = require('node:fs');
const { isAbsolute, join } = require('node:path');

function packageAddon(source = process.env.RUPERT_LIFE_ADDON, packageDir = join(__dirname, '..')) {
  const target = join(packageDir, 'installation.addon');
  rmSync(target, { recursive: true, force: true });
  if (!source) return null;
  if (!isAbsolute(source)) throw new Error('Set RUPERT_LIFE_ADDON to the absolute path of your add-on folder');
  if (!existsSync(join(source, 'index.js'))) throw new Error('The Life add-on folder has no index.js');
  cpSync(source, target, { recursive: true });
  return target;
}

if (require.main === module) {
  try { console.log(packageAddon() ? 'Packaged the private add-on for this deployment' : 'No private add-on'); }
  catch (error) { console.error('Life deploy blocked: ' + error.message); process.exitCode = 1; }
}
module.exports = { packageAddon };
