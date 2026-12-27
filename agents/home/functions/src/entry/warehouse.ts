import { BigQuery } from '@google-cloud/bigquery';
import { logger } from 'firebase-functions/v2';
import { scheduledJob } from '../platform/jobs';
import { HOME_ZONE } from '../platform/home';
import { getDb, REGION } from '../platform/runtime';
import { readOrders } from '../shopping/history';
import { exportPurchases, WAREHOUSE } from '../warehouse/purchases';

/** A failure throws, so the run shows as failed. Readers can tell an old copy by its `exported_at`. */
export const purchasesExport = scheduledJob(
  'purchasesExport',
  { schedule: '50 5 * * *', timeZone: HOME_ZONE, region: REGION, timeoutSeconds: 120 },
  async () => { logger.info('purchases exported', { rows: await exportPurchases({ orders: () => readOrders(getDb()), bq: new BigQuery({ projectId: WAREHOUSE.project }), now: Date.now }) }); },
);
