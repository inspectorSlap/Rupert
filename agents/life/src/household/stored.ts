import { settings } from '../profile/settings';

/** A saved household day, with the child's day under `child`. An installation may have saved it under its own name (`childKey`). */
export function childFromStored<T>(saved: T): T {
  const key = settings.childKey;
  if (!saved || typeof saved !== 'object' || key === 'child' || !Object.prototype.hasOwnProperty.call(saved, key)) return saved;
  const { [key]: child, ...rest } = saved as Record<string, unknown>;
  return { ...rest, child } as T;
}
