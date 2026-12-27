import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { randomUUID } from 'crypto';
import { lensCall } from '../platform/lens-call';
import { getOperatorProfile, applyProfileChange, formatProfile, PROFILE_PATHS, type ProfilePath } from '../profile/operator';
import { deliver } from '../comms/deliver';
import { byModel } from '../comms/made-by';
import { strictTool } from '../platform/strict-tools';

export interface CardContext { kind: string; title: string; text: string; ref?: string }
export interface ProfileUpdate { op: 'add' | 'remove' | 'set'; path: ProfilePath; value: string; reason: string; changeId: string | null }

export const PROPOSE_TOOL = strictTool({
  name: 'propose_profile_changes',
  description: settings.profileProposal,
  input_schema: {
    type: 'object' as const,
    properties: {
      changes: { type: 'array', items: { type: 'object', properties: {
        op:     { type: 'string', enum: ['add', 'remove', 'set'] },
        path:   { type: 'string', enum: [...PROFILE_PATHS] },
        value:  { type: 'string', description: 'The exact entry to add/remove (or the new style text for set). For remove, copy the existing entry verbatim.' },
        reason: { type: 'string', description: settings.profileReason },
      }, required: ['op', 'path', 'value', 'reason'] } },
    },
    required: ['changes'],
  },
});

const SYSTEM = (profile: string) => `${settings.profileProposalPrompt}${profile}`;

export async function processCardReply(input: { card: CardContext; message: string; reply: string; sessionId?: string }, runMode: 'production' | 'eval' = 'production'): Promise<ProfileUpdate[]> {
  const profile = await getOperatorProfile();
  const res = await lensCall('life.profile-update-v1', {
    intent: 'life-profile-update',
    system: SYSTEM(formatProfile(profile)),
    user: `[CARD — ${input.card.kind}: "${input.card.title}"]\n${input.card.text.slice(0, 3000)}\n\n[${settings.operatorName.toUpperCase()}]\n${input.message.slice(0, 2000)}\n\n[RUPERT'S ANSWER]\n${input.reply.slice(0, 3000)}`,
    tools: [PROPOSE_TOOL as any], toolChoice: { type: 'tool', name: 'propose_profile_changes' },
    model: 'claude-haiku-5-5', maxTokens: 500, correlationId: `profile-update-${randomUUID().slice(0, 8)}`, runMode,
    substrate: { 'swarm.trigger_kind': 'event', 'grounding.card_kind': input.card.kind, 'grounding.profile_version': String(profile.version ?? 1) },
  });
  const tu: any = (res.content as any[]).find(b => b?.type === 'tool_use' && b?.name === 'propose_profile_changes');
  const proposed: any[] = Array.isArray(tu?.input?.changes) ? tu.input.changes.slice(0, 5) : [];
  const applied: ProfileUpdate[] = [];
  for (const c of proposed) {
    if (!PROFILE_PATHS.includes(c.path)) continue;
    try {
      const changeId = await applyProfileChange({ op: c.op, path: c.path, value: String(c.value), source: 'reply', reason: String(c.reason ?? ''),
        ref: [input.card.ref, input.sessionId].filter(Boolean).join(' · ') || undefined });
      if (changeId) applied.push({ op: c.op, path: c.path, value: String(c.value), reason: String(c.reason ?? ''), changeId });
    } catch (e: any) {
      logger.warn('profile reply: change rejected', { path: c.path, err: e?.message });
    }
  }
  if (applied.length) {
    await deliver({
      madeBy: byModel('life.profile-update-v1'),
      source: 'profile', title: `Profile updated (${applied.length})`,
      body: applied.map(a => `${a.op === 'remove' ? 'Removed' : a.op === 'set' ? 'Set' : 'Added'} · ${a.path}: ${a.value}`).join('\n') + '\n\nSay "undo that" in chat to revert.',
      grounding: { changeIds: applied.map(a => a.changeId).join(','), card: input.card.kind },
    }).catch((e: any) => logger.warn('profile reply: feed note failed', { err: e?.message }));
  }
  logger.info('profile reply processed', { card: input.card.kind, proposed: proposed.length, applied: applied.length });
  return applied;
}
