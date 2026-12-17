import {
  EnumCollisionStrength,
  type QortalMetadata,
  type QortalSearchParams,
} from 'qapp-core';
import {
  TORQ_ENTITY_POST,
  TORQ_ENTITY_ROOT,
  TORQ_POST_APP_NAME,
  TORQ_PUBLIC_SALT,
  type TorqIdentifierOperations,
} from './torqShare';

/*
 * Torq posts that carry an article's conversation (Torq Standard, comments,
 * section 13): a post shared from SubWire, or written in Torq around an
 * article's link. Their replies are the article's comments, and their likes
 * count as likes of the article, each reader once.
 *
 * Core can't search a post's body, so the posts are found by their
 * description: a post shared from SubWire says "on SubWire", and Torq keeps
 * a post's words and hashtags there. A post whose words never name SubWire
 * isn't found.
 */

/** A Torq post that carries an article's thread. */
export interface CarryingPost {
  name: string;
  identifier: string;
  created: number;
}

export interface TorqArticlePosts {
  /** The posts by article subject (`DOCUMENT:{author}\n{identifier}`), oldest first. */
  posts: Map<string, CarryingPost[]>;
  /** Every like of those posts by article identifier, newest first. */
  likes: Map<string, QortalMetadata[]>;
}

type Search = (params: QortalSearchParams) => Promise<QortalMetadata[]>;

/** How long one lookup is reused. */
const MAX_AGE = 5 * 60 * 1000;
/** After a failed lookup, how long until the next try. */
const RETRY_DELAY = 30 * 1000;
/** A post's body that hasn't come within this long is left out this time. */
const BODY_TIMEOUT_MS = 5000;
const BODY_CONCURRENCY = 6;
const MAX_SUBJECT_CHARS = 400;

const EMPTY: TorqArticlePosts = { posts: new Map(), likes: new Map() };

let cache: { expiresAt: number; promise: Promise<TorqArticlePosts> } | null =
  null;
// Post bodies by name, identifier and version: an edit makes a new key.
const bodies = new Map<string, unknown>();

const lower = (name: unknown) =>
  String(name ?? '')
    .trim()
    .toLowerCase();

function decode(raw: unknown): unknown {
  if (raw && typeof raw === 'object') return 'error' in raw ? null : raw;
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    // Not JSON text: try base64.
  }
  try {
    const bytes = Uint8Array.from(atob(raw.trim()), (ch) => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

async function fetchBody(row: QortalMetadata): Promise<unknown> {
  const key = `${row.name}|${row.identifier}|${row.updated || row.created}`;
  if (bodies.has(key)) return bodies.get(key);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      qortalRequest({
        action: 'FETCH_QDN_RESOURCE',
        service: 'DOCUMENT',
        name: row.name,
        identifier: row.identifier,
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), BODY_TIMEOUT_MS);
      }),
    ]);
    const body = decode(raw);
    if (body) bodies.set(key, body);
    return body;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The article link a post's text starts its links with, as a subject. */
function firstLinkSubject(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const link = /qortal:\/\/\S+/i.exec(text)?.[0];
  if (!link) return null;
  const match =
    /^qortal:\/\/app\/[^/\s]+\/(?:article|publication)\/([^/\s]+)\/([^/?#\s]+)/i.exec(
      link
    );
  if (!match) return null;
  try {
    const name = decodeURIComponent(match[1]);
    const identifier = decodeURIComponent(match[2]);
    return `DOCUMENT:${lower(name)}\n${identifier}`;
  } catch {
    return null;
  }
}

/**
 * The article subject a post carries, or null. Only a public first post
 * carries one: in `conversation`, or, when the post names none, through the
 * first link in its text. `conversation: null` means the writer left the
 * comments out.
 */
export function carriedArticleSubject(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const post = data as {
    groupId?: unknown;
    location?: unknown;
    conversation?: unknown;
    text?: unknown;
  };
  if (post.groupId || post.location) return null;
  let subject: string | null = null;
  if (post.conversation === undefined) {
    subject = firstLinkSubject(post.text);
  } else if (post.conversation && typeof post.conversation === 'object') {
    const named = (post.conversation as { subject?: unknown }).subject;
    subject = typeof named === 'string' ? named.trim() : null;
  }
  if (!subject || subject.length > MAX_SUBJECT_CHARS) return null;
  // An article is a DOCUMENT with an identifier; Q-Tube's videos are left out.
  const match = /^DOCUMENT:[^\n]+\n(\S+)$/.exec(subject);
  if (!match || match[1].startsWith('qtube_')) return null;
  return subject;
}

/** The article identifier of a subject made by `carriedArticleSubject`. */
const subjectIdentifier = (subject: string) =>
  subject.slice(subject.indexOf('\n') + 1);

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return out;
}

