import { useEffect, useState } from 'react';
import {
  EnumCollisionStrength,
  QortalMetadata,
  useGlobal,
  useListReturn,
} from 'qapp-core';
import { loadTorqArticlePosts, withTorqLikes } from '../utils/torqPosts';

// How long one search of every like is reused before cards search again.
const LIKE_INDEX_MAX_AGE = 5 * 60 * 1000;
// After a failed search, how long cards wait before trying again.
const LIKE_INDEX_RETRY_DELAY = 30 * 1000;

type LikeIndex = Map<string, QortalMetadata[]>;

type LikeHelpers = Pick<
  ReturnType<typeof useGlobal>,
  'identifierOperations' | 'lists'
>;

let likeIndex: {
  expiresAt: number;
  promise: Promise<LikeIndex | null>;
  failed?: boolean;
} | null = null;
// The index each like list in qapp-core's list store was last filled from.
const seededFrom = new Map<string, LikeIndex>();

// A like is a DOCUMENT whose identifier is h('like') + h(article identifier),
// so a single prefix search on h('like') finds the likes of every article.
// The likes of Torq posts that carry an article are added to its own.
// Resolves to null when the search fails, which is logged once here rather
// than by every card. `retry` searches again at once after a failure.
function loadLikeIndex(
  likeHash: string,
  { identifierOperations, lists }: LikeHelpers,
  retry = false
) {
  const search = lists.fetchResourcesResultsOnly;
  if (
    likeIndex &&
    Date.now() < likeIndex.expiresAt &&
    !(retry && likeIndex.failed)
  ) {
    return likeIndex.promise;
  }
  const entry: NonNullable<typeof likeIndex> = {
    expiresAt: Date.now() + LIKE_INDEX_MAX_AGE,
    promise: Promise.resolve<LikeIndex | null>(null),
  };
  entry.promise = Promise.all([
    search({
      service: 'DOCUMENT',
      identifier: likeHash,
      prefix: true,
      limit: 0,
    }),
    loadTorqArticlePosts(identifierOperations, search),
  ]).then(
    async ([results, torq]) => {
      const index: LikeIndex = new Map();
      for (const like of results) {
        const likes = index.get(like.identifier);
        if (likes) likes.push(like);
        else index.set(like.identifier, [like]);
      }
      // Likes of Torq posts that carry an article count as its likes.
      for (const [article, torqLikes] of torq.likes) {
        const articleHash = await identifierOperations.hashString(
          article,
          EnumCollisionStrength.HIGH
        );
        if (!articleHash) continue;
        const identifier = likeHash + articleHash;
        index.set(
          identifier,
          withTorqLikes(index.get(identifier) ?? [], torqLikes)
        );
      }
      return index;
    },
    (error) => {
      console.error('Failed to load like counts:', error);
      entry.expiresAt = Date.now() + LIKE_INDEX_RETRY_DELAY;
      entry.failed = true;
      return null;
    }
  );
  likeIndex = entry;
  return entry.promise;
}

/**
 * The likes on each of these articles (a like's name is the reader who gave
 * it), from the same search of every like that the cards share. Null when
 * that search failed. `retry` searches again at once after a failure.
 */
export async function loadArticleLikes(
  articleIdentifiers: readonly string[],
  { identifierOperations, lists }: LikeHelpers,
  { retry = false }: { retry?: boolean } = {}
): Promise<Map<string, QortalMetadata[]> | null> {
  const likeHash = await identifierOperations.hashString(
    'like',
    EnumCollisionStrength.HIGH
  );
  if (!likeHash) return null;
  const [index, articleHashes] = await Promise.all([
    loadLikeIndex(likeHash, { identifierOperations, lists }, retry),
    Promise.all(
      articleIdentifiers.map((identifier) =>
        identifierOperations.hashString(identifier, EnumCollisionStrength.HIGH)
      )
    ),
  ]);
  if (!index) return null;
  return new Map(
    articleIdentifiers.map((identifier, i) => [
      identifier,
      index.get(likeHash + articleHashes[i]) ?? [],
    ])
  );
}

/**
 * Number of likes on an article, for its card. All cards share one search of
 * every like instead of one search each. The counts go into the same list as
 * the article page's like count, so a like given there shows on the card.
 * Undefined until known.
 */
export function useCardLikeCount(articleIdentifier: string | undefined) {
  const { identifierOperations, lists } = useGlobal();
  const [likeIdentifier, setLikeIdentifier] = useState<string | null>(null);
  const likes = useListReturn(likeIdentifier);

  useEffect(() => {
    setLikeIdentifier(null);
    if (!articleIdentifier || !identifierOperations) return;
    let active = true;

    const load = async () => {
      const [likeHash, articleHash] = await Promise.all([
        identifierOperations.hashString('like', EnumCollisionStrength.HIGH),
        identifierOperations.hashString(
          articleIdentifier,
          EnumCollisionStrength.HIGH
        ),
      ]);
      if (!likeHash || !articleHash) return;
      const index = await loadLikeIndex(likeHash, {
        identifierOperations,
        lists,
      });
      if (!index) return;
      const identifier = likeHash + articleHash;
      if (seededFrom.get(identifier) !== index) {
        seededFrom.set(identifier, index);
        lists.addList(identifier, index.get(identifier) ?? []);
      }
      if (active) setLikeIdentifier(identifier);
    };

    load().catch((error) => {
      console.error('Failed to load like counts:', error);
    });
    return () => {
      active = false;
    };
  }, [articleIdentifier, identifierOperations, lists]);

  return likeIdentifier ? likes.length : undefined;
}
