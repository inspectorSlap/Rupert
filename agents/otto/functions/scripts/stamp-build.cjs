#!/usr/bin/env node
// Writes lib/build-info.json at build, so every lens event can name the commit it came from. CD's commit
// wins; a deploy from a clean clone reads git. With neither, an existing stamp stands.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');

const out = path.join(__dirname, '..', 'lib', 'build-info.json');
const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const commit = process.env.GITHUB_SHA || git('rev-parse', 'HEAD');
if (commit) {
  const dirty = !process.env.GITHUB_SHA && git('status', '--porcelain', '--', 'src').length > 0;
  fs.writeFileSync(out, `${JSON.stringify({ commit: dirty ? `${commit}-dirty` : commit })}\n`);
}