async function lookUp(
  identifierOperations: TorqIdentifierOperations,
  search: Search
): Promise<TorqArticlePosts> {
  // Every Torq post's identifier starts with the same three hashes.
  const sample = await identifierOperations.buildIdentifierFromRaw(
    TORQ_POST_APP_NAME,
    TORQ_PUBLIC_SALT,
    TORQ_ENTITY_POST,
    TORQ_ENTITY_ROOT,
    false
  );
  const parts = (sample || '').split('-');
  if (parts.length < 4) throw new Error('No Torq post identifier');
  const postPrefix = `${parts.slice(0, 3).join('-')}-`;

  // Core ignores the description when an identifier prefix is given too.
  const rows = await search({
    service: 'DOCUMENT',
    description: 'subwire',
    limit: 0,
  } as QortalSearchParams);
  const candidates = rows.filter(
    (row) => row.name && row.identifier?.startsWith(postPrefix)
  );

  const subjects = await mapLimit(candidates, BODY_CONCURRENCY, async (row) =>
    carriedArticleSubject(await fetchBody(row))
  );

  const posts = new Map<string, CarryingPost[]>();
  candidates.forEach((row, i) => {
    const subject = subjects[i];
    if (!subject) return;
    const post = {
      name: row.name,
      identifier: row.identifier,
      created: row.created || 0,
    };
    const list = posts.get(subject);
    if (list) list.push(post);
    else posts.set(subject, [post]);
  });
  for (const list of posts.values()) list.sort((a, b) => a.created - b.created);

  const likeHash = await identifierOperations.hashString(
    'like',
    EnumCollisionStrength.HIGH,
    TORQ_PUBLIC_SALT
  );
  const likes = new Map<string, QortalMetadata[]>();
  if (!likeHash) return { posts, likes };
  const carried = [...posts.entries()].flatMap(([subject, list]) =>
    list.map((post) => ({ subject, post }))
  );
  const postLikes = await mapLimit(
    carried,
    BODY_CONCURRENCY,
    async ({ post }) => {
      const postHash = await identifierOperations.hashString(
        post.identifier,
        EnumCollisionStrength.HIGH,
        TORQ_PUBLIC_SALT
      );
      if (!postHash) return [];
      return search({
        service: 'DOCUMENT',
        identifier: likeHash + postHash,
        limit: 0,
      });
    }
  );
  carried.forEach(({ subject }, i) => {
    const identifier = subjectIdentifier(subject);
    const list = likes.get(identifier);
    if (list) list.push(...postLikes[i]);
    else likes.set(identifier, [...postLikes[i]]);
  });
  const when = (like: QortalMetadata) => like.updated || like.created || 0;
  for (const list of likes.values()) list.sort((a, b) => when(b) - when(a));
  return { posts, likes };
}

/**
 * The Torq posts that carry articles, and their likes, from one lookup that
 * every card and page shares. Never fails: a failed lookup gives nothing,
 * and is tried again a little later.
 */
export function loadTorqArticlePosts(
  identifierOperations: TorqIdentifierOperations,
  search: Search
): Promise<TorqArticlePosts> {
  if (cache && Date.now() < cache.expiresAt) return cache.promise;
  const entry: NonNullable<typeof cache> = {
    expiresAt: Date.now() + MAX_AGE,
    promise: Promise.resolve(EMPTY),
  };
  entry.promise = lookUp(identifierOperations, search).catch((error) => {
    console.error('Failed to load Torq posts:', error);
    entry.expiresAt = Date.now() + RETRY_DELAY;
    return EMPTY;
  });
  cache = entry;
  return entry.promise;
}

/**
 * An article's likes with its Torq posts' likes added: each reader once,
 * the SubWire like first when a reader gave both.
 */
export function withTorqLikes(
  likes: readonly QortalMetadata[],
  torqLikes: readonly QortalMetadata[] | undefined
): QortalMetadata[] {
  if (!torqLikes?.length) return [...likes];
  const seen = new Set(likes.map((like) => lower(like.name)));
  const merged = [...likes];
  for (const like of torqLikes) {
    const name = lower(like.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    merged.push(like);
  }
  return merged;
}

/**
 * The post a comment written in Torq was most likely written under: the
 * newest of the article's Torq posts made before the comment, else the
 * first one. A comment doesn't name its post.
 */
export function postForComment(
  posts: readonly CarryingPost[] | undefined,
  commentCreated: number | undefined
): CarryingPost | null {
  if (!posts?.length) return null;
  const before = commentCreated
    ? posts.filter((post) => post.created <= commentCreated)
    : [];
  return before[before.length - 1] ?? posts[0];
}
