// The real database says "transaction has expired" when a waiting transaction is given up, and its library runs it again.
// The local database says "Transaction is invalid or closed", which the library doesn't know, so a test with two writers
// failed now and then on a slow computer. This runs it again, as the library would.
import { Firestore } from 'firebase-admin/firestore';

const run = Firestore.prototype.runTransaction;
Firestore.prototype.runTransaction = async function (this: Firestore, ...args: Parameters<typeof run>) {
  for (let left = 4; ; left--) {
    try {
      return await run.apply(this, args);
    } catch (e) {
      if (!left || !/Transaction is invalid or closed/.test(String((e as Error)?.message))) throw e;
    }
  }
} as typeof run;
