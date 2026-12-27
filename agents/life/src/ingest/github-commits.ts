import { db, admin } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import type { GitHubCommit } from '../environment/adapters/github';
import { workDay } from '../environment/adapters/github';

export async function archiveGithubCommits(commits: GitHubCommit[]): Promise<number> {
  const withSha = commits.filter(c => c.sha);
  for (let i = 0; i < withSha.length; i += 400) {
    const batch = db.batch();
    for (const c of withSha.slice(i, i + 400)) {
      batch.set(db.collection(RAW.githubCommits).doc(c.sha!), { ...c, workDay: workDay(c.at), archivedAt: admin.firestore.Timestamp.now() }, { merge: true });
    }
    await batch.commit();
  }
  return withSha.length;
}

export async function readGithubCommitArchive(sinceIso: string): Promise<GitHubCommit[]> {
  const s = await db.collection(RAW.githubCommits).where('at', '>=', sinceIso).orderBy('at', 'desc').get();
  return s.docs.map(d => { const x = d.data(); return { sha: x.sha, account: x.account, repo: x.repo, message: x.message, at: x.at }; });
}
