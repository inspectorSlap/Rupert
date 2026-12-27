import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BigQuery } from '@google-cloud/bigquery';
import { SignalReader } from '../signals/reader';
import { startOfDay } from '../utils/date';
import { SIGNAL_IDS, SIGNALS, DAILY_IDS } from '../signals/registry';

export const WAREHOUSE = settings.warehouse;

export const WAREHOUSE_FROM = settings.warehouse.fromDate;

const DAY_IDS = SIGNAL_IDS.filter(id => SIGNALS[id].key === 'day');

const SCHEMAS = {
  signal_days: [
    { name: 'date', type: 'DATE', mode: 'REQUIRED' },
    { name: 'signal', type: 'STRING', mode: 'REQUIRED' },
    { name: 'layer', type: 'STRING', mode: 'REQUIRED', description: "'series' (day-keyed signal) | 'daily' (per-day rollup of a latest-keyed signal)" },
    { name: 'value', type: 'JSON' },
    { name: 'provenance', type: 'JSON' },
    { name: 'exported_at', type: 'TIMESTAMP', mode: 'REQUIRED' },
  ],
  location_stops: [
    { name: 'stop_id', type: 'STRING', mode: 'REQUIRED' },
    { name: 'arrived_at', type: 'TIMESTAMP' },
    { name: 'departed_at', type: 'TIMESTAMP' },
    { name: 'date', type: 'DATE' },
    { name: 'place', type: 'STRING' },
    { name: 'place_source', type: 'STRING', description: `confirmed (${settings.operatorName} said so) | likely (Rupert's pick) | guess (the map's best guess); place is the best-known name, a guess included` },
    { name: 'lat', type: 'FLOAT' }, { name: 'lng', type: 'FLOAT' },
    { name: 'dwell_min', type: 'FLOAT' },
    { name: 'raw', type: 'JSON' },
    { name: 'exported_at', type: 'TIMESTAMP', mode: 'REQUIRED' },
  ],
} as const;

export async function signalDayRows(window: { from: string; to: string }, exportedAt: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (const id of DAY_IDS) {
    for (const v of await SignalReader.series(id as any, window)) rows.push({ date: v.key, signal: id, layer: 'series', value: v.value, provenance: v.provenance, exported_at: exportedAt });
  }
  for (const id of DAILY_IDS) {
    for (const v of await SignalReader.daily(id, window)) rows.push({ date: v.key, signal: id, layer: 'daily', value: v.value, provenance: v.provenance, exported_at: exportedAt });
  }
  return rows.filter(r => /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)));
}

async function stopRows(sinceIso: string, exportedAt: string): Promise<Record<string, unknown>[]> {
  const win = await SignalReader.locationWindow(sinceIso, 5000);
  const iso = (x: any) => (x ? new Date(x).toISOString() : null);
  return win.value.stops.map((s: any) => ({
    stop_id: String(s.id),
    arrived_at: iso(s.arrivedAt), departed_at: iso(s.leftAt),
    date: s.arrivedAt ? new Date(s.arrivedAt).toLocaleDateString('en-CA', { timeZone: settings.static.timezone }) : null,
    place: s.placeName ?? null, place_source: s.placeSource ?? null,
    lat: typeof s.lat === 'number' ? s.lat : null, lng: typeof s.lng === 'number' ? s.lng : null,
    dwell_min: s.arrivedAt && s.leftAt ? Math.round((Date.parse(s.leftAt) - Date.parse(s.arrivedAt)) / 60000) : null,
    raw: s, exported_at: exportedAt,
  }));
}

async function loadTable(bq: BigQuery, table: keyof typeof SCHEMAS, rows: Record<string, unknown>[]): Promise<number> {
  const file = path.join(os.tmpdir(), `warehouse-${table}-${Date.now()}.ndjson`);
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n'));
  try {
    await bq.dataset(WAREHOUSE.dataset).table(table).load(file, {
      sourceFormat: 'NEWLINE_DELIMITED_JSON', writeDisposition: 'WRITE_TRUNCATE', createDisposition: 'CREATE_IF_NEEDED',
      schema: { fields: SCHEMAS[table] as any }, location: WAREHOUSE.location,
    });
  } finally { fs.rmSync(file, { force: true }); }
  return rows.length;
}

export async function exportWarehouse(opts: { from?: string; to?: string } = {}): Promise<{ signal_days: number; location_stops: number }> {
  const exportedAt = new Date().toISOString();
  const to = opts.to ?? new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const from = opts.from ?? WAREHOUSE_FROM;
  if (!WAREHOUSE.project) throw new Error('Configure warehouse.project before exporting');
  const bq = new BigQuery({ projectId: WAREHOUSE.project });
  const [days, stops] = await Promise.all([signalDayRows({ from, to }, exportedAt), stopRows(new Date(Math.min(startOfDay(from), Date.parse(`${from}T00:00:00Z`))).toISOString(), exportedAt)]);
  const out = { signal_days: await loadTable(bq, 'signal_days', days), location_stops: await loadTable(bq, 'location_stops', stops) };
  logger.info('warehouse: exported', out);
  return out;
}
