// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import PropTypes from "prop-types";
import { Track } from "./Track";
import { Language } from '../contexts/LanguageContext';
import { ReorderList } from './ReorderList';
import { BlockGroup, BlockLine, ListHeading } from './ProgrammeList';

// The room's list: the block of the programme, if there is one for this
// viewer, then the titles of the queue that wait. `block` is programmeBlock()
// (utils/programme.js). `layout`: "phone" has the block as a group; "below",
// a computer's list under the video, names it in one line; "beside", the list
// in a column next to the video, has a phone's rows and the same words in two
// short lines.
export function Queue({
  tracks,
  currentTrack,
  expandedTrackId,
  votes,
  onVote,
  onToggleExpand,
  isMinimized,
  onPreview,
  votesEnabled = true,
  onDelete,
  onRecommend,
  onAdd,
  activeSuggestionId,
  suggestions,
  isFetchingSuggestions,
  queueVideoIds,
  programme = null,
  block = null,
  onEditProgramme,
  layout = "below",
}) {
  const { t } = Language.useLanguage();
  // The current track is in the player bar, not in the list.
  const visibleTracks = tracks.filter(track => track.id !== currentTrack?.id);
  // While an entry of a block plays, all of the queue waits for the block.
  const blockRuns = !!block?.entryPlays;
  const phone = layout === "phone";
  const column = layout === "beside";

  return (
    // data-room-list: where the programme editor hands the focus back when the
    // block it was opened from is deleted (ProgrammePage). It can take the
    // focus only then: a click into the list leaves the focus where it was.
    <div
      data-room-list
      className={`relative w-full outline-none transition-[opacity,transform] duration-300 ease-cv ${column ? "" : "mx-auto max-w-3xl"} ${isMinimized
        ? "max-h-0 translate-y-3 overflow-hidden opacity-0"
        : `translate-y-0 px-3 py-4 opacity-100 ${column ? "" : "sm:px-4"} ${phone ? "space-y-6" : "space-y-3"}`
        }`}
    >
      {!isMinimized && block && (phone
        ? <BlockGroup programme={programme} block={block} onEdit={onEditProgramme} />
        : <BlockLine programme={programme} block={block} onEdit={onEditProgramme} stacked={column} />)}

      <ReorderList order={visibleTracks.map(track => track.id).join(' ')} className="relative space-y-1">
        {/* The titles keep their votes while they wait for a block, and their
            heading says that they play again after it. */}
        {!isMinimized && (visibleTracks.length > 0 || blockRuns) && (
          <ListHeading label={blockRuns ? t('programme.thenQueue') : t('playlist.upNext')} count={visibleTracks.length} />
        )}
        {visibleTracks.map((track) => (
          <div key={track.id} id={`track-${track.id}`} data-reorder-id={track.id} className="relative">
            <Track
              track={track}
              isActive={false} // Never active in this list
              isExpanded={expandedTrackId === track.id}
              vote={votes[track.id]}
              onVote={onVote}
              onToggleExpand={onToggleExpand}
              onPreview={onPreview}
              votesEnabled={votesEnabled}
              onDelete={onDelete}
              onRecommend={onRecommend}
              onAdd={onAdd}
              activeSuggestionId={activeSuggestionId}
              suggestions={suggestions}
              isFetchingSuggestions={isFetchingSuggestions}
              queueVideoIds={queueVideoIds}
              narrow={column}
            />
          </div>
        ))}
      </ReorderList>

      {!isMinimized && visibleTracks.length === 0 && !blockRuns && (
        <p className="px-3 text-[15px] leading-5 text-ink-2">{t('playlist.queueEmpty')}</p>
      )}
    </div>
  );
}

Queue.propTypes = {
  tracks: PropTypes.array.isRequired,
  currentTrack: PropTypes.object,
  expandedTrackId: PropTypes.string,
  votes: PropTypes.object.isRequired,
  onVote: PropTypes.func.isRequired,
  onToggleExpand: PropTypes.func.isRequired,
  isMinimized: PropTypes.bool.isRequired,
  onPreview: PropTypes.func,
  votesEnabled: PropTypes.bool,
  onDelete: PropTypes.func,
  onRecommend: PropTypes.func,
  onAdd: PropTypes.func,
  activeSuggestionId: PropTypes.string,
  suggestions: PropTypes.array,
  isFetchingSuggestions: PropTypes.bool,
  programme: PropTypes.object,
  block: PropTypes.object,
  onEditProgramme: PropTypes.func,
  layout: PropTypes.oneOf(["phone", "below", "beside"]),
};
