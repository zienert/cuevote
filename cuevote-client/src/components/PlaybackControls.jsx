// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useId, useState, useEffect, useRef, useLayoutEffect } from "react";
import PropTypes from "prop-types";
import { Pause, Play, Volume2, VolumeX, Maximize2, Minimize2, ChevronUp, ChevronDown, ListMusic } from "lucide-react";
import { deviceDetection } from '../utils/deviceDetection';
import { Language } from '../contexts/LanguageContext';
import { useLatestRef } from '../hooks/useLatestRef';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { VersionNote } from "./VersionNote";
import { YouTubeLogo } from "./YouTubeLogo";
import { SyncNote, SyncNoteButton } from "./PlayerNotes";
import { Skeleton } from "./Skeleton";
import { VERSION_NOTE_MS, versionReason } from "../utils/otherVersion";
import { remToPx } from "../utils/remToPx";

// How long the bar shows by itself in cinema mode, when the title changes or
// somebody has touched it.
const SHOWN_MS = 3000;
// How long it takes to slide out there (duration-300 below).
const SLIDE_MS = 300;
// How long the note about the shared playback stays open where it closes by
// itself: in cinema mode, where the bar stays with it and a TV has nobody at a
// mouse to close it, and everywhere when it opened by itself. Time to read
// five sentences from a sofa.
const SYNC_NOTE_MS = 30000;
// How long that note takes to open (duration-200 below), and a frame.
const SYNC_OPENS_MS = 220;

