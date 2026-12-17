import { EnumCollisionStrength, objectToBase64 } from 'qapp-core';
import { SERVICE_DOCUMENT, useTestIdentifiers } from '../constants/qdn';
import { articleLink } from './appLinks';

/*
 * Sharing an article as a Torq post.
 *
 * Torq, like Quitter before it, publishes its posts under the app name
 * 'quitter' with the salt below. A post made here is therefore a real Torq
 * post: it shows in Torq's feeds, and in Quitter too. The post body is the
 * same base64 JSON both apps read: { text, timestamp, name }, plus an
 * optional conversation that ties the post's replies to the article's
 * comment thread.
 */

export const TORQ_POST_APP_NAME = useTestIdentifiers
  ? 'test-social-2-dev2'
  : 'quitter';
export const TORQ_PUBLIC_SALT = '6hMqDBxky6j1G2wZEHgIiOeApj3x3CP8LQwg0Ok0RVc=';
export const TORQ_ENTITY_POST = 'POST';
export const TORQ_ENTITY_ROOT = 'ROOT';

export const TORQ_QAPP_NAME = 'Torq';
export const TORQ_POST_MAX_CHARS = 2000;

/** Core caps a resource description at 240 bytes. */
const DESCRIPTION_MAX_BYTES = 240;
/** Below this many bytes, a slice of the text isn't worth adding. */
const MIN_TEXT_BYTES = 24;
/** A conversation subject's limit (Torq Standard, comments, section 2). */
const SUBJECT_MAX_BYTES = 200;
const HASHTAG_MAX_CHARS = 70;

export interface TorqConversation {
  subject: string;
  publisher?: string;
}

export interface TorqSharePost {
  text: string;
  timestamp: number;
  name: string;
  conversation?: TorqConversation;
}

/** The parts of qapp-core's identifierOperations this module uses. */
export interface TorqIdentifierOperations {
  buildIdentifierFromRaw: (
    appName: string,
    publicSalt: string,
    entityType: string,
    parentId: string | null,
    /** Keep false: true drops the unique part, so every post would share one identifier. */
    noUniqueId?: boolean
  ) => Promise<string | null | undefined>;
  hashString: (
    value: string,
    strength: EnumCollisionStrength,
    customPublicSalt?: string
  ) => Promise<string | null | undefined>;
}

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/**
 * The article's link: the form SubWire has always shared, or, from a copy
 * published under another name to test it, a link to that copy.
 */
export function buildArticleLink(name: string, identifier: string): string {
  return articleLink(name, identifier);
}

/** The link that opens a post in Torq. */
export function buildTorqPostLink(name: string, identifier: string): string {
  return `qortal://APP/${TORQ_QAPP_NAME}/post/${encodeURIComponent(name)}/${encodeURIComponent(identifier)}`;
}

/**
 * The subject of an article's comment thread: the service, the author's name
 * in lower case, a line break, then the identifier exactly as published.
 * Returns null when a part is missing or the subject is too long.
 */
export function articleThreadSubject(
  author: string,
  identifier: string
): string | null {
  const name = (author || '').trim().toLowerCase();
  const id = identifier || '';
  if (!name || !id.trim()) return null;
  const subject = `${SERVICE_DOCUMENT}:${name}\n${id}`;
  return byteLength(subject) > SUBJECT_MAX_BYTES ? null : subject;
}

/** Torq's two mention forms: @name, or @{name} when it has other characters. */
function mentionOf(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? `@${name}` : `@{${name}}`;
}

/** The text a share starts with. The sharer can edit it before posting. */
export function buildTorqShareText(p: {
  title: string;
  type: 'essay' | 'episode';
  authorName: string;
  sharerName?: string | null;
  identifier: string;
  hideTitle: boolean;
}): string {
  const link = buildArticleLink(p.authorName, p.identifier);
  const title = p.hideTitle ? '' : (p.title || '').trim();
  const kind = p.type === 'episode' ? 'episode' : 'essay';
  const sharer = (p.sharerName || '').trim();
  const isAuthor =
    !sharer || sharer.toLowerCase() === p.authorName.trim().toLowerCase();

  let head: string;
  if (isAuthor) {
    head = title
      ? `New ${kind} on SubWire: ${title}`
      : `New ${kind} on SubWire`;
  } else {
    const mention = mentionOf(p.authorName.trim());
    head = title
      ? `${title} by ${mention} on SubWire`
      : `A SubWire ${kind} by ${mention}`;
  }
  return `${head}\n\n${link}`;
}

/** Puts the link back at the end if it was removed from the text. */
export function appendLinkIfMissing(text: string, url: string): string {
  const link = url.trim();
  if (!link) return text;
  if (text.includes(link)) return text;
  const trimmed = text.replace(/\s+$/, '');
  return trimmed ? `${trimmed}\n\n${link}` : link;
}

/** The words of a post as Torq's search reads them: no links, no '~'. */
function searchableText(text: string): string {
  return String(text ?? '')
    .replace(/\b(?:https?|qortal):\/\/\S+/gi, ' ')
    .replace(/@\{([^}]*)\}/g, '@$1')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cutToBytes(text: string, maxBytes: number) {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = byteLength(ch);
    if (used + size > maxBytes) return { text: out, cut: true };
    out += ch;
    used += size;
  }
  return { text: out, cut: false };
}

