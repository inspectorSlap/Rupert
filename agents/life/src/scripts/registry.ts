import { ScriptFn, ScriptDoc } from './types';
import { weatherCheckScript,  WEATHER_SCRIPT_TEMPLATE }       from './weather-check';
import { solarStormScript,    SOLAR_SCRIPT_TEMPLATE }         from './solar-storm';
import { sleepQualityScript,  SLEEP_QUALITY_SCRIPT_TEMPLATE } from './sleep-quality';
import { hrvAnalysisScript,   HRV_ANALYSIS_SCRIPT_TEMPLATE }  from './hrv-analysis';
import { dailyMetricsScript,  DAILY_METRICS_SCRIPT_TEMPLATE } from './daily-metrics';
import { dataMonitorScript,   DATA_MONITOR_TEMPLATE }         from './data-monitor';

export const SCRIPT_REGISTRY: Record<string, ScriptFn> = {
  'weather-check': weatherCheckScript,
  'solar-storm':   solarStormScript,
  'sleep-quality': sleepQualityScript,
  'hrv-analysis':  hrvAnalysisScript,
  'daily-metrics': dailyMetricsScript,
  'data-monitor':  dataMonitorScript,
};

export const SCRIPT_TEMPLATES: Record<string, Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'>> = {
  'weather-check': WEATHER_SCRIPT_TEMPLATE,
  'solar-storm':   SOLAR_SCRIPT_TEMPLATE,
  'sleep-quality': SLEEP_QUALITY_SCRIPT_TEMPLATE,
  'hrv-analysis':  HRV_ANALYSIS_SCRIPT_TEMPLATE,
  'daily-metrics': DAILY_METRICS_SCRIPT_TEMPLATE,
  'data-monitor':  DATA_MONITOR_TEMPLATE,
};