export function PlaybackControls({
  isPlaying,
  // Without it there is no Play button: nothing plays on this device.
  onPlayPause,
  progress,
  currentTrack,
  activeChannel,
  isMuted,
  onMuteToggle,
  volume,
  onVolumeChange,
  isCinemaMode = false,
  onToggleCinemaMode,
  onVisibilityChange,
  isOwner = false,
  onSeek,
  onHeightChange,
  // How high the bar may get, in pixels, or it would lie over the video.
  room = Infinity,
  // How far below the window's edge it ends, in pixels: 0 but for a low window
  // whose suggest field is open. `isGone`: all of it is out of the window.
  lower = 0,
  isGone = false,
  canShowControls = true,
  isQueueMinimized = true,
  onQueueToggle,
  upcomingCount = 0,
  // On phones the bar is part of the room's column, above the suggest field,
  // instead of floating over the bottom edge.
  docked = false,
  // The mute button and the volume slider. Off where they would change
  // nothing that is heard.
  showVolume = true,
  // Shown in cinema mode too, without fading out: the Play button is the
  // next thing to press (a block that waits to be switched on).
  stayShown = false,
  // How high the strip is that brings the bar back in cinema mode, in pixels.
  // The video ends above it.
  edge = 0,
  // A YouTube channel. Cinema mode has no header, so there the bar carries
  // YouTube's logo, next to the title it names, and the logo leaves with it.
  showYouTubeAttribution = false,
  // This device plays the video of a YouTube channel: the bar is what is
  // always next to the player, so it opens the note about what CueVote does
  // with that video (SyncNote). `inProgramme`: a programme runs.
  syncNote = false,
  inProgramme = false,
  // A number that grows each time the note should open by itself, because
  // something just happened that it explains (the player went back to the
  // channel's position). It opens as if the sign had been pressed, without
  // the focus, and closes by itself.
  syncCalls = 0,
  // No title plays, but one is on its way (the server asks YouTube about a
  // stored video): placeholders, not the words for an empty queue.
  titleComes = false,
  // One line everyone at this device should read now, as a strip along the
  // bar's upper edge (a StatusBar). The bar grows by it.
  notice = null,
}) {
  const [isHovered, setIsHovered] = useState(false);
  const [tempVisible, setTempVisible] = useState(false);
  const hideTimeoutRef = useRef(null);
  const progressBarRef = useRef(null);

  const isHoveredRef = useRef(false);
  const { t, language } = Language.useLanguage();
  // The title plays in another version than its music video. The bar says so
  // itself: in the room's player view the title that plays has no row.
  const versionOf = currentTrack?.versionOf;
  // The id of the title whose reason is open, so the next title starts closed.
  const [noteFor, setNoteFor] = useState(null);
  const noteOpen = !!versionOf && noteFor === currentTrack.id;
  const noteId = useId();
  const noteRef = useRef(null);
  const footerRef = useRef(null);
  // The reason takes room. Where the bar would get higher by it than `room`
  // (a low window, very large text), it says so in two words behind the
  // channel instead, and is as high as for any title. The window, the text
  // and the language decide that, so the bar is measured with the reason,
  // before anything is painted: once for every such place. In cinema mode a
  // phone on its side always says it in two words: the video keeps its size.
  // A TV's window is 540 px high or more.
  const isLowWindow = useMediaQuery('(max-height: 499px)');
  const place = [currentTrack?.id, isCinemaMode, room, window.innerWidth, language, remToPx(1)].join();
  const [tightPlace, setTightPlace] = useState(null);
  const saysItShort = !!versionOf && (tightPlace === place || (isCinemaMode && (isLowWindow || !versionReason(versionOf, t))));
  // In cinema mode nobody taps (a TV), so there the bar gives the reason in
  // full. Elsewhere a tap on the two words opens it.
  const saysWhy = !!versionOf && isCinemaMode && !saysItShort;
  const opensWhy = !!versionOf && !isCinemaMode && !saysItShort;
  useLayoutEffect(() => {
    if (!saysWhy && !opensWhy) return;
    const closed = noteRef.current ? noteRef.current.scrollHeight - noteRef.current.clientHeight : 0;
    // Without the note about the shared playback: it closes when this opens.
    if (footerRef.current.offsetHeight - (syncRef.current?.offsetHeight ?? 0) + closed > room) setTightPlace(place);
  }, [saysWhy, opensWhy, place, room]);
  const saysWhyRef = useLatestRef(saysWhy);

  // The note about the shared playback opens inside the bar as well, from the
  // sign after the title's second line, and the next title starts closed. The
  // bar grows by it only as far as the player keeps its room: `bare` is the
  // bar's height without the note, and what the note has more than `room`
  // leaves, it scrolls. With room for less than two lines the bar does not
  // offer it.
  const [syncFor, setSyncFor] = useState(null);
  const [syncSettledFor, setSyncSettledFor] = useState(null);
  // The call that opened it (`syncCalls`), 0 after a press: what opens by
  // itself also closes by itself.
  const [syncCall, setSyncCall] = useState(0);
  // The words are in the page only while the note is open or closes. What
  // opens is a status, so a screen reader says them once, when they come,
  // also to whoever opened it by hand.
  const [syncThere, setSyncThere] = useState(false);
  const [seenCalls, setSeenCalls] = useState(syncCalls);
  const syncId = useId();
  const syncRef = useRef(null);
  const [bare, setBare] = useState(0);
  const syncRoom = room - bare;
  const opensSync = syncNote && !!currentTrack && syncRoom >= remToPx(3.5);
  const syncOpen = opensSync && syncFor === currentTrack.id;
  // Its scrollbar, where it needs one, shows once it is open: while it opens,
  // every note is higher than its room.
  const syncSettled = syncOpen && syncSettledFor === currentTrack.id;
  const trackId = currentTrack?.id;
  useEffect(() => {
    if (!syncOpen) return undefined;
    const settled = setTimeout(() => setSyncSettledFor(trackId), SYNC_OPENS_MS);
    return () => clearTimeout(settled);
  }, [syncOpen, trackId]);
  useEffect(() => {
    if (!syncOpen || !(isCinemaMode || syncCall)) return undefined;
    // Not from under somebody who is in it, with the keyboard or with the
    // pointer on its link: then it waits as long again.
    const closes = setInterval(() => {
      const note = syncRef.current;
      if (note?.contains(document.activeElement)) return;
      if (window.matchMedia('(hover: hover)').matches && note?.matches(':hover')) return;
      setSyncFor(null);
    }, SYNC_NOTE_MS);
    return () => clearInterval(closes);
  }, [syncOpen, isCinemaMode, syncCall]);
  useEffect(() => {
    if (syncOpen || !syncThere) return undefined;
    const gone = setTimeout(() => setSyncThere(false), SYNC_OPENS_MS);
    return () => clearTimeout(gone);
  }, [syncOpen, syncThere]);
  const waitsForTitle = titleComes && !currentTrack;
  const openSync = (call) => {
    setSyncSettledFor(null);
    setSyncCall(call);
    setSyncThere(true);
    setSyncFor(currentTrack.id);
    // One of the two notes at a time: the bar has room for one.
    setNoteFor(null);
  };
  const toggleSync = () => {
    if (syncOpen) setSyncFor(null);
    else openSync(0);
  };
  // A call opens it for the title that plays, where the bar offers it. Open
  // from an earlier call, its time starts again. Opened by hand, it stays
  // as it is and waits for a hand.
  if (syncCalls !== seenCalls) {
    setSeenCalls(syncCalls);
    if (syncCalls > seenCalls && opensSync) {
      if (!syncOpen) openSync(syncCalls);
      else if (syncCall) setSyncCall(syncCalls);
    }
  }

  // Function to show controls temporarily (e.g. on video start or mouse leave).
  // Longer where the bar gives the reason for another version: two sentences
  // to read from a distance.
  const activateTemporaryVisibility = () => {
    if (isHoveredRef.current) return; // Don't hide if hovered (checked via Ref for sync access)
    setTempVisible(true);
    if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current);
    const hide = () => setTempVisible(false);
    hideTimeoutRef.current = setTimeout(() => {
      if (saysWhyRef.current) hideTimeoutRef.current = setTimeout(hide, VERSION_NOTE_MS - SHOWN_MS);
      else hide();
    }, SHOWN_MS);
  };

  // Show temporarily when track changes
  useEffect(() => {
    if (currentTrack) {
      activateTemporaryVisibility();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Clean up timeout
  useEffect(() => {
    return () => {
      if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current);
    };
  }, []);

  const handleMouseEnter = () => {
    if (deviceDetection.isMobile()) return; // Disable hover logic on mobile
    setIsHovered(true);
    isHoveredRef.current = true;
    setTempVisible(true); // Keep it visible without timeout while hovered
    if (hideTimeoutRef.current) {
      clearTimeout(hideTimeoutRef.current);
    }
  };

  const handleMouseLeave = () => {
    if (deviceDetection.isMobile()) return; // Disable hover logic on mobile
    setIsHovered(false);
    isHoveredRef.current = false;
    activateTemporaryVisibility(); // Start timeout once mouse leaves
  };

  const handleTouchInteraction = () => {
    // On mobile, explicit touch resets the timer to keep controls visible
    activateTemporaryVisibility();
  };



  // Calculate visibility before using it in effects
  const shouldShow = (!isCinemaMode || isHovered || tempVisible || stayShown || syncOpen) && canShowControls;

  // Notify parent of visibility changes. A bar that hides slides out first, and
  // the video takes its place once it is gone: nothing may lie over the player.
  useEffect(() => {
    if (!onVisibilityChange) return undefined;
    if (shouldShow) {
      onVisibilityChange(true);
      return undefined;
    }
    const gone = setTimeout(() => onVisibilityChange(false), SLIDE_MS);
    return () => clearTimeout(gone);
  }, [shouldShow, onVisibilityChange]);

  // Handle window blur (e.g. clicking into iframe) as a "leave" event
  useEffect(() => {
    const handleWindowBlur = () => {
      if (isHovered) {
        handleMouseLeave();
      }
    };
    window.addEventListener("blur", handleWindowBlur);
    return () => window.removeEventListener("blur", handleWindowBlur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHovered]);

  const percentageAt = (e) => {
    const rect = progressBarRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
  };

  // Where a drag along the bar stands. Dragging only moves the bar; the seek
  // goes out once, when the drag ends. Seeking on every move sent dozens of
  // seeks a second, up to the server's rate limit, and made the Apple player
  // seek on each (Nov. 2026).
  //
  // The pointer is captured for the drag: the bar is a few pixels high, and a
  // drag that left it on the way was dropped without a seek. A finger drags
  // the same way (18.11.2026).
  const [dragPercent, setDragPercent] = useState(null);
  const draggingRef = useRef(false);
  const canSeek = isOwner && !!onSeek;

  const handlePointerDown = (e) => {
    if (!canSeek || (e.pointerType === 'mouse' && e.button !== 0)) return;
    draggingRef.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the drag still ends on the bar */ }
    setDragPercent(percentageAt(e));
  };

  const handlePointerMove = (e) => {
    if (draggingRef.current) setDragPercent(percentageAt(e));
  };

  const handlePointerUp = (e) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragPercent(null);
    onSeek(percentageAt(e));
  };

  const handlePointerCancel = () => {
    draggingRef.current = false;
    setDragPercent(null);
  };

  // Measure Footer Height for App Layout
  useLayoutEffect(() => {
    if (!footerRef.current) return;

    const updateHeight = () => {
      if (!footerRef.current) return;
      const height = footerRef.current.getBoundingClientRect().height;
      // Rounded up: rounded down, it would lie over the video's last pixels.
      if (onHeightChange) onHeightChange(Math.ceil(height));
      setBare(Math.ceil(height - (syncRef.current?.getBoundingClientRect().height ?? 0)));
    };

    // Initial measure
    updateHeight();

    const observer = new ResizeObserver(updateHeight);
    observer.observe(footerRef.current);

    return () => observer.disconnect();
    // Again when the bar shows or hides, and before it is painted without the
    // reason: the room would take it for as high as before for a moment.
  }, [onHeightChange, shouldShow, saysItShort]);

  return (
    <>


      {isCinemaMode && (
        <div
          className="fixed bottom-0 left-0 z-[60] flex w-full items-center justify-center bg-black"
          style={{ height: `${edge}px` }}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onTouchStart={handleTouchInteraction}
        >
          <span aria-hidden="true" className="h-1 w-12 rounded-full bg-white/25" />
        </div>
      )}
      <footer
        ref={footerRef}
        inert={isGone}
        style={lower ? { bottom: `${-lower}px` } : undefined}
        className={`w-full bg-page/95 backdrop-blur-md border-t border-line px-4 pt-3 flex flex-col gap-3 select-none md:px-6 [container-type:inline-size] ${docked
          ? 'relative flex-none pb-3 group-data-[tight]/room:hidden'
          : `fixed bottom-0 left-0 pb-[calc(0.75rem+env(safe-area-inset-bottom))] z-[70] transition-transform duration-300 ease-cv ${shouldShow ? 'translate-y-0' : 'translate-y-full'}`}`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onTouchStart={handleTouchInteraction}
        // A remote control or a keyboard reaches its buttons while it is away.
        onFocus={activateTemporaryVisibility}
      >
        {/* A strip along the upper edge, as wide as the bar. */}
        {notice && (
          <div className="-mx-4 -mt-3 animate-in fade-in duration-200 motion-reduce:animate-none md:-mx-6">{notice}</div>
        )}
        {/* Progress Bar. The owner seeks on it: the area that takes the
            pointer reaches above and below the line, which is too thin to hit
            with a finger, and takes no room in the layout. */}
        <div
          className={`relative -my-2.5 py-2.5 ${canSeek ? 'cursor-pointer touch-none' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        >
          <div
            ref={progressBarRef}
            className="w-full bg-raised rounded-full h-1.5 overflow-hidden relative"
          >
            {/* Scaled, not resized: a width that changes every second would
                lay the bar out again each time. */}
            <div
              className={`h-1.5 w-full origin-left bg-accent ${dragPercent === null ? 'transition-transform duration-300 ease-linear' : ''}`}
              style={{ transform: `scaleX(${Math.max(0, Math.min(100, dragPercent ?? progress)) / 100})` }}
            />
          </div>
        </div>

        {/* With less than 15rem inside the bar (a narrow phone with large
            text) the buttons on the right move to a line of their own:
            next to them the title would keep a few letters at most. */}
        <div className="flex items-center justify-between gap-x-3 gap-y-2 [@container(max-width:14.99rem)]:flex-wrap">
          <div className="flex items-center gap-3 flex-1 min-w-0 [@container(max-width:14.99rem)]:basis-full">
            {onPlayPause && (
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  onPlayPause();
                }}
                className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink transition-[background-color,transform,opacity] duration-150 ease-cv hover:bg-[#fb8b3c] active:scale-95 disabled:opacity-50"
                disabled={!currentTrack}
                aria-label={isPlaying ? t('playlist.pause') : t('playlist.play')}
                title={isPlaying ? t('playlist.pause') : t('playlist.play')}
              >
                {isPlaying ? <Pause size={20} fill="currentColor" strokeWidth={0} /> : <Play size={20} fill="currentColor" strokeWidth={0} className="translate-x-px" />}
              </button>
            )}

            <div className="flex-1 min-w-0">
              {/* A title is on its way: two placeholders, as high as the two
                  lines they stand for. */}
              {waitsForTitle && (
                <>
                  <Skeleton className="my-0.5 h-4 w-44 max-w-full" />
                  <Skeleton className="my-1 h-3 w-28 max-w-[60%]" />
                </>
              )}
              {/* The title leads. That it is playing shows in the bar itself:
                  the pause button and the line that fills. */}
              <h3 dir="auto" className={`cv-bidi truncate text-[15px] font-medium leading-5 text-ink ${waitsForTitle ? "hidden" : ""}`} title={currentTrack?.title || undefined}>
                {currentTrack
                  ? (currentTrack.title || t('playlist.nowPlaying'))
                  : t('playlist.queueEmpty')}
              </h3>
              {/* Another version, and no room for the reason: two words after
                  the channel. Long names leave them their place, or nobody
                  would know. The bar is as high as that of any title. */}
              <div className={waitsForTitle ? "hidden" : saysItShort || opensSync ? "flex items-center" : undefined}>
                <p dir="auto" className="cv-bidi min-w-0 truncate text-[13px] leading-5 text-ink-2">
                  {currentTrack
                    ? [currentTrack.artist, activeChannel].filter(Boolean).join(' · ')
                    : t('playlist.addVideos')}
                </p>
                {saysItShort && (
                  <span className="max-w-[50%] flex-none overflow-hidden text-ellipsis whitespace-pre text-[13px] leading-5 text-ink-3">
                    <span aria-hidden="true">{' · '}</span>{t('track.otherVersion')}
                  </span>
                )}
                {/* What CueVote does with this video: the sign opens the note
                    in the bar, below. */}
                {opensSync && <SyncNoteButton open={syncOpen} controls={syncId} onToggle={toggleSync} className="ms-2" />}
              </div>
              {/* Another version: said under the title and the channel, which
                  stay as they are. In cinema mode the reason stands here in
                  full; outside cinema mode a tap opens it below. */}
              {saysWhy && <VersionNote versionOf={versionOf} linked={false} />}
              {opensWhy && (
                <button
                  type="button"
                  aria-expanded={noteOpen}
                  aria-controls={noteId}
                  onClick={(event) => {
                    event.stopPropagation();
                    setNoteFor(noteOpen ? null : currentTrack.id);
                    setSyncFor(null);
                  }}
                  className="cv-hit flex max-w-full items-center gap-1 rounded-md text-left text-[12px] leading-[20px] text-ink-3 transition-colors duration-150 hover:text-ink-2"
                >
                  {/* Where large controls leave less room than the two words
                      need, they take a line each. Never a line for a letter:
                      the bar would fill the window. */}
                  <span className="min-w-0 overflow-hidden">{t('track.otherVersion')}</span>
                  <ChevronDown size={14} aria-hidden="true" className={`flex-none transition-transform duration-200 ease-cv motion-reduce:transition-none ${noteOpen ? "rotate-180" : ""}`} />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 text-ink-2 flex-shrink-0 [@container(max-width:14.99rem)]:ml-auto">
            {/* In a bar under 44rem it takes a line of its own, below. A low
                window (a phone on its side) has no height for that line. */}
            {isCinemaMode && showYouTubeAttribution && <YouTubeLogo className="-my-1.5 [@media(min-height:500px)]:[@container(max-width:43.99rem)]:hidden" />}
            {showVolume && (
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  onMuteToggle();
                }}
                className="cv-hit flex h-9 w-9 items-center justify-center rounded-lg transition-colors duration-150 hover:bg-raised hover:text-ink"
                disabled={!currentTrack}
                aria-label={isMuted ? t('playlist.unmute') : t('playlist.mute')}
                title={isMuted ? t('playlist.unmute') : t('playlist.mute')}
              >
                {isMuted ? <VolumeX size={20} /> : <Volume2 size={20} />}
              </button>
            )}
            {showVolume && !deviceDetection.isMobile() && (
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                value={volume}
                onChange={onVolumeChange}
                aria-label={t('playlist.volume')}
                className={`mr-1 w-24 accent-[rgb(var(--cv-accent))] ${isMuted ? "opacity-50" : ""}`}
                onClick={(event) => event.stopPropagation()}
                disabled={!currentTrack}
              />
            )}
            {!isCinemaMode && onQueueToggle && (
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  onQueueToggle();
                }}
                className={`flex h-9 items-center gap-1.5 rounded-lg px-2 transition-colors duration-150 hover:bg-raised hover:text-ink ${isQueueMinimized ? '' : 'bg-raised text-ink'}`}
                title={t('playlist.upNext')}
                aria-label={t('playlist.upNext')}
                aria-expanded={!isQueueMinimized}
                // The bar has more than one button that opens something.
                data-room-list-button=""
              >
                <ListMusic size={18} />
                {upcomingCount > 0 && (
                  <span className="text-sm font-semibold tabular-nums text-ink">
                    {upcomingCount}
                  </span>
                )}
                {isQueueMinimized ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            )}
            {onToggleCinemaMode && (!deviceDetection.isMobile() || deviceDetection.isTablet()) && (
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleCinemaMode();
                }}
                className="cv-hit flex h-9 w-9 items-center justify-center rounded-lg transition-colors duration-150 hover:bg-raised hover:text-ink"
                aria-label={isCinemaMode ? t('playlist.exitCinemaMode') : t('playlist.cinemaMode')}
                title={isCinemaMode ? t('playlist.exitCinemaMode') : t('playlist.cinemaMode')}
              >
                {isCinemaMode ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
              </button>
            )}
          </div>
        </div>

        {isCinemaMode && showYouTubeAttribution && <YouTubeLogo className="-my-1.5 ms-auto hidden [@media(min-height:500px)]:[@container(max-width:43.99rem)]:block" />}

        {/* The reason opens inside the bar, which grows by it: nothing may
            lie over the player. Closed, it takes no room, not even the gap.
            The 4 px around it are for the ring of the focus on its link. */}
        {opensWhy && (
          <div id={noteId} className={`-mx-1 -mt-3 grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${noteOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
            <div ref={noteRef} className="min-h-0 overflow-hidden px-1" inert={!noteOpen}>
              <VersionNote versionOf={versionOf} className={`pb-1 pt-3 ${onPlayPause ? "md:ml-14" : ""}`} />
            </div>
          </div>
        )}

        {/* The note about the shared playback opens the same way. A TV's
            remote follows no link: the sentence there ends with where the
            video is. */}
        {syncNote && (
          <div ref={syncRef} id={syncId} role="status" className={`-mx-1 -mt-3 grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${syncOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
            <div
              className={`custom-scrollbar min-h-0 overscroll-contain px-1 ${syncSettled ? "overflow-y-auto" : "overflow-hidden"}`}
              style={Number.isFinite(syncRoom) ? { maxHeight: `${Math.max(0, syncRoom)}px` } : undefined}
              inert={!syncOpen}
            >
              {(syncOpen || syncThere) && <SyncNote
                expanded
                linked={!deviceDetection.isTV()}
                videoUrl={currentTrack?.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(currentTrack.videoId)}` : undefined}
                inProgramme={inProgramme}
                // As wide as its sentences, so that Arabic and Hebrew ones
                // stay under the title they belong to.
                className={`w-fit max-w-[min(42rem,100%)] pb-1 pt-3 ${onPlayPause ? "md:ml-14 md:max-w-[min(42rem,calc(100%-3.5rem))]" : ""}`}
              />}
            </div>
          </div>
        )}
      </footer>
    </>
  );
}

