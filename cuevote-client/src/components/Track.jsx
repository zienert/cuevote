// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import PropTypes from "prop-types";
import { ThumbsUp, ThumbsDown, Headphones, Trash2, Loader2, UserRound, Flag, UserX, UserMinus, ChevronDown, ExternalLink, Plus, X } from "lucide-react";
import { Language } from '../contexts/LanguageContext';
import { Consent } from '../contexts/ConsentContext';
import { Suggestions } from "./Suggestions";
import { Skeleton } from "./Skeleton";
import { CoverImage } from "./CoverImage";
import { ROW_STILL, VideoStill } from "./VideoStill";
import { VersionNote } from "./VersionNote";
import { suggesterLabel } from "../utils/participation";
import { formatCount } from "../utils/numbers";
import { isAppleKey } from "../utils/trackKeys";
import { useSafety } from "../hooks/useSafety";
import { useFocusHandOn } from "../hooks/useFocusHandOn";
import { TextWithName } from "./TextWithName";
import { textDirection } from "./programmeFormat";

const buildWatchUrl = (videoId) => `https://www.youtube.com/watch?v=${videoId}`;

// What the open row offers comes in one look: a button with an icon and a
// label, 44 px high at least for a fingertip. In a row narrower than 40rem
// (a phone, a narrow column, large text) the buttons share its width in
// equal columns, the icon above the label: three or four stand in one line
// from edge to edge, where buttons as wide as their words would leave the
// last one alone on a second line. If their words do not fit side by side,
// the row wraps and each line is filled. From 40rem on a button is as wide as
// its words, the icon before the label, and all stand in one line where they
// fit; what does not fit goes to the next line, no word is split. The focus
// ring is drawn inside the button: the panel cuts off what reaches over its
// lower edge.
const actionBase = "cv-btn min-h-11 max-w-full gap-1.5 py-2 focus-visible:-outline-offset-2";
const roomy = "[@container(min-width:40rem)]:min-w-0 [@container(min-width:40rem)]:flex-initial [@container(min-width:40rem)]:flex-row [@container(min-width:40rem)]:px-3 [@container(min-width:40rem)]:text-[13px]";
const rowButton = `${actionBase} flex-1 flex-col justify-start px-1 text-xs ${roomy}`;
// A button that takes a whole line of the narrow row.
const lineButton = `${actionBase} basis-full px-3 text-[13px] ${roomy}`;
const rowLabel = "min-w-0 leading-snug break-words";
// Report, block and remove are rare: the same button without a frame, so
// that they do not compete with the row above. Their row is pulled out by
// their padding: the first icon stands on the panel's edge, under the cover
// and the stills. A label of several lines starts at that edge too.
const safetyButton = `${actionBase} min-w-0 px-2 text-start text-[13px] text-ink hover:bg-ink/10`;
// Block and Remove say whom they concern: the person who suggested the song
// stands in their words by name ("Block Anna"). A long name is cut short, the
// words around it never: they go to a second line. 200px is the room a phone
// of 320 px has for the name at twice the text size.
const namedLabel = `${rowLabel} cv-bidi [&>bdi]:inline-block [&>bdi]:max-w-[min(9rem,200px)] [&>bdi]:truncate [&>bdi]:align-bottom`;
// The confirmation of a block or a removal stacks with Cancel at the bottom
// when its labels do not fit in one row.
const confirmButton = "cv-btn cv-btn-quiet h-auto min-h-11 min-w-0 flex-auto py-2 text-center leading-snug [overflow-wrap:anywhere]";

// A button that leaves the page while it holds the focus (Add once the song
// is in the queue, Block after the block) hands the focus to the first button
// left in its row, else to the row's opener: a row that has closed takes no
// focus inside. Called before the button leaves, so it still has the focus.
function handOnFocus(button, buttonsRef, rowRef) {
  if (!button || document.activeElement !== button) return;
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const buttons = buttonsRef.current;
    const rest = buttons?.closest("[inert]") ? null : buttons?.querySelector("button");
    (rest || rowRef.current?.querySelector("[data-track-opener]"))?.focus();
  }, 0);
}

