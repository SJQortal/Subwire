import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { alpha, useTheme } from '@mui/material/styles';
import {
  Avatar,
  Box,
  Button,
  Chip,
  Link,
  Tooltip,
  Typography,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { showError, showSuccess } from 'qapp-core';
import { formatDistanceToNowStrict } from 'date-fns';
import {
  buildBody,
  COMMENTS_APP,
  lowerName,
  readBodyTip,
  tipsAgree,
  type Tqc1Body,
  type Tqc1Node,
} from '../../utils/tqc1';
import {
  bodyExtras,
  commentShows,
  readCommentBody,
  type PendingState,
} from '../../utils/tqc1Qdn';
import { bodyKey } from '../../hooks/useCommentThread';
import { copyToClipboard } from '../../utils/clipboard';
import { formatQort } from '../../utils/tipQdn';
import { articleLink } from '../../utils/appLinks';
import { CommentText } from './CommentText';
import { CommentComposer } from './CommentComposer';
import { TipBadge, type TipBadgeState } from './TipBadge';
import { TorqPostChip } from './TorqPostChip';
import type { CommentTips } from '../../hooks/useCommentTips';

const MAX_DEPTH = 3;
const COLLAPSE_OVER = 3;
const SHOWN_WHEN_COLLAPSED = 2;

/** What every comment of one thread needs to know. */
export interface CommentContext {
  /** The article's author: the subject's publisher. */
  publisher: string;
  articleIdentifier: string;
  myName: string;
  bodies: Map<string, Tqc1Body | null>;
  pendingStates: Map<string, PendingState>;
  /** The comments' tips, checked on chain. */
  tips: CommentTips;
  locked: boolean;
  /** Comments the author pinned. */
  pinned: Set<string>;
  knownNames: string[];
  replyingTo: string | null;
  setReplyingTo: Dispatch<SetStateAction<string | null>>;
  /** Comments whose replies are all shown. */
  expanded: Set<string>;
  expand: (C: string) => void;
  glowC: string | null;
  /** The comment last asked for ("View comment", a link): shown even if hidden. */
  reveal: { C: string; seq: number } | null;
  reply: (node: Tqc1Node, text: string) => Promise<boolean>;
  edit: (node: Tqc1Node, text: string) => Promise<boolean>;
  askDelete: (node: Tqc1Node) => void;
  /** Set for the article's author: pin and hide comments. */
  moderate: {
    togglePin: (node: Tqc1Node) => void;
    toggleHide: (node: Tqc1Node) => void;
  } | null;
}

const actionSx = {
  textTransform: 'none',
  minWidth: 0,
  px: 1,
  py: 0.25,
  fontSize: '0.8rem',
  color: 'text.secondary',
} as const;

/** How a comment's tip shows: null when it has none that counts. */
function tipShown(
  node: Tqc1Node,
  ctx: CommentContext,
  isMine: boolean,
  pending: PendingState | undefined,
  body: Tqc1Body | null
): { amount: number; state: TipBadgeState } | null {
  if (!node.tip || node.deleted) return null;
  // Your own, just sent: you paid it, so it shows at once.
  if (isMine && pending) {
    const own = readBodyTip(body);
    if (own && tipsAgree(node.tip, own)) {
      return { amount: own.amount, state: 'own' };
    }
  }
  const tip = ctx.tips.tips.get(node.identifier);
  if (tip) return { amount: tip.amount, state: tip.state };
  // Checked and not counted: a plain comment.
  if (ctx.tips.checked.has(node.identifier)) return null;
  return { amount: Number(node.tip.amountText), state: 'checking' };
}

/** The text to show: the body when it is here, else the description's. */
function textOf(node: Tqc1Node, bodies: Map<string, Tqc1Body | null>) {
  const body = bodies.get(bodyKey(node));
  if (body) return { text: body.text, whole: true, body };
  // A tip alone needs the body only to check it: the text is whole.
  if (node.needsBody && (node.textCut || node.hasMedia)) {
    return { text: `${node.text ?? ''}…`, whole: false, body: null };
  }
  return { text: node.text ?? '', whole: true, body: null };
}

export function CommentItem({
  node,
  depth,
  parentName,
  pinnedCopy,
  ctx,
}: {
  node: Tqc1Node;
  depth: number;
  /** Set when replies no longer indent: shown as "↳ Name" above the text. */
  parentName?: string;
  /** A pinned reply shown again on top: no replies, and the link goes to the one in the thread. */
  pinnedCopy?: boolean;
  ctx: CommentContext;
}) {
  const navigate = useNavigate();
  const theme = useTheme();
  const [editing, setEditing] = useState(false);
  // Words that couldn't be published, back in their box when it opens again.
  const [editDraft, setEditDraft] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const revealSeq =
    ctx.reveal && ctx.reveal.C === node.C ? ctx.reveal.seq : null;

  // Asked for by name: the reader wants the words, not the fold.
  useEffect(() => {
    if (revealSeq !== null) setShowHidden(true);
  }, [revealSeq]);

  // The body an edit starts from, to size the box by the body it publishes.
  const [editBody, setEditBody] = useState<Tqc1Body | null>(null);

  useEffect(() => {
    if (!editing) return;
    let alive = true;
    readCommentBody(node)
      .then((found) => {
        if (alive && found) setEditBody(found);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [editing, node]);

  if (!commentShows(node)) return null;
  const visibleReplies = pinnedCopy ? [] : node.replies.filter(commentShows);
  const replyKey = pinnedCopy ? `pinned-${node.C}` : node.C;

  const isMine = !!ctx.myName && lowerName(node.name) === lowerName(ctx.myName);
  const isPublisher = lowerName(node.name) === lowerName(ctx.publisher);
  const pending = ctx.pendingStates.get(node.identifier);
  const { text, whole, body } = textOf(node, ctx.bodies);
  const otherApp =
    node.app && node.app.trim().toLowerCase() !== COMMENTS_APP.toLowerCase()
      ? node.app.trim()
      : null;
  const created = node.created || Date.now();
  const tip = tipShown(node, ctx, isMine, pending, body);
  // The accent tint of a tip that counts (or your own, just sent).
  const tinted = !!tip && tip.state !== 'checking';
  const known = editBody ?? body;
  // What the edit publishes: its body keeps everything but the text.
  const measureEdit = (next: string) =>
    buildBody({
      text: next,
      parent: known?.parent,
      media: known?.media,
      edited: Date.now(),
      extras: known ? bodyExtras(known) : undefined,
    });

  const copyLink = async () => {
    try {
      await copyToClipboard(
        `${articleLink(ctx.publisher, ctx.articleIdentifier)}?comment=${node.C}`
      );
      showSuccess('Link copied to clipboard!');
    } catch (error) {
      console.error(error);
      showError('Failed to copy link. Please try again.');
    }
  };

  const collapsed =
    visibleReplies.length > COLLAPSE_OVER && !ctx.expanded.has(node.C);
  const shownReplies = collapsed
    ? visibleReplies.slice(0, SHOWN_WHEN_COLLAPSED)
    : visibleReplies;
  const childDepth = Math.min(depth + 1, MAX_DEPTH);

  let content;
  if (node.deleted) {
    content = (
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ fontStyle: 'italic', py: 0.5 }}
      >
        Deleted
      </Typography>
    );
  } else if (node.hiddenByOwner && !showHidden) {
    content = (
      <Typography variant="body2" color="text.secondary" sx={{ py: 0.5 }}>
        Hidden by {ctx.publisher}
        {tinted && tip ? ` · ${formatQort(tip.amount)} QORT tip` : ''}.{' '}
        <Link
          component="button"
          type="button"
          onClick={() => setShowHidden(true)}
          sx={{ verticalAlign: 'baseline' }}
        >
          Show
        </Link>
        {ctx.moderate && (
          <>
            {' · '}
            <Link
              component="button"
              type="button"
              onClick={() => ctx.moderate?.toggleHide(node)}
              sx={{ verticalAlign: 'baseline' }}
            >
              Unhide
            </Link>
          </>
        )}
      </Typography>
    );
  } else {
    content = (
      <>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Avatar
            src={`/arbitrary/THUMBNAIL/${encodeURIComponent(node.name)}/qortal_avatar?async=true`}
            alt={node.name}
            sx={{ width: 32, height: 32, fontSize: 14 }}
          >
            {node.name.charAt(0).toUpperCase()}
          </Avatar>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              columnGap: 0.75,
              rowGap: 0.25,
              minWidth: 0,
            }}
          >
            <Link
              component="button"
              type="button"
              underline="hover"
              onClick={() =>
                navigate(`/author/${encodeURIComponent(node.name)}`)
              }
              sx={{
                fontWeight: 600,
                color: 'text.primary',
                fontSize: '0.9rem',
              }}
            >
              {node.name}
            </Link>
            {isPublisher && (
              <Chip
                label="Author"
                size="small"
                color="primary"
                sx={{ height: 20, fontSize: '0.7rem' }}
              />
            )}
            <Tooltip title={new Date(created).toLocaleString()}>
              <Typography variant="caption" color="text.secondary">
                {formatDistanceToNowStrict(created, { addSuffix: true })}
                {node.updated ? ' · edited' : ''}
              </Typography>
            </Tooltip>
            {tip && <TipBadge amount={tip.amount} state={tip.state} />}
            {ctx.pinned.has(node.C) && (
              <Chip
                label="Pinned"
                size="small"
                color="secondary"
                variant="outlined"
                sx={{ height: 20, fontSize: '0.7rem' }}
              />
            )}
            {otherApp && otherApp.toLowerCase() === 'torq' ? (
              <TorqPostChip
                publisher={ctx.publisher}
                articleIdentifier={ctx.articleIdentifier}
                commentIdentifier={node.identifier}
                commentCreated={node.created}
              />
            ) : (
              otherApp && (
                <Chip
                  label={otherApp}
                  size="small"
                  variant="outlined"
                  sx={{ height: 20, fontSize: '0.7rem' }}
                />
              )
            )}
            {pending === 'sending' && (
              <Typography variant="caption" color="text.secondary">
                {node.updated ? 'Saving…' : 'Sending…'}
              </Typography>
            )}
            {pending === 'syncing' && (
              <Tooltip title="Saved. Other nodes list it within a few minutes.">
                <Chip
                  label="Syncing"
                  size="small"
                  variant="outlined"
                  sx={{ height: 20, fontSize: '0.7rem' }}
                />
              </Tooltip>
            )}
          </Box>
        </Box>
        <Box sx={{ pl: { xs: 0, sm: 5 }, mt: 0.75 }}>
          {parentName && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: 'block', mb: 0.25 }}
            >
              ↳ {parentName}
            </Typography>
          )}
          {editing ? (
            <CommentComposer
              initialText={editDraft ?? text}
              submitLabel="Save"
              knownNames={ctx.knownNames}
              autoFocus
              measureBody={measureEdit}
              onCancel={() => {
                setEditDraft(null);
                setEditing(false);
              }}
              onSubmit={async (next) => {
                setEditing(false);
                const ok = await ctx.edit(node, next);
                setEditDraft(ok ? null : next);
                if (!ok) setEditing(true);
                return ok;
              }}
            />
          ) : (
            <CommentText
              text={text}
              big={node.onChain && !node.hasMedia}
              author={node.name}
              media={body?.media}
            />
          )}
          {!editing && (
            <Box
              sx={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 0.5,
                mt: 0.5,
                ml: -1,
              }}
            >
              {ctx.myName && !ctx.locked && (
                <Button
                  size="small"
                  sx={actionSx}
                  onClick={() =>
                    ctx.setReplyingTo(
                      ctx.replyingTo === replyKey ? null : replyKey
                    )
                  }
                >
                  Reply
                </Button>
              )}
              {isMine && pending !== 'sending' && (
                <>
                  <Button
                    size="small"
                    sx={actionSx}
                    disabled={!whole}
                    onClick={() => setEditing(true)}
                  >
                    Edit
                  </Button>
                  <Button
                    size="small"
                    sx={actionSx}
                    onClick={() => ctx.askDelete(node)}
                  >
                    Delete
                  </Button>
                </>
              )}
              {ctx.moderate && !pending && (
                <>
                  <Button
                    size="small"
                    sx={actionSx}
                    onClick={() => ctx.moderate?.togglePin(node)}
                  >
                    {ctx.pinned.has(node.C) ? 'Unpin' : 'Pin'}
                  </Button>
                  <Button
                    size="small"
                    sx={actionSx}
                    onClick={() => ctx.moderate?.toggleHide(node)}
                  >
                    {node.hiddenByOwner ? 'Unhide' : 'Hide'}
                  </Button>
                </>
              )}
              <Button size="small" sx={actionSx} onClick={copyLink}>
                Copy link
              </Button>
            </Box>
          )}
        </Box>
      </>
    );
  }

  return (
    <Box>
      <Box
        id={pinnedCopy ? `pinned-comment-${node.C}` : `comment-${node.C}`}
        sx={{
          py: 1,
          px: 1,
          mx: -1,
          borderRadius: 2,
          ...(tinted && !(node.hiddenByOwner && !showHidden)
            ? { bgcolor: alpha(theme.palette.primary.main, 0.12), my: 0.5 }
            : {}),
          '&:focus': { outline: 'none' },
          '&:focus-visible': {
            outline: '2px solid',
            outlineColor: 'primary.main',
          },
          opacity: pending === 'sending' ? 0.6 : 1,
          transition: 'opacity 0.2s ease',
          // A tipped comment rests tinted: it glows from further up.
          '@keyframes commentGlow': {
            from: {
              backgroundColor: alpha(
                theme.palette.primary.main,
                tinted ? 0.32 : 0.2
              ),
            },
            to: {
              backgroundColor: tinted
                ? alpha(theme.palette.primary.main, 0.12)
                : 'transparent',
            },
          },
          ...(ctx.glowC === node.C && !pinnedCopy
            ? {
                animation: 'commentGlow 2s ease-out',
              }
            : {}),
        }}
      >
        {content}
      </Box>
      {ctx.replyingTo === replyKey && !ctx.locked && (
        <Box sx={{ pl: { xs: 2, sm: 5 }, pb: 1 }}>
          <CommentComposer
            replyTo={node.name}
            initialText={replyDraft}
            knownNames={ctx.knownNames}
            autoFocus
            onCancel={() => {
              setReplyDraft('');
              ctx.setReplyingTo(null);
            }}
            onSubmit={async (next) => {
              ctx.setReplyingTo(null);
              const ok = await ctx.reply(node, next);
              setReplyDraft(ok ? '' : next);
              // Open the box again, unless another one is open by now.
              if (!ok) ctx.setReplyingTo((open) => open ?? replyKey);
              return ok;
            }}
          />
        </Box>
      )}
      {shownReplies.length > 0 && (
        <Box
          sx={
            depth < MAX_DEPTH
              ? {
                  ml: 2.5,
                  pl: 1.5,
                  borderLeft: 2,
                  borderColor: 'divider',
                }
              : {}
          }
        >
          {shownReplies.map((reply) => (
            <CommentItem
              key={reply.identifier}
              node={reply}
              depth={childDepth}
              parentName={depth >= MAX_DEPTH ? node.name : undefined}
              ctx={ctx}
            />
          ))}
          {collapsed && (
            <Button
              size="small"
              sx={{ ...actionSx, color: 'primary.main', ml: 0 }}
              onClick={() => ctx.expand(node.C)}
            >
              Show {visibleReplies.length - SHOWN_WHEN_COLLAPSED} more{' '}
              {visibleReplies.length - SHOWN_WHEN_COLLAPSED === 1
                ? 'reply'
                : 'replies'}
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}
