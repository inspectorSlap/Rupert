import { DataAdapter } from './base';
import { NoaaKpAdapter } from './noaa-kp';
import { NoaaXrayAdapter } from './noaa-xray';
import { SolarWindAdapter } from './solar-wind';
import { NoaaBzAdapter } from './noaa-bz';
import { OpenWeatherAdapter } from './openweather';
import { GitHubAdapter } from './github';

export const ADAPTERS: DataAdapter[] = [
  new NoaaKpAdapter(),
  new NoaaXrayAdapter(),
  new SolarWindAdapter(),
  new NoaaBzAdapter(),
  new OpenWeatherAdapter(),
  new GitHubAdapter(),
];