/** Cut at a whole character, and step back to a nearby space so no word is cut in two. */
function startOf(text: string, maxBytes: number): string {
  const { text: start, cut } = cutToBytes(text, maxBytes);
  if (!cut) return start;
  const space = start.search(/\s\S*$/);
  return space > 0 && byteLength(start.slice(space)) <= 24
    ? start.slice(0, space)
    : start;
}

function wrappedTag(tag: string): string {
  return `~${tag.trim().toLowerCase()}~`;
}

/** Every hashtag that still fits beside the other marks, as Torq packs them. */
function packHashtags(tags: string[], extras: string[]): string {
  const seen = new Set<string>();
  const chosen: string[] = [];
  const reserved = extras.filter((part) => part.length > 0);
  for (const raw of tags) {
    const clipped = raw.trim().slice(0, HASHTAG_MAX_CHARS);
    if (!clipped) continue;
    const key = clipped.toLowerCase();
    if (seen.has(key)) continue;
    const keywords = [...chosen, clipped].map(wrappedTag).join(',');
    if (byteLength([keywords, ...reserved].join(',')) > DESCRIPTION_MAX_BYTES)
      break;
    seen.add(key);
    chosen.push(clipped);
  }
  return chosen.map(wrappedTag).join(',');
}

function firstMention(text: string): string | null {
  const re = /@\{([^}]+)\}|(?:^|\s)@([a-zA-Z0-9_-]+)(?=\s|$)/g;
  const match = re.exec(text);
  if (!match) return null;
  const name = (match[1] ?? match[2] ?? '').trim();
  return name || null;
}

/**
 * The post's QDN description, in the format Torq writes when it has no
 * keywords: hashtag and mention marks first, then the start of the text.
 * Torq's word search, hashtag pages and mention alerts all read it.
 */
export async function buildTorqPostDescription(
  text: string,
  author: string,
  hashName: (name: string) => Promise<string | null | undefined>
): Promise<string> {
  const tags = text.match(/#\w+/g) ?? [];

  let mentionMark = '';
  const mentioned = firstMention(text);
  if (mentioned && mentioned.toLowerCase() !== author.trim().toLowerCase()) {
    const hash = await hashName(mentioned);
    if (hash) mentionMark = `~@${hash}~`;
  }

  const tagString = packHashtags(tags, [mentionMark]);
  const marks = [tagString, mentionMark].filter(Boolean).join(',');

  const body = searchableText(text);
  if (!body) return marks;
  const room = DESCRIPTION_MAX_BYTES - byteLength(marks) - (marks ? 1 : 0);
  if (room < MIN_TEXT_BYTES) return marks;
  if (byteLength(body) <= room) return marks ? `${marks}\n${body}` : body;

  const head = marks ? `${marks},~+~` : '~+~';
  const cutRoom = DESCRIPTION_MAX_BYTES - byteLength(head) - 1;
  if (cutRoom < MIN_TEXT_BYTES) return marks;
  return `${head}\n${startOf(body, cutRoom)}`;
}

/** Publishes a text post to Torq and returns its identifier. */
export async function publishTorqPost(p: {
  text: string;
  userName: string;
  identifierOperations: TorqIdentifierOperations;
  publishMultipleResources: (resources: unknown[]) => Promise<unknown>;
  conversation?: TorqConversation | null;
}): Promise<string> {
  if (!p.userName) throw new Error('A Qortal name is needed to post on Torq');
  const trimmed = (p.text || '').trim();
  if (!trimmed) throw new Error('The post is empty');
  if (trimmed.length > TORQ_POST_MAX_CHARS) {
    throw new Error(
      `The post is too long. Torq allows ${TORQ_POST_MAX_CHARS} characters.`
    );
  }

  const identifier = await p.identifierOperations.buildIdentifierFromRaw(
    TORQ_POST_APP_NAME,
    TORQ_PUBLIC_SALT,
    TORQ_ENTITY_POST,
    TORQ_ENTITY_ROOT,
    false // noUniqueId: each post gets its own identifier
  );
  if (!identifier) throw new Error('Could not create the Torq post');

  const subject = p.conversation?.subject;
  const publisher = p.conversation?.publisher;
  const post: TorqSharePost = {
    text: trimmed,
    timestamp: Date.now(),
    name: p.userName,
    ...(subject
      ? { conversation: { subject, ...(publisher ? { publisher } : {}) } }
      : {}),
  };

  const description = await buildTorqPostDescription(
    trimmed,
    p.userName,
    (name) =>
      p.identifierOperations.hashString(
        name,
        EnumCollisionStrength.HIGH,
        TORQ_PUBLIC_SALT
      )
  );

  await p.publishMultipleResources([
    {
      service: SERVICE_DOCUMENT,
      name: p.userName,
      identifier,
      data64: await objectToBase64(post),
      ...(description ? { description } : {}),
    },
  ]);

  return identifier;
}
