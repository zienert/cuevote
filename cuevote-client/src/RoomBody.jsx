// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } from "react";
import { isIOSApp, keepScreenAwake, tapHaptic } from "./utils/nativeBridge";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { deviceDetection } from './utils/deviceDetection';
import { Volume2, VolumeX, ArrowLeft, Flag, Lock, X, Maximize2, WifiOff, RefreshCw, AlertTriangle, CircleAlert, CirclePause, Monitor } from "lucide-react";
import { Consent } from './contexts/ConsentContext';
import { ConsentContext } from './contexts/ConsentContextValue.js';
import { Language } from './contexts/LanguageContext';
import { Header } from "./components/Header";
import { SuggestSongForm } from "./components/SuggestSongForm";
import { Player } from "./components/Player";
import { AppleMusicHostPlayer } from "./components/AppleMusicHostPlayer";
import { AppleContentNotice } from "./components/AppleContentNotice";
import { ApplePreviewOverlay } from "./components/ApplePreviewOverlay";
import { StatusBar, StatusBarButton } from "./components/PlayerStatus";
import { useAppleMusicHost } from "./hooks/useAppleMusicHost";
import { AWAY_S, NEW_DEVICE, placeInRoom, roomPositionNow, sentTo } from "./utils/roomPosition";
import { isKeyboardUp, isTyping } from "./utils/keyboard";
import { remToPx } from "./utils/remToPx";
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
import { useShareChannel } from "./hooks/useShareChannel";
import { forgetSharedVideo, useSharedVideo } from "./hooks/useSharedVideo";

import PlayerErrorBoundary from "./components/PlayerErrorBoundary.jsx";
import { Spinner } from "./components/Spinner";
import { Toast } from "./components/Toast";
import { LoadingScreen } from "./components/LoadingScreen";
import { leaveSheets, useSheetHistory } from "./hooks/useSheetHistory";
import { useElementHeight } from "./hooks/useElementHeight";
import { useMessageShown } from "./hooks/useMessagePlace";


// Where the player's frame comes from. In the iOS app that is YouTube's
// privacy-enhanced mode: ads are not personalized there, and what somebody
// watches is not used for personalized ads elsewhere. For those the app would
// have to ask first (App Store Review Guideline 5.1.2, App Tracking
// Transparency). The consent card says so too (ConsentParts).
const PLAYER_HOST = isIOSApp() ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';

const YouTubeState = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
};

// What the player holds once its video is over for the room, while the entry
// that comes next waits for the player to be in view (see loadedEntryRef).
const OVER = 'over';

// "Stuck while supposed to be playing" deadline. If the server says playback
// is on but no PLAYING event has fired for this long, we escalate. Tuned to
// be longer than any reasonable buffering / first-load on a slow network so
// healthy-but-slow sessions don't trip it. The detector polls every 2s and
// self-refreshes the anchor whenever it observes the player IS playing, so
// during normal playback the anchor stays fresh and the deadline never
// triggers — it only fires when the player genuinely never reaches PLAYING.
const STUCK_DEADLINE_MS = 15 * 1000;

