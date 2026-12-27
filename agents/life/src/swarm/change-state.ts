import { settings } from '../profile/settings';
export const REPO_RENAMES: Readonly<Record<string, string>> = settings.repoRenames;
export const repoKey = (fullName: string): string => REPO_RENAMES[fullName.toLowerCase()] ?? fullName;
