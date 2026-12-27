import { db, admin } from '../firestore/admin';
import { createHash, randomUUID } from 'crypto';
import * as logger from 'firebase-functions/logger';
import { lensCall } from '../platform/lens-call';
import { getSeenArticleIds, markArticlesSeen } from './topics';

import { COL } from '../firestore/collections';
export async function scoreNovelty(
  articleTitle: string,
  articleSnippet: string,
  recentItems: any[],
  topicId?: string,
  articleId?: string,
): Promise<{ noveltyScore: number; newInformation?: string; skipReason?: string }> {
  const systemPrompt = 'You score article novelty for a personal news curation system. Return only the tool call.';
  const userMsg = `Recent items on this topic:\n${JSON.stringify(recentItems, null, 2)}\n\nNew article: ${articleTitle}\n${articleSnippet}\n\nDoes this contain new information not covered above? Score 0-100.`;

  const lensResult = await lensCall('life.news-novelty-score-v1', {
    intent:        'life-news-novelty-score',
    system:        systemPrompt,
    user:          userMsg,
    model:         'claude-haiku-5-5',
    maxTokens:     256,
    toolChoice:    { type: 'auto' },
    tools: [
      {
        name: 'score_novelty',
        description: 'Score the novelty of an article relative to recently seen content.',
        input_schema: {
          type: 'object' as const,
          properties: {
            noveltyScore: {
              type: 'number',
              description: 'Novelty score from 0 (fully redundant) to 100 (entirely new information)',
            },
            newInformation: {
              type: 'string',
              description: 'Brief description of what new information the article contains, if any.',
            },
            skipReason: {
              type: 'string',
              description: 'Reason to skip the article if it is redundant.',
            },
          },
          required: ['noveltyScore'],
        },
      },
    ],
    correlationId: `news-${topicId ?? 'unknown'}-${articleId ?? randomUUID().slice(0, 8)}`,
    substrate: {
      'prompt_versions.news_novelty': createHash('sha1').update(systemPrompt).digest('hex'),
      'news.recent_item_count':      recentItems.length,
      'news.recent_items_compared':  recentItems.length,
      'news.article_snippet_len':    articleSnippet.length,
      'news.topic_id':               String(topicId ?? 'unknown'),
      'swarm.trigger_kind':          'event',
    },
  });
  const response = {
    content: lensResult.content,
    stop_reason: lensResult.stop_reason,
    usage: lensResult.usage,
  };

  const toolUse = response.content.find((b: any) => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') {
    logger.warn('scoreNovelty: no tool_use block returned, defaulting to 50');
    return { noveltyScore: 50 };
  }

  const input = toolUse.input as any;
  return {
    noveltyScore: typeof input.noveltyScore === 'number' ? input.noveltyScore : 50,
    newInformation: input.newInformation,
    skipReason: input.skipReason,
  };
}

export async function processNewsItem(
  topicId: string,
  article: { id: string; title: string; snippet: string; url: string; source: string }
): Promise<void> {

  const seenIds = await getSeenArticleIds(topicId);
  if (seenIds.includes(article.id)) {
    logger.info('processNewsItem: already seen', { topicId, articleId: article.id });
    return;
  }

  const recentSnap = await db
    .collection(COL.newsItems)
    .where('topicId', '==', topicId)
    .orderBy('createdAt', 'desc')
    .limit(5)
    .get();

  const recentItems = recentSnap.docs.map(d => {
    const data = d.data();
    return { title: data.title, snippet: data.snippet, newInformation: data.newInformation };
  });

  const { noveltyScore, newInformation, skipReason } = await scoreNovelty(
    article.title,
    article.snippet,
    recentItems,
    topicId,
    article.id,
  );

  const now = admin.firestore.Timestamp.now();
  await db.collection(COL.newsItems).add({
    topicId,
    articleId: article.id,
    title: article.title,
    url: article.url,
    source: article.source,
    snippet: article.snippet,
    noveltyScore,
    newInformation: newInformation ?? null,
    skipReason: skipReason ?? null,
    notified: false,
    createdAt: now,
  });

  if (noveltyScore > 60) {
    await db.collection(COL.newsAlerts).add({
      topicId,
      articleId: article.id,
      title: article.title,
      url: article.url,
      message: newInformation ?? article.title,
      notified: false,
      createdAt: now,
    });
    logger.info('processNewsItem: high novelty alert created', { topicId, articleId: article.id, noveltyScore });
  }

  await markArticlesSeen(topicId, [article.id]);

  logger.info('processNewsItem: processed', { topicId, articleId: article.id, noveltyScore });
}