PlaybackControls.propTypes = {
  isPlaying: PropTypes.bool.isRequired,
  onPlayPause: PropTypes.func,
  progress: PropTypes.number.isRequired,
  currentTrack: PropTypes.object,
  activeChannel: PropTypes.string.isRequired,
  isMuted: PropTypes.bool.isRequired,
  onMuteToggle: PropTypes.func.isRequired,
  volume: PropTypes.number.isRequired,
  onVolumeChange: PropTypes.func.isRequired,
  isCinemaMode: PropTypes.bool,
  onToggleCinemaMode: PropTypes.func,
  onVisibilityChange: PropTypes.func,
  isOwner: PropTypes.bool,
  onSeek: PropTypes.func,
  onHeightChange: PropTypes.func,
  room: PropTypes.number,
  lower: PropTypes.number,
  isGone: PropTypes.bool,
  isQueueMinimized: PropTypes.bool,
  onQueueToggle: PropTypes.func,
  upcomingCount: PropTypes.number,
  docked: PropTypes.bool,
  showVolume: PropTypes.bool,
  stayShown: PropTypes.bool,
  edge: PropTypes.number,
  showYouTubeAttribution: PropTypes.bool,
  syncNote: PropTypes.bool,
  inProgramme: PropTypes.bool,
  syncCalls: PropTypes.number,
  titleComes: PropTypes.bool,
  notice: PropTypes.node,
};
