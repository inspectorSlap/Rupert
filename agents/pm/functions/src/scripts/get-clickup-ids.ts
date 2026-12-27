import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { settings } from '../profile/settings';

const envPath = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const match = line.match(/^([A-Z_0-9]+)=(.+)$/);
    if (match) process.env[match[1]] = match[2].trim();
  }
}

const TOKEN       = process.env.CLICKUP_API_TOKEN;
const WORKSPACE   = process.env.CLICKUP_WORKSPACE_ID;
const TARGET_SPACE = settings.clickup.space;

const TARGET_FOLDER = settings.clickup.folder;

const client = axios.create({
  baseURL: 'https://api.clickup.com/api/v2',
  headers: { Authorization: TOKEN },
});

async function main() {
  if (!TOKEN || !WORKSPACE) {
    console.error('\n❌  CLICKUP_API_TOKEN and CLICKUP_WORKSPACE_ID must be set in .env\n');
    process.exit(1);
  }

  console.log('\n─────────────────────────────────────────────────────');
  console.log(' Rupert — ClickUp ID Fetcher');
  console.log('─────────────────────────────────────────────────────\n');

  const spacesRes = await client.get(`/team/${WORKSPACE}/space`);
  const spaces    = spacesRes.data.spaces as any[];
  const targetSpace    = spaces.find(s => s.name.toLowerCase().includes(TARGET_SPACE.toLowerCase()));

  if (!targetSpace) {
    console.error(`❌  No space matching "${TARGET_SPACE}" found in workspace ${WORKSPACE}.`);
    console.error(`    Available spaces: ${spaces.map((s: any) => s.name).join(', ')}\n`);
    process.exit(1);
  }

  console.log(`✅  Found space: ${targetSpace.name} (${targetSpace.id})\n`);

  const foldersRes = await client.get(`/space/${targetSpace.id}/folder`);
  const folders    = foldersRes.data.folders as any[];

  const targetFolder = folders.find((f: any) => f.name.toLowerCase().includes(TARGET_FOLDER.toLowerCase()));
  if (!targetFolder) {
    console.error(`❌  Could not find a ${TARGET_FOLDER} folder in the ${TARGET_SPACE} space.`);
    console.error(`    Folders found: ${folders.map((f: any) => f.name).join(', ')}\n`);
    process.exit(1);
  }

  console.log(`✅  Found folder: ${targetFolder.name} (${targetFolder.id})\n`);

  const folderListsRes = await client.get(`/folder/${targetFolder.id}/list`);
  const folderLists    = folderListsRes.data.lists as any[];

  const listsRes      = await client.get(`/space/${targetSpace.id}/list`);
  const spaceLists    = listsRes.data.lists as any[];

  console.log('─────────────────────────────────────────────────────');
  console.log(' Add these to your .env file:');
  console.log('─────────────────────────────────────────────────────\n');

  for (const list of settings.clients.lists) {
    const candidates = list.inFolder ? folderLists : spaceLists;
    printEnvLine(list.secret, candidates.find((l: any) => l.name.toLowerCase().includes(list.match)));
  }

  console.log('\nThen set them as Firebase secrets:');
  console.log(`  firebase functions:secrets:set ${settings.clients.lists[0]?.secret ?? 'CLICKUP_LIST_NAME'}`);
  console.log('  ... (repeat for each)\n');

  console.log('─────────────────────────────────────────────────────');
  console.log(` All lists found in ${TARGET_SPACE} space (for reference):`);
  console.log('─────────────────────────────────────────────────────\n');

  for (const folder of folders) {
    console.log(`  📁 ${folder.name}`);
    const lr = await client.get(`/folder/${folder.id}/list`);
    for (const l of lr.data.lists) {
      console.log(`     └─ ${l.name} → ${l.id}`);
    }
  }

  console.log('\n  (folderless lists)');
  for (const l of spaceLists) {
    console.log(`     └─ ${l.name} → ${l.id}`);
  }
  console.log('');
}

function printEnvLine(key: string, list: any) {
  if (list) {
    console.log(`${key}=${list.id}   # ${list.name}`);
  } else {
    console.log(`${key}=   # ⚠️  NOT FOUND — check list name in ClickUp`);
  }
}

main().catch(err => {
  console.error('\n❌  Error:', err.message);
  process.exit(1);
});
