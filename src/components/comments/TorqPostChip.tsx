import { useEffect, useState } from 'react';
import { Chip, Tooltip } from '@mui/material';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { showError, useGlobal } from 'qapp-core';
import { articleSubject } from '../../utils/tqc1';
import { possessive } from '../../utils/possessive';
import { buildTorqPostLink } from '../../utils/torqShare';
import {
  loadTorqArticlePosts,
  postForComment,
  type CarryingPost,
} from '../../utils/torqPosts';

const chipSx = { height: 20, fontSize: '0.7rem' };

interface TorqPostChipProps {
  /** The article's author and identifier: its thread's subject. */
  publisher: string;
  articleIdentifier: string;
  /** The comment's identifier, which Torq opens its post at. */
  commentIdentifier: string;
  commentCreated?: number;
}

/**
 * The "Torq" label of a comment written in Torq: a button that opens, in
 * Torq, the post the comment answers, scrolled to the comment. A plain
 * label while the post isn't known, or when none is found.
 */
export function TorqPostChip({
  publisher,
  articleIdentifier,
  commentIdentifier,
  commentCreated,
}: TorqPostChipProps) {
  const { identifierOperations, lists } = useGlobal();
  const [post, setPost] = useState<CarryingPost | null>(null);

  useEffect(() => {
    setPost(null);
    if (!identifierOperations || !publisher || !articleIdentifier) return;
    let active = true;
    loadTorqArticlePosts(
      identifierOperations,
      lists.fetchResourcesResultsOnly
    ).then((found) => {
      if (!active) return;
      const posts = found.posts.get(
        articleSubject(publisher, articleIdentifier)
      );
      setPost(postForComment(posts, commentCreated));
    });
    return () => {
      active = false;
    };
  }, [
    identifierOperations,
    lists.fetchResourcesResultsOnly,
    publisher,
    articleIdentifier,
    commentCreated,
  ]);

  if (!post)
    return <Chip label="Torq" size="small" variant="outlined" sx={chipSx} />;

  const open = () => {
    const link = `${buildTorqPostLink(post.name, post.identifier)}/reply/${encodeURIComponent(commentIdentifier)}`;
    qortalRequest({ action: 'OPEN_NEW_TAB', qortalLink: link }).catch(
      (error: unknown) => {
        console.error(error);
        showError("Couldn't open Torq.");
      }
    );
  };

  return (
    <Tooltip title={`Open in Torq, on ${possessive(post.name)} post`}>
      <Chip
        label="Torq"
        size="small"
        variant="outlined"
        clickable
        onClick={open}
        icon={<OpenInNewIcon />}
        aria-label={`Open this comment in Torq, on ${possessive(post.name)} post`}
        sx={{
          ...chipSx,
          '& .MuiChip-icon': { fontSize: '0.8rem', ml: 0.5, mr: -0.25 },
        }}
      />
    </Tooltip>
  );
}