// A double press counts once. Its first press can change what lies under the
// finger: a question opens or closes, a button leaves, the next row moves up.
// For half a second a second press on that spot reaches nothing, in this row
// or around it. A press by keyboard has no place, and no detail.
function dropSecondPress(first) {
  if (first.detail === 0) return;
  const drop = (next) => {
    if (next.detail === 0 || next.timeStamp - first.timeStamp > 500) return;
    if (Math.hypot(next.clientX - first.clientX, next.clientY - first.clientY) > 24) return;
    next.preventDefault();
    next.stopPropagation();
  };
  window.addEventListener("click", drop, true);
  setTimeout(() => window.removeEventListener("click", drop, true), 1000);
}

// One row of a list: the cover, the title over the artist, who suggested it,
// and the vote. A tap opens what can be done with the track. A title that
// plays in another version than its music video says so in plain words, and
// the open row says why. `narrow`: the row stands in a column as narrow as a
// phone (the room's list beside the video) and is laid out as on a phone,
// whatever the window's width. `dimmed`: a title that was played. Its words
// and its surface step back; its picture stays as it is (VideoStill.jsx).
export function Track({
  track,
  isActive,
  isExpanded,
  vote,
  onVote,
  onToggleExpand,
  onPreview,
  readOnly = false,
  votesEnabled = true,
  onDelete,
  onAdd,
  onAddSuggestion, // <--- New Prop for separation of concerns
  onRecommend,
  activeSuggestionId, // <--- New Prop
  suggestions,        // <--- New Prop
  isFetchingSuggestions, // <--- New Prop
  queueVideoIds,      // <--- New Prop
  // An entry of this channel's lists (not a search result): it can be
  // reported, and the person behind it blocked or, by the owner, removed.
  safetyActions = false,
  isOwner = false,
  // Told when the row starts or stops asking to confirm a deletion, a block
  // or a removal (PlaylistView hides its floating button meanwhile).
  onConfirmingChange,
  narrow = false,
  dimmed = false,
}) {
  // Check prioritized status
  const isPriority = track.isOwnerPriority;
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // 'block' or 'remove' while the row asks to confirm it.
  const [confirming, setConfirming] = useState(null);
  if (!isExpanded && confirming) setConfirming(null);
  if (!isExpanded && showDeleteConfirm) setShowDeleteConfirm(false);
  const asking = !!confirming || showDeleteConfirm;
  useEffect(() => {
    if (!asking || !onConfirmingChange) return undefined;
    onConfirmingChange(true);
    return () => onConfirmingChange(false);
  }, [asking, onConfirmingChange]);
  const safety = useSafety();
  // The question takes the place of the button that asked it, so focus moves
  // into it (Cancel, the safe answer) and back to that button when it closes.
  const confirmTextId = useId();
  const confirmCancelRef = useRef(null);
  const blockButtonRef = useRef(null);
  const removeButtonRef = useRef(null);
  const askedByRef = useRef(null);
  useEffect(() => {
    if (confirming) {
      askedByRef.current = confirming;
      confirmCancelRef.current?.focus();
      return;
    }
    const askedBy = askedByRef.current;
    askedByRef.current = null;
    const opener = askedBy === "block" ? blockButtonRef.current : askedBy === "remove" ? removeButtonRef.current : null;
    // Only when focus was inside the question: a row that closed while the
    // question was open must not pull focus back to itself.
    if (opener && (!document.activeElement || document.activeElement === document.body)) opener.focus();
  }, [confirming]);

  // Deleting asks in the row of buttons: Cancel takes the focus, and Delete
  // gets it back after a no.
  const deleteRef = useRef(null);
  const askDelete = (asks) => {
    flushSync(() => setShowDeleteConfirm(asks));
    deleteRef.current?.focus({ preventScroll: true });
  };

  // A press on what the open row offers stays there. Between two buttons it
  // missed one of them: it does not close the row.
  const onPanelPress = (event) => {
    event.stopPropagation();
    if (event.target.closest("button, a")) dropSecondPress(event.nativeEvent);
  };

  // After a block or a removal the person's songs leave the list, or stay
  // without the person (the song playing now, the ones played) and so
  // without Block and Remove. Focus on them must not fall back to the page:
  // it goes to what is left of the row, else to the next row, else to the
  // field for suggestions.
  const rowRef = useRef(null);
  const actionRowRef = useRef(null);
  const safetyRowRef = useRef(null);
  const addRef = useCallback((el) => () => handOnFocus(el, actionRowRef, rowRef), []);
  // In the narrow row the confirmation takes a line below Delete, which can
  // lie past the edge of the list: it comes into sight.
  const confirmDeleteRef = useCallback((el) => {
    el.scrollIntoView({ block: "nearest" });
    return () => handOnFocus(el, actionRowRef, rowRef);
  }, []);
  const blockRef = useCallback((el) => {
    blockButtonRef.current = el;
    return () => {
      blockButtonRef.current = null;
      handOnFocus(el, safetyRowRef, rowRef);
    };
  }, []);
  const removeRef = useCallback((el) => {
    removeButtonRef.current = el;
    return () => {
      removeButtonRef.current = null;
      handOnFocus(el, safetyRowRef, rowRef);
    };
  }, []);
  useFocusHandOn(rowRef, "[data-track-opener]", ["[data-suggest-input]"]);

  const isActiveSuggestion = activeSuggestionId === track.id; // Check if active


  const { t, language } = Language.useLanguage();
  const { hasAppleConsent } = Consent.useConsent();

  // Apple Music artwork may appear with playback or playlists (current track,
  // queue, history, library), never on its own like in the lobby. A video
  // from YouTube has its still, in YouTube's shape (VideoStill.jsx).
  const isApple = isAppleKey(track.videoId);

  const score = track.score || 0;
  // The count ticks when it changes, not when the row first shows: up from
  // below when it grew, down from above when it shrank.
  const [shownScore, setShownScore] = useState(score);
  const [tick, setTick] = useState({ count: 0, grew: true, settled: true });
  if (score !== shownScore) {
    setShownScore(score);
    setTick({ count: tick.count + 1, grew: score > shownScore, settled: false });
  }
  // Once the number has arrived it is plain text again: a row that changes
  // its place is taken out of the page and put back in, and a number that
  // still carried the tick would rise a second time.
  const settleTick = () => setTick((current) => (current.settled ? current : { ...current, settled: true }));

  // The panel stays in the page while the row closes, so that closing is as
  // smooth as opening. Out of reach (inert) from the moment it starts to close.
  const [panelShown, setPanelShown] = useState(isExpanded);
  if (isExpanded && !panelShown) setPanelShown(true);
  useEffect(() => {
    if (isExpanded) return undefined;
    const timer = setTimeout(() => setPanelShown(false), 220);
    return () => clearTimeout(timer);
  }, [isExpanded]);
  const suggester = suggesterLabel(track, t);
  // Next to the person icon a guest's tag says enough.
  const suggesterShort = track.suggestedByIsGuest && track.suggestedByGuestTag ? track.suggestedByGuestTag : suggester;
  const showVotes = !readOnly && votesEnabled && !isActive;
  // A fingertip needs 44 px; a mouse pointer gets by with less. The hand is
  // always drawn as a line; a vote given puts a disc behind it, and the disc
  // is smaller than the area that takes the tap.
  const voteButton = "group/vote flex h-11 w-11 items-center justify-center rounded-full sm:h-9 sm:w-9";
  const voteDisc = "flex h-8 w-8 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-cv group-active/vote:scale-90";
  const voteGiven = "scale-110 text-white shadow-[0_4px_10px_-2px_rgb(0_0_0/0.55)]";
  const canAdd = onAdd && !queueVideoIds?.has(track.videoId);
  const canPreview = onPreview && !isActive;
  // With all five, adding takes a line of its own in the narrow row: a
  // phone has room for four columns.
  const actionCount = [canAdd, onRecommend, canPreview, !isApple, onDelete].filter(Boolean).length;
  const addAlone = actionCount > 4;
  const showSafety = safety && safetyActions && !track.mine;
  // The button for the similar videos and their strip name each other.
  const similarId = useId();
  // A narrow row gives the cover's room to the title and the artist: with
  // less than 19.5rem inside the row (a phone narrower than 360 px, or large
  // text) the cover goes. So does a video's still (ROW_STILL).
  const coverBox = "h-12 w-12 flex-shrink-0 rounded-lg [@container(max-width:19.49rem)]:hidden";
  // A played title: one step quieter, and back in full under the pointer.
  const titleInk = dimmed && !isExpanded ? "text-ink-2 transition-colors duration-150 group-hover/played:text-ink" : "text-ink";
  const artistInk = dimmed && !isExpanded ? "text-ink-3 transition-colors duration-150 group-hover/played:text-ink-2" : "text-ink-2";

  return (
    <div
      ref={rowRef}
      onClick={() => onToggleExpand(track.id)}
      className={`cursor-pointer overflow-hidden rounded-xl px-3 py-2 transition-colors duration-150 [container-type:inline-size] ${isExpanded
        ? "bg-raised"
        : isActive
          ? "bg-card"
          : dimmed
            ? "bg-card/60 hover:bg-raised"
            : "bg-card hover:bg-raised"
        } ${isActive
          // What plays now: a green outline with a little light around it.
          ? "ring-1 ring-inset ring-green-500 shadow-[0_0_14px_rgb(34_197_94/0.3)]"
          : isPriority
            ? "ring-1 ring-inset ring-accent/30"
            : isExpanded
              ? "ring-1 ring-inset ring-line"
              : ""
        }`}
    >
      {/* With less than 13.75rem inside the row (very large text) the
          title would get a few letters next to the votes: the votes move to
          a line of their own below it. 44 px at least: a row with votes and
          one without are the same height, whatever picture they have. */}
      <div className="flex min-h-11 items-center gap-x-3 gap-y-1 [@container(max-width:13.74rem)]:flex-wrap">
        {/* The cover and the title are the button that opens the row: a
            keyboard, a screen reader and a TV remote reach it. A click
            anywhere else in the row does the same. */}
        <button
          type="button"
          data-track-opener=""
          aria-expanded={isExpanded}
          onClick={(event) => {
            event.stopPropagation();
            onToggleExpand(track.id);
          }}
          className="-my-2 flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 text-left focus-visible:-outline-offset-2 [@container(max-width:13.74rem)]:basis-full"
        >
        {!isApple ? (
          // Without a title the data from YouTube is on its way: the server's
          // daily clean-up removed it with age. No picture until it is fresh.
          <VideoStill src={track.thumbnail || undefined} pending={!track.title} className={ROW_STILL} />
        ) : !track.title ? (
          <div className={`skeleton bg-raised ${coverBox}`} aria-hidden="true" />
        ) : hasAppleConsent && track.thumbnail ? (
          <CoverImage
            src={track.thumbnail}
            alt={track.title}
            className={coverBox}
            loading="lazy"
          />
        ) : (
          <div className={`flex items-center justify-center bg-raised ${coverBox}`}>
            <Headphones size={20} className="text-ink-3" />
          </div>
        )}

        <span className="block min-w-0 flex-1">
          {track.title ? (
            // One line in the list; the whole title once the row is open.
            <span dir="auto" className={`cv-bidi block text-[15px] font-medium leading-5 ${titleInk} ${isExpanded ? "break-words" : "truncate"}`}>
              {track.title}
            </span>
          ) : (
            // On its way, as the picture is: no "null" meanwhile.
            <Skeleton className="h-4 w-40 max-w-full" />
          )}
          {track.artist ? (
            <span className={`mt-0.5 flex min-w-0 items-center gap-x-2 text-[13px] leading-5 ${artistInk} ${isExpanded ? "flex-wrap" : ""}`}>
              <span dir="auto" className={`cv-bidi min-w-0 ${isExpanded ? "break-words" : "truncate"}`}>{track.artist}</span>
              {/* Phones and narrow columns: who suggested it sits here, where a
                  row with votes has no room for it on the right; so does every
                  row with less than 13.75rem inside (very large text). When
                  both are long, the artist keeps its room and this name gives
                  way first. */}
              {suggester && (
                <span className={`min-w-[3rem] max-w-[6.5rem] shrink-[100] items-center gap-1 text-xs text-ink-3 [@container(max-width:13.74rem)]:flex ${showVotes ? (narrow ? "flex" : "flex sm:hidden") : "hidden"}`}>
                  <UserRound size={12} className="flex-none" aria-hidden="true" />
                  <span dir="auto" className="cv-bidi truncate">{suggesterShort}</span>
                </span>
              )}
              {/* A wide row has room for it behind the artist, and stays as
                  high as the rows around it. */}
              {track.versionOf && (
                <span className={`flex flex-none items-center gap-x-2 text-xs text-ink-3 ${narrow ? "hidden" : "max-sm:hidden"}`}>
                  <span aria-hidden="true">·</span>
                  {t('track.otherVersion')}
                </span>
              )}
            </span>
          ) : isActive ? null : (
            <Skeleton className="mt-1.5 h-3.5 w-24 max-w-full" />
          )}
          {/* Phones and narrow columns: the artist and who suggested it fill
              their line, so this one gets its own. Only such a row is higher.
              The two words are never cut short: with large letters they take
              a second line, where half of them would say nothing. */}
          {track.versionOf && (
            <span className={`block break-words text-xs leading-4 text-ink-3 ${track.artist ? (narrow ? "" : "sm:hidden") : ""}`}>
              {t('track.otherVersion')}
            </span>
          )}
        </span>

        {suggester && (
          <span dir="auto" className={`cv-bidi max-w-[6.5rem] flex-shrink-0 truncate text-xs text-ink-3 [@container(max-width:13.74rem)]:hidden ${showVotes ? (narrow ? "hidden" : "max-sm:hidden") : ""}`}>
            {suggester}
          </span>
        )}
        </button>

        {showVotes && (
          <div className="flex flex-shrink-0 items-center [@container(max-width:13.74rem)]:ml-auto">
            <button
              onClick={(event) => {
                event.stopPropagation();
                onVote(track.id, "up");
              }}
              aria-pressed={vote === "up"}
              aria-label={t('track.voteUp')}
              title={t('track.voteUp')}
              className={voteButton}
            >
              <span className={`${voteDisc} ${vote === "up"
                ? `${voteGiven} bg-gradient-to-br from-orange-500 to-orange-600`
                : "text-orange-400 group-hover/vote:bg-accent/15"
                }`}>
                <ThumbsUp size={20} />
              </span>
            </button>

            {/* As wide as its digits: a big count takes room from the title,
                never from the thumb next to it. */}
            <span className={`min-w-6 flex-none whitespace-nowrap text-center text-sm font-bold tabular-nums sm:min-w-7 ${score > 0 ? "text-orange-400" : score < 0 ? "text-ink-2" : "text-ink-3"}`}>
              <span key={tick.count} onTransitionEnd={settleTick} className={tick.settled ? undefined : tick.grew ? "cv-tick" : "cv-tick cv-tick-down"}>{formatCount(score, language)}</span>
            </span>

            <button
              onClick={(event) => {
                event.stopPropagation();
                onVote(track.id, "down");
              }}
              aria-pressed={vote === "down"}
              aria-label={t('track.voteDown')}
              title={t('track.voteDown')}
              className={voteButton}
            >
              <span className={`${voteDisc} ${vote === "down"
                ? `${voteGiven} bg-gradient-to-br from-neutral-600 to-neutral-800`
                : "text-ink-3 group-hover/vote:bg-ink/10 group-hover/vote:text-ink-2"
                }`}>
                <ThumbsDown size={20} />
              </span>
            </button>
          </div>
        )}
      </div>

      {/* What can be done with the track opens under it: the row grows to
          its panel's height (an accordion) instead of snapping open. The
          panel reaches over the row's padding at its sides: the ground of a
          button that is pulled out to its edge is not cut off. */}
      <div className={`grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
      <div className="-mx-3 min-h-0 overflow-hidden px-3" inert={!isExpanded}>
      {panelShown && (
        <div className="mt-3 space-y-3 border-t border-line pt-3 text-ink">

          {/* First, as the answer to the words above: why this version, and
              where the music video is. */}
          {track.versionOf && <VersionNote versionOf={track.versionOf} />}

          {/* What is done every day stands in one row, in one look, from the
              panel's one edge to the other. Adding is the one button that
              stands out; deleting stands at the end, in red. */}
          {actionCount > 0 && (
            <div ref={actionRowRef} onClick={onPanelPress} className="flex cursor-default flex-wrap gap-2">
              {canAdd && (
                <button
                  ref={addRef}
                  onClick={() => onAdd(track.videoId)}
                  className={`${addAlone ? lineButton : rowButton} cv-btn-accent font-semibold focus-visible:outline-accent-ink`}
                >
                  <Plus size={16} className="flex-none" aria-hidden="true" />
                  <span className={rowLabel}>{t('track.add')}</span>
                </button>
              )}
              {onRecommend && (
                // Opens and closes the strip under the row and keeps its
                // place. Open, it lies lower and its arrow points up.
                <button
                  id={`${similarId}-button`}
                  aria-expanded={isActiveSuggestion}
                  aria-controls={similarId}
                  onClick={() => onRecommend(track)}
                  className={`${rowButton} ${isActiveSuggestion ? "border border-line bg-page text-ink" : "cv-btn-quiet"}`}
                >
                  <ChevronDown size={16} className={`flex-none text-ink-2 transition-transform duration-150 motion-reduce:transition-none ${isActiveSuggestion ? "rotate-180" : ""}`} aria-hidden="true" />
                  <span className={rowLabel}>{t('suggestions.title', 'Similar Songs')}</span>
                </button>
              )}
              {canPreview && (
                <button
                  onClick={() => onPreview(track)}
                  className={`${rowButton} cv-btn-quiet`}
                >
                  <Headphones size={16} className="flex-none text-ink-2" aria-hidden="true" />
                  <span className={rowLabel}>{t('track.preview')}</span>
                </button>
              )}
              {!isApple && (
                <a
                  href={buildWatchUrl(track.videoId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${rowButton} cv-btn-quiet`}
                >
                  <ExternalLink size={16} className="flex-none text-ink-2" aria-hidden="true" />
                  {/* Beside the link to the music video, this one names what it
                      opens: the version that plays here. */}
                  <span dir={textDirection(language)} className={rowLabel}>{track.versionOf ? t('track.watchVersion') : t('track.watch')}</span>
                </a>
              )}
              {onDelete && (
                showDeleteConfirm ? (
                  // Cancel takes the place Delete had at the end of the row,
                  // and the confirmation stands before it. In the narrow row
                  // the confirmation takes the line below. Where the words do
                  // not fit the line Delete stood in, the row breaks anew.
                  <div
                    role="alertdialog"
                    aria-label={t('track.delete')}
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return;
                      e.stopPropagation();
                      askDelete(false);
                    }}
                    className="contents animate-fadeIn [@container(min-width:40rem)]:ms-auto [@container(min-width:40rem)]:flex [@container(min-width:40rem)]:min-w-0 [@container(min-width:40rem)]:flex-row-reverse [@container(min-width:40rem)]:gap-2"
                  >
                    <button
                      ref={deleteRef}
                      onClick={() => askDelete(false)}
                      className={`${rowButton} cv-btn-quiet`}
                    >
                      <X size={16} className="flex-none text-ink-2" aria-hidden="true" />
                      <span className={rowLabel}>{t('track.cancel')}</span>
                    </button>
                    <button
                      ref={confirmDeleteRef}
                      onClick={() => onDelete(track.id)}
                      className={`${lineButton} scroll-my-3 border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20`}
                    >
                      <Trash2 size={16} className="flex-none" aria-hidden="true" />
                      <span className={rowLabel}>{t('track.confirmDelete')}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    ref={deleteRef}
                    onClick={() => askDelete(true)}
                    className={`${rowButton} border border-line text-red-400 hover:border-red-500/50 hover:bg-red-500/10 [@container(min-width:40rem)]:ms-auto`}
                  >
                    <Trash2 size={16} className="flex-none" aria-hidden="true" />
                    <span className={rowLabel}>{t('track.delete')}</span>
                  </button>
                )
              )}
            </div>
          )}

          {/* The similar videos open under the row, so the button that
              opened them stays under the finger. It is their name: they
              need no heading of their own. A line closes them where the row
              for reporting follows. */}
          {isActiveSuggestion && (
            <div
              id={similarId}
              role="group"
              aria-labelledby={`${similarId}-button`}
              className={`animate-fadeIn ${showSafety ? "border-b border-line" : ""}`}
            >
              {isFetchingSuggestions ? (
                <div className="flex flex-col items-center justify-center gap-3 py-8 text-ink-2">
                  <Loader2 className="animate-spin text-ink-2" size={22} />
                  <p className="text-xs font-medium">{t('suggestions.loading', 'Finding similar videos...')}</p>
                </div>
              ) : suggestions && suggestions.length > 0 ? (
                <Suggestions suggestions={suggestions} onAdd={onAddSuggestion || onAdd} onPreview={onPreview} queueVideoIds={queueVideoIds} />
              ) : (
                <div className="py-4 text-center text-sm text-ink-2">
                  {t('suggestions.empty', 'No suggestions found.')}
                </div>
              )}

              {/* Where these videos come from, and that some are left out:
                  YouTube's Developer Policies allow no filter that a viewer
                  does not know of. Under the videos, as a source stands under
                  what it is the source of. Where the line above the row for
                  reporting follows, the note keeps the distance to it that the
                  videos keep to the note. */}
              {!isFetchingSuggestions && !isApple && (
                <p
                  dir={textDirection(language)}
                  className={`text-balance text-xs leading-[18px] text-ink-2 ${suggestions && suggestions.length > 0 ? "" : "text-center"} ${showSafety ? "pb-3" : ""}`}
                >
                  {t('suggestions.source')}
                </p>
              )}
            </div>
          )}

          {/* Rare and serious, so last and without a frame: always in sight,
              and out of the way of the row above. Report asks next whether
              it is about the song or the person, so it carries no name. Block
              and Remove concern the person who suggested the song and name
              them; where no name is shown, they say in full whom they mean. */}
          {showSafety && (
            confirming ? (
              <div
                role="alertdialog"
                aria-labelledby={confirmTextId}
                onClick={onPanelPress}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.stopPropagation();
                  setConfirming(null);
                }}
                className="animate-fadeIn cursor-default rounded-xl border border-line bg-page p-3"
              >
                <p id={confirmTextId} dir="auto" className="cv-bidi mb-3 text-sm leading-relaxed text-ink-2">
                  <TextWithName
                    text={t(confirming === "block" ? "safety.blockConfirm" : "safety.removeConfirm")}
                    name={suggester || t("safety.thisPerson")}
                  />
                </p>
                <div className="flex flex-wrap-reverse gap-2">
                  <button
                    ref={confirmCancelRef}
                    onClick={() => setConfirming(null)}
                    className={confirmButton}
                  >
                    {t("track.cancel")}
                  </button>
                  <button
                    onClick={() => {
                      if (confirming === "block") safety.block(track);
                      else safety.removeParticipant(track);
                      setConfirming(null);
                    }}
                    className={`${confirmButton} font-semibold`}
                  >
                    {t(confirming === "block" ? "safety.blockAction" : "safety.removeAction")}
                  </button>
                </div>
              </div>
            ) : (
              <div ref={safetyRowRef} onClick={onPanelPress} className="-mx-2 flex cursor-default flex-wrap gap-x-2">
                <button
                  onClick={() => safety.openReport({ kind: "entry", track })}
                  className={safetyButton}
                >
                  <Flag size={16} className="flex-none text-ink-2" aria-hidden="true" />
                  <span className={rowLabel}>{t("safety.report")}</span>
                </button>
                {track.byPerson && (
                  <button
                    ref={blockRef}
                    onClick={() => setConfirming("block")}
                    className={safetyButton}
                  >
                    <UserX size={16} className="flex-none text-ink-2" aria-hidden="true" />
                    <span dir="auto" className={namedLabel}>
                      {suggester ? <TextWithName text={t("safety.blockNamed")} name={suggester} /> : t("safety.blockLabel")}
                    </span>
                  </button>
                )}
                {track.byPerson && isOwner && (
                  <button
                    ref={removeRef}
                    onClick={() => setConfirming("remove")}
                    className={safetyButton}
                  >
                    <UserMinus size={16} className="flex-none text-ink-2" aria-hidden="true" />
                    <span dir="auto" className={namedLabel}>
                      {suggester ? <TextWithName text={t("safety.removeNamed")} name={suggester} /> : t("safety.removeLabel")}
                    </span>
                  </button>
                )}
              </div>
            )
          )}
        </div>
      )}
      </div>
      </div>

    </div >
  );
}

Track.propTypes = {
  track: PropTypes.object.isRequired,
  isActive: PropTypes.bool.isRequired,
  isExpanded: PropTypes.bool.isRequired,
  vote: PropTypes.string,
  onVote: PropTypes.func.isRequired,
  onToggleExpand: PropTypes.func.isRequired,
  onPreview: PropTypes.func,
  readOnly: PropTypes.bool,
  onDelete: PropTypes.func,
  onAdd: PropTypes.func,
  onAddSuggestion: PropTypes.func,
  onRecommend: PropTypes.func,
  activeSuggestionId: PropTypes.string,
  suggestions: PropTypes.array,
  isFetchingSuggestions: PropTypes.bool,
  queueVideoIds: PropTypes.object, // Set
  safetyActions: PropTypes.bool,
  isOwner: PropTypes.bool,
  onConfirmingChange: PropTypes.func,
  narrow: PropTypes.bool,
  dimmed: PropTypes.bool,
};
