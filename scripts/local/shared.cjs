// What the two checks of the local run share: check.cjs, every agent together, and alone.cjs, one at a time.
const assert = require('node:assert/strict');

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(what, find, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; ; await pause(250)) {
    const found = await find();
    if (found) return found;
    if (Date.now() > end) assert.fail(`${what} did not happen in ${seconds} seconds`);
  }
}

// Jobs that stop because this installation leaves their settings out, as an operator's first one would.
const UNCONFIGURED = { purchasesExport: /purchase history is empty/, personalWarehouseExport: /warehouse\.project/ };
module.exports = { UNCONFIGURED, eventually };
