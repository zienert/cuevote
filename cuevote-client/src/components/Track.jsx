// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import PropTypes from "prop-types";
import { ThumbsUp, ThumbsDown, Headphones, Trash2, Loader2, UserRound, Flag, UserX, UserMinus } from "lucide-react";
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

// Report, block, remove and the confirmation: in one row while the labels
// fit, else on more rows (the confirmation stacks with Cancel at the
// bottom). Long labels and large text wrap instead of being cut off.
const safetyButton = "cv-btn cv-btn-quiet h-auto min-h-11 min-w-0 flex-auto px-2 py-2";
const confirmButton = "cv-btn cv-btn-quiet h-auto min-h-11 min-w-0 flex-auto py-2 text-center leading-snug [overflow-wrap:anywhere]";

// A button that leaves the page while it holds the focus (Block after the
// block) hands the focus to the first button left in its row, else to the
// row's opener. Called before the button leaves, so it still has the focus.
function handOnFocus(button, buttonsRef, rowRef) {
  if (!button || document.activeElement !== button) return;
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const rest = buttonsRef.current?.querySelector("button");
    (rest || rowRef.current?.querySelector("[data-track-opener]"))?.focus();
  }, 0);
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
  // Told when the row starts or stops asking to confirm a block or a
  // removal (PlaylistView hides its floating button meanwhile).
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
  const asking = !!confirming;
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

  // After a block or a removal the person's songs leave the list, or stay
  // without the person (the song playing now, the ones played) and so
  // without Block and Remove. Focus on them must not fall back to the page:
  // it goes to what is left of the row, else to the next row, else to the
  // field for suggestions.
  const rowRef = useRef(null);
  const safetyRowRef = useRef(null);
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
  const actionButton = "cv-btn min-h-11 w-full";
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
          its panel's height (an accordion) instead of snapping open. */}
      <div className={`grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
      <div className="min-h-0 overflow-hidden" inert={!isExpanded}>
      {panelShown && (
        <div className="mt-3 space-y-3 border-t border-line pt-3 text-ink">

          {/* First, as the answer to the words above: why this version, and
              where the music video is. */}
          {track.versionOf && <VersionNote versionOf={track.versionOf} className="px-1" />}

          {/* Inline Suggestions Accordion (Moved to Top) */}
          {isActiveSuggestion && (
            <div className="animate-fadeIn border-b border-line pb-3">
              <h4 className="mb-2 px-1 text-[13px] font-medium text-ink-2">
                {t('suggestions.title', 'Similar Songs')}
              </h4>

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
                  what it is the source of. */}
              {!isFetchingSuggestions && !isApple && (
                <p
                  dir={textDirection(language)}
                  className={`text-balance px-1 text-xs leading-[18px] text-ink-2 ${suggestions && suggestions.length > 0 ? "" : "text-center"}`}
                >
                  {t('suggestions.source')}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            {onAdd && !queueVideoIds?.has(track.videoId) && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onAdd(track.videoId);
                }}
                className={`${actionButton} cv-btn-accent font-semibold`}
              >
                {t('track.add')}
              </button>
            )}
            {onRecommend && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onRecommend(track);
                }}
                className={`${actionButton} cv-btn-quiet`}
              >
                {t('track.recommend', 'Get Suggestions')}
              </button>
            )}
            {onPreview && !isActive && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onPreview(track);
                }}
                className={`${actionButton} cv-btn-quiet`}
              >
                <Headphones size={18} className="text-ink-2" />
                {t('track.preview')}
              </button>
            )}
            {safety && safetyActions && !track.mine && (
              confirming ? (
                <div
                  role="alertdialog"
                  aria-labelledby={confirmTextId}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.stopPropagation();
                    setConfirming(null);
                  }}
                  className="animate-fadeIn rounded-xl border border-line bg-page p-3"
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
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirming(null);
                      }}
                      className={confirmButton}
                    >
                      {t("track.cancel")}
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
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
                <div ref={safetyRowRef} className="flex flex-wrap gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      safety.openReport({ kind: "entry", track });
                    }}
                    className={safetyButton}
                  >
                    <Flag size={16} className="flex-none text-ink-2" aria-hidden="true" />
                    <span className="min-w-0 text-center leading-snug [overflow-wrap:anywhere]">{t("safety.report")}</span>
                  </button>
                  {track.byPerson && (
                    <button
                      ref={blockRef}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirming("block");
                      }}
                      aria-label={t("safety.blockLabel")}
                      className={safetyButton}
                    >
                      <UserX size={16} className="flex-none text-ink-2" aria-hidden="true" />
                      <span className="min-w-0 text-center leading-snug [overflow-wrap:anywhere]">{t("safety.block")}</span>
                    </button>
                  )}
                  {track.byPerson && isOwner && (
                    <button
                      ref={removeRef}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirming("remove");
                      }}
                      aria-label={t("safety.removeLabel")}
                      className={safetyButton}
                    >
                      <UserMinus size={16} className="flex-none text-ink-2" aria-hidden="true" />
                      <span className="min-w-0 text-center leading-snug [overflow-wrap:anywhere]">{t("safety.remove")}</span>
                    </button>
                  )}
                </div>
              )
            )}
            {onDelete && (
              showDeleteConfirm ? (
                <div className="flex animate-fadeIn flex-wrap gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowDeleteConfirm(false);
                    }}
                    className="cv-btn cv-btn-quiet min-h-11 flex-1"
                  >
                    {t('track.cancel')}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(track.id);
                    }}
                    className="cv-btn min-h-11 flex-1 border border-red-500/50 bg-red-500/10 text-red-400 hover:bg-red-500/20"
                  >
                    {t('track.confirmDelete')}
                  </button>
                </div>
              ) : (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowDeleteConfirm(true);
                  }}
                  className={`${actionButton} text-red-400 hover:bg-red-500/10`}
                >
                  <Trash2 size={18} />
                  {t('track.delete')}
                </button>
              )
            )}
          </div>
          {!isApple && (
            <a
              href={buildWatchUrl(track.videoId)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
              className="inline-flex items-center gap-2 px-1 text-sm text-ink-2 underline decoration-ink-3 underline-offset-4 transition-colors duration-150 hover:text-ink"
            >
              {/* Beside the link to the music video, this one names what it
                  opens: the version that plays here. */}
              {track.versionOf ? t('track.watchVersion') : t('track.watch')}
            </a>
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
