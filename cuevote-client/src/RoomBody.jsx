// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } from "react";
import { keepScreenAwake, tapHaptic } from "./utils/nativeBridge";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { deviceDetection } from './utils/deviceDetection';
import { Volume2, VolumeX, ArrowLeft, Flag, Lock, X, Maximize2, WifiOff, AlertTriangle, CircleAlert, CirclePause, Monitor } from "lucide-react";
import { Consent } from './contexts/ConsentContext';
import { ConsentContext } from './contexts/ConsentContextValue.js';
import { Language } from './contexts/LanguageContext';
import { Header } from "./components/Header";
import { SuggestSongForm } from "./components/SuggestSongForm";
import { YouTubeLogo } from "./components/YouTubeLogo";
import { Player } from "./components/Player";
import { AppleMusicHostPlayer } from "./components/AppleMusicHostPlayer";
import { AppleContentNotice } from "./components/AppleContentNotice";
import { ApplePreviewOverlay } from "./components/ApplePreviewOverlay";
import { StatusBar, StatusBarButton } from "./components/PlayerStatus";
import { HiddenPauseNote, OutOfViewNote } from "./components/PlayerNotes";
import { useAppleMusicHost } from "./hooks/useAppleMusicHost";
import { AWAY_AT_START_S, AWAY_S, NEW_DEVICE, placeInRoom, roomPositionNow, sentTo, wasMovedHere } from "./utils/roomPosition";
import { isKeyboardUp, isTyping } from "./utils/keyboard";
import { remToPx } from "./utils/remToPx";
import { askYouTube, buildPlayer, destroyPlayer, heldVideoId, YouTubeState } from "./utils/youtubePlayer";
import { entrySeekPosition, isProgrammeEntry, programmeBlock, programmeErrorKey } from "./utils/programme";
import { programmeMoment, textDirection } from "./components/programmeFormat";
import { useQueueWindow } from "./hooks/useQueueWindow";
import { useProgrammeSaves } from "./hooks/useProgrammeSaves";
import { ProgrammePage } from "./components/ProgrammePage";
import { useApplePreview } from "./hooks/useApplePreview";
import { parseTrackKey } from "./utils/trackKeys";
import { Queue } from "./components/Queue";
import { Suggestions } from "./components/Suggestions";
import { PlaylistView } from "./components/PlaylistView";
import { PrelistenOverlay } from "./components/PrelistenOverlay";
import { AppPromoFooter } from "./components/AppPromoFooter";
import { SettingsView } from "./components/SettingsView";
import { canParticipate, isAnnouncement, isSignedIn, lobbyNoticeText, serverText } from "./utils/participation";
import { isUnfinished, keepProgramme, leftProgramme, onLeftProgrammes, roomKey } from "./utils/leftProgrammes";
import { channelPassword, forgetChannelPassword, keepChannelPassword } from "./utils/channelPassword";
import { useJoinRetry, JOIN_REFUSALS } from "./hooks/useJoinRetry";
import { useLatestRef } from "./hooks/useLatestRef";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { BannedVideosPage } from "./components/BannedVideos"; // Added this import
import { PlaybackControls } from "./components/PlaybackControls";
import { Skeleton } from "./components/Skeleton";
import { useWebSocketContext } from "./hooks/useWebSocketContext";
import { useSafety } from "./hooks/useSafety";
import { useSignIn } from "./hooks/useSignIn";

import PlayerErrorBoundary from "./components/PlayerErrorBoundary.jsx";
import { Spinner } from "./components/Spinner";
import { Toast } from "./components/Toast";
import { LoadingScreen } from "./components/LoadingScreen";
import { leaveSheets, useSheetHistory } from "./hooks/useSheetHistory";
import { useElementHeight } from "./hooks/useElementHeight";
import { useInView } from "./hooks/useInView";
import { useReturnToPlayer } from "./hooks/useReturnToPlayer";
import { useMessageShown } from "./hooks/useMessagePlace";



// What the player holds once its video is over for the room, while the entry
// that comes next waits for the player to be in view (see loadedEntryRef).
const OVER = 'over';

// YouTube can show an advertisement before a video, and in the middle of it,
// and its API does not tell. The video only seems to load for a long while, or
// to play while its time stands still. No app may cut an advertisement short
// (YouTube API Services Developer Policies, III.I.5), so where that can be the
// reason, nothing here touches the player or moves on for this long. Most are
// over much sooner. What lacks a connection is no advertisement
// (lacksConnection), and neither is a player that reports an error.
const ADVERTISING_MS = 3 * 60 * 1000;
// A video whose clock nobody has looked at yet (clockRef), and the shortest time
// between two looks that tells whether it runs.
const NEW_CLOCK = { looks: [], runs: false, stood: 0 };
const ENOUGH_TO_TELL_MS = 500;
// Whoever waits for a video that long reads that it does not start here.
const LINE_AFTER_MS = 45 * 1000;

// "Stuck while supposed to be playing" deadline, for a device that lacks a
// connection. If the server says playback is on but no PLAYING event has fired
// for this long, we escalate. The detector polls every 2s and self-refreshes
// the anchor whenever it observes the player IS playing, so during normal
// playback the anchor stays fresh and the deadline never triggers — it only
// fires when the player genuinely never reaches PLAYING.
const STUCK_DEADLINE_MS = 15 * 1000;

// A player that loads for this long without a connection is started again, and
// each further try gets a little more: on a slow network a load takes seconds,
// and begun again too early each time, it would never end. After an outage
// nothing comes of the old load, so the next try must not wait until the room
// has moved on.
const STALLED_AFTER_MS = 10 * 1000;
const STALLED_AGAIN_AFTER_MS = 15 * 1000;
// A player that failed is started again at once, and then after this long.
const FAILED_AGAIN_AFTER_MS = 3 * 1000;
// Past the limit of tries the waits grow: another device may play the song to
// its end, and until then this one must not ask YouTube every few seconds.
const patience = (failed, offline, tries, limit) => {
  if (!failed && !offline) return ADVERTISING_MS;
  if (tries === 0) return failed ? 0 : STALLED_AFTER_MS;
  return (failed ? FAILED_AGAIN_AFTER_MS : STALLED_AGAIN_AFTER_MS) * Math.max(1, tries - limit);
};

// A device that could not play tries again after this long, with a new player:
// one that is built while YouTube is out of reach never gets ready, and a guest's
// gives up on a song after a few tries. The trouble often lasts only seconds.
const NEW_PLAYER_AFTER_MS = 20 * 1000;

// Where nothing says that the player failed, it gets this long to be ready: on a
// very slow line the first load takes more than two minutes.
const READY_WITHIN_MS = 180 * 1000;

// How long the player may take to answer a call of this page: 20 ms on a
// laptop, up to half a second on a slow phone.
const ANSWER_MS = 2 * 1000;
// The pause that a change of video brings is followed by the new video within
// this time.
const AFTERMATH_MS = 100;
// An iPhone that leaves the app stops the video up to this long before the
// page hears that it is hidden.
const LEAVING_MS = 1000;

// Whoever comes back to a hidden tab after this time reads why the channel was
// silent there, and the line goes by itself after the second one.
const HIDDEN_NOTE_MS = 1000;
const HIDDEN_NOTE_STAYS_MS = 30 * 1000;

// In cinema mode the playback controls slide out after a moment. What brings
// them back is this strip at the window's lower edge, in pixels: the video
// ends above it, as nothing may lie over YouTube's player.
const CINEMA_EDGE = 16;

// For this long after a press on Play, what starts here is what the press
// asked for, not a start by script: a slow connection brings it late.
const ASKED_MS = 5 * 1000;

// A click on the progress bar this soon after the track changed was aimed at
// the previous track. The server ignores such seeks as well (Room.js).
const SEEK_AFTER_CHANGE_MS = 2000;

// The server tells every few seconds where the room is. After this long without
// a word the connection is down or this device was asleep: nobody knows then
// whether the song still plays.
const NO_NEWS_MS = 10 * 1000;
// Whether YouTube can be reached then: how often the page asks, and how long an
// answer may take.
const ASK_AGAIN_MS = 10 * 1000;
const ANSWERS_WITHIN_MS = 8 * 1000;

// A computer's list stands in a column beside the video when the window is
// wide enough for both and the video loses nothing by it: beside the column it
// is at least as wide as above the list, where it is 16 to 9 on 60 % of the
// window's height. The column is about as wide as a phone, so that its rows
// are a phone's rows, and a little wider on a big screen.
const BESIDE_FROM = 1200;
const columnWidth = (width) => Math.round(Math.min(440, Math.max(380, 0.28 * width)));
const fitsBeside = (width, height) => width >= BESIDE_FROM && width - columnWidth(width) >= 0.6 * height * 16 / 9;

