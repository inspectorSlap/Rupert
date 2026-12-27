import * as logger from 'firebase-functions/logger';

interface BudgetMessage {
  budgetDisplayName: string;
  alertThresholdExceeded?: number;
  costAmount: number;
  costIntervalStart: string;
  budgetAmount: number;
  budgetAmountType: string;
  currencyCode: string;
}

export async function handleBudgetAlert(message: BudgetMessage): Promise<void> {
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  if (!webhookUrl?.startsWith('https://chat.googleapis.com/')) {
    logger.warn('budget-alert: GCHAT_WEBHOOK_URL not set — skipping notification');
    return;
  }

  const { budgetDisplayName, alertThresholdExceeded, costAmount, budgetAmount, currencyCode } = message;

  const pct = budgetAmount > 0 ? Math.round((costAmount / budgetAmount) * 100) : 0;
  const threshold = alertThresholdExceeded != null ? Math.round(alertThresholdExceeded * 100) : pct;
  const emoji = threshold >= 100 ? '🚨' : threshold >= 90 ? '⚠️' : '💸';

  const text = `${emoji} *Budget alert — ${budgetDisplayName}*\n`
    + `Spent: ${currencyCode} $${costAmount.toFixed(2)} / $${budgetAmount.toFixed(2)} (${pct}%)\n`
    + `Threshold triggered: ${threshold}%\n`
    + `<https://console.cloud.google.com/billing|Open Billing Console>`;

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      logger.warn('budget-alert: GChat webhook non-OK', { status: res.status });
    } else {
      logger.info('budget-alert: GChat notified', { budget: budgetDisplayName, pct });
    }
  } catch (err) {
    logger.error('budget-alert: failed to notify GChat', { err });
  }
}

export function parseBudgetPubSubMessage(data: string): BudgetMessage | null {
  try {
    const decoded = Buffer.from(data, 'base64').toString('utf-8');
    return JSON.parse(decoded) as BudgetMessage;
  } catch {
    return null;
  }
}
