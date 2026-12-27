import { ScriptContext, ScriptDoc } from './types';

export interface SolarResult {
  available:      boolean;
  kp:             number | null;
  bz:             number | null;
  solarWindSpeed: number | null;
  xrayClass:      string | null;
}

export async function solarStormScript(ctx: ScriptContext): Promise<SolarResult> {
  const [kpReading, bzReading, windReading, xrayReading] = await Promise.all([
    ctx.getLatestReading('noaa-kp'),
    ctx.getLatestReading('noaa-bz'),
    ctx.getLatestReading('solar-wind'),
    ctx.getLatestReading('noaa-xray'),
  ]);

  if (!kpReading && !bzReading) {
    return {
      available: false, kp: null, bz: null,
      solarWindSpeed: null, xrayClass: null,
    };
  }

  return {
    available:      true,
    kp:             typeof kpReading?.value  === 'number' ? kpReading.value  : null,
    bz:             typeof bzReading?.value  === 'number' ? bzReading.value  : null,
    solarWindSpeed: typeof windReading?.value === 'number' ? windReading.value : null,
    xrayClass:      xrayReading?.label ?? null,
  };
}

export const SOLAR_SCRIPT_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:            'Solar Storm Check',
  description:     'Reads NOAA Kp, Bz, solar wind, and X-ray data. Tracks sustained southward Bz for HRV correlation.',
  ownerType:       'signal',
  functionName:    'solar-storm',
  dataInputs:      ['noaa-kp', 'noaa-bz', 'solar-wind', 'noaa-xray'],
  thresholds:      [],
  cooldownMinutes: 60,
  enabled:         true,
  currentState:    {},
};
