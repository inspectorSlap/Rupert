import { z } from 'zod';
import defaults from './defaults.json';

// Defaults give the required field names and primitive types. Empty collections,
// installation-defined keys and nullable coordinates need explicit schemas.
const str = z.string();
const dict = z.record(str, str);
const role = z.object({ title:str, company:str });
const block = z.object({ label:str, startHour:z.number().min(0).max(23),
  endHour:z.number().min(0).max(24), overridable:z.boolean(), overrideLabel:str.optional() });
const fields: Record<string, z.ZodType> = {
  skillDefaults:dict, skillLabels:dict, repoRenames:dict, excludeFood:dict, specialOnlyFood:dict,
  githubAuthors:z.record(str, str.array()),
  githubAccounts:z.object({user:str,secret:str}).array(),
  placeKeywords:z.object({pattern:str,tier:z.enum(['like','neutral','avoid']),note:str.optional()}).array(),
  'schedule.hardBlocks':block.array(), 'schedule.softBlocks':block.array(),
  'static.familyMembers':z.object({name:str,relation:str}).array(),
  'static.timezone':str.refine(t => {
    try { new Intl.DateTimeFormat('en',{timeZone:t}); return true; } catch { return false; }
  }),
  'work.currentRoles':role.array(), 'work.previousRoles':role.array(),
  'work.ventures':z.object({name:str,key:str,role:str,description:str,status:z.enum(['active','past','building'])}).array(),
  'work.projects':z.object({name:str,key:str,description:str,status:z.enum(['active','past','building','shipped'])}).array(),
  'personal.favoriteBooks':z.object({title:str}).array(),
};

function schema(example: unknown, path = ''): z.ZodType {
  if (Object.prototype.hasOwnProperty.call(fields,path)) return fields[path]!;
  if (example === null) return z.number().nullable();
  if (Array.isArray(example)) return schema(example[0] ?? '',path+'[]').array();
  if (typeof example === 'object') return z.object(Object.fromEntries(
    Object.entries(example).map(([key,v]) => [key,schema(v,path ? path+'.'+key : key)])));
  if (typeof example === 'boolean') return z.boolean();
  if (typeof example === 'number') return z.number();
  return str;
}

export function validateProfile(value: unknown) {
  const result = schema(defaults).safeParse(value);
  if (!result.success) throw Error('Invalid RUPERT_LIFE_PROFILE fields: ' +
    result.error.issues.map(i => i.path.join('.') || 'root').join(', '));
  // Validate without stripping optional installation-specific fields.
}
