// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useRef, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import PropTypes from "prop-types";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Language } from '../contexts/LanguageContext';
import { Track } from "./Track";
import { ChannelLibrary } from "./ChannelLibrary";
import { ReorderList } from "./ReorderList";
import { BlockGroup, ListHeading } from "./ProgrammeList";
import { LegalLinks } from "./LegalLinks";
import { OwnDataNote } from "./OwnDataNote";
import { RemoteNote } from "./PlayerNotes";
import { isAppleKey } from "../utils/trackKeys";
import { deviceDetection } from "../utils/deviceDetection";

export function PlaylistView({
    history,
    currentTrack,
    queue,
    onVote,
    votes,
    votesEnabled = true,
    onPreview,
    onDelete,
    isOwner = false,
    onRecommend,
    onAdd,
    activeSuggestionId,
    suggestions,
    isFetchingSuggestions,
    queueVideoIds,
    disableFloatingUI = false,
    onLibraryDelete,
    activeTab = "playlist",
    appFooterPresent = false,
    programme = null,
    block = null,
    onEditProgramme,
    // What the channel plays ('youtube' or 'apple'); without it the titles
    // say so themselves.
    provider,
    // Whether this device has the channel's player. Where it has none (a
    // phone's browser, a channel that shows its guests only the list), the
    // list says so itself: RemoteNote.
    showsPlayer = true,
}) {
    const scrollRef = useRef(null);
    const [expandedTrackId, setExpandedTrackId] = useState(null);
    const [showJumpToNow, setShowJumpToNow] = useState(false);
    const [jumpDirection, setJumpDirection] = useState("down");
    // Rows that ask to confirm a deletion, a block or a removal right now.
    // Their answers sit at the row's right edge, under the floating "Back to
    // Now" button, so the button gives way while one is open.
    const [confirmingRows, setConfirmingRows] = useState(0);
    const noteConfirming = useCallback((open) => setConfirmingRows((count) => count + (open ? 1 : -1)), []);
    const { t } = Language.useLanguage();

    const handleToggleExpand = (trackId) => {
        setExpandedTrackId((prev) => (prev === trackId ? null : trackId));
    };

    const scrollToCurrent = (smooth = true) => {
        const container = scrollRef.current;
        if (container) {
            const currentEl = document.getElementById("playlist-current-track");
            if (currentEl) {
                setShowJumpToNow(false);
                const containerRect = container.getBoundingClientRect();
                const elementRect = currentEl.getBoundingClientRect();
                const scrollTop = container.scrollTop + elementRect.top - containerRect.top - containerRect.height / 2 + elementRect.height / 2;
                container.scrollTo({ top: scrollTop, behavior: smooth ? "smooth" : "auto" });
            }
        }
    };

    useEffect(() => {
        if (activeTab !== "playlist") return;
        const currentEl = document.getElementById("playlist-current-track");
        if (!currentEl) return;

        const observer = new IntersectionObserver(
            ([entry]) => {
                const isVisible = entry.isIntersecting;
                setShowJumpToNow(!isVisible);

                if (!isVisible) {
                    // Above or below the list, not the screen: the list starts
                    // under the room's header and notices, and a track hidden
                    // behind those still has a positive top.
                    const list = entry.rootBounds || scrollRef.current?.getBoundingClientRect();
                    setJumpDirection(entry.boundingClientRect.top < (list?.top ?? 0) ? "up" : "down");
                }
            },
            {
                root: scrollRef.current,
                threshold: 0
            }
        );

        observer.observe(currentEl);

        return () => {
            observer.disconnect();
        };
    }, [currentTrack?.id, activeTab]);

    // The arrow follows the list while the button shows. The observer above
    // reports only when the current track enters or leaves the list, not when
    // one fast scroll carries it from above the list to below it.
    useEffect(() => {
        const container = scrollRef.current;
        if (activeTab !== "playlist" || !showJumpToNow || !container) return undefined;
        let frame = 0;
        const update = () => {
            frame = 0;
            const currentEl = document.getElementById("playlist-current-track");
            if (!currentEl) return;
            setJumpDirection(currentEl.getBoundingClientRect().top < container.getBoundingClientRect().top ? "up" : "down");
        };
        const onScroll = () => {
            if (!frame) frame = requestAnimationFrame(update);
        };
        container.addEventListener("scroll", onScroll, { passive: true });
        return () => {
            container.removeEventListener("scroll", onScroll);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [currentTrack?.id, activeTab, showJumpToNow]);

    useEffect(() => {
        if (activeTab !== "playlist") return;
        if (!showJumpToNow) {
            scrollToCurrent();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentTrack?.id, activeTab]);

    const filteredQueue = queue.filter(t => t.id !== currentTrack?.id);
    // While an entry of a block plays, the block is what runs, and all of the
    // queue waits for it.
    const blockRuns = !!block?.entryPlays;

    const isLibrary = activeTab === "library";
    // Not in an Apple Music channel: nothing there comes from YouTube.
    const fromYouTube = provider ? provider !== "apple" : ![currentTrack, ...queue, ...history].some(track => isAppleKey(track?.videoId));
    const hasRows = history.length > 0 || !!currentTrack || filteredQueue.length > 0 || !!block;
    const saysRemote = fromYouTube && !showsPlayer;
    // The video that plays, on YouTube: the way to all that YouTube's own
    // player offers.
    const watchUrl = saysRemote && currentTrack?.videoId
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(currentTrack.videoId)}`
        : undefined;

    return (
        <div className="flex flex-col h-full bg-page text-ink relative">
            {isLibrary ? (
                <div className="flex-1 min-h-0">
                    <ChannelLibrary
                            history={history}
                            provider={fromYouTube ? "youtube" : "apple"}
                            onAdd={onAdd}
                            onDelete={onLibraryDelete}
                            onPreview={onPreview}
                            onRecommend={onRecommend}
                            activeSuggestionId={activeSuggestionId}
                            suggestions={suggestions}
                            isFetchingSuggestions={isFetchingSuggestions}
                            queueVideoIds={queueVideoIds}
                            isOwner={isOwner}
                            onConfirmingChange={noteConfirming}
                        />
                </div>
            ) : (
                <div
                    className="flex-1 overflow-y-auto overscroll-contain pb-24 custom-scrollbar scroll-smooth relative"
                    ref={scrollRef}
                >
                    {/* data-room-list: see Queue. */}
                    <div data-room-list className="max-w-3xl mx-auto space-y-6 py-4 px-3 outline-none sm:px-4">
                        {/* History. What was played steps back: the words and the
                            rows' surface, not the pictures, which stay as YouTube
                            made them (Track's `dimmed`). */}
                        {history.length > 0 && (
                            <div className="group/played space-y-1">
                                <div className="flex items-baseline gap-2 px-3 pb-1">
                                    <span className="text-[13px] font-medium text-ink-2">{t('playlist.history')}</span>
                                    <span className="text-[13px] tabular-nums text-ink-3">
                                        {history.length > 50 ? t('playlist.last50', { count: history.length }) : history.length}
                                    </span>
                                </div>
                                {history.slice(-50).map((track, i) => (
                                    <Track
                                        key={`hist-${track.id}-${i}`}
                                        track={track}
                                        isActive={false}
                                        isExpanded={expandedTrackId === `hist-${track.id}-${i}`}
                                        vote={null}
                                        onVote={() => { }}
                                        onToggleExpand={() => handleToggleExpand(`hist-${track.id}-${i}`)}
                                        readOnly={true}
                                        dimmed
                                        votesEnabled={votesEnabled}
                                        onRecommend={onRecommend}
                                        onAdd={onAdd}
                                        onAddSuggestion={onAdd}
                                        onPreview={onPreview}
                                        activeSuggestionId={activeSuggestionId}
                                        suggestions={suggestions}
                                        isFetchingSuggestions={isFetchingSuggestions}
                                        queueVideoIds={queueVideoIds}
                                        safetyActions
                                        isOwner={isOwner}
                                        onConfirmingChange={noteConfirming}
                                    />
                                ))}
                            </div>
                        )}

                        {/* Current Track: the block, when one of its entries plays. Its
                            head stands where "Now playing" stands, and its first row
                            is the entry that plays. */}
                        {blockRuns ? (
                            <BlockGroup programme={programme} block={block} onEdit={onEditProgramme} withCurrent currentId="playlist-current-track" />
                        ) : (<>
                        {currentTrack && (
                            <div id="playlist-current-track" className="space-y-1">
                                <div className="px-3 pb-1">
                                    <span className="text-[13px] font-medium text-accent">{t('playlist.nowPlaying')}</span>
                                </div>
                                <Track
                                    track={currentTrack}
                                    isActive={true}
                                    isExpanded={expandedTrackId === currentTrack.id}
                                    vote={votes?.[currentTrack.id] || null}
                                    onVote={onVote}
                                    onToggleExpand={handleToggleExpand}
                                    readOnly={true}
                                    votesEnabled={votesEnabled}
                                    onDelete={onDelete}
                                    onRecommend={onRecommend}
                                    onAdd={onAdd}
                                    activeSuggestionId={activeSuggestionId}
                                    suggestions={suggestions}
                                    isFetchingSuggestions={isFetchingSuggestions}
                                    queueVideoIds={queueVideoIds}
                                    safetyActions
                                    isOwner={isOwner}
                                    onConfirmingChange={noteConfirming}
                                />
                            </div>
                        )}
                        {block && <BlockGroup programme={programme} block={block} onEdit={onEditProgramme} />}
                        </>)}

                        {/* Two quiet lines right under the title that plays, which
                            is what the list shows when it opens; its first row can
                            be fifty titles further up.
                            Without a player on this device the list says so, and
                            why: a phone's or a tablet's browser gets none from
                            CueVote, and elsewhere the host shows guests only the
                            list.
                            And the votes, who suggested a title and the times of a
                            programme stand here next to titles and pictures from
                            YouTube: the list says that they are CueVote's. */}
                        {(saysRemote || (fromYouTube && hasRows)) && (
                            <div className="space-y-2 px-3">
                                {saysRemote && <RemoteNote reason={deviceDetection.isMobileWebBrowser() ? 'browser' : 'host'} videoUrl={watchUrl} />}
                                {fromYouTube && hasRows && <OwnDataNote votes={votesEnabled} programme={!!block} />}
                            </div>
                        )}

                        {/* Queue */}
                        {filteredQueue.length > 0 ? (
                            <ReorderList className="relative space-y-1" order={filteredQueue.map(track => track.id).join(' ')}>
                                <ListHeading label={blockRuns ? t('programme.thenQueue') : t('playlist.upNext')} count={filteredQueue.length} />
                                {filteredQueue.map((track) => (
                                    <div key={track.id} data-reorder-id={track.id} className="relative">
                                    <Track
                                        track={track}
                                        isActive={false}
                                        isExpanded={expandedTrackId === track.id}
                                        vote={votes?.[track.id]}
                                        onVote={onVote}
                                        onToggleExpand={handleToggleExpand}
                                        readOnly={false}
                                        votesEnabled={votesEnabled}
                                        onPreview={onPreview}
                                        onDelete={onDelete}
                                        onRecommend={onRecommend}
                                        onAdd={onAdd}
                                        activeSuggestionId={activeSuggestionId}
                                        suggestions={suggestions}
                                        isFetchingSuggestions={isFetchingSuggestions}
                                        queueVideoIds={queueVideoIds}
                                        safetyActions
                                        isOwner={isOwner}
                                        onConfirmingChange={noteConfirming}
                                    />
                                    </div>
                                ))}
                            </ReorderList>
                        ) : blockRuns ? (
                            <ListHeading label={t('programme.thenQueue')} />
                        ) : (
                            !currentTrack && (
                                <div className="flex h-64 w-full items-center justify-center text-ink-2">
                                    <span className="text-base">{t('playlist.queueEmpty')}</span>
                                </div>
                            )
                        )}

                        {/* The last line of the list, also of an empty one: the terms,
                            and the way to withdraw a consent. Inside the list, above
                            the room its padding keeps free for "Back to now".
                            The browser does not hold on to this line: it would
                            push a row up that grows above it. */}
                        <LegalLinks newTab className="[overflow-anchor:none]" />
                    </div>
                </div>
            )}

            {/* Back to Now Button - only in playlist tab.
                When the Android app footer is present, bottom-20 lifts this clear of
                AppPromoFooter (~52px tall) — keep in sync if that footer's height changes.
                The margin keeps it clear of the room's bar at the bottom of a phone.
                It lies under the consent card (z-[100]), or it would hide that card's buttons. */}
            {!isLibrary && showJumpToNow && currentTrack && !disableFloatingUI && confirmingRows === 0 && createPortal(
                <div
                    className={`fixed ${appFooterPresent ? 'bottom-20' : 'bottom-6'} right-4 z-[90] animate-fadeIn sm:right-8`}
                    style={{ marginBottom: 'var(--bottom-bar-h, 0px)' }}
                >
                    <button
                        onClick={() => scrollToCurrent(true)}
                        className="cv-btn cv-btn-accent rounded-full shadow-lg shadow-black/40"
                    >
                        <span>{t('playlist.backToNow')}</span>
                        {jumpDirection === 'up' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
                    </button>
                </div>,
                document.body
            )}
        </div>
    );
}

PlaylistView.propTypes = {
    appFooterPresent: PropTypes.bool,
    history: PropTypes.array,
    currentTrack: PropTypes.object,
    queue: PropTypes.array,
    user: PropTypes.object,
    onVote: PropTypes.func,
    votes: PropTypes.object,
    isOwner: PropTypes.bool,
    votesEnabled: PropTypes.bool,
    onPreview: PropTypes.func,
    onRecommend: PropTypes.func,
    onAdd: PropTypes.func,
    activeSuggestionId: PropTypes.string,
    suggestions: PropTypes.array,
    isFetchingSuggestions: PropTypes.bool,
    queueVideoIds: PropTypes.oneOfType([PropTypes.array, PropTypes.instanceOf(Set)]),
    disableFloatingUI: PropTypes.bool,
    onLibraryDelete: PropTypes.func,
    activeTab: PropTypes.string,
    programme: PropTypes.object,
    block: PropTypes.object,
    onEditProgramme: PropTypes.func,
    provider: PropTypes.oneOf(["youtube", "apple"]),
    showsPlayer: PropTypes.bool,
};