// A player that loads for this long is started again, and each further try
// gets a little more: on a slow network a load takes seconds, and begun again
// too early each time, it would never end. After an outage nothing comes of
// the old load, so the next try must not wait until the room has moved on.
const STALLED_AFTER_MS = 10 * 1000;
const STALLED_AGAIN_AFTER_MS = 15 * 1000;
// A player that failed is started again at once, and then after this long.
const FAILED_AGAIN_AFTER_MS = 3 * 1000;
// Past the limit of tries the waits grow: another device may play the song to
// its end, and until then this one must not ask YouTube every few seconds.
const patience = (failed, tries, limit) => {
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
  useShareChannel({ roomId: activeRoomId, name: activeChannel, isIn: inThisRoom });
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
  // Prelisten streams audio through the YT player. Disable it ONLY in forced
  // Venue Mode (mobile browser + app not running) — unreliable there and outside
  // the browser feature set we advertise. Configured venue mode keeps prelisten.
  // In Apple rooms guests prelisten with Apple's previews through MusicKit, on
  // phones too: Apple allows previews in any browser. The owner cannot,
  // MusicKit on their device already plays the room.
  const prelistenEnabled = allowPrelisten && (isAppleRoom ? !isOwner : !isForcedVenueMode);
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
  // Its comparison (video, prelisten, hosting only in the app) describes YouTube
  // channels; in an Apple channel guests prelisten in the browser and the app
  // adds nothing, so the footer stays off there.
  const showAppFooter = deviceDetection.isAndroid() && !deviceDetection.isNativeApp() && !isAppleRoom;
  // TV always defaults to Fullscreen (CinemaMode), unless manually exited
  const isAnyPlaylistView = isVenueMode || localPlaylistView;

  const [isCinemaMode, setIsCinemaMode] = useState(() => {
    if (typeof window === 'undefined') return false;
    return deviceDetection.isTV() || ((deviceDetection.isMobile() && !deviceDetection.isTablet()) && window.matchMedia("(orientation: landscape)").matches);
  });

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

  // Suggestion state (must be declared before effects that use it)
  const [manualSuggestions, setManualSuggestions] = useState([]);
  const [activeSuggestionId, setActiveSuggestionId] = useState(null);
  const [isFetchingSuggestions, setIsFetchingSuggestions] = useState(false);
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

  // Handle manual suggestion results from server
  useEffect(() => {
    if (!lastMessage || lastMessage.type !== "SUGGESTION_RESULT") return;
    if (!activeSuggestionId) return; // Ignore if no suggestion panel is open

    const suggestions = lastMessage.payload?.suggestions || [];
    setManualSuggestions(suggestions);
    setIsFetchingSuggestions(false);
  }, [lastMessage, activeSuggestionId]);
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
  // share dialog sits in the header, which a phone turned on its side does not
  // show: there it waits, without an entry that Back would close unseen.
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
  const [previewTrack, setPreviewTrack] = useState(null);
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
  const [ipBlockDetected, setIpBlockDetected] = useState(null); // What could not play: a 'song' or an 'entry'.
  const [roomNotFound, setRoomNotFound] = useState(false);
  const [removedFromRoom, setRemovedFromRoom] = useState(false);
  const [roomClosed, setRoomClosed] = useState(false);
  // The lobby notice that was closed here: another one shows again.
  const [closedNotice, setClosedNotice] = useState(null);
  const [controlsVisible, setControlsVisible] = useState(true); // Track footer visibility
  const [isWindowTooSmall, setIsWindowTooSmall] = useState(false);

  // Monitor Window Size for TOS Compliance & Reactive Layout
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);

  useEffect(() => {
    const handleResize = () => {
      // Above an open keyboard a small phone would count as too small, and the
      // field being typed into would go.
      if (isKeyboardUp()) return;
      setWindowHeight(window.innerHeight);
      setWindowWidth(window.innerWidth);

      let tooSmall = false;
      if (isCinemaMode) {
        // Strict TOS Minimum in Cinema Mode (200x200)
        tooSmall = window.innerWidth < 200 || window.innerHeight < 200;
      } else {
        // Standard UI minimum (280x400): the room's phone layout is built
        // and checked down to this size (the header, the tabs, the rows and
        // the bars wrap or shrink instead of leaving the screen). A phone with
        // a large display size is that narrow, and nobody can widen it. The
        // player keeps its 200x200.
        tooSmall = window.innerWidth < 280 || window.innerHeight < 400;
      }
      setIsWindowTooSmall(tooSmall);
    };

    // Check initially
    handleResize();

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isCinemaMode]);

  // Mobile Auto-Fullscreen on Landscape
  useEffect(() => {
    // Only apply to Smartphones (Mobile but not Tablet)
    if (!deviceDetection.isMobile() || deviceDetection.isTablet()) return;

    const mediaQuery = window.matchMedia("(orientation: landscape)");

    // Above an open keyboard a small phone matches landscape, too.
    const inLandscape = () => mediaQuery.matches && !isKeyboardUp();

    // Check initially
    let isLandscape = inLandscape();
    if (isLandscape && !isCinemaMode) {
      setIsCinemaMode(true);
    }

    // Auto-Enter Cinema Mode in Landscape, Auto-Exit in Portrait
    const handleTurn = () => {
      if (inLandscape() === isLandscape) return;
      isLandscape = !isLandscape;
      setIsCinemaMode(isLandscape);
    };

    mediaQuery.addEventListener("change", handleTurn);
    // Turned with the keyboard open, the query matches before and after.
    window.addEventListener("resize", handleTurn);
    return () => {
      mediaQuery.removeEventListener("change", handleTurn);
      window.removeEventListener("resize", handleTurn);
    };
  }, [isCinemaMode]);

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
  useLayoutEffect(() => {
    if (!playerArea) return undefined;
    const root = document.documentElement;
    root.dataset.message = headerHeight ? 'header' : 'footer';
    root.style.setProperty('--message-room', `${headerHeight || (isCinemaMode ? cinemaBarHeight : bottomBarHeight)}px`);
    return () => {
      delete root.dataset.message;
      root.style.removeProperty('--message-room');
    };
  }, [playerArea, headerHeight, isCinemaMode, cinemaBarHeight, bottomBarHeight]);

  // Nor does the card with the requests that wait (PendingRequests.jsx) lie over
  // the video, or behind the playback controls: it stands 6rem above the bottom
  // edge, or above a phone's bar there, and half a rem above controls that are
  // higher than usual (the reason for another version open, large text). The
  // video ends half a rem above the card. Beside the video it stands in the
  // list's column. One size, requestsBottom, for all that follows.
  const belowVideo = previewTrack ? previewBarHeight : controlsHeight;
  // The suggest field opens under the header, and an answer in it makes the
  // header higher still. Where a low window then has too little room for the
  // header, the video's 200 px and that bar, the bar lies lower by what is
  // missing, until the field closes. The preview of an Apple channel over the
  // playlist is no YouTube player: its bar stays.
  const barMissing = showSuggest && !isPhoneLayout && !isCinemaMode && !(isAppleRoom && isAnyPlaylistView)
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
  const requestsFit = isAnyPlaylistView || (requestsWait && windowHeight - headerHeight - (listBeside ? 0 : 200) - bottomBarHeight >= requestsBottom + remToPx(9.25));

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
    && playerRef.current?.getVideoData?.()?.video_id === track.videoId, []);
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
  const jumpTo = useCallback((seconds) => {
    placeInRoomRef.current = sentTo(placeInRoomRef.current, seconds, true);
    playerRef.current?.seekTo?.(seconds, true);
  }, []);
  const pausePlayer = useCallback(() => {
    // What stood still is behind for that, not for a slow jump.
    placeInRoomRef.current = { ...placeInRoomRef.current, from: null };
    callPlayer('pauseVideo');
  }, [callPlayer]);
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
    playerRef.current?.unMute?.();
    playerRef.current?.setVolume?.(volumeRef.current);
    if (!roomPlayed) endPauseRef.current();
  }, [viewerPlays, volumeRef, endPauseRef]);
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
  const giveVideo = useCallback((method, video, start, tries = 2) => {
    clearTimeout(givenRef.current?.doubt);
    givenRef.current = { method, video, start, tries, videoId: video.videoId ?? video, answered: false };
    if (method === 'loadVideoById') loadRef.current = { since: Date.now(), failed: false };
    callPlayer(method, video, start);
  }, [callPlayer]);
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
    holdEntry(null);
  }, [holdEntry]);
  // Whether the player's news are about the room's track. With two changes close
  // together, the first song can still start after the second was given. While
  // a block's entry waits to load (out of view), the one before may still play.
  const tellsRoomTrack = useCallback(() => {
    const track = currentTrackRef.current;
    if (previewTrackRef.current) return false;
    if (isProgrammeEntry(track)) return entryLoaded(track);
    const videoId = playerRef.current?.getVideoData?.()?.video_id;
    return !videoId || videoId === track?.videoId;
  }, [entryLoaded]);

  // YouTube, Required Minimum Functionality, "Autoplay and scripted
  // playbacks": a script may start a video only while more than half of the
  // player is in view. A block's next entry is such a start, so it waits
  // while the page is hidden or the player scrolled away, and loads at the
  // block's position once the player is back.
  const [playerInView, setPlayerInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const onVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility(); // It can have changed since the first look.
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    if (!playerArea || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      // Several changes can come at once, oldest first: the last one is now.
      (entries) => setPlayerInView(entries[entries.length - 1].intersectionRatio > 0.5),
      { threshold: [0, 0.25, 0.5, 0.51, 0.75, 1] }
    );
    observer.observe(playerArea);
    return () => observer.disconnect();
  }, [playerArea]);
  const playerVisible = pageVisible && playerInView;
  const playerVisibleRef = useLatestRef(playerVisible);
  // The entry that waits here for that, on a device switched on.
  const [waitingEntryId, setWaitingEntryId] = useState(null);
  // Someone pressed Play here, or left a preview, for this entry: { at,
  // entryId }. It counts for the entry after it as well if that is what loads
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

  // Not for a block nobody switched on here: the Play button of the player
  // bar does that, and this overlay would lie over the player.
  const tvUnmuteVisible = deviceDetection.isTV() && isMuted && isPlayerReady && !isAnyPlaylistView && !needsSwitchOn;
  // The apps do not play in the background: the phone stops the video itself
  // when one is left. The song goes on once the viewer is back.
  const [isAway, setIsAway] = useState(() => document.hidden && deviceDetection.isNativeApp());
  // A phone turned on its side shows no header, and no QR code with it. The
  // sheets to report, block or accept the rules show there, too, and so does
  // the sheet to sign in (iOS app).
  const hasFullscreenOverlay = isAway || (showQRModal && !isCinemaMode) || headerOverlay || settingsOverlay || showSettings || programmeOpen || safety.sheetOpen || signIn.sheetOpen || tvUnmuteVisible;
  const hasFullscreenOverlayRef = useLatestRef(hasFullscreenOverlay);
  // Someone scrolled the player away, and the block's next entry waits for it.
  // The Play button says so, and a press on it starts the entry at once.
  const entryAwaitsView = programmeEntry && !hasFullscreenOverlay && waitingEntryId === currentTrack?.id;
  // Which of the two the Play button is now.
  const showsPause = (isPlaying || isLocallyPlaying) && !isLocallyPaused && !entryIsOff && !entryAwaitsView;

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

  useEffect(() => {
    if (isPlayerReady && playerRef.current) {
      try {
        if (captionsEnabled && currentTrack?.language) {
          if (import.meta.env.DEV) {
            console.log("[Player] Setting Caption Language:", currentTrack.language);
          }
          playerRef.current.setOption && playerRef.current.setOption('captions', 'track', { languageCode: currentTrack.language });
        } else {
          // Explicitly clear captions if disabled
          if (import.meta.env.DEV) {
            console.log("[Player] Clearing Captions (Disabled)");
          }
          playerRef.current.setOption && playerRef.current.setOption('captions', 'track', {});
        }
      } catch (e) {
        console.error("Failed to set/clear caption language", e);
      }
    }
  }, [currentTrack, isPlayerReady, captionsEnabled]);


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
  const [playerFailed, setPlayerFailed] = useState(false); // Counts until one is ready.
  const initializePlayer = useCallback((container) => {
    if (!hasConsent) return;
    const initId = ++playerInitIdRef.current;
    const failed = () => { if (initId === playerInitIdRef.current) setPlayerFailed(true); };
    setPlayerFailed(false);
    loadYouTubeAPI().then((YT) => {
      if (initId !== playerInitIdRef.current) return;
      if (playerRef.current && typeof playerRef.current.destroy === 'function') {
        try { playerRef.current.destroy(); } catch { /* already gone */ }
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
      playerRef.current = new YT.Player(container, {
        host: PLAYER_HOST,
        playerVars: {
          autoplay: 0,
          // Hide YouTube's native chrome (scrubber, volume, mute, "more videos").
          // Our app's controls are the single source of truth — without this,
          // users could scrub off-sync from the server or unmute via the iframe
          // without our React state catching up. The YouTube logo bottom-right
          // stays visible, satisfying the IFrame API branding requirement.
          controls: 0,
          // In the iPhone app the video stays in its place on the page: without
          // this, YouTube may open it over the whole screen there.
          playsinline: 1,
          origin: window.location.origin,
          widget_referrer: window.location.origin,
          cc_load_policy: captionsEnabled ? 1 : 0,
          cc_lang_pref: currentTrackRef.current?.language,
          hl: currentTrackRef.current?.language
        },
        events: {
          onReady: (event) => {
            // console.log("[Player] YouTube Player onReady fired");
            setIsPlayerReady(true);
            // Anchor the stuck-deadline detector's "last successful play"
            // timestamp to now whenever a fresh player becomes ready. Without
            // this, a stale anchor from before a remount (e.g. user came back
            // from Playlist view) could already be older than the deadline,
            // so the detector would fire immediately on remount before the
            // first PLAYING event has had a chance to refresh it.
            lastSuccessfulPlayRef.current = Date.now();
            event.target.setVolume(volumeRef.current);
            if (isMutedRef.current) {
              event.target.mute();
            } else {
              event.target.unMute();
            }
          },
          onStateChange: (event) => {
            const state = event.data;
            forgetViewerDid();
            const given = givenRef.current;
            const itsVideo = !!given && event.target.getVideoData?.()?.video_id === given.videoId;
            if (itsVideo) given.answered = true;
            if ([YouTubeState.BUFFERING, YouTubeState.PLAYING, YouTubeState.CUED].includes(state)) clearTimeout(given?.doubt);
            if (state !== YouTubeState.UNSTARTED && state !== YouTubeState.BUFFERING) loadRef.current = null;
            else loadRef.current ??= { since: Date.now(), failed: false };
            // A video that is over for the room stays still, also when its
            // start comes late or someone clicks on it. Its pause is nobody's.
            if (loadedEntryRef.current === OVER) {
              if (state === YouTubeState.PLAYING) callPlayer('pauseVideo');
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
              if (tellsRoomTrack()) askedRef.current = null;
              lastSuccessfulPlayRef.current = Date.now();
              stuckReportedRef.current = false;
              hasEverPlayedRef.current = true;
              // A confirmed PLAYING means playback is healthy right now. Auto-
              // clear any block overlay that may have been raised by an
              // earlier transient — the user shouldn't be staring at a
              // "playback restricted" screen while the video is playing. Real
              // blocks re-fire from the stuck-deadline detector below the
              // moment playback breaks again.
              setIpBlockDetected(null);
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
              // when a page over the player stops it, or when Chrome stops a
              // muted video in a hidden tab: the song goes on once they are back.
              if (!plays && (hasFullscreenOverlayRef.current || (document.hidden && isMutedRef.current))) return;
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
                if (tapped || Math.abs(event.target.getCurrentTime() - now) > AWAY_S) jumpTo(now);
              }
            }, comes ? ANSWER_MS : Math.max(ANSWER_MS - (Date.now() - calledAtRef.current), AFTERMATH_MS));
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
            const named = event.target.getVideoData?.()?.video_id;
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
      // Safari says nothing of a frame that gets no page. So the page asks for
      // YouTube's small script once more. It is a script because the content
      // security policy lets the page fetch nothing else from there.
      const probe = document.createElement('script');
      probe.src = `https://www.youtube.com/iframe_api?${initId}`;
      probe.onload = () => probe.remove();
      probe.onerror = () => { probe.remove(); failed(); };
      document.head.appendChild(probe);
    }, failed);
  }, [loadYouTubeAPI, sendMessage, hasConsent, captionsEnabled, volumeRef, isMutedRef, isPlayingRef, isOwnerRef, programmeEntryRef, switchedOnRef, entryLoaded, livePositionRef, hasFullscreenOverlayRef, wantsPlayRef, tellsRoomTrack, forgetViewerDid, callPlayer, giveVideo, pausePlayer, jumpTo, forgetVideo, viewerPlays, switchOnByTap]);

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
      if (playerRef.current && typeof playerRef.current.destroy === 'function') {
        try {
          playerRef.current.destroy();
        } catch (e) {
          if (import.meta.env.DEV) {
            console.error("Player cleanup error", e);
          }
        }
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

  // Main playback logic. The player starts muted by default (isMuted=true),
  // which lets the browser allow muted autoplay even before any user
  // interaction — so loadVideoById both loads and starts playing immediately,
  // no cued state or overlay needed. Audio stays silent until the user clicks
  // unmute via our controls.
  useEffect(() => {
    const targetTrack = previewTrack || currentTrack;
    if (isPlayerReady && playerRef.current && targetTrack) {
      // A block's entries load in the effect below.
      if (!previewTrack && isProgrammeEntry(targetTrack)) return;
      const song = `${songId} ${targetTrack.videoId}`;
      if (song !== givenSongRef.current) {
        givenSongRef.current = song;
        // Loaded again in its middle, a song starts where the room is by now.
        // A new one starts at its beginning, also when it comes a moment late.
        const counts = isPlayingRef.current && Date.now() - progressAtRef.current <= NO_NEWS_MS;
        const now = roomPositionNow(progressRef, progressAtRef, counts);
        const roomTime = now > AWAY_S ? now : progressRef.current;
        const startTime = previewTrack ? 0 : roomTime;
        loadedEntryRef.current = null;
        placeInRoomRef.current = sentTo(placeInRoomRef.current, startTime, false);
        stallRetriesRef.current = 0; // A new song starts with all its tries.
        loadVideo(targetTrack.videoId, startTime);
      }
    } else if (isPlayerReady && playerRef.current && !targetTrack) {
      forgetVideo();
      callPlayer('stopVideo');
    }
  }, [isPlayerReady, currentTrack, previewTrack, songId, progressRef, progressAtRef, isPlayingRef, loadVideo, callPlayer, forgetVideo]);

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
    setWaitingEntryId(null);
    const startSeconds = entrySeekPosition(track, livePosition());
    placeInRoomRef.current = sentTo(placeInRoomRef.current, startSeconds, false);
    loadVideo({ videoId: track.videoId, startSeconds, endSeconds: track.end });
  }, [livePosition, loadVideo, holdEntry, askedNow]);
  const loadEntryRef = useLatestRef(loadEntry);

  // Takes the player to where the room is, if it is too far away from it. The
  // server tells the position every five seconds, so it is counted on from
  // there: taken as it was told, it lay up to five seconds back and pulled the
  // video back with it. `starts`: a Play follows at once.
  const followRoom = useCallback((starts = false) => {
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
        if (playerVisibleRef.current && !hasFullscreenOverlayRef.current) loadEntryRef.current(track);
        else {
          holdEntry(OVER);
          setWaitingEntryId(track.id);
        }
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
        placeInRoomRef.current = sentTo(placeInRoomRef.current, room, false);
        loadVideo(track.videoId, room);
        return;
      }
      if (state !== YouTubeState.PLAYING && state !== YouTubeState.PAUSED) return;
    }
    const wanted = isEntry ? entrySeekPosition(track, livePositionRef.current()) : roomPositionNow(progressRef, progressAtRef, true);
    placeInRoomRef.current = placeInRoom(placeInRoomRef.current, wanted, localProgress, state !== YouTubeState.PLAYING);
    if (!placeInRoomRef.current.jump) return;
    // A video paused here plays on from there later: how far behind it is by
    // then does not tell how long a jump takes.
    if (starts || state === YouTubeState.PLAYING) jumpTo(wanted);
    else playerRef.current?.seekTo?.(wanted, true);
  }, [progressRef, progressAtRef, switchedOnRef, isLocallyPausedRef, playerVisibleRef, entryLoaded, livePositionRef, jumpTo, loadVideo, loadEntryRef, holdEntry, wantsPlayRef, hasFullscreenOverlayRef]);

  // A block goes on while its owner pauses the room, and while a page lies
  // over the player here. As the room plays again the server tells where the
  // entry is by then, and the player goes there with the play, not five
  // seconds later. Another entry is not loaded yet here: the effect below
  // loads it at its position.
  useEffect(() => {
    if (isPlaying && !previewTrack && !hasFullscreenOverlay && isProgrammeEntry(currentTrack)) followRoom(true);
  }, [isPlaying, previewTrack, hasFullscreenOverlay, currentTrack, followRoom]);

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
    if (!starts) {
      holdEntry(currentTrack.id);
      entryStageRef.current = 'shown';
      setWaitingEntryId(null);
      cueVideo({ videoId: currentTrack.videoId, startSeconds: Math.floor(entrySeekPosition(currentTrack, livePosition())), endSeconds: currentTrack.end });
      return;
    }
    if (!inView) {
      // Asked for already, and on its way into the player.
      if (loadedEntryRef.current === currentTrack.id && !onlyShown) return;
      if (import.meta.env.DEV) console.log("[Programme] The next entry waits until the player is in view:", currentTrack.videoId);
      holdEntry(OVER);
      setWaitingEntryId(currentTrack.id);
      callPlayer('pauseVideo');
      return;
    }
    if (import.meta.env.DEV) console.log("[Programme] Loads", currentTrack.videoId, "at", Math.round(livePosition()), "to", currentTrack.end);
    stallRetriesRef.current = 0; // As a new song, it starts with all its tries.
    loadEntry(currentTrack);
  }, [isPlayerReady, isPlaying, currentTrack, previewTrack, switchedOn, isLocallyPaused, isLocallyPlaying, playerVisible, hasFullscreenOverlay, livePosition, loadEntry, entryLoaded, holdEntry, askedNow, callPlayer, cueVideo]);

  // Once for every song, for every wish and after what the viewer did on the
  // video. Not with each piece of news about the same song: until the page
  // knows of the viewer's doing, that would undo it.
  useEffect(() => {
    if (!isPlayerReady || !playerRef.current) return;
    const entry = programmeEntry && !previewTrack;
    // A block's entry on a device nobody switched on stays still, and one
    // nobody asked for yet (out of view) is left to the effect above: playing
    // the ended entry would start it again from the top. One on its way into
    // the player counts: a page that opens now stops it.
    if (entry && (!switchedOn || loadedEntryRef.current !== songId)) return;
    const shouldPlay = wantsPlay && !hasFullscreenOverlay;
    if (viewerDidRef.current.plays === shouldPlay) return; // They have done it.
    // An entry that ended here waits for the room's next one: Play would start
    // its video from the top (measured), also where the host cut it.
    if (entry && shouldPlay && !loadRef.current && playerRef.current.getPlayerState?.() === YouTubeState.ENDED) return;
    if (shouldPlay) callPlayer('playVideo');
    else pausePlayer();
  }, [isPlayerReady, songId, wantsPlay, viewerActs, hasFullscreenOverlay, programmeEntry, previewTrack, switchedOn, pausePlayer, callPlayer]);

  useEffect(() => {
    if (!isPlayerReady || !playerRef.current || !isPlaying || previewTrack) return;
    const interval = setInterval(() => {
      // While a video still starts, a jump would only begin that again.
      const state = playerRef.current?.getPlayerState?.();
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
    jumpTo(entrySeekPosition(currentTrackRef.current, livePosition()));
    callPlayer('playVideo');
  }, [isPlayingRef, livePosition, jumpTo, callPlayer]);

  // Returning from a backgrounded tab: refresh the playback timer anchor and,
  // if the server says we should be playing but the player isn't, nudge it.
  // Browsers throttle backgrounded iframes — Chrome can pause a track that
  // started loading while the tab was hidden, leaving it stuck in UNSTARTED
  // when the user returns. Without an explicit nudge, the playback effect
  // doesn't auto-call playVideo() (its deps haven't changed), so the player
  // would sit there until the user clicked play. Refreshing the anchor +
  // calling playVideo() on return covers all the "tab was inactive, now I'm
  // back, video should resume" cases.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (!deviceDetection.isNativeApp()) return;
        // A pause of a moment ago was the phone's, not the viewer's.
        const { plays, at, roomPlayed } = viewerDidRef.current;
        if (plays === false && Date.now() - at < LEAVING_MS) viewerPlays(true, roomPlayed);
        forgetViewerDid();
        setIsAway(true);
      } else {
        setIsAway(false);
        if (!loadRef.current?.failed) loadRef.current = null; // It gets the full time again.
        stallRetriesRef.current = 0;
        stuckReportedRef.current = false;
        lastSuccessfulPlayRef.current = Date.now();
        // A block's entry: the entry effect loads it once the player is in
        // view, and a device nobody switched on is not nudged at all.
        const entryWaits = programmeEntry && (!switchedOn || !entryLoaded(currentTrack));
        if (
          isPlayerReady
          && playerRef.current
          && currentTrack
          && isPlaying
          && !isLocallyPaused
          && !hasFullscreenOverlay
          && !previewTrack
          && !entryWaits
        ) {
          const state = playerRef.current.getPlayerState?.();
          // Nudge any non-PLAYING state EXCEPT ENDED. CUED (autoplay-
          // blocked while hidden) might now be unblocked because the user
          // just brought the tab to the foreground; if the browser still
          // blocks, playVideo() silently fails — no harm. UNSTARTED /
          // BUFFERING / PAUSED all benefit from the explicit kick.
          // ENDED is skipped because YT.Player.playVideo() on an ended
          // video restarts it from the beginning — if a track ended while
          // the tab was hidden and the server hasn't advanced yet, we'd
          // briefly replay the just-finished track until currentTrack
          // changes. Let the playback effect load the next track instead.
          if (state !== YouTubeState.PLAYING && state !== YouTubeState.ENDED) {
            // An entry that was still loading goes on where the block is now.
            if (programmeEntry) followRoom(true);
            try { callPlayer('playVideo'); } catch { /* gone */ }
          }
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (!document.hidden) setIsAway(false); // It can have come to the front since the first look.
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isPlayerReady, currentTrack, isPlaying, isLocallyPaused, hasFullscreenOverlay, previewTrack, programmeEntry, switchedOn, entryLoaded, followRoom, callPlayer, forgetViewerDid, viewerPlays]);

  // Infinite Load Guard (Stall Detection)
  useEffect(() => {
    if (!isPlaying || !isPlayerReady || !playerRef.current) return;
    // While the room stood still, a load had nothing to end for.
    if (loadRef.current && !loadRef.current.failed) loadRef.current.since = Date.now();

    const checkInterval = setInterval(() => {
      // A buffering preview is not a stalled room track — don't force-load
      // the room track over it or report a false stall to the server.
      if (previewTrackRef.current) return;
      // A block's entry that nobody switched on here, or that waits for the
      // player to be in view, has not been asked for.
      const entry = isProgrammeEntry(currentTrackRef.current) ? currentTrackRef.current : null;
      if (entry && (!switchedOnRef.current || loadedEntryRef.current !== entry.id)) return;
      const state = playerRef.current?.getPlayerState?.();
      if (state !== YouTubeState.BUFFERING && state !== YouTubeState.UNSTARTED) {
        // Each look that finds the song playing takes one try back.
        if (state === YouTubeState.PLAYING) stallRetriesRef.current = Math.max(0, stallRetriesRef.current - 1);
        return;
      }
      const failed = !!loadRef.current?.failed;
      // Silent on purpose: paused here, or under a page that stops the player.
      // An entry starts by script only in view (see playerVisible), if nobody
      // here pressed Play for it.
      const asked = !document.hidden && !!entry && askedRef.current?.entryId === entry.id;
      const silenced = !wantsPlayRef.current || hasFullscreenOverlayRef.current || (entry && !playerVisibleRef.current && !asked);
      // Chrome holds a muted player back in a hidden tab — counting that as a stall would falsely
      // flag an IP block. Same for the slow first-load before any track has played. With sound, a
      // hidden tab plays like one in front, and somebody listens to it.
      // A player that failed is not slow, and starts again only here.
      const excused = !failed && ((document.hidden && isMutedRef.current) || !hasEverPlayedRef.current);
      if (silenced || excused) {
        if (!failed) loadRef.current = null; // It gets the full time afterwards.
        return;
      }
      loadRef.current ??= { since: Date.now(), failed: false };
      const stallLimit = deviceDetection.isTV() ? 6 : (isOwner ? 4 : 2);
      if (Date.now() - loadRef.current.since < patience(failed, stallRetriesRef.current, stallLimit)) return;
      stallRetriesRef.current += 1;
      if (import.meta.env.DEV) {
        console.warn(`[Player] Stall detected (Attempt ${stallRetriesRef.current}). Loading the video again.`);
      }

      if (stallRetriesRef.current > stallLimit && !isOwner && !document.hidden) {
        // Guests just surface a local indicator; the overlay is driven by
        // the stuck-deadline detector below, which already escalates a
        // guest-side total stuck condition. In a hidden tab the tries go on:
        // nobody sees the notice, and Chrome lets no new player start there.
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
      const currentTime = playerRef.current.getCurrentTime?.() || progressRef.current;
      loadVideo(currentTrackRef.current?.videoId, currentTime);
    }, 2000);

    return () => clearInterval(checkInterval);
  }, [isPlaying, isPlayerReady, isOwner, progressRef, sendMessage, isMutedRef, volumeRef, loadVideo, loadEntry, wantsPlayRef, hasFullscreenOverlayRef, switchedOnRef, playerVisibleRef]);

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
  // window is "no PLAYING since the last reasonable anchor." If that
  // window exceeds STUCK_DEADLINE_MS while the server says we should
  // be playing and we're not currently in PLAYING state, we escalate:
  //   - Owner: send PLAYBACK_ERROR errorCode='stuck_on_load'. The
  //     server moves on to the next track either way.
  //   - Guest: fire the overlay locally. The server can't help when
  //     only the guest's network is the broken one (Tor private tab,
  //     restricted Wi-Fi, etc.).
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
    // spent in the bailed-out state doesn't count toward the deadline. Real
    // genuinely-stuck cases still fire after STUCK_DEADLINE_MS from now.
    lastSuccessfulPlayRef.current = Date.now();
    stuckReportedRef.current = false;
    const interval = setInterval(() => {
      if (document.hidden) return;
      if (stuckReportedRef.current) return;
      // A block's entry that waits is not stuck: nobody switched this device
      // on, or the player is out of view and the entry has not loaded yet.
      const entry = currentTrackRef.current;
      if (isProgrammeEntry(entry) && (!switchedOnRef.current || !entryLoaded(entry))) {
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
        // blocked, an ad break, the OS audio session being preempted, etc.
        // None of those are IP blocks; firing the overlay would be wrong.
        lastSuccessfulPlayRef.current = Date.now();
        return;
      }
      const noPlayingFor = Date.now() - lastSuccessfulPlayRef.current;
      if (noPlayingFor < STUCK_DEADLINE_MS) return;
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
      } else if (!isThrottleDismissActive()) {
        setIpBlockDetected(isProgrammeEntry(entry) ? 'entry' : 'song');
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [hasConsent, currentTrack, isPlayerReady, isPlaying, isLocallyPaused, previewTrack, hasFullscreenOverlay, isOwner, sendMessage, isThrottleDismissActive, switchedOnRef, entryLoaded, isMutedRef, volumeRef]);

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
      const duration = playerRef.current?.getDuration?.() || entry?.duration || 0;
      if (duration > 0) {
        setProgress((progressRef.current / duration) * 100);
      } else {
        setProgress(0);
      }
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [isPlayerReady, progressRef]);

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
    const player = playerRef.current;
    if (!player) return;
    player.unMute?.();
    player.setVolume?.(volumeRef.current);
    loadEntry(currentTrackRef.current);
  }, [isPlayingRef, loadEntry, volumeRef]);

  const handlePlayPause = () => {
    // What a press on this page starts is no start by script.
    if (entryStageRef.current === 'shown') entryStageRef.current = 'asked';
    askedRef.current = showsPause ? null : { at: Date.now(), entryId: currentTrack?.id };
    // The play button on a device nobody switched on switches it on.
    if (programmeEntry && !switchedOn) {
      switchOn();
      endPause();
      return;
    }
    // The entry waits for the player to come into view: the press starts it.
    if (entryAwaitsView) {
      loadEntry(currentTrack);
      return;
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



  const handleMuteToggle = () => {

    if (isMuted) playerRef.current?.unMute?.();

    else playerRef.current?.mute?.();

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

      playerRef.current.setVolume?.(newVolume);

      if (isMuted) {

        playerRef.current.unMute?.();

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

  // A video shared from another app that waited for a channel (useSharedVideo):
  // it goes into this one as if somebody had pasted its link here.
  const sharedVideo = useSharedVideo();
  useEffect(() => {
    if (!sharedVideo || !inThisRoom || !isConnected || !user) return;
    forgetSharedVideo();
    handleSongSuggested(sharedVideo);
  }, [sharedVideo, inThisRoom, isConnected, user, handleSongSuggested]);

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

  const handleFetchSuggestions = useCallback((track) => {
    // Toggle if clicking same track
    if (activeSuggestionId === track.id) {
      setActiveSuggestionId(null);
      return;
    }

    if (import.meta.env.DEV) {
      console.log("[App] handleFetchSuggestions triggered for:", track.title);
    }
    setActiveSuggestionId(track.id);
    setManualSuggestions([]); // Clear previous
    setIsFetchingSuggestions(true);

    sendMessage({
      type: "FETCH_SUGGESTIONS",
      // videoId only — the server resolves title/artist from the room's own
      // tracks. Sending them from here would hand the caller both the cache key
      // and the search term.
      payload: { videoId: track.videoId }
    });
  }, [activeSuggestionId, sendMessage]);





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




  const handlePreviewTrack = useCallback((track) => {
    setIsLocallyPaused(true);
    setPreviewTrack(track);
  }, []);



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
    // room that was paused when the page opened.
    const duration = playerRef.current.getDuration?.() || currentTrack?.duration;
    if (!duration) return;
    const seconds = (percentage / 100) * duration;
    if (isOwner) {
      sendMessage({ type: "SEEK_TO", payload: seconds });
      // In a paused room it is no jump: until the room plays, the player
      // stands still, and that is no sign of a slow device (placeInRoom). A
      // seek leaves only a paused video still. One that is over here, or never
      // played, may start with it: it is cued at the new place.
      if (isPlaying || isLocallyPlaying) jumpTo(seconds);
      else if (playerRef.current.getPlayerState?.() === YouTubeState.PAUSED) playerRef.current.seekTo?.(seconds, true);
      else cueVideo({ videoId: currentTrack.videoId, startSeconds: seconds });
      // The room is there now; the server's answer says the same a moment later.
      progressRef.current = seconds;
      progressAtRef.current = Date.now();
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
        {isOnline ? `${t('app.reconnecting', 'Reconnecting')}...` : t('app.noInternet', 'No Internet Connection')}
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

  // YouTube plays nothing on this network. In a block that is a line as well:
  // its next entry starts by script, so nothing may lie over the player then.
  const networkBar = ipBlockDetected && programmeEntry && !throttleDismissed && !connectionBar ? (
    <StatusBar
      icon={WifiOff}
      action={<StatusBarButton onClick={() => window.location.reload()}>{t('player.ipBlockRetry', 'Reload')}</StatusBarButton>}
    >
      {t('player.ipBlockTitle', 'Unable to play on this network')}
    </StatusBar>
  ) : null;

  const cinemaBar = isCinemaMode ? connectionBar || networkBar : null;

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
      onRecommend={isAppleRoom ? undefined : handleFetchSuggestions}
      suggestions={manualSuggestions}
      isFetchingSuggestions={isFetchingSuggestions}
      queueVideoIds={queueVideoIds}
    />
  );

  return (
    <ConsentContext.Provider value={roomConsent}>
    <div
      className={`group/room text-ink flex flex-col ${isAnyPlaylistView ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-hidden bg-page pb-0" : (isPhoneLayout ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-y-auto overflow-x-hidden overscroll-y-contain bg-page" : (isBeside || (isQueueMinimized && !isCinemaMode)) ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-hidden bg-page" : "min-h-screen bg-page pb-32")}`}
      // On phones the room is exactly the visible part of the screen and its
      // parts share that height. Where the player view needs more than there
      // is (the player's 200 px in a window 400 px tall), it scrolls under the
      // header, the suggest bar at its end (cv-suggest-bar), instead of cutting
      // off the playback controls. Elsewhere the playback controls float over
      // the bottom edge and the room leaves them room, as it does everywhere
      // for the bar of a preview.
      style={isPhoneLayout
        ? { position: 'fixed', left: 0, right: 0, top: 'var(--vv-top, 0px)', height: 'var(--vv-height, 100dvh)', paddingBottom: isAnyPlaylistView ? 0 : `${previewBarHeight}px` }
        : (isCinemaMode || isAnyPlaylistView ? undefined : { paddingBottom: isQueueMinimized || isBeside ? `${belowVideo}px` : `max(8rem, ${belowVideo}px)` })}
    >
      {ipBlockDetected === 'song' && !programmeEntry && !throttleDismissed && (
        <div className="fixed inset-0 z-[100] bg-[#050505] text-white flex items-center justify-center p-6 overflow-hidden">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-red-900/20 via-[#050505] to-[#050505] pointer-events-none" />
          <div className="relative z-10 w-full flex flex-col items-center justify-center text-center max-w-md animate-in fade-in zoom-in-95 duration-200">
            <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mb-6">
              <WifiOff size={32} className="text-red-400" />
            </div>
            <h2 className="text-2xl md:text-3xl font-bold text-white mb-3 tracking-tight">
              {t('player.ipBlockTitle', 'Unable to play on this network')}
            </h2>
            <p className="text-neutral-400 font-medium mb-4 leading-relaxed text-balance">
              {t('player.ipBlockMessage', "YouTube is restricting video playback on your current network. Try switching to mobile data or a different Wi-Fi network.")}
            </p>
            <div className="flex items-center justify-center gap-2 text-sm text-neutral-500 mb-8 bg-neutral-900/80 border border-neutral-800 rounded-lg px-4 py-2">
              <span className="inline-block w-2 h-2 rounded-full bg-red-500 shrink-0" />
              <span>{t('player.ipBlockYouTubeStatus', 'youtube.com — Playback restricted')}</span>
            </div>
            <div className="flex gap-3 w-full">
              <button
                autoFocus
                onClick={() => window.location.reload()}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-orange-500 to-orange-600 hover:from-orange-400 hover:to-orange-500 text-white font-bold text-lg active:scale-[0.97] transition-[background-color,transform] duration-150 ease-cv focus:outline-none focus:ring-2 focus:ring-orange-400 focus:ring-offset-2 focus:ring-offset-[#050505]"
              >
                <RefreshCw size={18} />
                {t('player.ipBlockRetry', 'Reload')}
              </button>
              <button
                onClick={() => { dismissThrottle(); setIpBlockDetected(null); }}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-medium active:scale-[0.97] transition-[background-color,transform] duration-150 ease-cv focus:outline-none focus:ring-2 focus:ring-orange-400 focus:ring-offset-2 focus:ring-offset-[#050505]"
              >
                {t('player.ipBlockDismiss', 'Dismiss')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* The room is there, the connection is not: one line under the header.
          Without a header (cinema mode) it lies at the top edge, and the video
          makes room for it, as for the one about the network. The programme
          page says so itself. */}
      {cinemaBar && !programmeOpen && (
        <div ref={setCinemaLine} className="fixed inset-x-0 top-0 z-[100] bg-page">{cinemaBar}</div>
      )}
      {!isCinemaMode && (
        <div ref={setHeaderBar} className="sticky top-0 z-[55] bg-page/95 backdrop-blur-md border-b border-line group-data-[tight]/room:hidden">
          <Header
            showYouTubeAttribution={!isAppleRoom}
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

      {/* Not in cinema mode: the video fills the window there. */}
      {requestsWait && requestsFit && !isCinemaMode && !aboveKeyboard && (() => {
        const PendingRequests = pendingRequestsExports?.PendingRequests;
        return PendingRequests ? (
          <PendingRequests
            cardRef={setRequestsCard}
            bottom={requestsBottom}
            videoTop={isAnyPlaylistView || listBeside ? null : headerHeight}
            column={listBeside ? columnWidth(windowWidth) : null}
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
          ? { top: `${cinemaLineHeight}px`, bottom: controlsVisible || messageShown || previewTrack ? `${cinemaBarHeight}px` : "0px" }
          : videoRoom}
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
              activeSuggestionId={activeSuggestionId}
              suggestions={manualSuggestions}
              isFetchingSuggestions={isFetchingSuggestions}
              queueVideoIds={queueVideoIds}
              disableFloatingUI={!!previewTrack || programmeOpen}
              onLibraryDelete={isOwner ? handleRemoveFromLibrary : undefined}
              activeTab={playlistActiveTab}
              appFooterPresent={showAppFooter}
              programme={programme}
              block={block}
              onEditProgramme={editProgramme}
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
                    {!(currentTrack || previewTrack) && <div className="flex h-full w-full items-center justify-center text-ink-2 bg-card">{t('playlist.queueEmpty')}</div>}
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
            activeSuggestionId={activeSuggestionId}
            suggestions={manualSuggestions}
            isFetchingSuggestions={isFetchingSuggestions}
            queueVideoIds={queueVideoIds}
            programme={programme}
            block={block}
            onEditProgramme={editProgramme}
            layout={isPhoneLayout ? "phone" : isBeside ? "beside" : "below"}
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
              docked={isPhoneLayout}
              showVolume={showVolume && playerConsent}
            />
          )
        )
      }
      {/* Phones: the suggest field, always at the bottom and within reach of
          the thumb. A preview's own bar takes the bottom edge meanwhile. */}
      {isPhoneLayout && (
        <div
          ref={setBottomBar}
          className={`cv-suggest-bar sticky bottom-0 flex-none z-[55] border-t border-line bg-page/95 px-3 pt-2 backdrop-blur-md ${previewTrack ? "hidden" : ""}`}
          style={{ paddingBottom: 'calc(0.5rem + var(--bar-safe-bottom, var(--sab)))' }}
        >
          {suggestForm(true)}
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
