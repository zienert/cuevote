// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { keepScreenAwake, tapHaptic } from "./utils/nativeBridge";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { deviceDetection } from './utils/deviceDetection';
import { Volume2, VolumeX, ArrowLeft, Flag, Lock, X, Maximize2, WifiOff, RefreshCw, AlertTriangle, CirclePause, Monitor } from "lucide-react";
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
import { useApplePreview } from "./hooks/useApplePreview";
import { parseTrackKey } from "./utils/trackKeys";
import { Queue } from "./components/Queue";
import { Suggestions } from "./components/Suggestions";
import { PlaylistView } from "./components/PlaylistView";
import { PrelistenOverlay } from "./components/PrelistenOverlay";
import { AppPromoFooter } from "./components/AppPromoFooter";
import { SettingsView } from "./components/SettingsView";
import { canParticipate, isAnnouncement, serverText } from "./utils/participation";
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
import { useMessageShown } from "./hooks/useMessagePlace";


const YouTubeState = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
};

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

// A click on the progress bar this soon after the track changed was aimed at
// the previous track. The server ignores such seeks as well (Room.js).
const SEEK_AFTER_CHANGE_MS = 2000;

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
  const { hasConsent, hasAppleConsent, giveAppleConsent } = consent;
  const { t } = Language.useLanguage();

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
    sendMessage,
    subscribe,
    lastError,
    lastErrorCode,
    lastErrorTimestamp,
    lastMessage,
    user,
    handleLogout,
    handleLoginSuccess,
    reconnectAttempt,
    forceReconnect,
    progressRef,
    progressAtRef,
    applePlayerLease,
  } = useWebSocketContext();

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
    captionsEnabled = false,
    requireLogin = false,
    provider = 'youtube',
    appleStorefront = null,
    waitingForHost = false,
    seeks,
  } = serverState || {};
  // Apple Music rooms play only on the owner's device (MusicKit needs the
  // host's own subscription); everyone else gets the playlist view.
  const isAppleRoom = provider === 'apple';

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

  const upcomingCount = useMemo(
    () => queue.filter(t => t.id !== currentTrack?.id).length,
    [queue, currentTrack]
  );

  useEffect(() => {
    if (upcomingCount === 0) {
      setIsQueueMinimized(true);
    }
  }, [upcomingCount]);

  // The server tells each viewer whether it owns the room and sends the owner's
  // id to the owner alone. A server from before `isOwner` sent the id to
  // everyone, and the client compared it.
  const isOwner = !!user && (typeof isOwnerFromServer === 'boolean'
    ? isOwnerFromServer
    : !!ownerId && user.id === ownerId);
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
  const isVenueMode = (playlistViewMode && !isOwner && !deviceDetection.isTV()) || isForcedVenueMode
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

  // Phones (below md, where the header switches to its phone layout) get the
  // room laid out for one hand: the suggest field sits at the bottom of the
  // screen, always there, and the playback controls sit right above it.
  const isPhoneLayout = useMediaQuery('(max-width: 767px)') && !isCinemaMode;
  // A state, not a ref: the bar mounts only once the room has loaded. So do
  // the header, the box of the video and the connection line of cinema mode.
  const [bottomBar, setBottomBar] = useState(null);
  const bottomBarHeight = useElementHeight(bottomBar);
  const [headerBar, setHeaderBar] = useState(null);
  const headerHeight = useElementHeight(headerBar);
  const [cinemaLine, setCinemaLine] = useState(null);
  const cinemaLineHeight = useElementHeight(cinemaLine);
  const [videoBox, setVideoBox] = useState(null);
  const [requestsCard, setRequestsCard] = useState(null);
  const [keyboardUp, setKeyboardUp] = useState(false);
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
      setKeyboardUp(up);
      room?.toggleAttribute('data-tight', false);
      // One pixel can be rounding.
      room?.toggleAttribute('data-tight', up && room.scrollHeight > room.clientHeight + 1);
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
  const knownPasswordRef = useRef(null); // Password that successfully joined this room (reused on rejoin)
  const lobbyPasswordRefusedRef = useRef(false); // The server turned away the password the lobby got in with
  const prevIsConnectedRef = useRef(false);
  const joinRetry = useJoinRetry();

  // Password retention is per-room: switching rooms must not leak the
  // previous room's password into the next join attempt.
  useEffect(() => {
    lastPasswordAttemptRef.current = null;
    knownPasswordRef.current = null;
    lobbyPasswordRefusedRef.current = false;
    joinRetry.reset();
  }, [activeRoomId, joinRetry]);

  // A password the server accepted for this room: the one this view got in
  // with, or the one the lobby got in with, until the server says it is wrong.
  const acceptedPassword = useCallback(
    () => knownPasswordRef.current || (lobbyPasswordRefusedRef.current ? undefined : location.state?.password),
    [location.state],
  );

  useEffect(() => {
    if (isConnected) {
      const isNewConnection = !prevIsConnectedRef.current;
      prevIsConnectedRef.current = true;

      if (!isNewConnection) {
        // Only apply "already in room" guards when NOT reconnecting.
        // After a reconnect the server has forgotten this client, so we must rejoin.
        if (location.state?.alreadyJoined && activeRoomId === serverRoomId) {
          if (import.meta.env.DEV) {
            console.log("[App] Skipping join, already joined from Lobby");
          }
          return;
        }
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
      // while there was no connection, or else one the server accepted. The
      // server re-checks it on every JOIN_ROOM (and removes the client from
      // the room before doing so), so a rejoin without it would kick the user
      // back to the modal. One it called wrong is not sent again: the prompt
      // asks for it.
      joinRetry.reset();
      const password = lastPasswordAttemptRef.current || acceptedPassword();
      lastPasswordAttemptRef.current = password;
      sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
    } else {
      prevIsConnectedRef.current = false;
      // A retry that is due without a connection would wait in the queue and
      // go out next to the next connection's join, which takes the password
      // along.
      joinRetry.reset();
    }
  }, [isConnected, activeRoomId, sendMessage, location.state, serverRoomId, acceptedPassword, joinRetry]);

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
    const accepted = acceptedPassword();
    const password = attempt || accepted;
    const again = refusal.code === "SERVER_BUSY"
      || (refusal.code === "RATE_LIMITED" && !!password && password === accepted);
    if (again && joinRetry.schedule(refusal.retryAfter, () => {
      lastPasswordAttemptRef.current = password;
      sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
    })) {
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
      if (attempt === knownPasswordRef.current) knownPasswordRef.current = null;
      if (attempt === location.state?.password) lobbyPasswordRefusedRef.current = true;
      setPasswordError("wrong");
    }
    // Refused for having none: what the prompt says already stays.
  });
  useEffect(() => subscribe((message) => {
    if (message.type === "error" && JOIN_REFUSALS.includes(message.code)) handleJoinRefusalRef.current(message);
  }), [subscribe, handleJoinRefusalRef]);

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
        knownPasswordRef.current = lastPasswordAttemptRef.current;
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
      const password = lastPasswordAttemptRef.current || acceptedPassword();
      lastPasswordAttemptRef.current = password;
      sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
    }, 5000);
    return () => clearTimeout(timer);
  }, [isConnected, serverState, showPasswordModal, activeRoomId, sendMessage, acceptedPassword, joinRetry]);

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
        const password = lastPasswordAttemptRef.current || acceptedPassword();
        lastPasswordAttemptRef.current = password;
        sendMessage({ type: "JOIN_ROOM", payload: { roomId: activeRoomId, password } });
      }, 3000);
    }
    return () => clearTimeout(timeout);
  }, [isConnected, isStaleState, showPasswordModal, activeRoomId, serverRoomId, sendMessage, acceptedPassword, joinRetry]);

  // Local UI state
  const [expandedTrackId, setExpandedTrackId] = useState(null);
  const [isMuted, setIsMuted] = useState(true);
  const [showSuggest, setShowSuggest] = useState(false);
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

  const [toast, setToast] = useState(null);
  // Stable, so that the toast's timer is not restarted by every render.
  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    // If Suggest Bar is open, suppress global toasts (errors/messages shown inline)
    if (showSuggestRef.current) return;

    // The page for removed people says that one itself.
    if (lastError && lastErrorCode !== "REMOVED_FROM_ROOM") {
      setToast({ message: serverText({ code: lastErrorCode, message: lastError }, t), type: "error" });
    }
  }, [lastError, lastErrorCode, lastErrorTimestamp, showSuggestRef, t]);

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
    // track as well, so no client-side counter is needed.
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
  // Back closes the share dialog, the settings and the owner's lists before
  // it leaves the channel, as it does a sheet: the Android app answers its
  // back button with the page's history (useSheetHistory). The share dialog
  // sits in the header, which a phone turned on its side does not show: there
  // it waits, without an entry that Back would close unseen.
  useSheetHistory(showQRModal && !isCinemaMode, () => setShowQRModal(false));
  useSheetHistory(showSettings, () => setShowSettings(false));
  useSheetHistory(showPendingPage, () => setShowPendingPage(false));
  useSheetHistory(showBannedPage, () => setShowBannedPage(false));
  // On mobile, the OS volume slider is the only loudness control that matters
  // (per-tab volume is rarely exposed); start at 100% so the OS can do its job
  // without our app slider artificially capping it.
  const [volume, setVolume] = useState(() => deviceDetection.isMobile() ? 100 : 80);
  const [isQueueMinimized, setIsQueueMinimized] = useState(true);
  const [isLocallyPaused, setIsLocallyPaused] = useState(false);
  const [isLocallyPlaying, setIsLocallyPlaying] = useState(false);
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
  const [ipBlockDetected, setIpBlockDetected] = useState(false);
  const [roomNotFound, setRoomNotFound] = useState(false);
  const [removedFromRoom, setRemovedFromRoom] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true); // Track footer visibility
  const [isWindowTooSmall, setIsWindowTooSmall] = useState(false);

  // Monitor Window Size for TOS Compliance & Reactive Layout
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);

  useEffect(() => {
    const handleResize = () => {
      // Above an open keyboard a small phone would count as too small, and the
      // field being typed into would go.
      if (isKeyboardUp()) return;
      setWindowHeight(window.innerHeight);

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

  // YouTube allows nothing over its player. A message (Toast.jsx) lies over
  // the header, or, where that does not show, over the bar at the lower edge:
  // a small phone above its keyboard has the suggest field there. In cinema
  // mode the video makes room for it, as it does for the playback controls.
  const cinemaBarHeight = Math.min(controlsHeight, windowHeight - 200 - cinemaLineHeight);
  const messageShown = useMessageShown();
  React.useLayoutEffect(() => {
    if (!videoBox) return undefined;
    const root = document.documentElement;
    root.dataset.message = headerHeight ? 'header' : 'footer';
    root.style.setProperty('--message-room', `${headerHeight || (isCinemaMode ? cinemaBarHeight : bottomBarHeight)}px`);
    return () => {
      delete root.dataset.message;
      root.style.removeProperty('--message-room');
    };
  }, [videoBox, headerHeight, isCinemaMode, cinemaBarHeight, bottomBarHeight]);

  // Nor does the card with the requests that wait (PendingRequests.jsx) lie over
  // the video: it stands 6rem above the bottom edge, or above a phone's bar
  // there, and the video ends half a rem above it.
  const belowVideo = isPhoneLayout && previewTrack ? previewBarHeight : controlsHeight;
  const videoRoomForRequests = !requestsHeight || isAnyPlaylistView
    ? undefined
    : isQueueMinimized
      ? { marginBottom: `calc(6.5rem + ${requestsHeight - belowVideo}px)` }
      : { maxHeight: `min(60vh, calc(100dvh - 6.5rem - var(--bottom-bar-h, 0px) - ${headerHeight + requestsHeight}px))` };
  // Where that leaves the card less than one whole request (6.5rem below it, as
  // above, and 8.75rem for it), the settings button says how many wait instead.
  const requestsWait = isOwner && pendingSuggestions.length > 0 && ownerPopups && !closedRequests;
  const requestsFit = isAnyPlaylistView || (requestsWait && windowHeight - headerHeight - 200 - bottomBarHeight >= remToPx(15.25));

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
      // Prevent Backspace from closing modals while typing
      if (e.key === 'Backspace' && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
        return;
      }

      // Allow "Back", "Escape", or "ArrowLeft" on TV to exit Cinema Mode
      if (e.key === 'Escape' || e.key === 'Backspace' || (deviceDetection.isTV() && e.key === 'ArrowLeft')) {
        if (showPendingPage) setShowPendingPage(false);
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
  }, [showPendingPage, showBannedPage, showSuggest, showQRModal, showPasswordModal, isCinemaMode]);

  // Auth: Resume Session logic moved to Provider

  // Auth: Handle Login Events logic moved to Provider? 
  // We still need to trigger the context update if we want.
  // Actually, let's update the Provider to handle user state.

  // YouTube Player state
  const playerRef = useRef(null);
  const playerInitIdRef = useRef(0);
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const tvUnmuteVisible = deviceDetection.isTV() && isMuted && isPlayerReady && !isAnyPlaylistView;
  // The apps do not play in the background: the phone stops the video itself
  // when one is left. The song goes on once the viewer is back.
  const [isAway, setIsAway] = useState(() => document.hidden && deviceDetection.isNativeApp());
  // A phone turned on its side shows no header, and no QR code with it. The
  // sheets to report, block or accept the rules show there, too, and so does
  // the sheet to sign in (iOS app).
  const hasFullscreenOverlay = isAway || (showQRModal && !isCinemaMode) || headerOverlay || settingsOverlay || showSettings || safety.sheetOpen || signIn.sheetOpen || tvUnmuteVisible;
  const hasFullscreenOverlayRef = useLatestRef(hasFullscreenOverlay);
  const volumeRef = useLatestRef(volume);
  const isMutedRef = useLatestRef(isMuted);
  const isPlayingRef = useLatestRef(isPlaying); // Latest server state, for event handlers bound once
  const isOwnerRef = useLatestRef(isOwner);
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
  const [isPreviewPaused, setIsPreviewPaused] = useState(false);
  const wantsPlay = previewTrack
    ? !isPreviewPaused
    : !!currentTrack && (isPlaying || isLocallyPlaying) && !isLocallyPaused;
  const wantsPlayRef = useLatestRef(wantsPlay);
  const callPlayer = useCallback((method, ...args) => {
    calledAtRef.current = Date.now();
    forgetViewerDid();
    playerRef.current?.[method]?.(...args);
  }, [forgetViewerDid]);
  const placeInRoomRef = useRef(NEW_DEVICE);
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
  // The entry the player was last given: the same video can come twice in a row.
  // The player names its video only once it has answered: asked before, the page
  // would start the same load again.
  const songId = previewTrack ? previewTrack.id ?? previewTrack.videoId : currentTrack?.id; // A search result has no id.
  const givenSongRef = useRef(null);
  const loadVideo = useCallback((videoId, start) => {
    loadRef.current = { since: Date.now(), failed: false };
    callPlayer('loadVideoById', videoId, start);
  }, [callPlayer]);
  // Whether the player's news are about the room's song. With two changes close
  // together, the first song can still start after the second was given.
  const tellsRoomSong = useCallback(() => {
    const videoId = playerRef.current?.getVideoData?.()?.video_id;
    return !previewTrackRef.current && (!videoId || videoId === currentTrackRef.current?.videoId);
  }, []);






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
      givenSongRef.current = null;
      playerRef.current = new YT.Player(container, {
        host: 'https://www.youtube.com',
        playerVars: {
          autoplay: 0,
          // Hide YouTube's native chrome (scrubber, volume, mute, "more videos").
          // Our app's controls are the single source of truth — without this,
          // users could scrub off-sync from the server or unmute via the iframe
          // without our React state catching up. The YouTube logo bottom-right
          // stays visible, satisfying the IFrame API branding requirement.
          controls: 0,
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
            if (state !== YouTubeState.UNSTARTED && state !== YouTubeState.BUFFERING) loadRef.current = null;
            else loadRef.current ??= { since: Date.now(), failed: false };
            if (state === YouTubeState.PLAYING) {
              lastSuccessfulPlayRef.current = Date.now();
              stuckReportedRef.current = false;
              hasEverPlayedRef.current = true;
              // A confirmed PLAYING means playback is healthy right now. Auto-
              // clear any block overlay that may have been raised by an
              // earlier transient — the user shouldn't be staring at a
              // "playback restricted" screen while the video is playing. Real
              // blocks re-fire from the stuck-deadline detector below the
              // moment playback breaks again.
              setIpBlockDetected(false);
              setPlaybackError(null);

              // Never report a preview's duration: the server writes the
              // payload into currentTrack.duration and would cut the room's
              // track short (or hold it open) for everyone.
              // The entry travels along, so a late report cannot count for
              // the next entry: the server stays with a track that plays.
              const duration = event.target.getDuration();
              if (duration && duration > 0 && tellsRoomSong()) {
                const trackId = currentTrackRef.current?.id;
                const audible = !isMutedRef.current && volumeRef.current > 0;
                sendMessage({ type: "UPDATE_DURATION", payload: trackId ? { duration, trackId, audible } : duration });
              }
            } else if (state !== YouTubeState.PAUSED) {
              return;
            }
            const plays = state === YouTubeState.PLAYING;
            if (plays === wantsPlayRef.current) return; // As the page asked.
            const roomPlayed = isPlayingRef.current;
            const at = Date.now();
            viewerDidRef.current.timer = setTimeout(() => {
              // The viewer clicked on the video itself. It is not their pause
              // when a page over the player stops it, or when Chrome stops a
              // muted video in a hidden tab: the song goes on once they are back.
              if (!plays && (hasFullscreenOverlayRef.current || (document.hidden && isMutedRef.current))) return;
              viewerDidRef.current = { plays, at, roomPlayed };
              if (!plays) placeInRoomRef.current = { ...placeInRoomRef.current, from: null };
              viewerPlays(plays, roomPlayed);
              setViewerActs((acts) => acts + 1);
            }, Math.max(ANSWER_MS - (Date.now() - calledAtRef.current), AFTERMATH_MS));
          },
          onError: (event) => {
            if (import.meta.env.DEV) {
              console.error("YouTube Player Error:", event.data);
            }
            const errorCode = event.data;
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
            if ([100, 101, 150, 153].includes(errorCode)) {
              if (isOwnerRef.current) {
                if (import.meta.env.DEV) {
                  console.warn("[Player] Video error. Sending to server for verification...", currentTrackRef.current?.title);
                }
                sendMessage({
                  type: "PLAYBACK_ERROR",
                  payload: {
                    videoId: currentTrackRef.current?.videoId,
                    trackId: currentTrackRef.current?.id,
                    audible: !isMutedRef.current && volumeRef.current > 0,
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
  }, [loadYouTubeAPI, sendMessage, hasConsent, captionsEnabled, volumeRef, isMutedRef, isPlayingRef, isOwnerRef, hasFullscreenOverlayRef, wantsPlayRef, tellsRoomSong, forgetViewerDid, viewerPlays]);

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
        forgetViewerDid();
        setIsPlayerReady(false);
        stallRetriesRef.current = 0;
      }
    }
  }, [initializePlayer, hasConsent, isAppleRoom, forgetViewerDid]);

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
      const song = `${songId} ${targetTrack.videoId}`;
      if (song !== givenSongRef.current) {
        givenSongRef.current = song;
        const startTime = previewTrack ? 0 : progressRef.current;
        placeInRoomRef.current = sentTo(placeInRoomRef.current, startTime, false);
        stallRetriesRef.current = 0; // A new song starts with all its tries.
        loadVideo(targetTrack.videoId, startTime);
      }
    } else if (isPlayerReady && playerRef.current && !targetTrack) {
      givenSongRef.current = null;
      callPlayer('stopVideo');
    }
  }, [isPlayerReady, currentTrack, previewTrack, songId, progressRef, loadVideo, callPlayer]);

  // The server counts a player as one the room hears only while it is not
  // muted (UPDATE_DURATION). Muting or unmuting while a track plays changes
  // that, so the owner's player reports again whenever it does.
  const lastAudibleRef = useRef(null);
  useEffect(() => {
    const audible = !isMuted && volume > 0;
    const before = lastAudibleRef.current;
    lastAudibleRef.current = audible;
    if (before === null || before === audible) return;
    if (!isOwner || !isPlayerReady || !playerRef.current || !tellsRoomSong()) return;
    if (playerRef.current.getPlayerState?.() !== YouTubeState.PLAYING) return;
    const duration = playerRef.current.getDuration?.();
    const trackId = currentTrackRef.current?.id;
    if (!(duration > 0) || !trackId) return;
    sendMessage({ type: "UPDATE_DURATION", payload: { duration, trackId, audible } });
  }, [isMuted, volume, isOwner, isPlayerReady, sendMessage, tellsRoomSong]);

  // Whoever pressed play in a paused room plays on their own until the room
  // plays again. Its next pause is theirs, too.
  useEffect(() => {
    if (isPlaying) setIsLocallyPlaying(false);
  }, [isPlaying]);

  // Once for every song, for every wish and after what the viewer did on the
  // video. Not with each piece of news about the same song: until the page
  // knows of the viewer's doing, that would undo it.
  useEffect(() => {
    if (!isPlayerReady || !playerRef.current) return;
    const shouldPlay = wantsPlay && !hasFullscreenOverlay;
    if (viewerDidRef.current.plays === shouldPlay) return; // They have done it.
    if (shouldPlay) callPlayer('playVideo');
    else pausePlayer();
  }, [isPlayerReady, songId, wantsPlay, viewerActs, hasFullscreenOverlay, pausePlayer, callPlayer]);

  // Takes the player to where the room is, if it is too far away from it. The
  // server tells the position every five seconds, so it is counted on from
  // there: taken as it was told, it lay up to five seconds back and pulled the
  // song back with it. After ten seconds without news the connection is down
  // or this device was asleep: then it stays where it is.
  useEffect(() => {
    if (!isPlayerReady || !playerRef.current || !isPlaying || previewTrack) return;
    const interval = setInterval(() => {
      const state = playerRef.current?.getPlayerState?.();
      const ended = state === YouTubeState.ENDED;
      // While it loads there is nothing to compare, and a jump would start
      // the loading over.
      if (state !== YouTubeState.PLAYING && state !== YouTubeState.PAUSED && !ended) return;
      if (Date.now() - progressAtRef.current > 10000) return;
      const roomProgress = roomPositionNow(progressRef, progressAtRef, true);
      const localProgress = playerRef.current?.getCurrentTime?.();
      if (!localProgress) return;
      if (ended) {
        // The host went back in a song that has ended here: it starts anew.
        // Not while the next one loads, which the player still knows nothing of.
        const track = currentTrackRef.current;
        if (!track || loadRef.current || localProgress - roomProgress <= AWAY_S) return;
        if (!wantsPlayRef.current || hasFullscreenOverlayRef.current) return;
        placeInRoomRef.current = sentTo(placeInRoomRef.current, roomProgress, false);
        loadVideo(track.videoId, roomProgress);
        return;
      }
      placeInRoomRef.current = placeInRoom(placeInRoomRef.current, roomProgress, localProgress, state === YouTubeState.PAUSED);
      if (placeInRoomRef.current.jump) playerRef.current?.seekTo?.(roomProgress);
    }, 5000);
    return () => clearInterval(interval);
  }, [isPlayerReady, isPlaying, previewTrack, progressRef, progressAtRef, wantsPlayRef, hasFullscreenOverlayRef, loadVideo]);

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
        if (
          isPlayerReady
          && playerRef.current
          && currentTrack
          && isPlaying
          && !isLocallyPaused
          && !hasFullscreenOverlay
          && !previewTrack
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
            try { callPlayer('playVideo'); } catch { /* gone */ }
          }
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (!document.hidden) setIsAway(false); // It can have come to the front since the first look.
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isPlayerReady, currentTrack, isPlaying, isLocallyPaused, hasFullscreenOverlay, previewTrack, callPlayer, forgetViewerDid, viewerPlays]);

  // Infinite Load Guard (Stall Detection)
  useEffect(() => {
    if (!isPlaying || !isPlayerReady || !playerRef.current) return;
    // While the room stood still, a load had nothing to end for.
    if (loadRef.current && !loadRef.current.failed) loadRef.current.since = Date.now();

    const checkInterval = setInterval(() => {
      // A buffering preview is not a stalled room track — don't force-load
      // the room track over it or report a false stall to the server.
      if (previewTrackRef.current) return;
      const state = playerRef.current?.getPlayerState?.();
      if (state !== YouTubeState.BUFFERING && state !== YouTubeState.UNSTARTED) {
        // Each look that finds the song playing takes one try back.
        if (state === YouTubeState.PLAYING) stallRetriesRef.current = Math.max(0, stallRetriesRef.current - 1);
        return;
      }
      const failed = !!loadRef.current?.failed;
      // Silent on purpose: paused here, or under a page that stops the player.
      const silenced = !wantsPlayRef.current || hasFullscreenOverlayRef.current;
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
      const currentTime = playerRef.current.getCurrentTime?.() || progressRef.current;
      loadVideo(currentTrackRef.current?.videoId, currentTime);
    }, 2000);

    return () => clearInterval(checkInterval);
  }, [isPlaying, isPlayerReady, isOwner, progressRef, sendMessage, isMutedRef, volumeRef, loadVideo, wantsPlayRef, hasFullscreenOverlayRef]);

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
        setIpBlockDetected(true);
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [hasConsent, currentTrack, isPlayerReady, isPlaying, isLocallyPaused, previewTrack, hasFullscreenOverlay, isOwner, sendMessage, isThrottleDismissActive, isMutedRef, volumeRef]);

  // Progress bar update (polls ref to avoid re-renders from progress messages)
  useEffect(() => {
    if (!isPlayerReady) return;
    const update = () => {
      const duration = playerRef.current?.getDuration?.() || 0;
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

  const handlePlayPause = () => {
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
        callPlayer('playVideo');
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
  const handleSongSuggested = useCallback((query) => {
    if (!canParticipate(user, requireLogin)) {
      setToast({ message: t(user ? 'errors.loginRequired' : 'errors.sessionNotReady'), type: 'error' });
      return false;
    }
    return safety.requireTerms(() => {
      sendMessage({ type: "SUGGEST_SONG", payload: { query, userId: user?.id } });
    });
  }, [user, requireLogin, sendMessage, t, safety]);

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
  // person: the server has already taken them out. Not through `lastMessage`:
  // the answer to a report they sent right before can follow at once.
  useEffect(() => subscribe((message) => {
    if (message.type !== "error") return;
    if (message.code === "ROOM_NOT_FOUND") setRoomNotFound(true);
    if (message.code === "REMOVED_FROM_ROOM") {
      setRemovedFromRoom(true);
      // What was open over the room is off the screen with it.
      setShowSuggest(false);
      setShowQRModal(false);
    }
  }), [subscribe]);

  // Reset error when changing rooms
  useEffect(() => {
    setRoomNotFound(false);
    setRemovedFromRoom(false);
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
    const duration = playerRef.current.getDuration();
    if (!duration) return;
    const seconds = (percentage / 100) * duration;
    if (isOwner) {
      sendMessage({ type: "SEEK_TO", payload: seconds });
      placeInRoomRef.current = sentTo(placeInRoomRef.current, seconds, true);
      playerRef.current.seekTo(seconds, true);
      // The room is there now; the server's answer says the same a moment later.
      progressRef.current = seconds;
      progressAtRef.current = Date.now();
    }
  };

  if (removedFromRoom) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-page px-6 py-8 text-center text-ink">
        {/* The answer to a report that was on its way. */}
        {toast && <Toast shown={toast} message={toast.message} type={toast.type} onClose={dismissToast} />}
        <h2 dir="auto" className="mb-2 text-2xl font-semibold">{t('safety.removedTitle')}</h2>
        <p dir="auto" className="mb-8 max-w-sm text-sm leading-relaxed text-ink-2">{t('safety.removedBody')}</p>
        <div className="flex max-w-full flex-wrap justify-center gap-3">
          {/* Its songs can no longer be reported from here; the channel can. */}
          <button
            onClick={() => safety.openReport({ kind: "room", roomId: activeRoomId, name: serverState && !isStaleState ? activeChannel : null })}
            className="cv-btn cv-btn-quiet h-auto min-h-11 py-2"
          >
            <Flag size={18} className="flex-none" /> {t('safety.reportChannel')}
          </button>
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
  if (isWindowTooSmall && !deviceDetection.isTV()) {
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

  // The suggest form: opened under the header, or docked at the bottom of a phone.
  const suggestForm = (docked) => (
    <SuggestSongForm
      onSongSuggested={handleSongSuggested}
      onShowSuggest={setShowSuggest}
      serverError={lastError && serverText({ code: lastErrorCode, message: lastError }, t)}
      serverMessage={lastMessage}
      isOwner={isOwner && ownerBypass}
      suggestionsEnabled={suggestionsEnabled}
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
      className={`group/room text-ink flex flex-col ${isAnyPlaylistView ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-hidden bg-page pb-0" : (isPhoneLayout ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-y-auto overflow-x-hidden overscroll-y-contain bg-page" : (isQueueMinimized && !isCinemaMode) ? "h-screen supports-[height:100dvh]:h-[100dvh] overflow-hidden bg-page" : "min-h-screen bg-page pb-32")}`}
      // On phones the room is exactly the visible part of the screen and its
      // parts share that height. Where the player view needs more than there
      // is (the player's 200 px in a window 400 px tall), it scrolls between
      // the header and the suggest bar, which stay, instead of cutting off
      // the playback controls. Elsewhere the playback controls float over
      // the bottom edge and the room leaves them room, as it does everywhere
      // for the bar of a preview.
      style={isPhoneLayout
        ? { position: 'fixed', left: 0, right: 0, top: 'var(--vv-top, 0px)', height: 'var(--vv-height, 100dvh)', paddingBottom: isAnyPlaylistView ? 0 : `${previewBarHeight}px` }
        : (isQueueMinimized && !isCinemaMode && !isAnyPlaylistView ? { paddingBottom: `${controlsHeight}px` } : undefined)}
    >
      {ipBlockDetected && !throttleDismissed && (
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
                onClick={() => { dismissThrottle(); setIpBlockDetected(false); }}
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
          makes room for it. */}
      {connectionBar && isCinemaMode && (
        <div ref={setCinemaLine} className="fixed inset-x-0 top-0 z-[100] bg-page">{connectionBar}</div>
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
            ownerBypass={ownerBypass}
            playlistViewMode={playlistViewMode}
            onFullscreenOverlay={setHeaderOverlay}
            channelName={activeChannel}
            hasPlayerView={!isVenueMode}
            onMore={() => safety.openRoomMenu({ roomId: activeRoomId, name: activeChannel, isOwner })}
            waitingRequests={requestsWait && !requestsFit ? pendingSuggestions.length : 0}
          />
          {connectionBar}
          {showSuggest && !isPhoneLayout && (
            <div className="px-4 pb-3">
              {suggestForm(false)}
            </div>
          )}
        </div>
      )}

      {/* Not in cinema mode: the video fills the window there. */}
      {requestsWait && requestsFit && !isCinemaMode && !keyboardUp && (() => {
        const PendingRequests = pendingRequestsExports?.PendingRequests;
        return PendingRequests ? (
          <PendingRequests
            cardRef={setRequestsCard}
            videoTop={isAnyPlaylistView ? null : headerHeight}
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
          <div className="w-full max-w-5xl aspect-video max-h-full min-h-[200px] bg-black rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10 relative">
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



      <div
        className={isCinemaMode
          ? "fixed inset-0 z-40 bg-black"
          : (isAnyPlaylistView
            ? "flex-1 w-full relative group min-h-0"
            : `w-full relative group min-w-[200px] min-h-[200px] bg-black ${isQueueMinimized ? "flex-1 min-h-0" : "flex-shrink-0 aspect-video max-h-[60vh]"}`
          )
        }
        ref={setVideoBox}
        style={isCinemaMode
          ? { top: `${cinemaLineHeight}px`, bottom: controlsVisible || messageShown ? `${cinemaBarHeight}px` : "0px" }
          : videoRoomForRequests}
      >
        <div
          // A preview is framed in the brand's orange; green belongs to the
          // title that plays in the channel.
          className={`absolute inset-0 border-2 ${previewTrack ? "border-accent/70" : "border-transparent"} transition-colors duration-200 box-border pointer-events-none z-20`}
        ></div>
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
              onAdd={handleLibraryAdd}
              // Suggestions Props
              activeSuggestionId={activeSuggestionId}
              suggestions={manualSuggestions}
              isFetchingSuggestions={isFetchingSuggestions}
              queueVideoIds={queueVideoIds}
              disableFloatingUI={!!previewTrack}
              onLibraryDelete={isOwner ? handleRemoveFromLibrary : undefined}
              activeTab={playlistActiveTab}
              appFooterPresent={showAppFooter}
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
            ) : previewTrack && (
              <PrelistenOverlay
                hasConsent={hasConsent}
                playbackError={playbackError}
                playerContainerRef={playerContainerRef}
                playerNumber={playerNumber}
                isCinemaMode={isCinemaMode}
                t={t}
              />
            )}
          </div>
        ) : (
          /* Standard Mode (an Apple room's owner gets the player mounted above) */
          <>
            {!showPendingPage && !showBannedPage && !isAppleRoom && (
              <div className="absolute inset-0">
                {!playerConsent ? (
                  CookieBlockedPlaceholderComponent ? <CookieBlockedPlaceholderComponent /> : <div className="w-full h-full flex items-center justify-center bg-black"><Spinner /></div>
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
        <div className={`min-h-0 ${isQueueMinimized ? "flex-none" : `pb-4 flex-1 ${isPhoneLayout ? "overflow-y-auto" : ""}`}`}>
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
            onAdd={handleLibraryAdd}
            activeSuggestionId={activeSuggestionId}
            suggestions={manualSuggestions}
            isFetchingSuggestions={isFetchingSuggestions}
            queueVideoIds={queueVideoIds}
          />
        </div>
      )}

      {
        previewTrack ? (
          // The bar of a preview: a quiet surface, the word "Preview" in
          // orange before the title, and the way back as the one orange button.
          <div ref={setPreviewBar} className="fixed bottom-0 left-0 z-[80] flex w-full select-none items-center justify-between gap-3 border-t border-line bg-card px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] pt-2 sm:px-6 sm:pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pt-3">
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
          !isAnyPlaylistView && !showPendingPage && playerConsent && (
            <PlaybackControls
              isPlaying={(isPlaying || isLocallyPlaying) && !isLocallyPaused}
              onPlayPause={handlePlayPause}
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
              onToggleCinemaMode={() => setIsCinemaMode(!isCinemaMode)}
              onVisibilityChange={handleVisibilityChange}
              isOwner={isOwner}
              onSeek={handleSeek}
              onHeightChange={handleControlsHeightChange}
              canShowControls={canShowControls}
              docked={isPhoneLayout}
              showVolume={showVolume}
            />
          )
        )
      }
      {/* Phones: the suggest field, always at the bottom and within reach of
          the thumb. A preview's own bar takes the bottom edge meanwhile. */}
      {isPhoneLayout && (
        <div
          ref={setBottomBar}
          className={`sticky bottom-0 flex-none z-[55] border-t border-line bg-page/95 px-3 pt-2 backdrop-blur-md ${previewTrack ? "hidden" : ""}`}
          style={{ paddingBottom: 'calc(0.5rem + var(--bar-safe-bottom, var(--sab)))' }}
        >
          {suggestForm(true)}
        </div>
      )}
      {toast && (
        <Toast
          shown={toast}
          message={toast.message}
          type={toast.type}
          onClose={dismissToast}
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
      {deviceDetection.isTV() && isMuted && isPlayerReady && !isAnyPlaylistView && (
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
