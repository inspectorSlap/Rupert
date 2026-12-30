import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { takeRead } from '../groceries/cart';
import { cartTask, startCart } from '../groceries/cart-start';
import { applyChanges } from '../groceries/changes';
import { keptFeed, keptOrders, refreshFeed } from '../groceries/feed';
import { authorizeHouse } from '../house/credentials';
import { noteContact } from '../house/contact';
import { handleHouse } from '../house/handler';
import { getDb, REGION, SECRETS } from '../platform/runtime';
import { readPublications } from '../publications/store';
import { takeRecipes } from '../recipes/book';

/** What the Pi calls. Public by address, closed by credential; it binds no secret but the cart task's, where there is one. */
const secrets = process.env.HOME_CART_TASK?.trim() ? [SECRETS.cartTaskKey] : [];
export const house = onRequest({ region: REGION, cors: false, invoker: 'public', maxInstances: 2, timeoutSeconds: 60, memory: '512MiB', secrets }, async (req, res) => {
  const db = getDb();
  try {
    const r = await handleHouse(
      { method: req.method, path: req.path, authorization: req.get('authorization'), ifNoneMatch: req.get('if-none-match'), body: req.rawBody?.toString('utf8') },
      {
        authorize: (authorization, channel) => authorizeHouse(db, authorization, channel, Date.now()),
        publications: () => readPublications(db),
        groceries: () => keptFeed(db, Date.now()),
        orders: () => keptOrders(db),
        change: async (changes) => {
          const results = await applyChanges(db, changes, Date.now());
          if (changes.some((c) => c.do === 'cart_set')) await startCart(db, Date.now(), { task: cartTask(process.env, SECRETS.cartTaskKey), warn: (why) => logger.warn('house: the cart task did not start', { why }) });
          return results;
        },
        cart: async (read) => { const call = await takeRead(db, read, Date.now()); await refreshFeed(db, Date.now()); return call; },
        recipes: (letter) => takeRecipes(db, letter, Date.now()),
        noteContact: (home) => noteContact(db, home, Date.now()),
      },
    );
    res.status(r.status).set(r.headers).end(r.body);
  } catch (err) {
    logger.error('house: request failed', { path: req.path, err: (err as Error)?.message });
    res.status(500).json({ error: 'internal' });
  }
});
