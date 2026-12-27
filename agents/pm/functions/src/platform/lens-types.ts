const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const typesModule: Promise<any> = esmImport('@holonograph/types-public').catch((err) => ({ loadError: err }));

export async function loadLensTypes(): Promise<any> {
  const mod = await typesModule;
  if (mod.loadError) throw mod.loadError;
  return mod;
}