function RoomBody() {
  // The iOS app keeps the screen on while a channel is open, and only then.
  useEffect(() => {
    keepScreenAwake(true);
    return () => keepScreenAwake(false);
  }, []);
  const [CookieBlockedPlaceholderComponent, setCookieBlockedPlaceholder] = useState(null);
  const [pendingRequestsExports, setPendingRequestsExports] = useState(null);
  useEffect(() => {
    import('./components/CookieBlockedPlaceholder').then((m) => setCookieBlockedPlaceholder(() => m.CookieBlockedPlaceholder));
    import('./components/PendingRequests').then((m) => setPendingRequestsExports(m.PendingRequestsExports));
  }, []);
  const { roomId } = useParams();

  const navigate = useNavigate();
  const location = useLocation();
  const activeRoomId = roomId || "synthwave";
  const safety = useSafety();
  const signIn = useSignIn();

  const [localPlaylistView, setLocalPlaylistView] = useState(false);
  const [playlistActiveTab, setPlaylistActiveTab] = useState("playlist");
  const [controlsHeight, setControlsHeight] = useState(96);
  const [showSettings, setShowSettings] = useState(false);
  // const [hasConsent, setHasConsent] = useState(() => !!localStorage.getItem("cuevote_cookie_consent"));
  const consent = Consent.useConsent();
  const { hasConsent, hasAgreed, hasAppleConsent, giveAppleConsent } = consent;
  const { t, language } = Language.useLanguage();

  // console.log("App Component MOUNTED, Room:", activeRoomId);

  // Online Status & Device Class Injection
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  useEffect(() => {
    const handleStatusChange = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', handleStatusChange);
    window.addEventListener('offline', handleStatusChange);

    // Inject Device Classes for CSS targeting
    if (deviceDetection.isMobile()) document.body.classList.add('is-mobile');
    else document.body.classList.remove('is-mobile');

    if (deviceDetection.isTablet()) document.body.classList.add('is-tablet');
    else document.body.classList.remove('is-tablet');

    if (deviceDetection.isTV()) document.body.classList.add('is-tv');
    else document.body.classList.remove('is-tv');

    return () => {
      window.removeEventListener('online', handleStatusChange);
      window.removeEventListener('offline', handleStatusChange);
    };
  }, []);

  // Native Bridge: Sync QR Button State


  // WebSocket connection (Shared)
  const {
    state: serverState,
    isConnected,
    joins,
    playsTold,
    showRoom,
    sendMessage,
    subscribe,
    waitingRoomChange,
    unsentRoomChange,
    roomChangeWaits,
    roomTookSave,
    lastError,
    lastErrorCode,
    lastErrorTimestamp,
    clearError,
    lastMessage,
    user,
    signInExpired,
    handleLogout,
    handleLoginSuccess,
    reconnectAttempt,
    forceReconnect,
    progressRef,
    progressAtRef,
    applePlayerLease,
  } = useWebSocketContext();

  // The channel is on the page: until it is left, the page keeps the room's
  // state whoever signs in or out (WebSocketProvider).
  useEffect(() => showRoom(), [showRoom]);

  // Debounce the reconnecting banner — brief mobile disconnects (< 2.5 s) shouldn't flash a banner
  const [showReconnectBanner, setShowReconnectBanner] = useState(false);
  useEffect(() => {
    if (isConnected) {
      setShowReconnectBanner(false);
      return;
    }
    const timer = setTimeout(() => setShowReconnectBanner(true), 2500);
    return () => clearTimeout(timer);
  }, [isConnected]);

  // To the lobby, once: the channel is deleted, or the account, and whoever
  // deletes theirs in a channel of their own hears of both. The page takes the
  // place of an open window's step in the history (useSheetHistory).
  const leavingRef = useRef(false);
  useEffect(() => subscribe((message) => {
    const deleted = message.type === "DELETE_ACCOUNT_SUCCESS" || message.type === "ROOM_DELETED"
      || (message.type === "error" && message.code === "ROOM_DELETED");
    if (!deleted || leavingRef.current) return;
    leavingRef.current = true;
    leaveSheets((onSheet) => navigate('/', { replace: onSheet }));
  }), [subscribe, navigate]);

  const handleDeleteChannel = () => {
    if (import.meta.env.DEV) {
      console.log("SENDING DELETE_ROOM message");
    }
    // The settings close with it, as if it were done.
    if (!sendMessage({ type: "DELETE_ROOM", payload: {} })) setToast({ message: t("errors.notSent"), type: "error" });
  };

  // Destructure server state (Moved up for useEffect access)
  const {
    roomId: serverRoomId,
    queue = [],
    currentTrack = null,
    isPlaying = false,
    progress: _serverProgress = 0,
    activeChannel = "Synthwave",
    ownerId = null,
    isOwner: isOwnerFromServer = null,
    suggestionsEnabled = true,
    musicOnly = false,
    maxDuration = 600,
    allowPrelisten = true,
    ownerBypass = true,
    maxQueueSize = 50,
    smartQueue = true,
    playlistViewMode = false,
    history = [],
    suggestionMode = 'auto',
    pendingSuggestions = [],
    ownerPopups = true,
    duplicateCooldown = 10,
    autoApproveKnown = true,
    autoRefill = false,
    bannedVideos = [], // Added this
    lobbyNotice = null, // Only the owner gets it: why the channel is not in the lobby
    captionsEnabled = false,
    requireLogin = false,
    provider = 'youtube',
    appleStorefront = null,
    waitingForHost = false,
    seeks,
    programme = null,
    programmeAvailable = false,
  } = serverState || {};
  // Apple Music rooms play only on the owner's device (MusicKit needs the
  // host's own subscription); everyone else gets the playlist view.
  const isAppleRoom = provider === 'apple';

  // A block of the room's programme plays (cuevote-server/programme.js). An
  // entry plays only on a device someone switched on for this block, during
  // this visit (Developer Policies III.C.2: the user starts the playback), and
  // the next one starts only while the player is in view (see playerVisible
  // below). Another block has another id: it waits for a Play of its own.
  const programmeEntry = isProgrammeEntry(currentTrack);
  const [switchedOnBlock, setSwitchedOnBlock] = useState(null);
  const switchedOn = programmeEntry && switchedOnBlock === currentTrack.programmeId;
  const [showProgrammePage, setShowProgrammePage] = useState(false);
  useEffect(() => {
    setSwitchedOnBlock(null);
    setShowProgrammePage(false);
  }, [activeRoomId]);

  // Calculate set of ALL videoIds currently in the queue or playing for suggestion "Added" check
  const queueVideoIds = useMemo(() => {
    const ids = new Set();
    if (currentTrack?.videoId) ids.add(currentTrack.videoId);
    if (queue) {
      queue.forEach(t => {
        if (t.videoId) ids.add(t.videoId);
      });
    }
    return ids;
  }, [queue, currentTrack]);

  // The server tells each viewer whether it owns the room and sends the owner's
  // id to the owner alone. A server from before `isOwner` sent the id to
  // everyone, and the client compared it. A guest never owns a room: once the
  // owner's session has run out, the last state still names them its owner.
  const isOwner = isSignedIn(user) && (typeof isOwnerFromServer === 'boolean'
    ? isOwnerFromServer
    : !!ownerId && user.id === ownerId);
  // The state is this channel's, not still the last one's.
  const inThisRoom = roomKey(serverRoomId) === roomKey(activeRoomId);
  // The owner's session ran out while their channel was on this page, which goes
  // on as a guest's. A line under the header asks for the next sign-in. In
  // party mode the music may come from this device: it keeps its player, also
  // from that sign-in until the server's state names the owner again.
  const [owned, setOwned] = useState(null);
  if (isOwner && inThisRoom && !(owned?.room === activeRoomId && owned.account === user.id)) {
    setOwned({ room: activeRoomId, account: user.id });
  }
  const ownerSignedOut = signInExpired && owned?.room === activeRoomId;
  const keepsPlayer = isOwner || ownerSignedOut || (owned?.room === activeRoomId && owned.account === user?.id);
  // Whether the programme page covers the room, the player included.
  const programmeOpen = showProgrammePage && isOwner && programmeAvailable && inThisRoom;
  // The page also closes when the owner's session runs out or they leave the
  // channel, and is there again once they are back with something not saved
  // (leftProgrammes.js). Closed by the owner, it leaves nothing.
  const unsavedProgramme = useMemo(() => ({
    get current() { return leftProgramme(activeRoomId); },
    set current(draft) { keepProgramme(activeRoomId, draft); },
  }), [activeRoomId]);
  const programmeClosed = useRef(false);
  const closeProgrammePage = useCallback(() => {
    programmeClosed.current = true;
    setShowProgrammePage(false);
  }, []);
  useEffect(() => {
    if (!programmeClosed.current) return;
    programmeClosed.current = false;
    unsavedProgramme.current = null;
  }, [showProgrammePage, unsavedProgramme]);
  // What became of it. A change that had no answer yet when the page closed
  // goes in by itself, or the room refuses it, or the room has gone on to
  // another plan and it does not go out any more (WebSocketProvider, which
  // renders the room again with every answer).
  const becameOf = useCallback((left) => {
    if (!left) return null;
    if (isUnfinished(left)) return 'unsaved';
    const waiting = waitingRoomChange("PROGRAMME_SAVE")?.payload;
    if (waiting && waiting.id === left.sent?.id) return 'onItsWay';
    return roomTookSave(left.sent?.id) ? 'saved' : 'unsaved';
  }, [waitingRoomChange, roomTookSave]);
  const leftIs = becameOf(useSyncExternalStore(onLeftProgrammes, () => leftProgramme(activeRoomId)));
  const editsProgramme = isOwner && programmeAvailable && inThisRoom;
  useEffect(() => {
    if (!editsProgramme || showProgrammePage) return;
    if (leftIs === 'unsaved') setShowProgrammePage(true);
    else if (leftIs === 'saved') unsavedProgramme.current = null;
  }, [editsProgramme, showProgrammePage, leftIs, unsavedProgramme]);
  // The owner of an Apple Music channel asked for Apple Music by creating it:
  // MusicKit and Apple's cover art need no further consent on their side.
  // Guests load nothing from Apple until they turn it on (AppleContentNotice).
  const appleConsent = hasAppleConsent || (isAppleRoom && !!isOwner);
  // The consent the player of this channel needs: Apple's or YouTube's.
  const playerConsent = isAppleRoom ? appleConsent : hasConsent;
  // Everything rendered below sees the Apple consent that holds in this room.
  const roomConsent = useMemo(
    () => ({ ...consent, hasAppleConsent: appleConsent }),
    [consent, appleConsent]
  );
  // TV always ignores Venue Mode (shows video).
  // FORCED Venue Mode: a mobile WEB browser (iOS or Android, NOT running in the
  // native app) can't reliably autoplay video, so we force vote/suggest-only
  // regardless of room settings. Distinct from the owner-configured
  // playlistViewMode below (e.g. desktop, where playback works fine).
  const isForcedVenueMode = deviceDetection.isMobileWebBrowser();
  const isVenueMode = (playlistViewMode && !keepsPlayer && !deviceDetection.isTV()) || isForcedVenueMode
    || (isAppleRoom && !isOwner);
  // Guests listen in to a title on every device, a phone's browser included:
  // in YouTube's own player, which shows for that alone there, or in Apple
  // rooms with Apple's previews through MusicKit. What one of the two offers,
  // the other offers as well (YouTube's Developer Policies, III.C.8). The
  // owner of an Apple room cannot, MusicKit on their device already plays the
  // room.
  const prelistenEnabled = allowPrelisten && !(isAppleRoom && isOwner);
  // The owner's desktop plays an Apple room; on a phone nothing plays.
  const appleHostEnabled = isAppleRoom && !!isOwner && !isForcedVenueMode;
  const apple = useAppleMusicHost({
    enabled: appleHostEnabled,
    currentTrack,
    isPlaying,
    progressRef,
    progressAtRef,
    sendMessage,
    lease: applePlayerLease,
    connected: isConnected,
    seeks,
    waitingForHost,
  });
  // The server paused the room over a problem on the host's side.
  const reportAppleProblem = apple.reportProblem;
  useEffect(() => {
    if (lastMessage?.type === "APPLE_PLAYBACK_PROBLEM") reportAppleProblem(lastMessage.payload?.code);
  }, [lastMessage, reportAppleProblem]);
  // Android web guests can sideload the native app; offer it via a footer + a
  // pre-download comparison. iOS cannot sideload, so it never sees this.
  // Its comparison (video and hosting only in the app) describes YouTube
  // channels; in an Apple channel the app adds nothing, so the footer stays
  // off there.
  const showAppFooter = deviceDetection.isAndroid() && !deviceDetection.isNativeApp() && !isAppleRoom;
  // TV always defaults to Fullscreen (CinemaMode), unless manually exited
  const isAnyPlaylistView = isVenueMode || localPlaylistView;

  const [previewTrack, setPreviewTrack] = useState(null);
  const [wantsCinema, setIsCinemaMode] = useState(() => {
    if (typeof window === 'undefined') return false;
    return deviceDetection.isTV() || ((deviceDetection.isMobile() && !deviceDetection.isTablet()) && window.matchMedia("(orientation: landscape)").matches);
  });
  // Cinema mode gives the window to a video and leaves out the header. A
  // phone on its side that shows only the list has no video: it keeps the
  // header, with the way out of the channel and with YouTube's logo, which
  // belongs on every page that shows YouTube's content. A preview is a video.
  const isPhone = deviceDetection.isMobile() && !deviceDetection.isTablet();
  const isCinemaMode = wantsCinema && !(isPhone && isAnyPlaylistView && !previewTrack);

  // Force exit cinema mode when Venue Mode is activated
  useEffect(() => {
    if (isVenueMode) {
      setIsCinemaMode(false);
    }
  }, [isVenueMode]);

  // A device that shows the player, during a block nobody switched on here.
  // The Play button of the player bar switches it on: the user starts the
  // playback (Developer Policies III.C.2). In cinema mode the bar stays
  // shown until then; it does not lie over the player, whose box ends above
  // the bar.
  const needsSwitchOn = programmeEntry && !switchedOn && !isAnyPlaylistView && playerConsent;

  // Phones (below md, where the header switches to its phone layout) get the
  // room laid out for one hand: the suggest field sits at the bottom of the
  // screen, always there, and the playback controls sit right above it.
  const isPhoneLayout = useMediaQuery('(max-width: 767px)') && !isCinemaMode;
  // A phone on its side with the list, below md: a low window. Its header is
  // one row (Header.jsx), and YouTube's logo stands beside the suggest field.
  const isOnSide = isPhoneLayout && wantsCinema;

  // What the room's list shows of the programme to this viewer
  // (utils/programme.js), and how the owner reaches the editor from it.
  const block = useMemo(() => programmeBlock(programme, currentTrack, isOwner), [programme, currentTrack, isOwner]);
  // While a block runs, guests add titles only in its last ten minutes. Until
  // then the way to suggest says when they can: the header's button on a
  // computer, the field at the bottom of a phone.
  const queueOpensAt = useQueueWindow(programme, { isOwner, suggestionsEnabled });
  const queueLock = queueOpensAt != null ? t('suggest.opensAt', { time: programmeMoment(queueOpensAt, language) }) : null;
  // The pen the owner opened the editor with gets the focus back. Safari and
  // Firefox on a Mac give a button no focus on a click, so the editor cannot
  // read it from the page.
  const [programmeOpener, setProgrammeOpener] = useState(null);
  // Planning is taking part: the first time, the rules come before the editor.
  const openProgramme = (opener) => safety.requireTerms(() => {
    setProgrammeOpener(opener);
    setShowProgrammePage(true);
    setShowSettings(false);
  });
  const editProgramme = isOwner && programmeAvailable ? (event) => openProgramme(event?.currentTarget ?? null) : undefined;
  // The editor's saves go out under ids this tab picks, so that a stop or a
  // delete can name them.
  const programmeSaves = useProgrammeSaves(sendMessage, unsentRoomChange, roomId, programme?.id);

  // The number at the list's button: the rows the list holds. On a phone
  // those are the block's entries still to come and the titles that wait; on
  // a computer, whose list names the block in one line, the titles that wait.
  // With nothing to count the list folds.
  const queueCount = useMemo(
    () => queue.filter(t => t.id !== currentTrack?.id).length,
    [queue, currentTrack]
  );
  const upcomingCount = queueCount + (isPhoneLayout ? (block?.linedUp || 0) : 0);

  useEffect(() => {
    if (upcomingCount === 0) {
      setIsQueueMinimized(true);
    }
  }, [upcomingCount]);
  // A state, not a ref: the bar mounts only once the room has loaded. So do
  // the header, the box of the video and the connection line of cinema mode.
  const [bottomBar, setBottomBar] = useState(null);
  const bottomBarHeight = useElementHeight(bottomBar);
  const [headerBar, setHeaderBar] = useState(null);
  const headerHeight = useElementHeight(headerBar);
  // YouTube's logo in the row of its own that a phone's header has for it.
  const [logoRow, setLogoRow] = useState(null);
  const logoRowHeight = useElementHeight(logoRow);
  const [cinemaLine, setCinemaLine] = useState(null);
  const cinemaLineHeight = useElementHeight(cinemaLine);
  const [playerArea, setPlayerArea] = useState(null);
  const [requestsCard, setRequestsCard] = useState(null);
  // How much of the window is in sight above an open on-screen keyboard, 0
  // without one. windowHeight does not follow the keyboard.
  const [aboveKeyboard, setAboveKeyboard] = useState(0);
  const requestsHeight = useElementHeight(requestsCard);
  const [previewBar, setPreviewBar] = useState(null);
  const previewBarHeight = useElementHeight(previewBar);

  // Floating buttons and pop-ups keep clear of that bar: its height is
  // published as --bottom-bar-h (0 without it).
  useEffect(() => {
    const root = document.documentElement;
    if (!isPhoneLayout || !bottomBar) {
      root.style.setProperty('--bottom-bar-h', '0px');
      return undefined;
    }
    const publish = () => root.style.setProperty('--bottom-bar-h', `${bottomBar.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(bottomBar);
    return () => {
      observer.disconnect();
      root.style.setProperty('--bottom-bar-h', '0px');
    };
  }, [isPhoneLayout, bottomBar]);

  // The on-screen keyboard shrinks only the visual viewport (iOS Safari, and
  // Android Chrome by default): 100dvh stays tall, and a field at the bottom
  // would end up under the keyboard. So on phones the room follows the visual
  // viewport. With the keyboard up the bar also drops the room it leaves for
  // the home indicator, which the keyboard covers.
  // Once the keyboard is down, the web view of iOS 26 (the iPhone app) still
  // takes the bar above it off the visual viewport, 68 px. So on iOS, while
  // nobody types and the page is not zoomed, the room is as tall as the window.
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    if (!isPhoneLayout || !viewport) return undefined;
    const follow = () => {
      const covered = window.innerHeight - viewport.height;
      const leftOver = covered > 0 && covered <= 120 && deviceDetection.isIOS() && !isTyping() && viewport.width > root.clientWidth - 1;
      root.style.setProperty('--vv-height', `${leftOver ? window.innerHeight : viewport.height}px`);
      root.style.setProperty('--vv-top', `${viewport.offsetTop}px`);
      root.style.setProperty('--bar-safe-bottom', covered > 120 || isKeyboardUp() ? '0px' : 'var(--sab)');
    };
    follow();
    viewport.addEventListener('resize', follow);
    viewport.addEventListener('scroll', follow);
    return () => {
      viewport.removeEventListener('resize', follow);
      viewport.removeEventListener('scroll', follow);
      root.style.removeProperty('--vv-height');
      root.style.removeProperty('--vv-top');
      root.style.removeProperty('--bar-safe-bottom');
    };
  }, [isPhoneLayout]);

  // Until the on-screen keyboard is down again, the card with the requests that
  // wait goes. On a small phone the room does not fit above the keyboard even
  // then, and scrolls with the header and the field over the player: the header
  // and the playback controls make way, too (data-tight).
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    const room = isPhoneLayout ? bottomBar?.parentElement : null;
    const fit = () => {
      const up = isKeyboardUp() || (isTyping() && window.innerHeight - viewport.height > 120);
      setAboveKeyboard(up ? viewport.height : 0);
      room?.toggleAttribute('data-tight', false);
      // One pixel can be rounding.
      room?.toggleAttribute('data-tight', up && room.scrollHeight > room.clientHeight + 1);
      // In the lowest windows the field scrolls with the room instead of lying
      // over the player (cv-suggest-bar): it comes into view once the room has
      // its new height.
      if (up) requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: 'nearest' }));
    };
    fit();
    viewport.addEventListener('resize', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      room?.removeAttribute('data-tight');
    };
  }, [isPhoneLayout, bottomBar, requestsHeight]);

  // Pending Suggestions Handlers
  const handleApproveSuggestion = (trackId) => {
    sendMessage({ type: "APPROVE_SUGGESTION", payload: { trackId } });
  };

  const handleRejectSuggestion = (trackId) => {
    sendMessage({ type: "REJECT_SUGGESTION", payload: { trackId } });
  };

  const handleBanSuggestion = (trackId) => {
    sendMessage({ type: "BAN_SUGGESTION", payload: { trackId } });
  };

  const handleUnbanSong = (videoId) => {
    sendMessage({ type: "UNBAN_SONG", payload: { videoId } });
  };

  // Trace Render Cycle
  // console.log(`[CLIENT TRACE] App Render.Active: ${activeRoomId}, Server: ${serverRoomId}, Stale ? ${serverState && serverRoomId && (serverRoomId.toString().trim().toLowerCase() !== activeRoomId.toString().trim().toLowerCase())} `);

  // Join Room on Connect or Room Change
  // const location = useLocation();

  // Password Modal State
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const lastPasswordAttemptRef = useRef(null); // The password of the latest join, until its answer
  const prevIsConnectedRef = useRef(false);
  const joinRetry = useJoinRetry();

  // Password retention is per-room: switching rooms must not leak the
  // previous room's password into the next join attempt.
  useEffect(() => {
    lastPasswordAttemptRef.current = null;
    if (!channelPassword(activeRoomId)) forgetChannelPassword();
    joinRetry.reset();
  }, [activeRoomId, joinRetry]);

  useEffect(() => {
    if (isConnected) {
      const isNewConnection = !prevIsConnectedRef.current;
      prevIsConnectedRef.current = true;

      if (!isNewConnection) {
        // Only apply "already in room" guards when NOT reconnecting.
        // After a reconnect the server has forgotten this client, so we must rejoin.
        if (serverRoomId && activeRoomId && serverRoomId.toString().trim().toLowerCase() === activeRoomId.toString().trim().toLowerCase()) {
          if (import.meta.env.DEV) {
            console.log("[App] Skipping join, already in target room:", activeRoomId);
          }
          return;
        }
      } else {
        if (import.meta.env.DEV) {
          console.log("[App] New connection detected, forcing room join:", activeRoomId);
        }
      }

      // The password from the prompt that has no answer yet, also one typed
      // while there was no connection, or else the one this tab got in with
      // (channelPassword.js), here or from the lobby. The
      // server re-checks it on every JOIN_ROOM (and removes the client from
      // the room before doing so), so a rejoin without it would kick the user
      // back to the modal. One it called wrong is not sent again: the prompt
      // asks for it.
      joinRetry.reset();
      const password = lastPasswordAttemptRef.current || channelPassword(activeRoomId);
      lastPasswordAttemptRef.current = password;
      sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
    } else {
      prevIsConnectedRef.current = false;
      // A retry that is due without a connection would wait in the queue and
      // go out next to the next connection's join, which takes the password
      // along.
      joinRetry.reset();
    }
  }, [isConnected, activeRoomId, sendMessage, serverRoomId, joinRetry]);

  // A refused join ends in the password prompt, also the automatic rejoin
  // with the stored password after a reconnect: the old room must not stay on
  // screen, frozen. The refusal comes through a listener, not `lastMessage`,
  // which can lose it to the next message or hand an old one to a room view
  // that opens later.
  const handleJoinRefusalRef = useLatestRef((refusal) => {
    const attempt = lastPasswordAttemptRef.current;
    // Neither 'busy' nor the device's limit judges the password, so the same
    // one goes again, for a while. After the limit only one that got in
    // before: for a guest who is guessing, the limit is the answer. A room
    // entered from the lobby is on screen before its own join has an answer;
    // the attempt is settled by then, and its password is the accepted one.
    const accepted = channelPassword(activeRoomId);
    const password = attempt || accepted;
    const again = refusal.code === "SERVER_BUSY"
      || (refusal.code === "RATE_LIMITED" && !!password && password === accepted);
    // Without a password there is nothing to ask for: the channel is only not
    // to be had right now, and the page goes on asking for it.
    if (again && joinRetry.schedule(refusal.retryAfter, () => {
      lastPasswordAttemptRef.current = password;
      sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
    }, !password)) {
      setPasswordError("retrying"); // in an open prompt, or as a line over the room
      return;
    }

    lastPasswordAttemptRef.current = null;
    setShowPasswordModal(true);
    if (refusal.code !== "PASSWORD_REQUIRED") {
      // Said here: the toast is hidden behind the prompt.
      setPasswordError(serverText(refusal, t));
    } else if (attempt) {
      // Wrong: never sent again on its own, also when it got in before.
      if (attempt === accepted) forgetChannelPassword();
      setPasswordError("wrong");
    } else {
      // Refused for having none: what the prompt says already stays, but
      // nothing is tried again now.
      setPasswordError((said) => (said === "retrying" ? "" : said));
    }
  });
  useEffect(() => subscribe((message) => {
    if (message.type === "error" && JOIN_REFUSALS.includes(message.code)) handleJoinRefusalRef.current(message);
  }), [subscribe, handleJoinRefusalRef]);

  // Whoever signs in at the prompt may be the channel's owner, who needs no
  // password.
  const signedInAs = isSignedIn(user) ? user.id : null;
  const joinFromPromptRef = useLatestRef(() => {
    if (!showPasswordModal || !isConnected) return;
    joinRetry.reset();
    sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password: lastPasswordAttemptRef.current || undefined } });
  });
  useEffect(() => {
    if (signedInAs) joinFromPromptRef.current();
  }, [signedInAs, joinFromPromptRef]);

  const [showQRModal, setShowQRModal] = useState(false);
  const [headerOverlay, setHeaderOverlay] = useState(false);
  const [settingsOverlay, setSettingsOverlay] = useState(false);

  // Clear modal on successful join
  useEffect(() => {
    if (serverState && serverRoomId && activeRoomId && serverRoomId.toLowerCase() === activeRoomId.toLowerCase()) {
      setShowPasswordModal(false);
      setPasswordError("");
      joinRetry.reset();
      if (lastPasswordAttemptRef.current) {
        // Remember the password that worked so reconnect rejoins (which the
        // server re-validates) don't bounce the user back to the modal.
        keepChannelPassword(activeRoomId, lastPasswordAttemptRef.current);
      }
      lastPasswordAttemptRef.current = null; // Reset

      // Auto-open Share Modal if requested (e.g. new channel)
      if (location.state?.showShareOnLoad) {
        setShowQRModal(true);
        // Clear the state so it doesn't trigger again on subsequent updates
        navigate(location.pathname, { replace: true, state: { ...location.state, showShareOnLoad: false } });
      }
    }
  }, [serverState, serverRoomId, activeRoomId, location.state, location.pathname, navigate, joinRetry]);


  const submitPasswordJoin = (e) => {
    e.preventDefault();
    setPasswordError(""); // Clear previous errors
    // A retry still waiting would send a second join.
    joinRetry.reset();
    lastPasswordAttemptRef.current = passwordInput; // Track it
    // Without a connection, the join of the next one takes it along.
    if (isConnected) sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password: passwordInput } });
    // Do NOT close modal here. Wait for success or error.
    // setShowPasswordModal(false); 
    // setPasswordInput("");
  };

  // Connected-but-no-state guard: if WebSocket is connected but we never received
  // state (e.g. JOIN_ROOM was lost, or server response was corrupted), retry.
  // A refusal is an answer: with the prompt open, nothing was lost.
  useEffect(() => {
    if (!isConnected || serverState || showPasswordModal) return;
    const timer = setTimeout(() => {
      if (joinRetry.isWaiting()) return; // answered with 'busy': it goes again on its own
      if (import.meta.env.DEV) {
        console.warn("[App] Connected but no state received in 5s. Resending JOIN_ROOM.");
      }
      const password = lastPasswordAttemptRef.current || channelPassword(activeRoomId);
      lastPasswordAttemptRef.current = password;
      sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
    }, 5000);
    return () => clearTimeout(timer);
  }, [isConnected, serverState, showPasswordModal, activeRoomId, sendMessage, joinRetry]);

  // Stale State Guard: If we switched rooms but serverState is still from the old room, show loading.
  const isStaleState = serverState && serverRoomId && (serverRoomId.toString().trim().toLowerCase() !== activeRoomId.toString().trim().toLowerCase());

  useEffect(() => {
    let timeout;
    if (isConnected && isStaleState && !showPasswordModal) {
      if (import.meta.env.DEV) {
        console.warn(`[STALE DEBUG] Wanted: ${activeRoomId}, Got: ${serverRoomId}. Retrying in 3s...`);
      }
      timeout = setTimeout(() => {
        if (joinRetry.isWaiting()) return;
        if (import.meta.env.DEV) {
          console.warn(`[STALE DEBUG] Sending JOIN_ROOM for ${activeRoomId}`);
        }
        const password = lastPasswordAttemptRef.current || channelPassword(activeRoomId);
        lastPasswordAttemptRef.current = password;
        sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
      }, 3000);
    }
    return () => clearTimeout(timeout);
  }, [isConnected, isStaleState, showPasswordModal, activeRoomId, serverRoomId, sendMessage, joinRetry]);

  // Local UI state
  const [expandedTrackId, setExpandedTrackId] = useState(null);
  const [isMuted, setIsMuted] = useState(true);
  const [showSuggest, setShowSuggest] = useState(false);
  // A form left open under the header closes when the window shuts, so that
  // it does not open again by itself ten minutes before the block ends.
  useEffect(() => {
    if (queueLock && !isPhoneLayout) setShowSuggest(false);
  }, [queueLock, isPhoneLayout]);
  // Set to true the first time onStateChange fires PLAYING. Used to gate the
  // owner-side stall-detection escalation so a slow first-load can't be
  // misreported as a stall.
  const hasEverPlayedRef = useRef(false);

  // Similar videos to one title of this room: { trackId, videoId } of the row
  // that asked last, `waiting` for the answer, and `videos` once they are here.
  const [similar, setSimilar] = useState(null);
  // Read as it arrives, not from lastMessage: the next message can take its
  // place there, and the last list would show again under the next title.
  useEffect(() => subscribe(({ type, payload }) => {
    if (type === "SUGGESTION_RESULT") {
      setSimilar((asked) => (asked?.videoId === payload.sourceVideoId ? { ...asked, waiting: false, videos: payload.suggestions } : asked));
    } else if (type === "error") {
      // Refused, and the toast says why. An error does not name what it is
      // about: if it was something else, the list still opens when it comes.
      setSimilar((asked) => (asked?.waiting ? { ...asked, waiting: false } : asked));
    }
  }), [subscribe]);
  // No answer comes over a line that has gone down.
  if (similar?.waiting && !isConnected) setSimilar({ ...similar, waiting: false });
  const similarOpenId = similar && (similar.waiting || similar.videos) ? similar.trackId : null;
  const THROTTLE_DISMISS_KEY = 'cuevote_throttle_dismissed_until';
  const isThrottleDismissActive = useCallback(() => {
    try {
      const until = localStorage.getItem(THROTTLE_DISMISS_KEY);
      return until && Date.now() < parseInt(until, 10);
    } catch { return false; }
  }, []);
  const [throttleDismissed, setThrottleDismissed] = useState(isThrottleDismissActive);
  const dismissThrottle = useCallback(() => {
    try { localStorage.setItem(THROTTLE_DISMISS_KEY, String(Date.now() + 30 * 60 * 1000)); } catch { /* localStorage may be unavailable (Safari private mode) */ }
    setThrottleDismissed(true);
  }, []);

  // Fix: Use Ref to track showSuggeststate to suppress global toasts when bar is open
  const showSuggestRef = useLatestRef(showSuggest);
  // The programme editor says itself why a change did not go in.
  const programmeOpenRef = useLatestRef(programmeOpen);

  const [toast, setToast] = useState(null);
  // Stable, so that the toast's timer is not restarted by every render.
  const closeToast = useCallback(() => setToast(null), []);

  // The owner's session ran out: a change of the programme that has not gone
  // in waits for the next sign-in. The line under the header says so too, until
  // then or until the owner closes it.
  const signedOut = !isSignedIn(user);
  const waitsForSignIn = signedOut && ((leftIs && leftIs !== 'saved') || roomChangeWaits());
  const asksForSignIn = waitsForSignIn || ownerSignedOut;
  const [signInBarClosed, setSignInBarClosed] = useState(false);
  if (signInBarClosed && !asksForSignIn) setSignInBarClosed(false);
  // The settings and the programme page close with the owner's sign-in. They
  // cover the player: back with the next one, they would stop the music that
  // plays here by then. Only a change that is not saved brings its page back.
  useEffect(() => {
    if (signedOut) setShowSettings(false);
  }, [signedOut]);
  useEffect(() => {
    if (!signedOut || waitsForSignIn || !showProgrammePage) return;
    // What the editor held is there only since it closed, after this render.
    const left = becameOf(unsavedProgramme.current);
    if (!left || left === 'saved') setShowProgrammePage(false);
  }, [signedOut, waitsForSignIn, showProgrammePage, becameOf, unsavedProgramme]);

  // A refusal the server sent, in this viewer's language. "Suggestions open
  // at 20:21" takes its time from the programme, through a ref: a new
  // programme must not show an old refusal again.
  const queueOpensAtRef = useLatestRef(programme?.queueOpensAt);
  const refusalText = useCallback((code, message) => {
    const opensAt = code === 'QUEUE_OPENS_LATER' ? queueOpensAtRef.current : null;
    return Number.isFinite(opensAt)
      ? t('suggest.opensAt', { time: programmeMoment(opensAt, language) })
      : serverText({ code, message }, t);
  }, [t, language, queueOpensAtRef]);

  // A refused change to the programme is gone, which the reason alone does not
  // say. Its host may see that long after the answer (the toast below), when
  // the reason holds no more: the block that ran is over, or another device
  // has moved it or planned the next one.
  const programmeRefusal = (code) => {
    const phase = programme?.phase;
    const holds = code === 'PROGRAMME_RUNNING' ? phase === 'running' : code !== 'PROGRAMME_OVER' || phase === 'ended';
    return holds ? `${t('programme.notSaved')}: ${t(programmeErrorKey(code))}` : t('programme.notSaved');
  };

  const ofProgramme = typeof lastErrorCode === 'string' && lastErrorCode.startsWith('PROGRAMME_');

  useEffect(() => {
    // If Suggest Bar is open, suppress global toasts (errors/messages shown inline)
    if (showSuggestRef.current) return;
    if (ofProgramme) {
      // The editor says so itself. With it closed, the toast waits until its
      // host can see it, and says then what holds then (programmeRefusal).
      if (!programmeOpenRef.current) setToast({ refusal: lastErrorCode, type: "error" });
      return;
    }

    // The page for whoever is kept out says those itself.
    if (lastError && lastErrorCode !== "REMOVED_FROM_ROOM" && lastErrorCode !== "ROOM_CLOSED") {
      setToast({ message: refusalText(lastErrorCode, lastError), type: "error" });
    }
  }, [lastError, lastErrorCode, lastErrorTimestamp, ofProgramme, showSuggestRef, programmeOpenRef, refusalText]);

  // An announcement, or a suggestion that waits for the host, unless the form
  // is open and says so. One that was added needs none: it is in the queue. Nor
  // does the owner's deletion of the channel: the page leaves with it.
  useEffect(() => subscribe((message) => {
    if (isAnnouncement(message)) setToast({ message: message.message, type: "info" });
    else if (message.type === "info" && message.message === "Submitted" && !showSuggestRef.current) {
      setToast({ message: serverText(message, t), type: "info" });
    }
  }), [subscribe, showSuggestRef, t]);

  // Handle VIDEO_STATUS from server (playback error diagnosis)
  useEffect(() => {
    if (!lastMessage || lastMessage.type !== "VIDEO_STATUS") return;
    const { videoId, status } = lastMessage.payload || {};
    if (!videoId) return;

    // Server-confirmed genuinely-unavailable videos (private/rejected/deleted/not-
    // embeddable) shouldn't count toward the local IP-block heuristic, which is
    // populated by the player's onError handler from errors 101/150 — those errors
    // fire for both true IP blocks and per-video embed restrictions, indistinguishable
    // client-side. Remove server-confirmed unavailable entries so two unrelated
    // unembeddable videos in a session can't combine to falsely trigger the overlay.
    // ip_blocked/check_failed/check_skipped/no_api_key mean the server moves on to the next
    // track as well, so no client-side counter is needed. Only the host hears these words:
    // for everybody else a video that could not play is "unavailable".
    // Refresh the playback timer on a server-confirmed unavailable skip so the
    // "stuck while supposed to be playing" detector doesn't mistake a series of
    // legitimate skips (auto-DJ refill of stale items, music-only filter
    // rejections) for a stuck player.
    if (['private', 'rejected', 'not_embeddable', 'unavailable'].includes(status)) {
      lastSuccessfulPlayRef.current = Date.now();
      stuckReportedRef.current = false;
    }

    // One notice per message: the next track becoming current re-runs this
    // effect, and the notice must not repeat with that track's title.
    if (handledVideoStatusRef.current === lastMessage) return;
    handledVideoStatusRef.current = lastMessage;

    if (isOwner) {
      // The server names the skipped track; the current one may be the next.
      const title = lastMessage.payload?.title
        || (currentTrack?.videoId === videoId ? currentTrack.title : null)
        || t('pending.unknown');
      setToast({
        message: t('playlist.skippedRestricted', { title }),
        type: "error"
      });
    }
  }, [lastMessage, isOwner, currentTrack, t]);

  const [showPendingPage, setShowPendingPage] = useState(false);
  // The requests that waited when the owner closed the popup with them. It
  // stays closed on this device until another one comes in.
  const [closedRequests, setClosedRequests] = useState(null);
  if (closedRequests && pendingSuggestions.some((track) => !closedRequests.has(track.id))) setClosedRequests(null);
  const [showBannedPage, setShowBannedPage] = useState(false); // Added this
  // Both lists go to the owner alone. When the sign-in ends while one is open,
  // the page closes: empty, it would say that nothing waits.
  if (!isOwner && (showPendingPage || showBannedPage)) {
    setShowPendingPage(false);
    setShowBannedPage(false);
  }
  // Back closes the share dialog, the settings, the programme and the owner's
  // lists before it leaves the channel, as it does a sheet: the Android app
  // answers its back button with the page's history (useSheetHistory). The
  // share dialog sits in the header, which cinema mode does not show (a phone
  // turned on its side with a video): there it waits, without an entry that
  // Back would close unseen.
  useSheetHistory(showQRModal && !isCinemaMode, () => setShowQRModal(false));
  useSheetHistory(showSettings, () => setShowSettings(false));
  useSheetHistory(programmeOpen, closeProgrammePage);
  useSheetHistory(showPendingPage, () => setShowPendingPage(false));
  useSheetHistory(showBannedPage, () => setShowBannedPage(false));
  // On mobile, the OS volume slider is the only loudness control that matters
  // (per-tab volume is rarely exposed); start at 100% so the OS can do its job
  // without our app slider artificially capping it.
  const [volume, setVolume] = useState(() => deviceDetection.isMobile() ? 100 : 80);
  const [isQueueMinimized, setIsQueueMinimized] = useState(true);
  const [isLocallyPaused, setIsLocallyPaused] = useState(false);
  const [isLocallyPlaying, setIsLocallyPlaying] = useState(false);
  // What this device began by itself in a paused room ends as the room plays:
  // from then on it goes with the room, also into a pause that came with the
  // same news (playsTold).
  useEffect(() => {
    setIsLocallyPlaying(false);
  }, [isPlaying, playsTold]);
  // const [user, setUser] = useState(null); // Now from Context
  const [progress, setProgress] = useState(0);
  const [playbackError, setPlaybackError] = useState(null); // New State: Track playback errors
  // The single source of truth for "is playback healthy?" is whether PLAYING
  // events fire on a regular cadence. lastSuccessfulPlayRef is the timestamp
  // of the most recent PLAYING (initialised to mount time so a fresh join has
  // a clean window). stuckReportedRef debounces the escalation — we report
  // 'stuck_on_load' to the server (or fire the overlay locally for guests)
  // at most once per "stuck episode"; the next PLAYING resets it.
  const lastSuccessfulPlayRef = useRef(Date.now());
  const stuckReportedRef = useRef(false);
  const handledVideoStatusRef = useRef(null);
  const [doesNotStart, setDoesNotStart] = useState(false); // No video starts here: the line about the network.
  const [roomNotFound, setRoomNotFound] = useState(false);
  const [removedFromRoom, setRemovedFromRoom] = useState(false);
  const [roomClosed, setRoomClosed] = useState(false);
  // The lobby notice that was closed here: another one shows again.
  const [closedNotice, setClosedNotice] = useState(null);
  const [controlsVisible, setControlsVisible] = useState(true); // Track footer visibility

  // Monitor Window Size for TOS Compliance & Reactive Layout
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [isMeasured, setIsMeasured] = useState(false);
  const phoneTurnsRef = useRef(null); // The effect below: cinema mode for a phone on its side.

  useEffect(() => {
    const handleResize = () => {
      // First, and in here: React renders after each listener of this event,
      // and for one render a phone on its side would be a window too small for
      // the room, which takes the player off the page, full screen or not.
      phoneTurnsRef.current?.();
      // Above an open keyboard a small phone would count as too small, and the
      // field being typed into would go.
      if (isKeyboardUp()) return;
      setWindowHeight(window.innerHeight);
      setWindowWidth(window.innerWidth);
      setIsMeasured(true);
    };

    // Check initially
    handleResize();

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // In cinema mode YouTube's minimum for the player counts (200x200). Else the
  // room's own (280x400): the phone layout is built and checked down to this
  // size (the header, the tabs, the rows and the bars wrap or shrink instead
  // of leaving the screen). A phone with a large display size is that narrow,
  // and nobody can widen it. The player keeps its 200x200. A phone on its side
  // is never 400 px high: with the list alone it keeps cinema mode's minimum.
  const isWindowTooSmall = isMeasured && (wantsCinema
    ? windowWidth < 200 || windowHeight < 200 + CINEMA_EDGE
    : windowWidth < 280 || windowHeight < 400);

  // Mobile Auto-Fullscreen on Landscape
  useEffect(() => {
    // Only apply to Smartphones (Mobile but not Tablet)
    if (!deviceDetection.isMobile() || deviceDetection.isTablet()) return;

    const mediaQuery = window.matchMedia("(orientation: landscape)");

    // Above an open keyboard a small phone matches landscape, too.
    const inLandscape = () => mediaQuery.matches && !isKeyboardUp();

    // Check initially
    let isLandscape = inLandscape();
    if (isLandscape && !wantsCinema) {
      setIsCinemaMode(true);
    }

    // Auto-Enter Cinema Mode in Landscape, Auto-Exit in Portrait
    const handleTurn = () => {
      // A keyboard turns nothing: on its side with the list, a phone has a
      // field to type into as well.
      if (isKeyboardUp() || inLandscape() === isLandscape) return;
      isLandscape = !isLandscape;
      setIsCinemaMode(isLandscape);
    };

    mediaQuery.addEventListener("change", handleTurn);
    // Turned with the keyboard open, the query matches before and after.
    phoneTurnsRef.current = handleTurn;
    return () => {
      mediaQuery.removeEventListener("change", handleTurn);
      phoneTurnsRef.current = null;
    };
  }, [wantsCinema]);

  // Smart Bar Logic: Intercept visibility changes to enforce TOS
  // Smart Bar Logic: Intercept visibility changes to enforce TOS
  // Smart Bar Logic: Reactive constraints
  // If isCinemaMode, we only allow controls if window is tall enough (200px + bar height)
  const canShowControls = !isCinemaMode || (windowHeight >= 200 + controlsHeight + cinemaLineHeight);
  // How high they may get for the reason another version plays: outside cinema
  // mode they float over the bottom edge as well. A phone's room scrolls.
  const roomForControls = isPhoneLayout ? Infinity : (aboveKeyboard || windowHeight) - 200 - headerHeight - cinemaLineHeight;
  // The room's list in a column beside the video, or under it.
  const isBeside = !isPhoneLayout && !isCinemaMode && !isAnyPlaylistView && fitsBeside(windowWidth, windowHeight);
  const listBeside = isBeside && !isQueueMinimized;

  // YouTube allows nothing over its player. A message (Toast.jsx) lies over
  // the header, or, where that does not show, over the bar at the lower edge:
  // a small phone above its keyboard has the suggest field there. In cinema
  // mode the video makes room for it, as it does for the playback controls.
  // The bar of a preview is always there, and its frame of 2 px goes around the
  // player, which stays at least 200 px high.
  const minVideoHeight = previewTrack ? 204 : 200;
  const cinemaBarHeight = Math.min(previewTrack ? previewBarHeight : controlsHeight, windowHeight - minVideoHeight - cinemaLineHeight);
  const messageShown = useMessageShown();
  // Nor may the header lie over it where the page scrolls: it scrolls along,
  // and stays at the top once all of the player is out of the window. A
  // message goes to the bar at the lower edge meanwhile.
  const playerShare = useInView(playerArea);
  const headerSticks = isAnyPlaylistView || playerShare === 'none';
  // What opens in the header then makes it higher and pushes the player back
  // into the window, and the header would come loose and leave with the field
  // somebody is about to type into. So the page scrolls on by what shows.
  useLayoutEffect(() => {
    if (!headerBar || !playerArea || !headerSticks || isAnyPlaylistView) return undefined;
    const observer = new ResizeObserver(() => {
      const shows = Math.ceil(playerArea.getBoundingClientRect().bottom);
      // A phone's room scrolls in itself, a computer's in the window.
      if (shows > 0) (isPhoneLayout ? headerBar.parentElement : window).scrollBy({ top: shows, behavior: 'instant' });
    });
    observer.observe(headerBar);
    return () => observer.disconnect();
  }, [headerBar, playerArea, headerSticks, isAnyPlaylistView, isPhoneLayout]);
  const headerShare = useInView(headerBar);
  const messageAtTop = headerHeight > 0 && (headerSticks || headerShare === 'all');
  const messageRoom = messageAtTop ? headerHeight : isCinemaMode ? cinemaBarHeight : isPhoneLayout ? bottomBarHeight : controlsHeight;
  useLayoutEffect(() => {
    if (!playerArea) return undefined;
    const root = document.documentElement;
    root.dataset.message = messageAtTop ? 'header' : 'footer';
    root.style.setProperty('--message-room', `${messageRoom}px`);
    return () => {
      delete root.dataset.message;
      root.style.removeProperty('--message-room');
    };
  }, [playerArea, messageAtTop, messageRoom]);

  // Nor does the card with the requests that wait (PendingRequests.jsx) lie over
  // the video, or behind the playback controls: it stands 6rem above the bottom
  // edge, or above a phone's bar there, and half a rem above controls that are
  // higher than usual (the reason for another version open, large text). The
  // video ends half a rem above the card. Beside the video it stands in the
  // list's column. One size, requestsBottom, for all that follows.
  const belowVideo = previewTrack ? previewBarHeight : controlsHeight;
  // The suggest field opens under the header, an answer in it makes the header
  // higher still, and so does a line about the connection or the video. Where a
  // low window then has too little room for the header, the video's 200 px and
  // that bar, the bar lies lower by what is missing, until they close. The
  // preview of an Apple channel over the playlist is no YouTube player: its bar
  // stays.
  const barMissing = !isPhoneLayout && !isCinemaMode && !(isAppleRoom && isAnyPlaylistView)
    ? Math.max(0, headerHeight + minVideoHeight + belowVideo - (aboveKeyboard || windowHeight))
    : 0;
  // Less than 2rem of it would show no button. Then all of it goes, and the
  // keyboard's focus passes it by.
  const isBarGone = barMissing > 0 && belowVideo - barMissing < remToPx(2);
  const barLower = isBarGone ? belowVideo : barMissing;
  const requestsBottom = Math.max(remToPx(6), (isAnyPlaylistView && !previewTrack ? 0 : belowVideo) + remToPx(0.5));
  const videoRoomForRequests = !requestsHeight || isAnyPlaylistView || listBeside
    ? undefined
    : isQueueMinimized
      ? { marginBottom: `calc(${requestsBottom}px + 0.5rem + ${requestsHeight - belowVideo}px)` }
      : { maxHeight: `min(60vh, calc(100dvh - ${requestsBottom}px - 0.5rem - var(--bottom-bar-h, 0px) - ${headerHeight + requestsHeight}px))` };
  // Without that card, the video over the list ends where the bar begins that
  // floats over the bottom edge.
  const videoRoom = videoRoomForRequests
    ?? (isPhoneLayout || isBeside || isAnyPlaylistView || isQueueMinimized ? undefined : { maxHeight: `calc(100dvh - ${headerHeight + belowVideo}px)` });
  // Where that leaves the card less than one whole request (the room below it
  // and half a rem, as above, and 8.75rem for it), the settings button says how
  // many wait instead.
  const requestsWait = isOwner && pendingSuggestions.length > 0 && ownerPopups && !closedRequests;
  // YouTube's logo has a row of its own in a phone's header (Header.jsx), LOGO_ROW
  // high: the size YouTube asks for, with its free room. Where a phone has no
  // room for that row next to the player, the page is as it is without it:
  // - The card fits only without the row: the card's title row carries the logo
  //   while the card is there, if it is wide enough for it, and is 4 px higher.
  // - The window is too low for the header, the player's 200 px, the bar and
  //   the suggest field once the row is added, and the field would leave the
  //   window. No other place has room for the logo there. A window that
  //   scrolls even without the row keeps it.
  // The sums take the header without the row, whether it shows or not, and one
  // pixel more while it shows: rounding can make that of it, and so the answer
  // does not change with the row.
  const LOGO_ROW = 48;
  const rowMayGo = isPhoneLayout && !isAppleRoom && !isAnyPlaylistView;
  const headerBare = logoRowHeight ? headerHeight - logoRowHeight + 1 : headerHeight;
  const roomForRequests = (header) => windowHeight - header - (listBeside ? 0 : 200) - bottomBarHeight - requestsBottom - remToPx(9.25);
  const fitsWithRow = roomForRequests(rowMayGo ? headerBare + LOGO_ROW : headerHeight) >= 0;
  const fitsWithLogo = rowMayGo && windowWidth >= 215 + remToPx(8.25) && roomForRequests(headerBare) >= 4;
  // Not in cinema mode: the video fills the window there. A phone on its side
  // is too low for the card with the list as well.
  const requestsFit = !wantsCinema && (isAnyPlaylistView || (requestsWait && (fitsWithRow || fitsWithLogo)));
  // Nor above a keyboard.
  const requestsShow = requestsWait && requestsFit && !aboveKeyboard;
  const logoInCard = requestsShow && !isAnyPlaylistView && !fitsWithRow;
  const barAlone = previewTrack ? previewBarHeight : Math.min(controlsHeight, remToPx(5.375) + 1);
  const pageBare = headerBare + minVideoHeight + barAlone + bottomBarHeight;
  const lowForLogo = rowMayGo && !logoInCard && windowHeight >= pageBare && windowHeight < pageBare + LOGO_ROW;

  // Updated Handler: We blindly accept what the child tells us, 
  // because the child now respects 'canShowControls' which we pass down.
  const handleVisibilityChange = useCallback((visible) => {
    setControlsVisible(visible);
  }, []);

  const handleControlsHeightChange = useCallback((height) => {
    setControlsHeight(height);
  }, []);

  // Handle Escape Key for App-level modals
  useEffect(() => {
    const handleEscape = (e) => {
      // Prevent Backspace from closing modals while typing, and ArrowLeft,
      // which moves the caret in a field and closes pages only on a TV.
      if ((e.key === 'Backspace' || e.key === 'ArrowLeft') && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
        return;
      }

      // Allow "Back", "Escape", or "ArrowLeft" on TV to exit Cinema Mode
      if (e.key === 'Escape' || e.key === 'Backspace' || (deviceDetection.isTV() && e.key === 'ArrowLeft')) {
        // The programme editor is a form: Backspace on one of its buttons is
        // a slip of the finger, not the way out. Escape closes it, and on a
        // TV the Back key.
        if (programmeOpen) {
          if (e.key !== 'Backspace' || deviceDetection.isTV()) closeProgrammePage();
        }
        else if (showPendingPage) setShowPendingPage(false);
        else if (showBannedPage) setShowBannedPage(false);
        else if (showSuggest) setShowSuggest(false);
        else if (showQRModal) setShowQRModal(false);
        else if (showPasswordModal) { /* navigate('/'); */ }
        else if (isCinemaMode) {
          setIsCinemaMode(false);
        }
      }
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [programmeOpen, closeProgrammePage, showPendingPage, showBannedPage, showSuggest, showQRModal, showPasswordModal, isCinemaMode]);

  // Auth: Resume Session logic moved to Provider

  // Auth: Handle Login Events logic moved to Provider? 
  // We still need to trigger the context update if we want.
  // Actually, let's update the Provider to handle user state.

  // YouTube Player state
  const playerRef = useRef(null);
  const playerInitIdRef = useRef(0);
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const volumeRef = useLatestRef(volume);
  const isMutedRef = useLatestRef(isMuted);
  const languageRef = useLatestRef(language);
  const isPlayingRef = useLatestRef(isPlaying); // Latest server state, for event handlers bound once
  const isLocallyPausedRef = useLatestRef(isLocallyPaused);
  const isOwnerRef = useLatestRef(isOwner);
  const programmeEntryRef = useLatestRef(programmeEntry);
  const switchedOnRef = useLatestRef(switchedOn);
  // Which entry of a block the player holds, or OVER for a video that is over
  // for the room and stands still here. The video id does not tell: one long
  // video can come twice in a row, as two parts with their own cuts.
  const loadedEntryRef = useRef(null);
  const entryLoaded = useCallback((track) => !!track
    && loadedEntryRef.current === track.id
    && heldVideoId(playerRef.current) === track.videoId, []);
  // How far that entry has come here: only 'shown', still, as in a paused room;
  // 'asked' to start; or 'played'. One that never played starts by script, also
  // when it was stopped while it loaded and the room plays again.
  const entryStageRef = useRef('shown');
  // YouTube's own start button on a video that stands here cued: null until
  // someone taps on it, then whether the room was paused at that moment. A slow
  // device plays seconds later, and a pause may be newer than the tap by then.
  // Undefined while no video stands here cued.
  const tappedInPauseRef = useRef();
  // The load that is going on: since when, and whether the player failed at
  // it. Null while nothing loads.
  const loadRef = useRef(null);
  const stallRetriesRef = useRef(0); // Tries since the song last played for a few seconds
  // Whether what has been on its way since then can lack a connection: this
  // device had none for a moment since. Where only our server is gone, as in a
  // restart, or says nothing, YouTube is asked: its video may be on its way all
  // the same, with an advertisement before it. To be asked every few seconds.
  const isConnectedRef = useLatestRef(isConnected);
  const outageAtRef = useRef(0);
  const askedYouTubeAtRef = useRef(0);
  const shownSinceRef = useRef(Date.now()); // A page in the background hears late.
  const lacksConnection = useCallback((since) => {
    const now = Date.now();
    const silent = now - Math.max(progressAtRef.current, shownSinceRef.current) > NO_NEWS_MS;
    if (!navigator.onLine) outageAtRef.current = now;
    else if ((silent || !isConnectedRef.current) && now - askedYouTubeAtRef.current > ASK_AGAIN_MS) {
      askedYouTubeAtRef.current = now;
      askYouTube(now, () => { outageAtRef.current = Date.now(); }, ANSWERS_WITHIN_MS);
    }
    return outageAtRef.current >= since;
  }, [progressAtRef, isConnectedRef]);
  // The player answers late, and part of what it says is nobody's doing: a
  // start from before this page's pause, or the pause that a change of video
  // brings. Taken for the viewer's own, it kept a device silent in a room that
  // plays, or playing in one that is paused. So what the player does against
  // the page's wish counts as the viewer's only if it still does it a while
  // after the page's last call. Every call that starts or stops it goes
  // through here.
  const calledAtRef = useRef(0);
  // What the viewer did: { timer } until that is certain, then { plays, at,
  // roomPlayed }. Old with the next news of the player, and with the page's next
  // call.
  const viewerDidRef = useRef({});
  const [viewerActs, setViewerActs] = useState(0);
  // The sound can be set on this page and in the player's own controls, and
  // both show the same. Every call that sets it goes through here: until the
  // player has answered, it still tells how it was before.
  const soundAskedAtRef = useRef(0);
  const callSound = useCallback((method, ...args) => {
    soundAskedAtRef.current = Date.now();
    playerRef.current?.[method]?.(...args);
  }, []);
  const forgetViewerDid = useCallback(() => {
    clearTimeout(viewerDidRef.current.timer);
    viewerDidRef.current = {};
  }, []);
  // A block's entry stays still on a device nobody switched on.
  const entryIsOff = programmeEntry && !switchedOn;
  const [isPreviewPaused, setIsPreviewPaused] = useState(false);
  const wantsPlay = previewTrack
    ? !isPreviewPaused
    : !!currentTrack && (isPlaying || isLocallyPlaying) && !isLocallyPaused && !entryIsOff;
  const wantsPlayRef = useLatestRef(wantsPlay);
  const callPlayer = useCallback((method, ...args) => {
    calledAtRef.current = Date.now();
    forgetViewerDid();
    // A cued video that starts from here on was started by the page.
    if (method !== 'pauseVideo') tappedInPauseRef.current = undefined;
    playerRef.current?.[method]?.(...args);
  }, [forgetViewerDid]);
  // How far this device may be from the room (placeInRoom), and its jumps to
  // where the room is.
  const placeInRoomRef = useRef(NEW_DEVICE);
  // The video's own clock. While an advertisement is on in the middle of a
  // video, the player says that it plays, and only this clock stands still
  // (ADVERTISING_MS). So the page looks at it every second, and sends the
  // player nowhere before it has found the clock running since the video was
  // given or last sent anywhere (`runs`). A pause leaves that as it was: an
  // advertisement that was stopped goes on with the next Play. `looks`: the
  // last three, { at, here }[]; `stood`: for how long by now the player has said
  // that it plays while the clock stood still.
  const clockRef = useRef(NEW_CLOCK);
  const lookAtClock = useCallback((state = playerRef.current?.getPlayerState?.()) => {
    const { looks, runs, stood } = clockRef.current;
    if (state !== YouTubeState.PLAYING) {
      clockRef.current = { looks: [], runs, stood };
      return;
    }
    const last = looks[looks.length - 1];
    const now = { at: Date.now(), here: playerRef.current?.getCurrentTime?.() || 0 };
    if (last && now.at - last.at < ENOUGH_TO_TELL_MS) return;
    const seen = [...looks.slice(-2), now];
    // The player counts on by itself for up to a second after the last news of
    // its video: that alone must not pass for a clock that runs.
    const moved = (from) => Math.abs(now.here - from.here) > (now.at - from.at) / 2000;
    if (last && !(moved(last) && moved(seen[0]))) clockRef.current = { looks: seen, runs: false, stood: stood + now.at - last.at };
    else clockRef.current = seen.length === 3 ? { looks: seen, runs: true, stood: 0 } : { looks: seen, runs, stood };
  }, []);
  // One look more as the video stops: what began since the last one counts.
  const stopClock = useCallback((state) => {
    lookAtClock(state);
    clockRef.current = { ...clockRef.current, looks: [] };
  }, [lookAtClock]);
  // Whether an advertisement can be on, also in a player that is paused. A
  // video that stands here cued has not begun, and one that is over has none.
  const mayAdvertise = useCallback(() => {
    const state = playerRef.current?.getPlayerState?.();
    const { runs, stood } = clockRef.current;
    return state !== YouTubeState.CUED && state !== YouTubeState.ENDED && !runs && stood < ADVERTISING_MS;
  }, []);
  // Where the video was at the last look (followRoom), or where the page sent it
  // since. The first time somebody moves it in the player itself and it goes
  // back, the note beside the player opens and says why.
  const lastLookRef = useRef(null);
  const [syncCalls, setSyncCalls] = useState(0);
  const noteSentTo = useCallback((track, seconds, jumped) => {
    placeInRoomRef.current = sentTo(placeInRoomRef.current, seconds, jumped);
    lastLookRef.current = { trackId: track?.id, here: seconds, at: Date.now() };
  }, []);
  const jumpTo = useCallback((seconds) => {
    noteSentTo(currentTrackRef.current, seconds, true);
    clockRef.current = NEW_CLOCK;
    playerRef.current?.seekTo?.(seconds, true);
  }, [noteSentTo]);
  const pausePlayer = useCallback(() => {
    // What stood still is behind for that, not for a slow jump.
    placeInRoomRef.current = { ...placeInRoomRef.current, from: null };
    stopClock();
    callPlayer('pauseVideo');
  }, [callPlayer, stopClock]);
  const viewerPlays = useCallback((plays, roomPlayed) => {
    if (previewTrackRef.current) { // Says nothing about the room's song.
      setIsPreviewPaused(!plays);
      return;
    }
    // Against the room as it was then. If it has changed since, the device
    // follows it.
    setIsLocallyPaused(!plays && roomPlayed);
    setIsLocallyPlaying(plays && !roomPlayed && !isPlayingRef.current);
  }, [isPlayingRef]);
  // The owner plays a block that they paused for the room: this device has
  // started with the tap, and the room follows. Without a connection the room
  // does not hear the tap: it is told once this page is back in it, if this
  // device still plays alone then and the room stands where it stood. One that
  // stands elsewhere was played and paused again meanwhile, on another device:
  // that pause is newer, and this device keeps it as well.
  const endedPauseRef = useRef(null); // { entryId, position }
  const endPause = () => {
    if (!isOwner || isPlaying) return;
    endedPauseRef.current = { entryId: currentTrack?.id, position: progressRef.current };
    if (isConnected) sendMessage({ type: "PLAY_PAUSE", payload: true });
  };
  const endPauseRef = useLatestRef(endPause);
  // A tap on YouTube's own start button, on a block's entry nobody switched on
  // here: it switches this device on, as the Play button does.
  const switchOnByTap = useCallback((roomPlayed) => {
    tappedInPauseRef.current = undefined;
    viewerPlays(true, roomPlayed);
    setSwitchedOnBlock(currentTrackRef.current?.programmeId);
    setIsMuted(false);
    callSound('unMute');
    callSound('setVolume', volumeRef.current);
    if (!roomPlayed) endPauseRef.current();
  }, [viewerPlays, callSound, volumeRef, endPauseRef]);
  useEffect(() => {
    if (isPlaying || !isLocallyPlaying) endedPauseRef.current = null;
  }, [isPlaying, isLocallyPlaying]);
  const backInRoomRef = useLatestRef(() => {
    const ended = endedPauseRef.current;
    if (!ended) return;
    const stands = currentTrack?.id === ended.entryId && progressRef.current === ended.position;
    if (stands) sendMessage({ type: "PLAY_PAUSE", payload: true });
    else setIsLocallyPlaying(false);
  });
  useEffect(() => backInRoomRef.current(), [joins, backInRoomRef]);
  // The entry the player was last given: the same video can come twice in a row.
  // The player names its video only once it has answered: asked before, the page
  // would start the same load again.
  const songId = previewTrack ? previewTrack.id ?? previewTrack.videoId : currentTrack?.id; // A search result has no id.
  const givenSongRef = useRef(null);
  // The video the player was last given, how, and how often the page may still
  // ask for it again (onStateChange). `answered` once the player has said
  // anything about it: an error that comes before is mostly the one before's
  // (onError); `doubt` is the wait for what the player does next.
  const givenRef = useRef(null);
  // The room's title that waits here for the end of an advertisement
  // (waitsForAdvertisement). The ref holds it until the player is given
  // something, which then has the full time to start.
  const [afterAdId, setAfterAdId] = useState(null);
  const afterAdRef = useRef(null);
  const endWaitForAd = useCallback(() => {
    if (!afterAdRef.current) return;
    lastSuccessfulPlayRef.current = Date.now();
    afterAdRef.current = null;
    setAfterAdId(null);
  }, []);
  // When the room's title is over by the room's clock: { id, isEntry, at }. And
  // whether the room went on to its title by itself: { id, byItself }, until
  // the player is given something.
  const roomEndsRef = useRef(null);
  const wentOnRef = useRef(null);
  const giveVideo = useCallback((method, video, start, tries = 2) => {
    clearTimeout(givenRef.current?.doubt);
    givenRef.current = { method, video, start, tries, videoId: video.videoId ?? video, at: Date.now(), answered: false };
    wentOnRef.current = { id: currentTrackRef.current?.id, byItself: false };
    endWaitForAd();
    if (method === 'loadVideoById') loadRef.current = { since: Date.now(), failed: false };
    clockRef.current = NEW_CLOCK;
    // YouTube's player keeps the speed somebody set for a preview.
    const player = playerRef.current;
    if (!previewTrackRef.current && player?.getPlaybackRate?.() !== 1) player?.setPlaybackRate?.(1);
    callPlayer(method, video, start);
  }, [callPlayer, endWaitForAd]);
  const cueVideo = useCallback((video) => giveVideo('cueVideoById', video), [giveVideo]);
  const loadVideo = useCallback((video, start) => giveVideo('loadVideoById', video, start), [giveVideo]);
  // The player holds a block's entry, with its end point, or OVER. What comes
  // after it loads anew, also when it is the same video.
  const holdEntry = useCallback((entry) => {
    loadedEntryRef.current = entry;
    givenSongRef.current = null;
  }, []);
  // The player holds nothing any more, or there is none.
  const forgetVideo = useCallback(() => {
    clearTimeout(givenRef.current?.doubt);
    givenRef.current = null;
    endWaitForAd();
    holdEntry(null);
  }, [holdEntry, endWaitForAd]);
  // Whether the player's news are about the room's track. With two changes close
  // together, the first song can still start after the second was given. While
  // a block's entry waits to load (out of view), the one before may still play.
  const tellsRoomTrack = useCallback(() => {
    const track = currentTrackRef.current;
    if (previewTrackRef.current) return false;
    if (isProgrammeEntry(track)) return entryLoaded(track);
    const videoId = heldVideoId(playerRef.current);
    return !videoId || videoId === track?.videoId;
  }, [entryLoaded]);

  // YouTube, Required Minimum Functionality, "Autoplay and scripted
  // playbacks": a script may start a video only while more than half of the
  // player is in view. Every next title is such a start, so it waits while
  // the page is hidden, something lies over the player or the player is
  // scrolled away, and loads where the room is once the player is back. To go
  // on after a pause is one as well: that title waits in the player.
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const onVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility(); // It can have changed since the first look.
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  const playerInView = playerShare === 'all' || playerShare === 'most';
  const playerVisible = pageVisible && playerInView;
  const playerVisibleRef = useLatestRef(playerVisible);
  // The title that waits here for that; a block's entry only on a device
  // switched on. The ref tells an effect what the one before it has just done.
  const [waitingId, setWaitingId] = useState(null);
  const waitingRef = useRef(null);
  const letWait = useCallback((id) => {
    waitingRef.current = id;
    setWaitingId(id);
  }, []);
  // Someone pressed Play here, or left a preview, for this title: { at,
  // entryId }. It counts for the one after it as well if that is what loads
  // (ASKED_MS). Null once the room's track plays here, and after a pause.
  const askedRef = useRef(null);
  const askedNow = useCallback(() => !!askedRef.current && Date.now() - askedRef.current.at < ASKED_MS, []);
  useEffect(() => {
    if (!isPlaying) askedRef.current = null;
  }, [isPlaying]);

  // Where the block is now: the position the server last told, counted on.
  const livePosition = useCallback(
    () => roomPositionNow(progressRef, progressAtRef, isPlayingRef.current),
    [progressRef, progressAtRef, isPlayingRef]
  );
  const livePositionRef = useLatestRef(livePosition);

  // The room goes on to its next title by its clock. Where a short video began
  // with an advertisement, that can still be on here, and it is not cut short
  // for it (ADVERTISING_MS): the next title waits for its end, and loads where
  // the room is by then. A skip counts at once, and so does a pause or a press
  // on Play here: somebody has chosen to leave the video.
  const waitsForAdvertisement = useCallback((track) => {
    const ends = roomEndsRef.current;
    if (wentOnRef.current?.id !== track.id) {
      const isDue = ends?.at - Date.now() < AWAY_S * 1000 || (isProgrammeEntry(track) && !ends?.isEntry);
      wentOnRef.current = { id: track.id, byItself: !!ends && ends.id !== track.id && isDue };
    }
    const given = givenRef.current;
    const state = playerRef.current?.getPlayerState?.();
    const isOnItsWay = (state === YouTubeState.UNSTARTED || state === YouTubeState.BUFFERING) && Date.now() - given?.at < ADVERTISING_MS;
    const waits = wentOnRef.current.byItself
      && isPlayingRef.current && !isLocallyPausedRef.current && !askedNow()
      && given?.method === 'loadVideoById' && !given.blocked && loadedEntryRef.current !== OVER && !loadRef.current?.failed
      && (isOnItsWay || state === YouTubeState.PLAYING) && mayAdvertise()
      && !lacksConnection(loadRef.current?.since ?? Date.now());
    if (waits) afterAdRef.current = track.id;
    setAfterAdId(waits ? track.id : null);
    return waits;
  }, [isPlayingRef, isLocallyPausedRef, askedNow, mayAdvertise, lacksConnection]);

  // Not for a block nobody switched on here: the Play button of the player
  // bar does that.
  const tvUnmuteVisible = deviceDetection.isTV() && isMuted && isPlayerReady && !isAnyPlaylistView && !needsSwitchOn;
  // Nothing plays where nobody watches: in an app that was left, in a hidden
  // tab, in a minimized window (Developer Policies III.I.9). The title goes on
  // where the room is once the viewer is back.
  const [isAway, setIsAway] = useState(() => document.hidden);
  // What lies over the player. YouTube allows nothing in front of it, so it is
  // hidden then, not only paused (cv-covered in index.css). A phone turned on
  // its side shows no header, and no QR code with it. The sheets to report,
  // block or accept the rules show there, too, and so does the sheet to sign
  // in (iOS app). The apps cover the page while the device is offline.
  const isCovered = (showQRModal && !isCinemaMode) || headerOverlay || settingsOverlay || showSettings || programmeOpen || showPasswordModal || safety.sheetOpen || signIn.sheetOpen || tvUnmuteVisible || (!isOnline && deviceDetection.isNativeApp());
  const hasFullscreenOverlay = isAway || isCovered;
  const hasFullscreenOverlayRef = useLatestRef(hasFullscreenOverlay);
  // Someone scrolled the player away, and the next title waits for it. The
  // Play button says so, and a press on it starts the title at once.
  const awaitsView = !!currentTrack && !hasFullscreenOverlay && !previewTrack && waitingId === currentTrack.id;
  const awaitsViewRef = useLatestRef(awaitsView);
  // Which of the two the Play button is now.
  const showsPause = (isPlaying || isLocallyPlaying) && !isLocallyPaused && !entryIsOff && !awaitsView;
  const showPlayer = useCallback(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    playerArea?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
  }, [playerArea]);
  useReturnToPlayer(!playerInView, awaitsView && pageVisible && isPlaying && !isLocallyPaused, showPlayer);

  const currentTrackRef = useRef(currentTrack);
  // Clear a stale playback error only when the track actually changes.
  // isPlayerReady must NOT be a dependency here: the error panel replaces
  // <Player>, which destroys the player and flips isPlayerReady — clearing
  // the error on that flip would remount the player, reload the same
  // failing video and loop destroy/recreate forever.
  useEffect(() => {
    currentTrackRef.current = currentTrack;
    setPlaybackError(null);
  }, [currentTrack]);

  // The YT player is shared between room playback and prelisten, and its
  // event handlers are bound once at construction — they need a ref to know
  // whether the video they are reporting on is a preview. Clearing
  // playbackError on preview start/end keeps a room-track error from
  // blocking the preview player and a preview error from outliving the
  // preview.
  const previewTrackRef = useRef(previewTrack);
  useEffect(() => {
    previewTrackRef.current = previewTrack;
    setPlaybackError(null);
    setIsPreviewPaused(false);
  }, [previewTrack]);

  // YouTube API Loading
  const loadYouTubeAPI = useCallback(() => {
    return new Promise((resolve, reject) => {
      if (!hasConsent) return reject("No Consent"); // Gate API Load

      if (window.YT && window.YT.Player) {
        return resolve(window.YT);
      }
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.onload = () => {
        // An older request may have been answered first.
        if (window.YT?.Player) return resolve(window.YT);
        const earlier = window.onYouTubeIframeAPIReady; // Of a request that still waits.
        window.onYouTubeIframeAPIReady = () => { earlier?.(); resolve(window.YT); };
        // This script loads a second one. Without that, nothing would come.
        document.getElementById('www-widgetapi-script')?.addEventListener('error', reject);
      };
      script.onerror = (error) => { script.remove(); reject(error); };
      document.head.appendChild(script);
    });
  }, [hasConsent]);

  // Player Initialization
  const pressPlayRef = useRef(null); // What the Play button does (handlePlayPause).
  const [playerFailed, setPlayerFailed] = useState(false); // Counts until one is ready.
  const initializePlayer = useCallback((container) => {
    if (!hasConsent) return;
    const initId = ++playerInitIdRef.current;
    const failed = () => { if (initId === playerInitIdRef.current) setPlayerFailed(true); };
    setPlayerFailed(false);
    loadYouTubeAPI().then((YT) => {
      if (initId !== playerInitIdRef.current) return;
      if (playerRef.current) {
        destroyPlayer(playerRef.current);
        playerRef.current = null;
      }
      forgetVideo();
      const videoFailed = (errorCode) => {
        // The owner is the source of truth for genuine playback issues:
        // forward the error to the server, which moves on to the next
        // track either way; its API check only decides how. Guests just
        // surface a local indicator — multi-error counting on the client
        // is what produced the false-positive overlays we kept hitting,
        // so the overlay is now driven purely by the stuck-deadline
        // detector.
        //
        // Error 153 was added by YouTube in late 2025 and indicates the
        // request didn't include a valid HTTP Referer / API Client
        // identification. It surfaces in WebViews and any context where
        // the referer is stripped. Treat it the same as 100/101/150 —
        // the server's API check disambiguates "video unavailable" from
        // "network can't authenticate the embed".
        //
        // Errors while a prelisten is loaded belong to the preview video,
        // not the room's current track. Reporting them as PLAYBACK_ERROR
        // would make the server move on from the (perfectly fine)
        // current track. Surface them locally in the preview overlay
        // instead.
        if (previewTrackRef.current) {
          setPlaybackError(errorCode);
          return;
        }
        const entry = currentTrackRef.current;
        if (isProgrammeEntry(entry) && loadedEntryRef.current !== entry.id) return;
        // The title that waits has not been tried: the error is that of the
        // one before.
        if (loadedEntryRef.current === OVER) return;
        if ([100, 101, 150, 153].includes(errorCode)) {
          // Refused only when someone tapped on its start button here.
          const tapped = isProgrammeEntry(entry) && !switchedOnRef.current && tappedInPauseRef.current != null;
          if (tapped) switchOnByTap(tappedInPauseRef.current === false);
          if (isOwnerRef.current) {
            // A block plays where the owner switched it on. A device that
            // only shows its entry, still, says nothing about it: the
            // block would go on early for everyone who hears it.
            if (isProgrammeEntry(entry) && !switchedOnRef.current && !tapped) return;
            if (import.meta.env.DEV) {
              console.warn("[Player] Video error. Sending to server for verification...", currentTrackRef.current?.title);
            }
            sendMessage({
              type: "PLAYBACK_ERROR",
              payload: {
                videoId: currentTrackRef.current?.videoId,
                // The server drops a late report for an earlier track:
                // a block may play the same video right after.
                trackId: currentTrackRef.current?.id,
                audible: (tapped || !isMutedRef.current) && volumeRef.current > 0,
                errorCode
              }
            });
          } else {
            if (import.meta.env.DEV) {
              console.warn("[Player] Playback Error shown to guest:", errorCode);
            }
            setPlaybackError(errorCode);
          }
        } else {
          // The player failed, not the video: the stall check loads it
          // again, the first time at its next look.
          loadRef.current = { since: Date.now(), failed: true };
        }
      };
      playerRef.current = buildPlayer(YT, container, {
        playerVars: {
          autoplay: 0,
          // YouTube's own controls: captions, quality and sound belong to the
          // viewer, and the page follows what they set there (see below).
          // Whoever seeks in them alone is taken back to the room
          // (followRoom); a note beside the player says so.
          controls: 1,
          // In the iPhone app the video stays in its place on the page: without
          // this, YouTube may open it over the whole screen there.
          playsinline: 1,
          origin: window.location.origin,
          widget_referrer: window.location.origin,
          // The host can have captions shown for everyone from the start, in
          // the song's language where YouTube has them in it. Otherwise it is
          // as each viewer has it at YouTube, and the player's own button
          // turns them on and off.
          cc_load_policy: captionsEnabled ? 1 : undefined,
          cc_lang_pref: currentTrackRef.current?.language,
          hl: languageRef.current === 'sr' ? 'sr-Latn' : languageRef.current
        },
        events: {
          onReady: () => {
            // console.log("[Player] YouTube Player onReady fired");
            setIsPlayerReady(true);
            // Anchor the stuck-deadline detector's "last successful play"
            // timestamp to now whenever a fresh player becomes ready. Without
            // this, a stale anchor from before a remount (e.g. user came back
            // from Playlist view) could already be older than the deadline,
            // so the detector would fire immediately on remount before the
            // first PLAYING event has had a chance to refresh it.
            lastSuccessfulPlayRef.current = Date.now();
            callSound('setVolume', volumeRef.current);
            callSound(isMutedRef.current ? 'mute' : 'unMute');
          },
          onStateChange: (event) => {
            const state = event.data;
            forgetViewerDid();
            const given = givenRef.current;
            const itsVideo = !!given && heldVideoId(event.target) === given.videoId;
            if (itsVideo) given.answered = true;
            if ([YouTubeState.BUFFERING, YouTubeState.PLAYING, YouTubeState.CUED].includes(state)) clearTimeout(given?.doubt);
            if (state === YouTubeState.PAUSED) stopClock(YouTubeState.PLAYING); // Until now it played.
            if (state !== YouTubeState.UNSTARTED && state !== YouTubeState.BUFFERING) loadRef.current = null;
            else loadRef.current ??= { since: Date.now(), failed: false };
            // A video that is over for the room stays still, also when its
            // start comes late. Its pause is nobody's. A start long after the
            // page's last call is somebody's press on YouTube's own button: it
            // counts as one on Play, and the title that waits comes.
            if (loadedEntryRef.current === OVER) {
              if (state !== YouTubeState.PLAYING) return;
              const pressed = Date.now() - calledAtRef.current > ANSWER_MS && !document.hidden && !hasFullscreenOverlayRef.current;
              callPlayer('pauseVideo');
              if (pressed) pressPlayRef.current?.();
              return;
            }
            // While the player cues a video it drops a Play or a load, and a
            // second cue can end up under the first (measured, 23.12.2026). So
            // the page asks once more for what it wants. Not on and on: where
            // the browser lets nothing start, a load ends like this too.
            if (state === YouTubeState.CUED && given?.tries > 0) {
              const starts = wantsPlayRef.current && !hasFullscreenOverlayRef.current;
              const loads = given.method === 'loadVideoById';
              if (loads || !itsVideo) {
                giveVideo(given.method, given.video, given.start, given.tries - 1);
                if (loads && !starts) pausePlayer();
                return;
              }
              if (starts) {
                given.tries -= 1;
                callPlayer('playVideo');
                return;
              }
            }
            if (state === YouTubeState.CUED) tappedInPauseRef.current = null;
            if (state === YouTubeState.BUFFERING && tappedInPauseRef.current === null) tappedInPauseRef.current = !isPlayingRef.current;
            // Someone tapped on it: the video is on its way before it plays,
            // and may never play.
            const comes = tappedInPauseRef.current != null && (state === YouTubeState.BUFFERING || state === YouTubeState.UNSTARTED);
            // On a block's entry nobody switched on.
            const tapped = (comes || state === YouTubeState.PLAYING)
              && programmeEntryRef.current && !switchedOnRef.current && !previewTrackRef.current;
            if (state === YouTubeState.PLAYING) {
              if (entryLoaded(currentTrackRef.current)) entryStageRef.current = 'played';
              if (tellsRoomTrack()) {
                askedRef.current = null;
                letWait(null); // Somebody started it in the player itself.
              }
              lastSuccessfulPlayRef.current = Date.now();
              stuckReportedRef.current = false;
              hasEverPlayedRef.current = true;
              // A confirmed PLAYING means playback is healthy right now. Auto-
              // clear any block overlay that may have been raised by an
              // earlier transient — the user shouldn't be staring at a
              // "playback restricted" screen while the video is playing. Real
              // blocks re-fire from the stuck-deadline detector below the
              // moment playback breaks again.
              setDoesNotStart(false);
              setPlaybackError(null);

              // Never report a preview's duration: the server writes the
              // payload into currentTrack.duration and would cut the room's
              // track short (or hold it open) for everyone.
              // The entry travels along, so a late report cannot count for
              // the next entry: the server stays with a track that plays. A
              // block's entry reports as well and keeps its own end point.
              const duration = event.target.getDuration();
              if (duration && duration > 0 && tellsRoomTrack()) {
                const trackId = currentTrackRef.current?.id;
                const audible = !isMutedRef.current && volumeRef.current > 0;
                sendMessage({ type: "UPDATE_DURATION", payload: trackId ? { duration, trackId, audible } : duration });
              }
            } else if (state !== YouTubeState.PAUSED && !comes) {
              return;
            }
            const plays = state !== YouTubeState.PAUSED;
            if (plays === wantsPlayRef.current) { // As the page asked.
              if (plays) tappedInPauseRef.current = undefined;
              return;
            }
            // At its end, the page stops an entry itself (below).
            const entry = currentTrackRef.current;
            if (!plays && entryLoaded(entry) && event.target.getCurrentTime() > entry.end - 0.5) return;
            const roomPlayed = tapped ? tappedInPauseRef.current === false : isPlayingRef.current;
            const at = Date.now();
            viewerDidRef.current.timer = setTimeout(() => {
              // The viewer clicked on the video itself. It is not their pause
              // when something over the player stops it, or the tab is hidden:
              // the song goes on once they are back.
              if (!plays && (hasFullscreenOverlayRef.current || document.hidden)) return;
              const isEntry = entryLoaded(currentTrackRef.current);
              if (tapped && !isEntry) return;
              viewerDidRef.current = { plays, at, roomPlayed };
              if (!plays) placeInRoomRef.current = { ...placeInRoomRef.current, from: null };
              // As the bar's Play, a tap asks for the entry, in view or not by
              // now. It counts once.
              else if (isEntry && entryStageRef.current === 'shown') entryStageRef.current = 'asked';
              tappedInPauseRef.current = undefined;
              // Where nothing plays yet, the stall check takes over from here.
              if (tapped) switchOnByTap(roomPlayed);
              else viewerPlays(plays, roomPlayed);
              setViewerActs((acts) => acts + 1);
              // An entry goes on where the block is now, not where it stood.
              // It stays there if the owner paused the room after the tap: the
              // device is on now, and plays with the room.
              if (plays && isEntry && (isPlayingRef.current || (tapped && !roomPlayed))) {
                const now = entrySeekPosition(currentTrackRef.current, livePositionRef.current());
                if (!mayAdvertise() && (tapped || Math.abs(event.target.getCurrentTime() - now) > AWAY_S)) jumpTo(now);
              }
            }, comes ? ANSWER_MS : Math.max(ANSWER_MS - (Date.now() - calledAtRef.current), AFTERMATH_MS));
          },
          // The browser lets nothing start here by script: no advertisement is
          // on, whatever the player says.
          onAutoplayBlocked: () => {
            if (givenRef.current) givenRef.current.blocked = true;
          },
          // YouTube's own menu sets the speed, and keeps it for the titles that
          // follow. Everyone here watches the same moment: at another speed a
          // device would be taken back every few seconds. A preview is the
          // viewer's own.
          onPlaybackRateChange: (event) => {
            if (event.data === 1 || previewTrackRef.current) return;
            event.target.setPlaybackRate?.(1);
            setSyncCalls(1);
          },
          onError: (event) => {
            if (import.meta.env.DEV) {
              console.error("YouTube Player Error:", event.data);
            }
            // The error of one video says nothing about the next, and can come
            // once that one is asked for. Then it is the first news since, and
            // the player often names the new video already (measured,
            // 23.12.2026). So it counts only if that one does not load on.
            const given = givenRef.current;
            const named = heldVideoId(event.target);
            if (given && named && named !== given.videoId) return;
            clearTimeout(given?.doubt);
            if (!given || given.answered) videoFailed(event.data);
            else given.doubt = setTimeout(() => videoFailed(event.data), ANSWER_MS);
          },
        },
      });
      // The frame has loaded. If no player answers from it now, it holds the
      // browser's error page.
      playerRef.current.getIframe?.()?.addEventListener('load', failed);
      // Safari says nothing of a frame that gets no page.
      askYouTube(initId, failed);
    }, failed);
  }, [loadYouTubeAPI, sendMessage, hasConsent, captionsEnabled, languageRef, callSound, volumeRef, isMutedRef, isPlayingRef, isOwnerRef, programmeEntryRef, switchedOnRef, entryLoaded, livePositionRef, hasFullscreenOverlayRef, wantsPlayRef, tellsRoomTrack, forgetViewerDid, callPlayer, giveVideo, pausePlayer, jumpTo, forgetVideo, viewerPlays, switchOnByTap, stopClock, mayAdvertise, letWait]);

  const [playerNumber, setPlayerNumber] = useState(1); // A new number builds a new player.
  const [awaitsPlayer, setAwaitsPlayer] = useState(false); // One is being built, or is there.
  const playerContainerRef = useCallback(node => {
    if (!hasConsent) return;
    if (node !== null) {
      // Never a YouTube player in an Apple Music room: it would try to load
      // Apple track keys as YouTube ids and report the failures.
      if (isAppleRoom) return;
      initializePlayer(node);
      setAwaitsPlayer(true);
    } else {
      playerInitIdRef.current++;
      setAwaitsPlayer(false);
      if (playerRef.current) {
        destroyPlayer(playerRef.current);
        playerRef.current = null;
        forgetVideo();
        forgetViewerDid();
        setIsPlayerReady(false);
        stallRetriesRef.current = 0;
      }
    }
  }, [initializePlayer, hasConsent, isAppleRoom, forgetViewerDid, forgetVideo]);

  useEffect(() => {
    if (!awaitsPlayer || isPlayerReady) return;
    const again = setTimeout(() => {
      // Half a load of YouTube's script would keep the next one from starting.
      if (!window.YT?.Player) window.YT = undefined;
      setPlayerNumber((number) => number + 1);
    }, playerFailed ? NEW_PLAYER_AFTER_MS : READY_WITHIN_MS);
    return () => clearTimeout(again);
  }, [awaitsPlayer, isPlayerReady, playerFailed, playerNumber]);

  // What somebody sets in the player's own controls shows on the page, too,
  // and the server hears whether the room can hear this device.
  useEffect(() => {
    if (!isPlayerReady) return undefined;
    const interval = setInterval(() => {
      if (Date.now() - soundAskedAtRef.current < ANSWER_MS) return;
      const muted = playerRef.current?.isMuted?.();
      const loudness = playerRef.current?.getVolume?.();
      if (typeof muted === 'boolean') setIsMuted(muted);
      if (Number.isFinite(loudness)) setVolume(loudness);
    }, 500);
    return () => clearInterval(interval);
  }, [isPlayerReady]);

  // Loads a song where the room is in it, or a preview from its beginning. The
  // player starts muted by default (isMuted=true), which lets the browser allow
  // muted autoplay even before any user interaction — so loadVideoById both
  // loads and starts playing immediately, no cued state or overlay needed.
  // Audio stays silent until the user turns it on.
  const loadSong = useCallback((track, isPreview = false) => {
    if (!playerRef.current || !track) return;
    givenSongRef.current = `${isPreview ? track.id ?? track.videoId : track.id} ${track.videoId}`;
    // Loaded again in its middle, a song starts where the room is by now.
    // A new one starts at its beginning, also when it comes a moment late.
    const counts = isPlayingRef.current && Date.now() - progressAtRef.current <= NO_NEWS_MS;
    const now = roomPositionNow(progressRef, progressAtRef, counts);
    const roomTime = now > AWAY_S ? now : progressRef.current;
    const startTime = isPreview ? 0 : roomTime;
    loadedEntryRef.current = null;
    letWait(null);
    noteSentTo(track, startTime, false);
    stallRetriesRef.current = 0; // A new song starts with all its tries.
    loadVideo(track.videoId, startTime);
    // In a paused room it shows, and stands still.
    if (!wantsPlayRef.current) pausePlayer();
  }, [progressRef, progressAtRef, isPlayingRef, wantsPlayRef, loadVideo, pausePlayer, noteSentTo, letWait]);
  const loadSongRef = useLatestRef(loadSong);

  // What played here is over for the room, and does not play on without it.
  // What comes next waits for the player to be in view.
  const waitForView = useCallback((id) => {
    letWait(id);
    endWaitForAd();
    if (loadedEntryRef.current === OVER) return;
    clearTimeout(givenRef.current?.doubt);
    holdEntry(OVER);
    callPlayer('pauseVideo');
  }, [holdEntry, callPlayer, letWait, endWaitForAd]);

  useEffect(() => {
    if (!isPlayerReady || !playerRef.current) return;
    const track = previewTrack || currentTrack;
    if (!track) {
      forgetVideo();
      callPlayer('stopVideo');
      return;
    }
    // A block's entries load in the effect below.
    if (!previewTrack && isProgrammeEntry(track)) return;
    if (givenSongRef.current === `${songId} ${track.videoId}`) return;
    if (!previewTrack && waitsForAdvertisement(track)) return;
    // Who presses on a preview starts it, and the page goes to the player.
    const inView = !hasFullscreenOverlay && (playerVisible || (!document.hidden && (!!previewTrack || askedNow())));
    if (inView) loadSong(track, !!previewTrack);
    else waitForView(songId);
  }, [isPlayerReady, currentTrack, previewTrack, songId, playerVisible, hasFullscreenOverlay, askedNow, loadSong, waitForView, callPlayer, forgetVideo, waitsForAdvertisement, afterAdId]);

  // Tells the server that the owner's player plays the current track, as every
  // start does (onStateChange), for the cases in which nothing starts anew.
  const reportPlaying = useCallback(() => {
    if (!isOwner || !isPlayerReady || !playerRef.current || !tellsRoomTrack()) return;
    if (playerRef.current.getPlayerState?.() !== YouTubeState.PLAYING) return;
    const duration = playerRef.current.getDuration?.();
    const trackId = currentTrackRef.current?.id;
    if (!(duration > 0) || !trackId) return;
    const audible = !isMutedRef.current && volumeRef.current > 0;
    sendMessage({ type: "UPDATE_DURATION", payload: { duration, trackId, audible } });
  }, [isOwner, isPlayerReady, sendMessage, tellsRoomTrack, isMutedRef, volumeRef]);

  // The server counts a player as one the room hears only while it is not
  // muted (UPDATE_DURATION). Muting or unmuting while a track plays changes
  // that, so the owner's player reports again whenever it does.
  const lastAudibleRef = useRef(null);
  useEffect(() => {
    const audible = !isMuted && volume > 0;
    const before = lastAudibleRef.current;
    lastAudibleRef.current = audible;
    if (before === null || before === audible) return;
    reportPlaying();
  }, [isMuted, volume, reportPlaying]);

  // The server forgets which devices play once their connection is lost, and
  // when it restarts, and it asks anew for every track. A player that just
  // plays on, also from one track into the next with the same video, says it
  // again then. Otherwise an owner's second device that cannot play the video
  // makes the room skip it, though the speakers play it.
  const currentTrackId = currentTrack?.id;
  useEffect(() => {
    if (joins && currentTrackId) reportPlaying();
  }, [joins, currentTrackId, reportPlaying]);

  // Loads a block's entry at the block's position, to stop at the entry's end.
  const loadEntry = useCallback((track) => {
    if (!playerRef.current || !isProgrammeEntry(track)) return;
    holdEntry(track.id);
    if (askedNow()) askedRef.current.entryId = track.id;
    entryStageRef.current = 'asked';
    letWait(null);
    const startSeconds = entrySeekPosition(track, livePosition());
    noteSentTo(track, startSeconds, false);
    loadVideo({ videoId: track.videoId, startSeconds, endSeconds: track.end });
  }, [livePosition, loadVideo, holdEntry, askedNow, noteSentTo, letWait]);
  const loadEntryRef = useLatestRef(loadEntry);

  // Takes the player to where the room is, if it is too far away from it. The
  // server tells the position every five seconds, so it is counted on from
  // there: taken as it was told, it lay up to five seconds back and pulled the
  // video back with it. `starts`: a Play follows at once.
  const followRoom = useCallback((starts = false) => {
    if (loadedEntryRef.current === OVER || afterAdRef.current) return; // What comes next waits.
    const state = playerRef.current?.getPlayerState?.();
    const track = currentTrackRef.current;
    const isEntry = isProgrammeEntry(track);
    const localProgress = playerRef.current?.getCurrentTime?.();
    // Where the video ends. After a jump to its end, by a key in the player
    // itself, the player has ended but still tells where it was before.
    const videoEnd = playerRef.current?.getDuration?.() || Infinity;
    if (isEntry) {
      // A seek on a cued video starts it: an entry nobody switched on, or one
      // the viewer paused here, stays still, and one still waiting to load is
      // not this video.
      if (!switchedOnRef.current || isLocallyPausedRef.current || !entryLoaded(track)) return;
      if (state === YouTubeState.ENDED) {
        // One that ended in its place waits for the next. After such a jump it
        // loads again where the block is, now or once the player is in view.
        if (loadRef.current || !wantsPlayRef.current || Math.min(track.end, videoEnd) - livePositionRef.current() <= AWAY_S) return;
        setSyncCalls(1);
        if (playerVisibleRef.current && !hasFullscreenOverlayRef.current) loadEntryRef.current(track);
        else waitForView(track.id);
        return;
      }
      // Nor does it start one out of view: the effect below lets it wait.
      if (entryStageRef.current === 'shown' && !playerVisibleRef.current) return;
      // Cued at the very start of the video, it is at 0.
      if (!localProgress && state !== YouTubeState.CUED) return;
    } else {
      // Without news a song stays where it is. A block goes by its clock.
      if (!localProgress || Date.now() - progressAtRef.current > NO_NEWS_MS) return;
      // The song has ended here, and the host went back in it, or someone
      // jumped to its end in the player itself: it starts anew.
      if (state === YouTubeState.ENDED && wantsPlayRef.current && !hasFullscreenOverlayRef.current) {
        const room = roomPositionNow(progressRef, progressAtRef, true);
        // With a load on its way, the next video is only not there yet.
        if (loadRef.current || videoEnd - room <= AWAY_S) return;
        setSyncCalls(1);
        if (playerVisibleRef.current) loadSongRef.current(track);
        else waitForView(track.id);
        return;
      }
      if (state !== YouTubeState.PLAYING && state !== YouTubeState.PAUSED) return;
    }
    const wanted = isEntry ? entrySeekPosition(track, livePositionRef.current()) : roomPositionNow(progressRef, progressAtRef, true);
    // Not as the video goes on after a pause either: it follows once its clock
    // runs, at one of the next looks.
    if (mayAdvertise()) return;
    const look = lastLookRef.current;
    const wasMoved = look?.trackId === track.id && look.at >= placeInRoomRef.current.movedAt && wasMovedHere(look, localProgress);
    lastLookRef.current = { trackId: track.id, here: localProgress, at: Date.now() };
    placeInRoomRef.current = placeInRoom(placeInRoomRef.current, wanted, localProgress, state !== YouTubeState.PLAYING, starts ? AWAY_AT_START_S : AWAY_S);
    if (!placeInRoomRef.current.jump) return;
    if (wasMoved) setSyncCalls(1);
    // A video paused here plays on from there later: how far behind it is by
    // then does not tell how long a jump takes.
    if (starts || state === YouTubeState.PLAYING) jumpTo(wanted);
    else {
      lastLookRef.current = null;
      playerRef.current?.seekTo?.(wanted, true);
    }
  }, [progressRef, progressAtRef, switchedOnRef, isLocallyPausedRef, playerVisibleRef, entryLoaded, livePositionRef, jumpTo, loadSongRef, loadEntryRef, waitForView, wantsPlayRef, hasFullscreenOverlayRef, mayAdvertise]);

  // A block goes on while its owner pauses the room, and while a page lies
  // over the player here. As the room plays again the server tells where the
  // entry is by then, and the player goes there with the play, not five
  // seconds later. Another entry is not loaded yet here: the effect below
  // loads it at its position.
  useEffect(() => {
    if (isPlaying && !previewTrack && !hasFullscreenOverlay && isProgrammeEntry(currentTrack)) followRoom(true);
  }, [isPlaying, previewTrack, hasFullscreenOverlay, currentTrack, followRoom]);
  // A song as well: the room went on while the tab was hidden or something lay
  // over the player here.
  const stoodStillRef = useRef(hasFullscreenOverlay);
  useEffect(() => {
    const isBack = stoodStillRef.current && !hasFullscreenOverlay;
    stoodStillRef.current = hasFullscreenOverlay;
    if (isBack && isPlayingRef.current && wantsPlayRef.current && !loadRef.current && !previewTrackRef.current && !programmeEntryRef.current) followRoom(true);
  }, [hasFullscreenOverlay, isPlayingRef, wantsPlayRef, programmeEntryRef, followRoom]);

  // A block's entries. Not switched on, paused here by the viewer, or in a
  // paused room, the player only shows the entry, still, with YouTube's own
  // start button; the viewer's pause holds until they press Play again
  // (resumeLive). Switched on, the next entry starts by script, so only with
  // the player in view (see playerVisible) and no page over it. Until then it
  // waits, and what played here is over: an entry the owner skipped, or the
  // song a block interrupts, does not play on without the room. One that was
  // only shown while the room was paused waits just the same.
  useEffect(() => {
    if (!isPlayerReady || !playerRef.current || previewTrack || !isProgrammeEntry(currentTrack)) return;
    const starts = switchedOn && !isLocallyPaused && (isPlaying || isLocallyPlaying);
    const inView = !hasFullscreenOverlay && (playerVisible || (!document.hidden && askedNow()));
    const onlyShown = loadedEntryRef.current === currentTrack.id && entryStageRef.current === 'shown';
    if (entryLoaded(currentTrack) && !(onlyShown && starts && !inView)) {
      if (entryStageRef.current !== 'played') entryStageRef.current = starts ? 'asked' : 'shown';
      return;
    }
    if (waitsForAdvertisement(currentTrack)) return;
    if (!starts) {
      holdEntry(currentTrack.id);
      entryStageRef.current = 'shown';
      letWait(null);
      cueVideo({ videoId: currentTrack.videoId, startSeconds: Math.floor(entrySeekPosition(currentTrack, livePosition())), endSeconds: currentTrack.end });
      return;
    }
    // Asked for already, and on its way into the player. For a moment after a
    // load the player does not say what it holds: a press on Play has loaded
    // the entry by then, and once is enough.
    const isOnItsWay = loadedEntryRef.current === currentTrack.id && !onlyShown;
    if (isOnItsWay && loadRef.current && !loadRef.current.failed) return;
    if (!inView) {
      if (isOnItsWay) return;
      if (import.meta.env.DEV) console.log("[Programme] The next entry waits until the player is in view:", currentTrack.videoId);
      waitForView(currentTrack.id);
      return;
    }
    if (import.meta.env.DEV) console.log("[Programme] Loads", currentTrack.videoId, "at", Math.round(livePosition()), "to", currentTrack.end);
    stallRetriesRef.current = 0; // As a new song, it starts with all its tries.
    loadEntry(currentTrack);
  }, [isPlayerReady, isPlaying, currentTrack, previewTrack, switchedOn, isLocallyPaused, isLocallyPlaying, playerVisible, hasFullscreenOverlay, livePosition, loadEntry, entryLoaded, holdEntry, askedNow, waitForView, cueVideo, letWait, waitsForAdvertisement, afterAdId]);

  // Once for every song, for every wish and after what the viewer did on the
  // video. Not with each piece of news about the same song: until the page
  // knows of the viewer's doing, that would undo it.
  useEffect(() => {
    if (!isPlayerReady || !playerRef.current) return;
    if (loadedEntryRef.current === OVER) return; // What comes next waits to be in view.
    const entry = programmeEntry && !previewTrack;
    // A block's entry on a device nobody switched on stays still, and one
    // nobody asked for yet (out of view) is left to the effect above: playing
    // the ended entry would start it again from the top. One on its way into
    // the player counts: a page that opens now stops it.
    if (entry && (!switchedOn || loadedEntryRef.current !== songId)) return;
    const shouldPlay = wantsPlay && !hasFullscreenOverlay;
    if (shouldPlay && afterAdRef.current) return; // The advertisement goes on by itself.
    if (viewerDidRef.current.plays === shouldPlay) return; // They have done it.
    // An entry that ended here waits for the room's next one: Play would start
    // its video from the top (measured), also where the host cut it.
    const state = playerRef.current.getPlayerState?.();
    if (entry && shouldPlay && !loadRef.current && state === YouTubeState.ENDED) return;
    // Out of view, what stands here waits (see playerVisible).
    const waits = shouldPlay && state !== YouTubeState.PLAYING && !previewTrack && !playerVisibleRef.current && !askedNow();
    letWait(waits ? songId : null);
    if (waits) return;
    if (shouldPlay) callPlayer('playVideo');
    else pausePlayer();
  }, [isPlayerReady, songId, wantsPlay, viewerActs, hasFullscreenOverlay, programmeEntry, previewTrack, switchedOn, pausePlayer, callPlayer, playerVisibleRef, askedNow, letWait]);
  // The player is in view again, or somebody pressed Play: the title that waits
  // in it goes on where the room is. One that has to load is loaded above.
  const goOnHere = useCallback(() => {
    letWait(null);
    followRoom(true);
    callPlayer('playVideo');
  }, [followRoom, callPlayer, letWait]);
  useEffect(() => {
    if (!waitingId || waitingRef.current !== songId || loadedEntryRef.current === OVER) return;
    if (wantsPlay && playerVisible && !hasFullscreenOverlay) goOnHere();
  }, [waitingId, songId, wantsPlay, playerVisible, hasFullscreenOverlay, goOnHere]);

  useEffect(() => {
    if (!isPlayerReady || previewTrack) return undefined;
    const interval = setInterval(() => {
      lookAtClock();
      const track = currentTrackRef.current;
      const isEntry = isProgrammeEntry(track);
      const end = isEntry ? track.end : track?.duration;
      roomEndsRef.current = track && { id: track.id, isEntry, at: isPlayingRef.current && end ? Date.now() + (end - livePosition()) * 1000 : Infinity };
      if (afterAdRef.current && track) waitsForAdvertisement(track);
    }, 1000);
    return () => clearInterval(interval);
  }, [isPlayerReady, previewTrack, lookAtClock, isPlayingRef, livePosition, waitsForAdvertisement]);
  useEffect(() => {
    if (!isPlayerReady || !playerRef.current || !isPlaying || previewTrack) return;
    const interval = setInterval(() => {
      const state = playerRef.current?.getPlayerState?.();
      // While a video still starts, a jump would only begin that again.
      if (state !== YouTubeState.UNSTARTED && state !== YouTubeState.BUFFERING) followRoom();
    }, 5000);
    return () => clearInterval(interval);
  }, [isPlayerReady, isPlaying, previewTrack, followRoom]);

  // YouTube's player stops at an entry's end by itself, until a jump: that
  // drops the end point. The room's next entry loads at that moment, but a
  // device without a connection played on into what the host cut away.
  useEffect(() => {
    if (!isPlayerReady || !programmeEntry || previewTrack) return;
    const interval = setInterval(() => {
      const entry = currentTrackRef.current;
      if (loadRef.current || !entryLoaded(entry)) return;
      const player = playerRef.current;
      if (player.getPlayerState?.() !== YouTubeState.PLAYING || !(player.getCurrentTime?.() >= entry.end)) return;
      // Someone jumped there in the player itself, by one of its keys: the
      // block is not that far, and the device goes back to it.
      if (isPlayingRef.current && livePosition() < entry.end - AWAY_S) followRoom();
      else pausePlayer();
    }, 250);
    return () => clearInterval(interval);
  }, [isPlayerReady, programmeEntry, previewTrack, entryLoaded, pausePlayer, isPlayingRef, livePosition, followRoom]);

  // A block's entry paused on this device alone: back to where the block is.
  const resumeLive = useCallback(() => {
    setIsLocallyPaused(false);
    setIsLocallyPlaying(!isPlayingRef.current);
    if (!playerRef.current) return;
    if (!mayAdvertise()) jumpTo(entrySeekPosition(currentTrackRef.current, livePosition()));
    callPlayer('playVideo');
  }, [isPlayingRef, livePosition, jumpTo, callPlayer, mayAdvertise]);

  // Whoever listened from another tab finds the channel silent there, and
  // reads here why, once per visit, after more than a glance at another tab.
  // Not in the apps: there everybody expects it.
  const [hiddenNoteOpen, setHiddenNoteOpen] = useState(false);
  const closeHiddenNote = useCallback(() => setHiddenNoteOpen(false), []);
  const heardAtRef = useRef(0); // When the page was hidden while the video was heard; -1 once the note was shown.
  useEffect(() => {
    if (!hiddenNoteOpen || !pageVisible) return undefined;
    const timer = setTimeout(closeHiddenNote, HIDDEN_NOTE_STAYS_MS);
    return () => clearTimeout(timer);
  }, [hiddenNoteOpen, pageVisible, closeHiddenNote]);

  // The page is left: a hidden tab, a minimized window, an app in the
  // background. The effects above stop the player with it and start it again
  // where the room is once the page is back, and until then nothing that did
  // not play counts as a problem.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        const heard = !deviceDetection.isNativeApp() && !isMutedRef.current && playerRef.current?.getPlayerState?.() === YouTubeState.PLAYING;
        if (heardAtRef.current >= 0) heardAtRef.current = heard ? Date.now() : 0;
        // A phone stops the video itself when its app is left: a pause of a
        // moment ago was the phone's, not the viewer's.
        const { plays, at, roomPlayed } = viewerDidRef.current;
        if (deviceDetection.isNativeApp() && plays === false && Date.now() - at < LEAVING_MS) viewerPlays(true, roomPlayed);
        forgetViewerDid();
        setIsAway(true);
        return;
      }
      setIsAway(false);
      if (heardAtRef.current > 0 && Date.now() - heardAtRef.current > HIDDEN_NOTE_MS) {
        heardAtRef.current = -1;
        setHiddenNoteOpen(true);
      }
      if (!loadRef.current?.failed) loadRef.current = null; // It gets the full time again.
      shownSinceRef.current = Date.now();
      stallRetriesRef.current = 0;
      stuckReportedRef.current = false;
      lastSuccessfulPlayRef.current = Date.now();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    setIsAway(document.hidden); // It can have changed since the first look.
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [forgetViewerDid, viewerPlays, isMutedRef]);

  // Infinite Load Guard (Stall Detection)
  useEffect(() => {
    if (!isPlaying || !isPlayerReady || !playerRef.current) return;
    // While the room stood still, a load had nothing to end for.
    if (loadRef.current && !loadRef.current.failed) loadRef.current.since = Date.now();

    const checkInterval = setInterval(() => {
      // A buffering preview is not a stalled room track — don't force-load
      // the room track over it or report a false stall to the server.
      if (previewTrackRef.current) return;
      // A block's entry that nobody switched on here, and a title that waits
      // for the player to be in view, have not been asked for.
      const entry = isProgrammeEntry(currentTrackRef.current) ? currentTrackRef.current : null;
      if (loadedEntryRef.current === OVER || afterAdRef.current) return;
      if (entry && (!switchedOnRef.current || loadedEntryRef.current !== entry.id)) return;
      const offline = lacksConnection(loadRef.current?.since ?? Date.now());
      const state = playerRef.current?.getPlayerState?.();
      if (state !== YouTubeState.BUFFERING && state !== YouTubeState.UNSTARTED) {
        // Each look that finds the song playing takes one try back.
        if (state === YouTubeState.PLAYING) stallRetriesRef.current = Math.max(0, stallRetriesRef.current - 1);
        return;
      }
      const failed = !!loadRef.current?.failed;
      // Silent on purpose: paused here, in a hidden tab, or under a page that
      // stops the player. A title starts by script only in view (see
      // playerVisible), if nobody here pressed Play for it.
      const asked = askedRef.current?.entryId === currentTrackRef.current?.id;
      const silenced = !wantsPlayRef.current || hasFullscreenOverlayRef.current || (!playerVisibleRef.current && !asked);
      // The first load of a visit can be slow, and is no stall. A player that
      // failed is not slow, and starts again only here.
      const excused = !failed && !hasEverPlayedRef.current;
      if (silenced || excused) {
        if (!failed) loadRef.current = null; // It gets the full time afterwards.
        return;
      }
      loadRef.current ??= { since: Date.now(), failed: false };
      const stallLimit = deviceDetection.isTV() ? 6 : (isOwner ? 4 : 2);
      if (Date.now() - loadRef.current.since < patience(failed, offline, stallRetriesRef.current, stallLimit)) return;
      stallRetriesRef.current += 1;
      if (import.meta.env.DEV) {
        console.warn(`[Player] Stall detected (Attempt ${stallRetriesRef.current}). Loading the video again.`);
      }

      if (stallRetriesRef.current > stallLimit && !isOwner) {
        // Guests just surface a local indicator; the line about the network is
        // driven by the stuck-deadline detector below, which already escalates
        // a guest-side total stuck condition.
        setPlaybackError(5);
        return;
      }
      if (stallRetriesRef.current === stallLimit + 1 && isOwner) {
        // The room gives the song a while after this, so the tries go on.
        sendMessage({
          type: "PLAYBACK_ERROR",
          payload: {
            videoId: currentTrackRef.current?.videoId,
            trackId: currentTrackRef.current?.id,
            audible: !isMutedRef.current && volumeRef.current > 0,
            errorCode: 'stall'
          }
        });
      }
      if (entry) {
        loadEntry(entry);
        return;
      }
      // Whoever seeks in YouTube's own bar can have got stuck there: it loads
      // where the room is.
      const here = playerRef.current.getCurrentTime?.() || progressRef.current;
      const room = roomPositionNow(progressRef, progressAtRef, true);
      const start = isPlayingRef.current && Math.abs(here - room) > AWAY_S ? room : here;
      noteSentTo(currentTrackRef.current, start, false);
      loadVideo(currentTrackRef.current?.videoId, start);
    }, 2000);

    return () => clearInterval(checkInterval);
  }, [isPlaying, isPlayerReady, isOwner, progressRef, progressAtRef, isPlayingRef, sendMessage, isMutedRef, volumeRef, loadVideo, loadEntry, wantsPlayRef, hasFullscreenOverlayRef, switchedOnRef, playerVisibleRef, lacksConnection, noteSentTo]);

  // The notice takes the player's place. Without it, a new player starts where
  // the room is. (In a preview, error 5 is YouTube's own.)
  useEffect(() => {
    if (playbackError !== 5 || previewTrack) return;
    const again = setTimeout(() => setPlaybackError(null), NEW_PLAYER_AFTER_MS);
    return () => clearTimeout(again);
  }, [playbackError, previewTrack]);

  // The single, authoritative client-side detector: "the server says we're
  // supposed to be playing, but our local player hasn't fired a PLAYING
  // event for too long." Replaces the previous fan-out of fragile
  // accumulators (track-cycling counter, 101/150 video-set, stall-set
  // size>=2, first-play tick counter) — those each conflated different
  // things and traded false positives on slightly-flaky networks for
  // false negatives on never-plays-at-all networks (Tor "sign in to
  // confirm" being the canonical example).
  //
  // What this detector measures: time since lastSuccessfulPlayRef was
  // last refreshed. lastSuccessfulPlayRef is touched on mount, on
  // onReady, on every PLAYING state-change, on visibility-change-visible,
  // and on server-confirmed-unavailable VIDEO_STATUS messages. So the
  // window is "no PLAYING since the last reasonable anchor." While the
  // server says we should be playing and we're not in PLAYING state:
  //   - Everyone reads the line about the network after LINE_AFTER_MS. The
  //     server can't help when only this network is the broken one (Tor
  //     private tab, restricted Wi-Fi, etc.).
  //   - The owner's device sends PLAYBACK_ERROR errorCode='stuck_on_load'
  //     once no advertisement takes that long (ADVERTISING_MS). The server
  //     moves on to the next track either way.
  // A device without a connection does both after STUCK_DEADLINE_MS.
  // stuckReportedRef debounces to one report per "stuck episode";
  // PLAYING resets it.
  useEffect(() => {
    if (!hasConsent) return;
    if (!currentTrack) return;
    if (!isPlayerReady) return;
    if (!isPlaying) return;
    if (isLocallyPaused) return;
    if (previewTrack) return;
    if (hasFullscreenOverlay) return;
    // Anchor refresh on activation: every time we transition into "supposed
    // to be playing" (after a pause / settings being open / a preview ending
    // / server-side pause-then-play), reset the anchor so the time the user
    // spent in the bailed-out state doesn't count toward the deadline.
    lastSuccessfulPlayRef.current = Date.now();
    stuckReportedRef.current = false;
    const interval = setInterval(() => {
      if (stuckReportedRef.current) return;
      // A title that waits is not stuck: the player is out of view, or nobody
      // switched this device on for the block.
      const entry = currentTrackRef.current;
      if (loadedEntryRef.current === OVER || awaitsViewRef.current || (isProgrammeEntry(entry) && (!switchedOnRef.current || !entryLoaded(entry)))) {
        lastSuccessfulPlayRef.current = Date.now();
        return;
      }
      const state = playerRef.current?.getPlayerState?.();
      if (
        state === YouTubeState.PLAYING
        || state === YouTubeState.CUED
        || state === YouTubeState.PAUSED
      ) {
        // PLAYING — the IFrame Player API can occasionally drop a PLAYING
        // state change on the floor (especially after iframe re-attachment).
        // If we're polling and see the player IS playing, refresh the
        // anchor ourselves so the deadline can't fire spuriously.
        //
        // CUED — the player loaded the video but the browser blocked
        // autoplay (iOS Safari, some embedded WebViews, strict media
        // policies). The user can fix this with one tap; it is NOT an IP
        // block. Firing the "playback restricted" overlay here would be
        // misleading, so treat CUED as a non-stuck state.
        //
        // PAUSED — by the time we reach the polling check, every "user
        // paused on purpose" path has already bailed out above (server
        // !isPlaying, isLocallyPaused, hasFullscreenOverlay, previewTrack).
        // What's left for the player to be PAUSED while the server says we
        // should be playing is browser interaction policy — unmuted-autoplay
        // blocked, the OS audio session being preempted, etc.
        // None of those are IP blocks; firing the overlay would be wrong.
        lastSuccessfulPlayRef.current = Date.now();
        return;
      }
      const noPlayingFor = Date.now() - lastSuccessfulPlayRef.current;
      const offline = lacksConnection(lastSuccessfulPlayRef.current);
      if (noPlayingFor < (offline ? STUCK_DEADLINE_MS : LINE_AFTER_MS)) return;
      if (!isThrottleDismissActive()) setDoesNotStart(true);
      if (isOwner && !offline && noPlayingFor < ADVERTISING_MS) return;
      if (import.meta.env.DEV) {
        console.warn(`[Player] Stuck — supposed to be playing, no PLAYING for ${Math.round(noPlayingFor / 1000)}s. State=${state}.`);
      }
      stuckReportedRef.current = true;
      if (isOwner) {
        sendMessage({
          type: "PLAYBACK_ERROR",
          payload: {
            videoId: currentTrackRef.current?.videoId,
            trackId: currentTrackRef.current?.id,
            audible: !isMutedRef.current && volumeRef.current > 0,
            errorCode: 'stuck_on_load',
          },
        });
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [hasConsent, currentTrack, isPlayerReady, isPlaying, isLocallyPaused, previewTrack, hasFullscreenOverlay, isOwner, sendMessage, isThrottleDismissActive, switchedOnRef, entryLoaded, awaitsViewRef, isMutedRef, volumeRef, lacksConnection]);

  // Progress bar update (polls ref to avoid re-renders from progress messages)
  useEffect(() => {
    if (!isPlayerReady) return;
    const update = () => {
      // A block's entry: how far through its own part of the video.
      const entry = currentTrackRef.current;
      if (isProgrammeEntry(entry) && entry.end > entry.start) {
        const share = (progressRef.current - entry.start) / (entry.end - entry.start);
        setProgress(Math.max(0, Math.min(100, share * 100)));
        return;
      }
      const duration = (tellsRoomTrack() && playerRef.current?.getDuration?.()) || entry?.duration || 0;
      if (duration > 0) {
        setProgress((progressRef.current / duration) * 100);
      } else {
        setProgress(0);
      }
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [isPlayerReady, progressRef, tellsRoomTrack]);

  // The same progress bar in an Apple room, on every device of the owner: the
  // room's clock, counted on between the server's reports. The clock goes by
  // the device that plays; where that device is further along or behind (a
  // track that is still loading), its own position shows. The bar stood still
  // on a device on standby and moved in steps of five seconds on the player
  // (18.11.2026).
  const getAppleDuration = apple.getDuration;
  const getApplePosition = apple.getPosition;
  const roomRunsRef = useLatestRef(isPlaying && !waitingForHost);
  useEffect(() => {
    if (!appleHostEnabled) return;
    const update = () => {
      const duration = currentTrackRef.current?.duration || getAppleDuration() || 0;
      const heard = getApplePosition();
      let position = roomPositionNow(progressRef, progressAtRef, roomRunsRef.current);
      if (heard !== null && Math.abs(heard - position) > 1.5) position = heard;
      setProgress(duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0);
    };
    update();
    const interval = setInterval(update, 500);
    return () => clearInterval(interval);
  }, [appleHostEnabled, getAppleDuration, getApplePosition, progressRef, progressAtRef, roomRunsRef]);

  // The volume slider and mute button drive MusicKit in Apple rooms. Muted is
  // only the YouTube start state (browsers allow muted autoplay); the Apple
  // host starts with a click and sound on.
  const setAppleVolume = apple.setVolume;
  useEffect(() => {
    if (isAppleRoom) setIsMuted(false);
  }, [isAppleRoom]);
  useEffect(() => {
    if (isAppleRoom) setAppleVolume(isMuted ? 0 : volume / 100);
  }, [isAppleRoom, isMuted, volume, setAppleVolume]);
  // Where they would change nothing that is heard, the bar leaves them out: on
  // a device another owner device plays the room for, and where pages cannot
  // set the volume (an iPhone: its buttons set it; MusicKit only sets the
  // media element's volume, 16.11.2026).
  const showVolume = !isAppleRoom || (applePlayerLease !== false && !deviceDetection.isVolumeLocked());
  // The bar of a preview follows the same rule. Where pages cannot set the
  // volume, its slider goes. In an Apple room its mute button goes too:
  // MusicKit mutes by setting the volume to 0. YouTube's mute sets `muted`,
  // which an iPhone allows (muted autoplay depends on it).
  const showPreviewSlider = !deviceDetection.isVolumeLocked();
  const showPreviewMute = !isAppleRoom || showPreviewSlider;

  // Event Handlers

  // The Play button on a device nobody switched on: the tap that lets this
  // device play the block. The user starts the playback (Developer Policies
  // III.C.2), and inside the tap the browser also lets the sound come on.
  const switchOn = useCallback(() => {
    setSwitchedOnBlock(currentTrackRef.current?.programmeId);
    setIsLocallyPaused(false);
    setIsLocallyPlaying(!isPlayingRef.current);
    setIsMuted(false);
    if (!playerRef.current) return;
    callSound('unMute');
    callSound('setVolume', volumeRef.current);
    loadEntry(currentTrackRef.current);
  }, [isPlayingRef, loadEntry, callSound, volumeRef]);

  const handlePlayPause = () => {
    // What a press on this page starts is no start by script.
    if (entryStageRef.current === 'shown') entryStageRef.current = 'asked';
    askedRef.current = showsPause ? null : { at: Date.now(), entryId: currentTrack?.id };
    // And it plays in view: the page goes to the player.
    if (!showsPause && !playerInView) showPlayer();
    // The play button on a device nobody switched on switches it on.
    if (programmeEntry && !switchedOn) {
      switchOn();
      endPause();
      return;
    }
    // The title waits for the player to come into view: the press starts it.
    // Where the channel or this device is paused, it ends that as well.
    if (awaitsView) {
      if (loadedEntryRef.current !== OVER) goOnHere();
      else if (programmeEntry) loadEntry(currentTrack);
      else loadSong(currentTrack);
      if ((isPlaying || isLocallyPlaying) && !isLocallyPaused) return;
    }
    // Someone paused a block's entry here: it goes on where the block is now.
    if (programmeEntry && isLocallyPaused) {
      resumeLive();
      endPause();
      return;
    }
    const isEffectivelyPlaying = (isPlaying || isLocallyPlaying) && !isLocallyPaused;

    if (isOwner) {
      // Owner controls global state based on what THEY see (effective state)
      // If effective state is playing, we send PAUSE.
      // If effective state is paused, we send PLAY.
      sendMessage({ type: "PLAY_PAUSE", payload: !isEffectivelyPlaying });

      // Reset local overrides to resync with the new server state we just requested
      setIsLocallyPaused(false);
      setIsLocallyPlaying(false);
    } else {
      // Guest: Local Toggle Only
      if (isEffectivelyPlaying) {
        // User wants to PAUSE. Alone in a paused room, that ends only their own
        // playing: they follow the room when it plays again.
        setIsLocallyPaused(isPlaying);
        setIsLocallyPlaying(false);
        pausePlayer();
      } else {
        // User wants to PLAY
        setIsLocallyPaused(false);
        setIsLocallyPlaying(!isPlaying);
        // Alone in a paused room, a block's entry has played to its end here:
        // Play would start its video from the top, before the host's part.
        const player = playerRef.current;
        const isOver = programmeEntry
          && (player?.getPlayerState?.() === YouTubeState.ENDED || player?.getCurrentTime?.() >= currentTrack.end);
        if (isOver) loadEntry(currentTrack);
        else callPlayer('playVideo');
      }
    }
  };
  useEffect(() => { pressPlayRef.current = handlePlayPause; });



  const handleMuteToggle = () => {
    callSound(isMuted ? 'unMute' : 'mute');
    setIsMuted(!isMuted);
  };



  const handleVolumeChange = (e) => {

    const newVolume = Number(e.target.value);

    setVolume(newVolume);

    if (isAppleRoom) {
      if (isMuted) setIsMuted(false);
      return;
    }

    if (playerRef.current) {
      callSound('setVolume', newVolume);
      if (isMuted) {
        callSound('unMute');
        setIsMuted(false);
      }
    }
  };



  // Returns false when nothing was sent, so the form does not wait for an answer.
  // The first time, the terms come first; after "Agree" the entry goes out,
  // and the server's answer reaches the form as usual.
  // `otherVersion`: not the linked video, but another version of its song.
  // `onSent` is called when the entry goes out.
  const handleSongSuggested = useCallback((query, { otherVersion, onSent } = {}) => {
    if (!canParticipate(user, requireLogin)) {
      setToast({ message: t(user ? 'errors.loginRequired' : 'errors.sessionNotReady'), type: 'error' });
      return false;
    }
    return safety.requireTerms(() => {
      clearError();
      onSent?.();
      sendMessage({ type: "SUGGEST_SONG", payload: { query, otherVersion, userId: user?.id } });
    });
  }, [user, requireLogin, sendMessage, clearError, t, safety]);

  // The programme's editor asks for another version of a music video (Room.js,
  // findOtherVersion). Several at once may be more than one person can search
  // for: the room says when to ask again. No answer comes over a line that
  // has gone down, or once this room was left.
  const versionsAsked = useRef(new Set());
  useEffect(() => {
    if (!isConnected) return undefined;
    const asked = versionsAsked.current;
    return () => asked.forEach(giveUp => giveUp());
  }, [isConnected]);
  const findOtherVersion = useCallback((videoId) => new Promise((resolve) => {
    let timer;
    const ask = () => {
      sendMessage({ type: 'PROGRAMME_OTHER_VERSION', payload: { videoId } });
      timer = setTimeout(() => answer({ message: t('app.takingTooLong') }), 20000);
    };
    const stop = subscribe(({ type, payload }) => {
      if (type !== 'OTHER_VERSION' || payload.of !== videoId) return;
      const { refusal, videoId: other } = payload;
      clearTimeout(timer);
      if (refusal?.code === 'SEARCH_RATE_LIMITED') timer = setTimeout(ask, refusal.retryAfter * 1000);
      else answer(refusal ? { message: refusalText(refusal.code, refusal.message), none: refusal.code === 'NO_OTHER_VERSION' } : { videoId: other });
    });
    const answer = (result) => {
      clearTimeout(timer);
      stop();
      versionsAsked.current.delete(giveUp);
      resolve(result);
    };
    const giveUp = () => answer({ message: t('app.noInternet') });
    versionsAsked.current.add(giveUp);
    if (isConnected) ask();
    else giveUp();
  }), [subscribe, sendMessage, refusalText, isConnected, t]);

  const handleLibraryAdd = useCallback((videoId) => {
    // Re-suggest by link, which the server resolves without a search. Apple
    // links carry a storefront in the path; the server uses the host's.
    const key = parseTrackKey(videoId);
    if (key?.provider === 'apple') {
      const type = key.kind === 'musicVideo' ? 'music-video' : 'song';
      return handleSongSuggested(`https://music.apple.com/us/${type}/${key.id}`);
    }
    return handleSongSuggested(`https://www.youtube.com/watch?v=${videoId}`);
  }, [handleSongSuggested]);
  // While the queue window is shut for this guest, nothing in the room offers
  // to add a title: no plus on a related video, in the history or the library.
  const addToQueue = queueLock ? undefined : handleLibraryAdd;

  const handleRemoveFromLibrary = useCallback((videoId) => {
    if (import.meta.env.DEV) {
      console.log("[App] Removing from Library:", videoId);
    }
    sendMessage({ type: "REMOVE_FROM_LIBRARY", payload: { videoId } });
  }, [sendMessage]);

  // Said by the bar of a lost connection, and to a press that needs one.
  const lineDownText = isOnline ? `${t('app.reconnecting', 'Reconnecting')}...` : t('app.noInternet', 'No Internet Connection');

  const handleFetchSuggestions = useCallback((track) => {
    // Toggle if clicking same track
    if (similarOpenId === track.id) {
      setSimilar(null);
      return;
    }
    // The server enforces this too: a search is scarce, so it takes an account.
    if (!isSignedIn(user)) {
      setToast({ message: t(user ? 'errors.accountRequired' : 'errors.sessionNotReady'), type: 'error' });
      return;
    }
    // The bar only comes after a moment.
    if (!isConnected) {
      setToast({ message: lineDownText, type: 'error' });
      return;
    }

    if (import.meta.env.DEV) {
      console.log("[App] handleFetchSuggestions triggered for:", track.title);
    }
    setSimilar({ trackId: track.id, videoId: track.videoId, waiting: true });

    sendMessage({
      type: "FETCH_SUGGESTIONS",
      // videoId only — the server resolves title/artist from the room's own
      // tracks. Sending them from here would hand the caller both the cache key
      // and the search term.
      payload: { videoId: track.videoId }
    });
  }, [similarOpenId, user, isConnected, lineDownText, sendMessage, t]);





  const handleVote = (trackId, type) => {
    // The server enforces this too; checking here turns a rejected vote into an
    // explanation of the room's rule.
    if (!canParticipate(user, requireLogin)) {
      setToast({ message: t(user ? 'errors.loginRequired' : 'errors.sessionNotReady'), type: 'error' });
      return;
    }
    sendMessage({ type: "VOTE", payload: { trackId, voteType: type } });
    // In the iOS app the vote is also felt: one light tap, with the press.
    tapHaptic();
  };




  // The player shows what it previews: where the list was scrolled over it, the
  // page goes back to it. (Elsewhere a preview has a window of its own.)
  const handlePreviewTrack = useCallback((track) => {
    setIsLocallyPaused(true);
    setPreviewTrack(track);
    // A phone's browser plays nothing else, and never had its sound turned on:
    // the press asks to hear this. Where the browser wants a press in the
    // player itself for that, YouTube's own start button shows.
    if (isForcedVenueMode) setIsMuted(false);
    if (!playerInView) showPlayer();
  }, [playerInView, showPlayer, isForcedVenueMode]);



  const handleUpdateSettings = (settings) => {
    sendMessage({ type: "UPDATE_SETTINGS", payload: settings });
  };

  const handleStopPreview = useCallback(() => {
    askedRef.current = { at: Date.now(), entryId: currentTrackRef.current?.id };
    setPreviewTrack(null);
    setIsLocallyPaused(false);
    playerRef.current?.seekTo?.(progressRef.current);
  }, [progressRef]);

  // A guest's preview in an Apple room, once they have turned Apple content on.
  const applePreview = useApplePreview({
    track: isAppleRoom && !isOwner && appleConsent ? previewTrack : null,
    volume: isMuted ? 0 : volume / 100,
    onEnded: handleStopPreview,
    storefront: appleStorefront,
  });

  // Watch for Room Not Found Error, and for the owner having removed this
  // person or the operator having closed the channel: the server has already
  // taken them out. This room's, not the late answer for another one. Not
  // through `lastMessage`: the answer to a report they sent right before can
  // follow at once.
  useEffect(() => subscribe((message) => {
    if (message.type === "state" && roomKey(message.payload?.roomId) === roomKey(activeRoomId)) {
      // In the channel again: the owner let them back in, or it is open again.
      setRemovedFromRoom(false);
      setRoomClosed(false);
      return;
    }
    if (message.type !== "error" || (message.roomId && roomKey(message.roomId) !== roomKey(activeRoomId))) return;
    if (message.code === "ROOM_NOT_FOUND") setRoomNotFound(true);
    if (message.code === "REMOVED_FROM_ROOM" || message.code === "ROOM_CLOSED") {
      if (message.code === "ROOM_CLOSED") setRoomClosed(true);
      else setRemovedFromRoom(true);
      // What was open over the room is off the screen with it.
      setShowSuggest(false);
      setShowQRModal(false);
    }
  }), [subscribe, activeRoomId]);

  // Reset error when changing rooms
  useEffect(() => {
    setRoomNotFound(false);
    setRemovedFromRoom(false);
    setRoomClosed(false);
  }, [activeRoomId]);

  const trackShownAtRef = useRef(0);
  const currentEntryId = currentTrack?.id;
  useEffect(() => {
    trackShownAtRef.current = Date.now();
  }, [currentEntryId]);

  const handleDeleteSong = (trackId) => {
    sendMessage({ type: "DELETE_SONG", payload: { trackId } });
  };

  const handleSeek = (percentage) => {
    if (Date.now() - trackShownAtRef.current < SEEK_AFTER_CHANGE_MS) return;
    if (isAppleRoom) {
      // The room's length, as on the bar: the same click means the same
      // place on every device.
      const duration = currentTrack?.duration || apple.getDuration() || 0;
      if (!isOwner || !duration) return;
      const seconds = (percentage / 100) * duration;
      sendMessage({ type: "SEEK_TO", payload: seconds });
      // This device's player, if it plays the room; the device that does
      // follows the room's seek.
      apple.seek(seconds);
      // The bar goes there now; the server's answer says the same a moment later.
      progressRef.current = seconds;
      progressAtRef.current = Date.now();
      setProgress(percentage);
      return;
    }
    if (!playerRef.current) return;
    // The player does not know it before the song has loaded here, as in a
    // room that was paused when the page opened. And while the song waits for
    // the player to be in view, it still holds the one before.
    const duration = (tellsRoomTrack() && playerRef.current.getDuration?.()) || currentTrack?.duration;
    if (!duration) return;
    const seconds = (percentage / 100) * duration;
    if (isOwner) {
      sendMessage({ type: "SEEK_TO", payload: seconds });
      // The room is there now; the server's answer says the same a moment later.
      progressRef.current = seconds;
      progressAtRef.current = Date.now();
      // A song that waits loads where the room is by then, and the one before
      // it, which the player still holds, stays where it is.
      if (loadedEntryRef.current === OVER || afterAdRef.current) return;
      // Where the clock was seen to stand still, an advertisement can be on:
      // the video goes there after it (followRoom).
      if (clockRef.current.stood > 1000 && mayAdvertise()) return;
      // In a paused room it is no jump: until the room plays, the player
      // stands still, and that is no sign of a slow device (placeInRoom). A
      // seek leaves only a paused video still. One that is over here, or never
      // played, may start with it: it is cued at the new place.
      if (isPlaying || isLocallyPlaying) jumpTo(seconds);
      else if (playerRef.current.getPlayerState?.() === YouTubeState.PAUSED) playerRef.current.seekTo?.(seconds, true);
      else cueVideo({ videoId: currentTrack.videoId, startSeconds: seconds });
    }
  };

  if (removedFromRoom || roomClosed) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-page px-6 py-8 text-center text-ink">
        {/* The answer to a report that was on its way. */}
        {toast && !toast.refusal && <Toast shown={toast} message={toast.message} type={toast.type} onClose={closeToast} />}
        <h2 dir="auto" className="mb-2 text-2xl font-semibold">{t('safety.removedTitle')}</h2>
        <p dir="auto" className="mb-8 max-w-sm text-sm leading-relaxed text-ink-2">{roomClosed ? t('errors.roomClosed') : t('safety.removedBody')}</p>
        <div className="flex max-w-full flex-wrap justify-center gap-3">
          {/* Its songs can no longer be reported from here; the channel can,
              while it is open. */}
          {!roomClosed && (
            <button
              onClick={() => safety.openReport({ kind: "room", roomId: activeRoomId, name: serverState && !isStaleState ? activeChannel : null })}
              className="cv-btn cv-btn-quiet h-auto min-h-11 py-2"
            >
              <Flag size={18} className="flex-none" /> {t('safety.reportChannel')}
            </button>
          )}
          <button onClick={() => navigate("/")} className="cv-btn cv-btn-quiet h-auto min-h-11 py-2">
            <ArrowLeft size={18} className="flex-none" /> {t('app.goToLobby')}
          </button>
        </div>
      </div>
    );
  }

  if (roomNotFound) {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center p-4">
        <h2 className="max-w-full break-words text-3xl font-bold text-red-500 mb-4">{t('app.channelNotFound')}</h2>
        <p className="max-w-full break-words text-neutral-400 mb-8">{t('app.notFoundMessage', { roomId: activeRoomId })}</p>
        <button
          onClick={() => navigate("/")}
          className="px-6 py-3 rounded-full bg-neutral-800 hover:bg-neutral-700 text-white font-semibold transition-colors flex items-center gap-2"
        >
          <ArrowLeft size={20} /> {t('app.goToLobby')}
        </button>
      </div>
    );
  }

  // TOS Compliance: Window Size Blocker (Desktop only, if not blocked by mobile check)
  // Not over the programme page: it covers the player, which stands still
  // then, and a phone turned on its side while the host types in the page
  // must not take what they typed.
  if (isWindowTooSmall && !programmeOpen && !deviceDetection.isTV()) {
    return (
      <div className="flex flex-col h-screen w-full bg-black items-center justify-center p-6 text-center z-[100] relative overflow-hidden">
        <div className="absolute inset-0 bg-neutral-900/50" />
        <div className="relative z-10 max-w-sm space-y-6">
          <div className="mx-auto w-16 h-16 rounded-full bg-orange-500/10 flex items-center justify-center text-orange-500">
            <Maximize2 size={32} />
          </div>
          <h2 className="text-2xl font-bold text-white">{t('app.windowTooSmall')}</h2>
          <p className="text-neutral-400">
            {t('app.windowTooSmallMessage')}
          </p>
        </div>
      </div>
    );
  }



  // DEBUG OVERLAY (Temporary)
  // Ensure we can see what the phone thinks it is
  /*
  const showDebug = true; 
  if (showDebug) {
    return (
        <>
            <div style={{position:'fixed', top:0, left: 0, right:0, zIndex: 9999, background: 'rgba(255,0,0,0.8)', color: 'white', padding: '10px', fontSize: '10px', wordBreak: 'break-all'}}>
                UA: {userAgent} <br/>
                Android: {isAndroid.toString()} | TV: {isTV().toString()} | Wrapper: {isWrapper.toString()}
            </div>
            { 
               // Standard render below... 
            }
        </>
    )
  }
  */
  // actually, let's remove the previous react-based debug overlay to avoid confusion
  /* 
  const debugOverlay = ... 
  */



  // The viewer's own votes. The server marks them per recipient as `myVote` —
  // the full voters map is no longer broadcast, since it is keyed by Google
  // account id. (The old lookup here read voters[clientId], but clientId is a
  // browser-local UUID and never matched, so no highlight ever showed.)
  const userVotes = {};
  queue.forEach(track => {
    if (track.myVote) userVotes[track.id] = track.myVote;
  });
  if (currentTrack && currentTrack.myVote) {
    userVotes[currentTrack.id] = currentTrack.myVote;
  }

  // Above the loading screen (z-100): a protected channel opened by its link
  // has no room yet, and the prompt has to show over the placeholders.
  const passwordModalContent = showPasswordModal ? (
    <div className="fixed inset-0 z-[110] flex items-center justify-center overflow-y-auto overscroll-contain bg-black/90 backdrop-blur-md p-4 animate-in fade-in duration-200">
      <div className="my-auto bg-neutral-900 border border-neutral-800 rounded-2xl w-full max-w-sm p-6 shadow-2xl scale-100 animate-in zoom-in-95 duration-200">
        <div className="flex justify-between items-center gap-1 mb-6">
          <h3 className="min-w-0 text-xl font-bold text-white flex items-center gap-2 [overflow-wrap:anywhere]">
            <Lock size={20} className="shrink-0 text-orange-500" /> {t('app.privateChannel')}
          </h3>
          <button onClick={() => navigate('/')} className="shrink-0 text-neutral-500 hover:text-white transition-colors">
            <X size={24} />
          </button>
        </div>

        <div className="mb-4 text-neutral-400 text-sm">
          {t('app.lockedMessage')}
        </div>

        <form onSubmit={submitPasswordJoin} className="space-y-4">
          <div>
            <input
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder={t('lobby.passwordInputPlaceholder')}
              className={`w-full bg-[#050505] border ${passwordError && passwordError !== "retrying" ? 'border-red-500 focus:border-red-500' : 'border-neutral-800 focus:border-orange-500'} rounded-xl px-4 py-3 text-white focus:outline-none transition-colors`}
              autoFocus
            />
            {passwordError && (
              <div className={`${passwordError === "retrying" ? 'text-neutral-400' : 'text-red-500'} text-sm mt-2 font-medium animate-in slide-in-from-top-1`}>
                {passwordError === "wrong" ? t('lobby.wrongPassword') : passwordError === "retrying" ? t('app.retrying') : passwordError}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="cv-btn cv-btn-quiet min-h-12 flex-1"
            >
              {t('lobby.cancel')}
            </button>
            <button
              type="submit"
              className="cv-btn cv-btn-accent min-h-12 flex-1 font-semibold"
            >
              {t('app.unlock')}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null;

  if ((!serverState || isStaleState)) {
    return (
      <>
        <LoadingScreen isOnline={isOnline} isConnected={isConnected} reconnectAttempt={reconnectAttempt} onForceReconnect={forceReconnect} />
        {passwordModalContent}
      </>
    );
  }


  // NOTE: handleDeleteSong and handleSeek are now defined before the early return (see above)

  // SettingsView is rendered as a fixed overlay near the bottom of the JSX so the
  // YouTube IFrame stays mounted during settings navigation. Destroying and
  // recreating it on every settings open/close caused the iframe to come back
  // empty whenever a track changed during the brief reinit window.



  // The room on screen is old: the connection dropped (brief drops show
  // nothing), or it is back and the server asked us to join again in a moment.
  let connectionBar = null;
  if (showReconnectBanner) {
    connectionBar = (
      <StatusBar
        icon={WifiOff}
        busy={isOnline}
        action={reconnectAttempt > 3 ? (
          <StatusBarButton onClick={forceReconnect}>{t('app.retry', 'Retry')}</StatusBarButton>
        ) : null}
      >
        {lineDownText}
      </StatusBar>
    );
  } else if (passwordError === "retrying" && !showPasswordModal) {
    connectionBar = <StatusBar busy>{t('app.retrying')}</StatusBar>;
  }
  // The word to the owner whose sign-in ran out. It may stand for hours, so it
  // lies over nothing: cinema mode, without a header, does not show it.
  const signInBar = asksForSignIn && !signInBarClosed && !connectionBar ? (
    <StatusBar icon={CircleAlert} onClose={() => setSignInBarClosed(true)}>
      <span dir={textDirection(language)}>{t(waitsForSignIn ? 'programme.signedOutUnsaved' : 'app.signInExpired')}</span>
    </StatusBar>
  ) : null;

  // No video starts here. The page does not know why, and says so in a line
  // beside the player: nothing may lie over it, and the video may still come.
  // Not while nothing is to play, in a paused channel or with an empty list.
  const networkBar = doesNotStart && wantsPlay && !previewTrack && !throttleDismissed && !connectionBar ? (
    <StatusBar
      icon={WifiOff}
      action={<StatusBarButton onClick={() => window.location.reload()}>{t('player.ipBlockRetry')}</StatusBarButton>}
      onClose={() => { dismissThrottle(); setDoesNotStart(false); }}
    >
      {t('player.ipBlockMessage')}
    </StatusBar>
  ) : null;

  // No title plays, but the list has some: the next one is on its way (the
  // server asks YouTube about a stored video first). Placeholders stand for
  // it, not the words for an empty queue.
  const titleComes = !currentTrack && queue.length > 0 && !isAppleRoom;

  // The video stopped with its tab. Once per visit, and it goes by itself.
  const hiddenBar = hiddenNoteOpen && !connectionBar && !networkBar ? <HiddenPauseNote onClose={closeHiddenNote} /> : null;

  const cinemaBar = isCinemaMode ? connectionBar || networkBar || hiddenBar : null;

  // The suggest form: opened under the header, or docked at the bottom of a phone.
  const suggestForm = (docked) => (
    <SuggestSongForm
      onSongSuggested={handleSongSuggested}
      onShowSuggest={setShowSuggest}
      serverError={ofProgramme ? programmeRefusal(lastErrorCode) : lastError && refusalText(lastErrorCode, lastError)}
      serverMessage={lastMessage}
      isOwner={isOwner && ownerBypass}
      suggestionsEnabled={suggestionsEnabled}
      lock={queueLock}
      suggestionMode={suggestionMode}
      isConnected={isConnected}
      isAppleRoom={isAppleRoom}
      docked={docked}
      currentTrack={currentTrack}
      queueVideoIds={queueVideoIds}
    />
  );

  return (
    <ConsentContext.Provider value={roomConsent}>
    <div
      className={`group/room text-ink flex flex-col ${isCovered ? "cv-covered" : ""} ${isAnyPlaylistView ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-hidden bg-page pb-0" : (isPhoneLayout ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-y-auto overflow-x-hidden overscroll-y-contain bg-page" : (isBeside || (isQueueMinimized && !isCinemaMode)) ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-hidden bg-page" : "min-h-screen bg-page pb-32")}`}
      // On phones the room is exactly the visible part of the screen and its
      // parts share that height. Where the player view needs more than there
      // is (the player's 200 px in a window 400 px tall), it scrolls under the
      // header, the suggest bar at its end (cv-suggest-bar), instead of cutting
      // off the playback controls. Elsewhere the playback controls float over
      // the bottom edge and the room leaves them room, as it does everywhere
      // for the bar of a preview. A phone on its side has no status bar over
      // the page: the header's room for one (.is-mobile) goes to the list.
      style={isPhoneLayout
        ? { position: 'fixed', left: 0, right: 0, top: 'var(--vv-top, 0px)', height: 'var(--vv-height, 100dvh)', paddingBottom: isAnyPlaylistView ? 0 : `${previewBarHeight}px`, ...(isOnSide && { '--sat': 'max(env(safe-area-inset-top, 0px), 0.375rem)' }) }
        : (isCinemaMode || isAnyPlaylistView ? undefined : { paddingBottom: isQueueMinimized || isBeside ? `${belowVideo}px` : `max(8rem, ${belowVideo}px)` })}
    >
      {/* The room is there, the connection is not: one line under the header.
          Without a header (cinema mode) it lies at the top edge, and the video
          makes room for it, as for the one about the network. The programme
          page says so itself. */}
      {cinemaBar && !programmeOpen && (
        <div ref={setCinemaLine} className="fixed inset-x-0 top-0 z-[100] bg-page">{cinemaBar}</div>
      )}
      {!isCinemaMode && (
        <div ref={setHeaderBar} className={`${headerSticks ? "sticky top-0" : "relative"} ${headerSticks && !isAnyPlaylistView ? "animate-in fade-in duration-200 motion-reduce:animate-none" : ""} z-[55] bg-page/95 backdrop-blur-md border-b border-line group-data-[tight]/room:hidden`}>
          <Header
            showYouTubeAttribution={!isAppleRoom}
            logoRow={!logoInCard && !lowForLogo && !isOnSide}
            logoRowRef={setLogoRow}
            sideways={isOnSide}
            onGoHome={() => navigate("/")}
            onShowSuggest={setShowSuggest}
            user={user}
            onLoginSuccess={handleLoginSuccess}
            onLogout={handleLogout}
            isOwner={isOwner}
            showQRCode={showQRModal}
            onShowQRCode={setShowQRModal}
            showSettings={showSettings}
            onToggleSettings={() => {
              setShowSettings(!showSettings);
              if (!showSettings) setShowSuggest(false);
            }}
            onCloseSettings={() => setShowSettings(false)}
            mode={isAnyPlaylistView ? playlistActiveTab : "default"}
            onPlaylist={() => {
              if (isAnyPlaylistView) {
                setPlaylistActiveTab("playlist");
              } else {
                setLocalPlaylistView(true);
                setPlaylistActiveTab("playlist");
                setShowSettings(false);
                setShowSuggest(false);
              }
            }}
            onLibrary={() => {
              if (!isAnyPlaylistView) {
                setLocalPlaylistView(true);
                setShowSettings(false);
                setShowSuggest(false);
              }
              setPlaylistActiveTab("library");
            }}
            onSuggest={() => {
              setShowSuggest(prev => !prev);
              setShowSettings(false);
            }}
            onShare={() => {
              setShowQRModal(true);
              setShowSettings(false);
              setShowSuggest(false);
            }}
            onClosePlaylist={localPlaylistView ? () => {
              setLocalPlaylistView(false);
              setPlaylistActiveTab("playlist");
            } : null}
            showSuggest={showSuggest}
            suggestionsEnabled={suggestionsEnabled}
            suggestLock={queueLock}
            ownerBypass={ownerBypass}
            playlistViewMode={playlistViewMode && !keepsPlayer}
            onFullscreenOverlay={setHeaderOverlay}
            channelName={activeChannel}
            hasPlayerView={!isVenueMode}
            onMore={() => safety.openRoomMenu({ roomId: activeRoomId, name: activeChannel, isOwner })}
            waitingRequests={requestsWait && !requestsFit ? pendingSuggestions.length : 0}
          />
          {connectionBar}
          {networkBar}
          {hiddenBar}
          {signInBar}
          {isOwner && lobbyNotice && closedNotice !== JSON.stringify(lobbyNotice) && (
            <StatusBar action={<StatusBarButton onClick={() => setClosedNotice(JSON.stringify(lobbyNotice))}>{t('header.close')}</StatusBarButton>}>
              <span dir="auto" className="cv-bidi">{lobbyNoticeText(activeChannel, lobbyNotice, t)}</span>
            </StatusBar>
          )}
          {showSuggest && !isPhoneLayout && !queueLock && (
            <div className="px-4 pb-3">
              {suggestForm(false)}
            </div>
          )}
        </div>
      )}

      {requestsShow && (() => {
        const PendingRequests = pendingRequestsExports?.PendingRequests;
        return PendingRequests ? (
          <PendingRequests
            cardRef={setRequestsCard}
            bottom={requestsBottom}
            videoTop={isAnyPlaylistView || listBeside ? null : headerHeight}
            column={listBeside ? columnWidth(windowWidth) : null}
            logo={logoInCard}
            requests={pendingSuggestions}
            onApprove={handleApproveSuggestion}
            onReject={handleRejectSuggestion}
            onBan={handleBanSuggestion}
            onPreview={isAppleRoom ? undefined : handlePreviewTrack}
            onClose={() => setClosedRequests(new Set(pendingSuggestions.map((track) => track.id)))}
          />
        ) : null;
      })()}

      {showPendingPage && (() => {
        const PendingRequestsPage = pendingRequestsExports?.PendingRequestsPage;
        return PendingRequestsPage ? (
          <PendingRequestsPage
            requests={pendingSuggestions}
            onApprove={handleApproveSuggestion}
            onReject={handleRejectSuggestion}
            onBan={handleBanSuggestion}
            onManageBanned={() => setShowBannedPage(true)}
            onPreview={isAppleRoom ? undefined : handlePreviewTrack}
            onClose={() => setShowPendingPage(false)}
            showYouTubeAttribution={!isAppleRoom}
          />
        ) : null;
      })()}

      {showPendingPage && previewTrack && (
        <div className={`fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center px-8 animate-fadeIn ${isCinemaMode ? "pb-20 pt-4" : "pb-24 pt-20"}`}>
          {/* Square corners: round ones would cut off the player's own. */}
          <div className="w-full max-w-5xl aspect-video max-h-full min-h-[200px] bg-black shadow-2xl ring-1 ring-white/10 relative">
            <PlayerErrorBoundary>
              {hasConsent ? (
                playbackError ? (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-neutral-900 text-center p-6 space-y-4">
                    <div className="w-12 h-12 rounded-full bg-neutral-800 flex items-center justify-center text-neutral-400">
                      <AlertTriangle size={24} />
                    </div>
                    <div>
                      <p className="text-white font-medium mb-1">
                        {playbackError === 100 ? t('player.errorNotFound') : (playbackError === 101 || playbackError === 150 ? t('player.errorRestricted') : t('player.errorGeneric'))}
                      </p>
                    </div>
                  </div>
                ) : (
                  <Player
                    key={playerNumber}
                    playerContainerRef={playerContainerRef}
                  />
                )
              ) : (CookieBlockedPlaceholderComponent ? <CookieBlockedPlaceholderComponent /> : <div className="w-full h-full flex items-center justify-center bg-black"><Spinner /></div>)}
            </PlayerErrorBoundary>
          </div>
        </div>
      )}

      {showBannedPage && (
        <BannedVideosPage
          bannedVideos={bannedVideos}
          onUnban={handleUnbanSong}
          onClose={() => setShowBannedPage(false)}
          showYouTubeAttribution={!isAppleRoom}
        />
      )}

      {programmeOpen && (
        <ProgrammePage
          programme={programme}
          roomId={roomId}
          onSave={programmeSaves.save}
          onFindOther={findOtherVersion}
          onItsWay={() => waitingRoomChange("PROGRAMME_SAVE")?.payload ?? null}
          // A save the room took and replaced since went in: the editor goes
          // on from the newer plan the room shows (useProgrammeDraft).
          replaced={(save) => save.id !== programme?.id && roomTookSave(save.id)}
          unanswered={roomChangeWaits}
          // A stop or delete names its block: one that waits out a dead
          // connection must not hit a block planned meanwhile.
          onStop={() => sendMessage({ type: "PROGRAMME_STOP", payload: programmeSaves.target("PROGRAMME_STOP") })}
          onDelete={() => sendMessage({ type: "PROGRAMME_DELETE", payload: programmeSaves.target("PROGRAMME_DELETE") })}
          kept={unsavedProgramme}
          onClose={closeProgrammePage}
          openedFrom={programmeOpener}
          errorCode={typeof lastErrorCode === 'string' && lastErrorCode.startsWith('PROGRAMME_') ? lastErrorCode : null}
          errorAt={lastErrorTimestamp}
          isConnected={isConnected}
        />
      )}



      {/* The player and the room's list: one under the other, or side by side
          on a wide window. Always there, so that the player keeps its place in
          the page when the window changes: a new parent loads YouTube again. */}
      <div className={isBeside ? "flex min-h-0 flex-1" : "contents"}>
      <div
        ref={setPlayerArea}
        className={isCinemaMode
          ? "fixed inset-0 z-40 bg-black"
          : (isAnyPlaylistView
            ? "flex-1 w-full relative group min-h-0"
            : `relative group ${previewTrack ? "min-w-[204px] min-h-[204px]" : "min-w-[200px] min-h-[200px]"} bg-black ${isBeside ? "flex-1" : `w-full ${isQueueMinimized ? "flex-1 min-h-0" : "cv-above-list h-[min(56.25vw,60vh)] flex-[1_0_auto]"}`}`
          )
        }
        style={isCinemaMode
          ? { top: `${cinemaLineHeight}px`, bottom: `${controlsVisible || messageShown || previewTrack ? cinemaBarHeight : CINEMA_EDGE}px` }
          : { ...videoRoom, scrollMarginTop: `${headerHeight}px` }}
      >
        {/* A preview is framed in the brand's orange; green belongs to the
            title that plays in the channel. The player ends inside the frame. */}
        {previewTrack && <div className="absolute inset-0 z-20 box-border border-2 border-accent/70 pointer-events-none"></div>}
        {/* The owner's Apple player stays mounted in every view and is only
            hidden: MusicKit's video lives in its container, and a video taken
            out of the page stops (Playlist, Library, requests; 14.11.2026). */}
        {appleHostEnabled && (
          <div className={!isAnyPlaylistView && !showPendingPage && !showBannedPage ? "absolute inset-0" : "hidden"}>
            <PlayerErrorBoundary>
              <AppleMusicHostPlayer
                apple={apple}
                currentTrack={currentTrack}
                // Playing again loads the track afresh (useAppleMusicHost).
                onRetry={() => sendMessage({ type: "PLAY_PAUSE", payload: true })}
              />
            </PlayerErrorBoundary>
          </div>
        )}
        {isAnyPlaylistView ? (
          /* Venue Mode: Only Playlist View */
          <div className="w-full h-full flex flex-col overflow-hidden">
            {isAppleRoom && !appleConsent && <AppleContentNotice onAccept={giveAppleConsent} />}
            {/* An owner on a phone: nothing plays here, and nothing said so. */}
            {isAppleRoom && isOwner && isForcedVenueMode && (
              <StatusBar icon={Monitor}>{t('appleMusic.playsOnComputer')}</StatusBar>
            )}
            {isAppleRoom && waitingForHost && !(isOwner && isForcedVenueMode) && (
              <StatusBar icon={CirclePause}>{t('appleMusic.waitingForHost')}</StatusBar>
            )}
            <div className="flex-1 min-h-0 overflow-hidden">
            <PlaylistView
              history={history}
              currentTrack={currentTrack}
              queue={queue} // Pass full queue
              user={user}
              onVote={handleVote}
              votes={userVotes} // Pass userVotes map
              isOwner={isOwner}
              // Playback Props
              progress={progress}
              volume={volume}
              isMuted={isMuted}
              activeChannel={activeChannel}
              onMuteToggle={handleMuteToggle}
              onVolumeChange={handleVolumeChange}
              votesEnabled={serverState?.votesEnabled ?? true}
              onPreview={prelistenEnabled ? handlePreviewTrack : null}
              onDelete={isOwner ? handleDeleteSong : null}
              onRecommend={isAppleRoom ? undefined : handleFetchSuggestions} // Passed handler
              onAdd={addToQueue}
              // Suggestions Props
              activeSuggestionId={similarOpenId}
              suggestions={similar?.videos}
              isFetchingSuggestions={similar?.waiting}
              queueVideoIds={queueVideoIds}
              disableFloatingUI={!!previewTrack || programmeOpen}
              onLibraryDelete={isOwner ? handleRemoveFromLibrary : undefined}
              activeTab={playlistActiveTab}
              appFooterPresent={showAppFooter}
              programme={programme}
              block={block}
              onEditProgramme={editProgramme}
              provider={isAppleRoom ? "apple" : "youtube"}
              showsPlayer={!isVenueMode}
            />
            </div>
            {showAppFooter && <AppPromoFooter />}
            {isAppleRoom ? (
              prelistenEnabled && (
                <ApplePreviewOverlay
                  track={previewTrack}
                  preview={applePreview}
                  consent={appleConsent}
                  onAccept={giveAppleConsent}
                  isCinemaMode={isCinemaMode}
                />
              )
            ) : previewTrack && !showPendingPage && ( // The requests' page shows the preview itself.
              <PrelistenOverlay
                hasConsent={hasConsent}
                playbackError={playbackError}
                playerContainerRef={playerContainerRef}
                playerNumber={playerNumber}
                isCinemaMode={isCinemaMode}
                above={headerHeight + cinemaLineHeight}
                below={previewBarHeight - barLower}
                t={t}
              />
            )}
          </div>
        ) : (
          /* Standard Mode (an Apple room's owner gets the player mounted above) */
          <>
            {!showPendingPage && !showBannedPage && !isAppleRoom && (
              <div className={previewTrack ? "absolute inset-0.5" : "absolute inset-0"}>
                {!playerConsent ? (
                  // Whether the channel plays YouTube at all is in its first state.
                  !serverState ? null : CookieBlockedPlaceholderComponent ? <CookieBlockedPlaceholderComponent /> : <div className="w-full h-full flex items-center justify-center bg-black"><Spinner /></div>
                ) : (
                  <>
                    <div style={{ display: (currentTrack || previewTrack) ? 'block' : 'none', width: '100%', height: '100%' }}>
                      <PlayerErrorBoundary>
                        {playbackError ? (
                          <div className="w-full h-full flex flex-col items-center justify-center bg-neutral-900 text-center p-6 space-y-4">
                            <div className="w-12 h-12 rounded-full bg-neutral-800 flex items-center justify-center text-neutral-400">
                              <AlertTriangle size={24} />
                            </div>
                            <div>
                              <p className="text-white font-medium mb-1">
                                {playbackError === 100 ? t('player.errorNotFound') : (playbackError === 101 || playbackError === 150 ? t('player.errorRestricted') : t('player.errorGeneric'))}
                              </p>
                            </div>
                          </div>
                        ) : (
                          <Player
                            key={playerNumber}
                            playerContainerRef={playerContainerRef}
                          />
                        )}
                      </PlayerErrorBoundary>
                    </div>
                    {!(currentTrack || previewTrack) && <div className="flex h-full w-full items-center justify-center text-ink-2 bg-card">{titleComes ? <Skeleton className="h-4 w-40 max-w-[60%]" /> : t('playlist.queueEmpty')}</div>}
                  </>
                )}
              </div>
            )}

          </>
        )}
      </div>

      {!isAnyPlaylistView && !isCinemaMode && (
        // The open list is as high as what it holds. On a phone it scrolls in
        // the room it gets; on a computer the page scrolls once it is longer.
        // Beside the video it is a column as high as the room that scrolls by
        // itself, so the video stays in sight.
        <div
          className={`min-h-0 ${isBeside
            ? (isQueueMinimized ? "hidden" : "custom-scrollbar flex-none overflow-y-auto overscroll-contain border-l border-line")
            : isQueueMinimized ? "flex-none" : isPhoneLayout ? "flex-[0_1_auto] overflow-y-auto overscroll-contain pb-4" : "flex-none pb-4"}`}
          style={isBeside ? { width: `${columnWidth(windowWidth)}px` } : undefined}
        >
          <Queue
            tracks={queue}
            currentTrack={currentTrack}
            expandedTrackId={expandedTrackId}
            votes={userVotes}
            onVote={handleVote}
            onToggleExpand={(trackId) => setExpandedTrackId(prev => prev === trackId ? null : trackId)}
            isMinimized={isQueueMinimized}
            onPreview={prelistenEnabled ? handlePreviewTrack : null}
            votesEnabled={serverState?.votesEnabled ?? true}
            onDelete={isOwner ? handleDeleteSong : null}
            isOwner={isOwner}
            onRecommend={isAppleRoom ? undefined : handleFetchSuggestions}
            onAdd={addToQueue}
            activeSuggestionId={similarOpenId}
            suggestions={similar?.videos}
            isFetchingSuggestions={similar?.waiting}
            queueVideoIds={queueVideoIds}
            programme={programme}
            block={block}
            onEditProgramme={editProgramme}
            layout={isPhoneLayout ? "phone" : isBeside ? "beside" : "below"}
            provider={isAppleRoom ? "apple" : "youtube"}
          />
        </div>
      )}
      </div>

      {
        previewTrack ? (
          // The bar of a preview: a quiet surface, the word "Preview" in
          // orange before the title, and the way back as the one orange button.
          // The programme page covers the player and stops the preview: the bar
          // comes back with it.
          !programmeOpen && <div ref={setPreviewBar} inert={isBarGone} style={barLower ? { bottom: `${-barLower}px` } : undefined} className="fixed bottom-0 left-0 z-[80] flex w-full select-none items-center justify-between gap-3 border-t border-line bg-card px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] pt-2 sm:px-6 sm:pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pt-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <button
                onClick={handleStopPreview}
                className="cv-btn cv-btn-accent cv-hit h-10 flex-none rounded-full px-4 font-semibold shadow-[0_6px_18px_-6px_rgb(249_115_22/0.7)] max-sm:w-10 max-sm:px-0"
                title={t('app.backToRadio')}
                aria-label={t('app.backToRadio')}
              >
                <ArrowLeft size={18} aria-hidden="true" />
                <span className="max-sm:hidden">{t('app.backToRadio')}</span>
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="flex-none text-xs font-semibold text-accent">{t('track.preview')}</span>
                  {previewTrack.title ? (
                    <h3 dir="auto" className="cv-bidi truncate text-sm font-semibold leading-tight text-ink sm:text-base">{previewTrack.title}</h3>
                  ) : (
                    <Skeleton className="h-4 w-32 max-w-full" />
                  )}
                </div>
                {previewTrack.artist ? (
                  <p dir="auto" className="cv-bidi truncate text-xs text-ink-2 sm:text-sm">{previewTrack.artist}</p>
                ) : (
                  <Skeleton className="mt-1 h-3 w-20 max-w-full" />
                )}
              </div>
            </div>
            {showPreviewMute && (
              <div className="flex flex-none items-center gap-1 text-ink-2 sm:gap-2">
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    handleMuteToggle();
                  }}
                  aria-label={isMuted ? t('playlist.unmute') : t('playlist.mute')}
                  title={isMuted ? t('playlist.unmute') : t('playlist.mute')}
                  className="cv-hit flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-150 hover:bg-raised hover:text-ink"
                >
                  {isMuted ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
                </button>
                {showPreviewSlider && (
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    value={volume}
                    onChange={handleVolumeChange}
                    aria-label={t('playlist.volume')}
                    className={`w-24 accent-accent ${isMuted ? "opacity-50" : ""}`}
                    onClick={(event) => event.stopPropagation()}
                  />
                )}
              </div>
            )}
          </div>
        ) : (
          !isAnyPlaylistView && !showPendingPage && !programmeOpen && (playerConsent || hasAgreed) && (
            // Without YouTube (App.jsx) nothing plays here: the bar still says
            // what is on and opens the list. Of its buttons for the player only
            // the host's Play and Pause stay, which are for the whole channel;
            // in a running block they are for this device alone.
            <PlaybackControls
              isPlaying={showsPause}
              onPlayPause={playerConsent || (isOwner && !programmeEntry) ? handlePlayPause : undefined}
              progress={progress}
              currentTrack={currentTrack}
              activeChannel={activeChannel}
              isMuted={isMuted}
              onMuteToggle={handleMuteToggle}
              volume={volume}
              onVolumeChange={handleVolumeChange}
              isQueueMinimized={isQueueMinimized}
              onQueueToggle={() => setIsQueueMinimized(prev => !prev)}
              upcomingCount={upcomingCount}
              isCinemaMode={isCinemaMode}
              onToggleCinemaMode={playerConsent || isCinemaMode ? () => setIsCinemaMode(!isCinemaMode) : undefined}
              onVisibilityChange={handleVisibilityChange}
              isOwner={isOwner}
              // A running block goes by the clock: nobody moves its position.
              onSeek={playerConsent && !programmeEntry ? handleSeek : undefined}
              onHeightChange={handleControlsHeightChange}
              room={roomForControls}
              lower={barLower}
              isGone={isBarGone}
              canShowControls={canShowControls}
              // A block waits for this device's Play: the bar stays shown.
              stayShown={needsSwitchOn}
              edge={CINEMA_EDGE}
              showYouTubeAttribution={!isAppleRoom}
              // The bar is what is always next to the player: it opens the
              // note about the shared playback, and says that the next title
              // waits for a player that was scrolled away.
              syncNote={!isAppleRoom && playerConsent}
              syncCalls={syncCalls}
              inProgramme={!!programmeEntry}
              titleComes={titleComes}
              notice={awaitsView ? <OutOfViewNote onShowPlayer={showPlayer} /> : null}
              docked={isPhoneLayout}
              showVolume={showVolume && playerConsent}
            />
          )
        )
      }
      {/* Phones: the suggest field, always at the bottom and within reach of
          the thumb. A preview's own bar takes the bottom edge meanwhile.
          On a phone's side YouTube's logo stands at the end of the field's
          row, at the height of the field: the header's one row has no room
          for it, and a row of its own would take a row of the list. */}
      {isPhoneLayout && (
        <div
          ref={setBottomBar}
          className={`cv-suggest-bar sticky bottom-0 flex-none z-[55] border-t border-line bg-page/95 px-3 pt-2 backdrop-blur-md ${previewTrack ? "hidden" : ""} ${isOnSide ? "grid grid-cols-[minmax(0,1fr)_auto]" : ""}`}
          style={{ paddingBottom: 'calc(0.5rem + var(--bar-safe-bottom, var(--sab)))' }}
        >
          {suggestForm(true)}
          {isOnSide && !isAppleRoom && (
            <div className="-me-3 ms-3 flex h-11 items-center">
              <YouTubeLogo />
            </div>
          )}
        </div>
      )}
      {/* The settings cover a notice, and its time runs in a hidden tab too. */}
      {toast && !(toast.refusal && (showSettings || !pageVisible)) && (
        <Toast
          shown={toast}
          message={toast.refusal ? programmeRefusal(toast.refusal) : toast.message}
          type={toast.type}
          duration={toast.duration}
          onClose={closeToast}
        />
      )}
      {/* A rejoin turned away after a reconnect: the room on screen is old. */}
      {passwordModalContent}
      {showSettings && (
        <div className="fixed inset-0 z-[200] w-full h-screen bg-[#1a1a1a] text-white overflow-hidden">
          <SettingsView
            onClose={() => setShowSettings(false)}
            onShowRemoved={safety.openRemoved}
            isAppleRoom={isAppleRoom}
            pendingCount={pendingSuggestions.length}
            suggestionMode={suggestionMode}
            onManageRequests={() => {
              setShowPendingPage(true);
              setShowSettings(false);
            }}
            onOpenProgramme={programmeAvailable ? () => openProgramme(null) : undefined}
            onUpdateSettings={handleUpdateSettings}
            suggestionsEnabled={suggestionsEnabled}
            autoApproveKnown={autoApproveKnown}
            musicOnly={musicOnly}
            maxDuration={maxDuration}
            maxQueueSize={maxQueueSize}
            duplicateCooldown={duplicateCooldown}
            smartQueue={smartQueue}
            autoRefill={autoRefill}
            requireLogin={requireLogin}
            playlistViewMode={playlistViewMode}
            allowPrelisten={allowPrelisten}
            votesEnabled={serverState?.votesEnabled ?? true}
            ownerBypass={ownerBypass}
            ownerQueueBypass={serverState?.ownerQueueBypass}
            ownerPopups={ownerPopups}
            onDeleteChannel={handleDeleteChannel}
            captionsEnabled={captionsEnabled}
            isConnected={isConnected}
            onFullscreenOverlay={setSettingsOverlay}
          />
        </div>
      )}

      {/* TV Unmute Overlay - only when video is visible (not in playlist-only view) */}
      {tvUnmuteVisible && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <button
            onClick={() => {
              handleMuteToggle();
              const isEffectivelyPlaying = (isPlaying || isLocallyPlaying) && !isLocallyPaused;
              if (!isEffectivelyPlaying) {
                handlePlayPause();
              }
            }}
            className="group relative bg-gradient-to-r from-orange-500 to-orange-600 text-white rounded-full px-12 py-6 text-3xl font-bold flex items-center gap-6 shadow-2xl hover:from-orange-400 hover:to-orange-500 active:scale-[0.97] transition-transform duration-150 ease-cv"
          >
            <div className="absolute inset-0 rounded-full bg-white/10 opacity-0 group-hover:opacity-100 transition-opacity" />
            <VolumeX size={48} />
            {t('app.tapToUnmute')}
          </button>
        </div>
      )}

    </div>
    </ConsentContext.Provider>
  );
}
export default RoomBody;
