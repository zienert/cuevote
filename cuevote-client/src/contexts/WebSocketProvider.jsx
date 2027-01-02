// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { WebSocketContext } from './WebSocketContext';
import { signOutOfAndroidApp } from '../utils/nativeBridge';
import { isSignedIn } from '../utils/participation';
import { forgetProgrammes, keepProgrammesOf, programmeShown } from '../utils/leftProgrammes';
import { forgetLoginNonces } from '../hooks/useLoginNonce';

const getWebSocketUrl = () => {
  const envUrl = import.meta.env.VITE_WS_URL;
  if (envUrl) return envUrl;

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const hostname = window.location.hostname;

  // Development / Localhost: Default to port 8080
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '10.0.2.2') {
    return `${protocol}//${hostname}:8080`;
  }

  // Production (cuevote.com): Use same host, standard ports (handled by Nginx/Proxy)
  return `${protocol}//${hostname}/ws`;
};

const WEBSOCKET_URL = getWebSocketUrl();
// The browser's sign-in, for all its tabs. Signing out by hand removes it, and
// every tab signs out with it. One that ran out is empty instead.
const SESSION_KEY = "cuevote_session_token";
// A guest identity is signed by the server and carries nothing personal, so it
// lives in localStorage like the session token and survives a reload — that is
// what keeps a guest's votes theirs when they lock their phone mid-party.
const GUEST_KEY = "cuevote_guest_token";
const ACKABLE_TYPES = ["VOTE", "SUGGEST_SONG", "JOIN_ROOM", "LOGIN", "RESUME_SESSION", "GUEST_SESSION"];
const QUEUEABLE_TYPES = ["VOTE", "SUGGEST_SONG", "JOIN_ROOM", "PLAY_PAUSE", "NEXT_TRACK", "RESUME_SESSION", "GUEST_SESSION"];
// A sign-in without an answer goes out again on the next connection, for this
// long. The apps come back from Apple's or Google's window to a socket that
// may be dead and still say it is open, and Apple gives a person's name only
// the first time. The server takes a token from an app once: had it taken this
// one already, it answers that the sign-in failed, and the person tries again.
const LOGIN_RESEND_MS = 5 * 60 * 1000;
// The server's answers to a sign-in that did not work.
const LOGIN_REFUSALS = ["LOGIN_FAILED", "APPLE_SIGN_IN_OFF"];
// Changes that need the room and must outlive a short gap in the connection.
// Each waits until this page is back in the room it was made in (the room's
// state after the next join) and goes out then, in the order they were made.
// Sent earlier, the server would answer that the socket is in no room; a
// change made in the editor just before the connection drops was lost that
// way. One that went out and got no ACK goes out again after the next join
// on a new socket: a socket that died without closing (a phone moving between
// networks) still says it is open, and took the change nowhere.
const ROOM_QUEUEABLE_TYPES = ["PROGRAMME_SAVE", "PROGRAMME_STOP", "PROGRAMME_DELETE"];
// What a newer change makes moot while it waits: a newer save replaces an
// older one, and deleting the block replaces saving or stopping it. A stop
// also voids the saves whose start has passed (startsAtOnce).
const SUPERSEDES = {
  PROGRAMME_SAVE: ["PROGRAMME_SAVE"],
  PROGRAMME_STOP: ["PROGRAMME_STOP"],
  PROGRAMME_DELETE: ["PROGRAMME_SAVE", "PROGRAMME_STOP", "PROGRAMME_DELETE"],
};
// A room change that a socket in the room took and did not answer within
// this long was dropped on the way (the server's limit on messages, an error
// while it handled the change), or the room could not read or write its
// programme yet: it goes out on that socket again, ROOM_CHANGE_RESENDS times
// this often and then once a minute until the server answers, and on the
// next socket as above. The room's other changes without an answer go out
// with it, in the order they were made, and before a new one.
const ROOM_CHANGE_RESEND_MS = 20 * 1000;
const ROOM_CHANGE_RESENDS = 3;
const ROOM_CHANGE_RESEND_LATER_MS = 60 * 1000;

const sameRoom = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// Whether a room change is a save for `roomId` whose start has passed: the
// server would start it at once. After a stop or a delete, here or on another
// device, it would bring the block back. A list without a start of its own
// (`over`) begins nothing.
const startsAtOnce = ({ message: { type, payload }, roomId: room }, roomId, now = Date.now()) =>
  type === "PROGRAMME_SAVE" && sameRoom(room, roomId) && !payload?.over && payload?.startsAt <= now;

// That save without its start (`keepsStart`), with which it begins no block
// any more. The room still says whether it took the save before, with an
// answer that got lost: the editor goes on from the room's plan then, and
// keeps the change in view if not.
const withoutStart = (change) => ({
  ...change, message: { ...change.message, payload: { ...change.message.payload, keepsStart: true } },
});

// Whether the block a page showed (`before`) is over by what it shows now
// (`after`): stopped or deleted, here or on another device, or played out,
// also when its list was changed since, or the next block planned on another
// device. Each is { roomId, id, startsAt, over, own }, where own is whether
// this page saved it. A block replaced before its start is not over: the plan
// that replaced it is the newer change.
const programmeOver = (before, after, now = Date.now()) => !!before && !!before.id && !before.over &&
  sameRoom(before.roomId, after.roomId) && (after.over || (after.id !== before.id && !after.own && before.startsAt <= now));

// Claims a guest identity: the stored one if this device has been a guest
// before, otherwise a fresh one from the server.
const guestSessionMessage = (guestToken) => JSON.stringify({
  type: "GUEST_SESSION",
  payload: guestToken ? { token: guestToken } : {},
});

export function WebSocketProvider({ children }) {
  const [state, setState] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [lastError, setLastError] = useState(null);
  const [lastErrorCode, setLastErrorCode] = useState(null);
  const [lastErrorTimestamp, setLastErrorTimestamp] = useState(0);
  const errorClearTimer = useRef(null);
  const [lastMessage, setLastMessage] = useState(null);
  const [user, setUser] = useState(null);
  // The account's session ran out, and nobody has signed in or out since.
  const [signInExpired, setSignInExpired] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  // Counts the room changes the server answered, so that what reads
  // waitingRoomChange renders again: the programme editor says a change is
  // saved only once the room has answered it.
  const [, setRoomChangesAnswered] = useState(0);
  const [connectionQuality, setConnectionQuality] = useState('good');
  const sessionTokenRef = useRef(localStorage.getItem(SESSION_KEY));
  // The session this page signed out of last.
  const endedTokenRef = useRef(null);
  const guestTokenRef = useRef(localStorage.getItem(GUEST_KEY));
  // A guest identity is claimed when a room is joined, not on page load: the
  // lobby needs none, and a visitor who only looks around should not get an id
  // stored on their device. Set by the first JOIN_ROOM of this page and kept,
  // so reconnects, a logout or an expired session inside a room re-claim one.
  const joinedRoomRef = useRef(false);
  // Mirrors `user` for code that runs outside React's render (sendMessage).
  const userRef = useRef(null);
  // The sessions signed out here that the server may not know of yet, each with
  // the time its LOGOUT went out. In memory only.
  const signOutsRef = useRef(new Map());
  // The account this page is or was last signed in with. A session that runs
  // out leaves it, signing out does not.
  const accountRef = useRef(null);
  // Tells the server that a new connection comes from the same tab, so that it
  // closes the old one. It ends with the tab: the server has no use for an id
  // that stays on the device.
  const [clientId] = useState(() => {
    localStorage.removeItem("cuevote_client_id"); // what earlier versions stored
    const tabId = sessionStorage.getItem("cuevote_tab_id") ||
      (crypto.randomUUID ? crypto.randomUUID() : `tab-${Date.now()}-${Math.random()}`);
    sessionStorage.setItem("cuevote_tab_id", tabId);
    return tabId;
  });

  const ws = useRef(null);
  const messageQueue = useRef([]);
  // The sign-in the server has not answered yet, and since when: { message, at }.
  const loginRef = useRef(null);
  // ROOM_QUEUEABLE_TYPES without an ACK yet, oldest first: { message, roomId,
  // account, shown, held, socket, sentAt, resends }, where account is whose
  // change it is, shown the id of the block the page showed when it was made,
  // held whether that account's session ran out since, socket the one it last
  // went out on (null: not yet), sentAt when (performance.now()), and resends
  // how often it went out on that socket again (ROOM_CHANGE_RESEND_MS).
  const roomChanges = useRef([]);
  // The ids of this page's saves, the newest last.
  const ownSaves = useRef([]);
  // The room of the last full state, whether it is this page's own and has a
  // password, whom the state was sent to (null: a guest), and whether this
  // socket has had it.
  const roomIdRef = useRef(null);
  const ownsLockedRef = useRef(false);
  const stateAccountRef = useRef(null);
  const inRoomRef = useRef(false);
  // Whether a room is on this page (showRoom), and whether what the socket
  // gets of its room is for whoever uses the page: from a join on, until the
  // page forgets that room.
  const roomShownRef = useRef(false);
  const wantsRoomRef = useRef(false);
  // How many sockets of this page a room has taken in: with a new one, the
  // server knows nothing of what the page told it on the last.
  const [joins, setJoins] = useState(0);
  // How often the server has told that the room plays. After a line that stood
  // still, Play and Pause come in one piece, and the state shows the pause only.
  const [playsTold, setPlaysTold] = useState(0);
  // The block this page showed last (programmeOver).
  const shownProgrammeRef = useRef(null);
  const pendingAcks = useRef(new Map());
  // The ids of this page's saves the room answered as replaced: it took
  // them before and runs a later plan now (Room.js). The newest ones are
  // enough: the programme editor asks only about its last save.
  const replacedSaves = useRef([]);
  // The ids of the blocks this instance of the room has shown this page, the
  // newest last. Noted as the news comes, not as it is rendered: of several at
  // once, as after a phone slept, only the last one is.
  const shownBlocks = useRef({ instance: null, ids: [] });
  // Callers of requestLoginNonce, answered in the order they asked.
  const nonceWaiters = useRef([]);
  const ackCounter = useRef(0);
  const progressRef = useRef(0);
  // When progressRef last came from the server: it arrives every few seconds,
  // and a player comparing against it has to add the time since.
  const progressAtRef = useRef(0);
  // Apple rooms: whether this socket is the room's player (true), on standby
  // (false), or not told yet (null). Kept here, not in lastMessage, which a
  // following message can overwrite before anyone reads it.
  const [applePlayerLease, setApplePlayerLease] = useState(null);
  // What the server offers beyond the basics (its FEATURES message, the
  // first one on every connection); null until it has come.
  const [serverFeatures, setServerFeatures] = useState(null);
  const leaseRoomRef = useRef(null);

  // Components that must not miss a message, such as a refused join or the
  // answer to a report, listen here; the function returned unsubscribes.
  const listenersRef = useRef(new Set());
  const subscribe = useCallback((listener) => {
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);

  // A room change goes out only while this page is signed in with the account
  // that made it. Once a session has run out the page goes on as a guest, and
  // the server would take a guest's change nowhere: it waits for the host to
  // sign in again.
  const mayGoOut = useCallback((change) => !change.account || change.account === userRef.current?.id, []);

  const sendMessage = useCallback((message) => {
    // A report needs someone who sent it, also from the lobby, where a
    // visitor has no identity yet: claim the guest one first, on this socket.
    if (message.type === "REPORT" && !sessionTokenRef.current && !userRef.current && ws.current && ws.current.readyState === WebSocket.OPEN) {
      ws.current.send(guestSessionMessage(guestTokenRef.current));
    }
    if (message.type === "JOIN_ROOM") {
      joinedRoomRef.current = true;
      wantsRoomRef.current = true;
      // A change that waits for another room is void once this page goes
      // somewhere else.
      roomChanges.current = roomChanges.current.filter(change => sameRoom(change.roomId, message.payload?.roomId));
      // Entering a room without an account: claim the guest identity first, on
      // the same socket, so the first tap on a vote button works. A socket that
      // is not open yet gets it from handleOpen, ahead of the queued JOIN_ROOM.
      if (!sessionTokenRef.current && !userRef.current && ws.current && ws.current.readyState === WebSocket.OPEN) {
        ws.current.send(guestSessionMessage(guestTokenRef.current));
      }
    }

    const isAckable = ACKABLE_TYPES.includes(message.type) || ROOM_QUEUEABLE_TYPES.includes(message.type);
    if (isAckable) {
      const msgId = `${++ackCounter.current}`;
      message = { ...message, msgId };
      pendingAcks.current.set(msgId, { message, timestamp: Date.now() });
      setTimeout(() => { pendingAcks.current.delete(msgId); }, 10000);
    }

    // Whether the message went out or waits for the next connection; false
    // when it was dropped, so the caller can say so instead of waiting.
    if (message.type === "LOGIN") {
      loginRef.current = { message, at: Date.now() };
      if (ws.current && ws.current.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(message));
      return true;
    }
    if (ROOM_QUEUEABLE_TYPES.includes(message.type)) {
      const inRoom = ws.current && ws.current.readyState === WebSocket.OPEN && inRoomRef.current;
      if (inRoom || roomIdRef.current) {
        const moot = SUPERSEDES[message.type];
        const change = {
          message, roomId: roomIdRef.current, account: accountRef.current,
          shown: shownProgrammeRef.current?.id ?? null, held: false, socket: null, sentAt: 0, resends: 0,
        };
        // The editor that closes with the session hands in its last change
        // after the session has run out.
        change.held = !mayGoOut(change);
        if (message.type === "PROGRAMME_SAVE") ownSaves.current = [...ownSaves.current.slice(-49), message.payload?.id];
        let waiting = roomChanges.current.filter(earlier => !moot.includes(earlier.message.type));
        if (message.type === "PROGRAMME_STOP") {
          // The saves left plan a later block, which the stop leaves. They go
          // out after it, also again: before it, the server would refuse
          // them as a change of the running block, or plan them and then
          // stop them, as a stop names this tab's unseen saves.
          waiting = waiting.filter(earlier => !startsAtOnce(earlier, roomIdRef.current));
          const at = performance.now();
          for (const later of waiting) later.sentAt = Math.max(later.sentAt, at);
          roomChanges.current = [change, ...waiting];
        } else {
          roomChanges.current = [...waiting, change];
        }
        if (inRoom && mayGoOut(change)) {
          // The room's changes before it that went out on this socket
          // without an answer go out again first, in their order: the room
          // may not have taken them yet, and this one must not come first.
          const socket = ws.current;
          const at = performance.now();
          for (const earlier of roomChanges.current) {
            if (earlier === change) break;
            if (earlier.socket === socket && sameRoom(earlier.roomId, roomIdRef.current)) {
              socket.send(JSON.stringify(earlier.message));
              earlier.sentAt = at;
            }
          }
          socket.send(JSON.stringify(message));
          change.socket = socket;
          change.sentAt = at;
        }
        return true;
      }
      return false;
    }
    if (ws.current && ws.current.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify(message));
      return true;
    }
    if (QUEUEABLE_TYPES.includes(message.type) && messageQueue.current.length < 50) {
      messageQueue.current.push(message);
      return true;
    }
    return false;
  }, [mayGoOut]);

  const sendSignOuts = useCallback((socket) => {
    for (const token of signOutsRef.current.keys()) {
      signOutsRef.current.set(token, Date.now());
      socket.send(JSON.stringify({ type: "LOGOUT", payload: { token } }));
    }
  }, []);

  // The room this page showed is gone from it: whoever opens it next here may
  // have no account and not know its password. The server keeps the socket in
  // the room until it joins one again, and what still comes is not shown.
  const forgetRoom = useCallback(() => {
    if (inRoomRef.current) wantsRoomRef.current = false;
    setState(null);
  }, []);

  // Also of a join without an answer yet, which must not open the room any more.
  const forgetJoin = useCallback(() => {
    wantsRoomRef.current = false;
    forgetRoom();
  }, [forgetRoom]);

  // A room is on the page until the function returned is called. After that
  // only the account the room's state was sent to keeps it, for its way back.
  const showRoom = useCallback(() => {
    roomShownRef.current = true;
    return () => {
      roomShownRef.current = false;
      if (isSignedIn(userRef.current) && userRef.current.id === stateAccountRef.current) return;
      forgetJoin();
    };
  }, [forgetJoin]);

  const handleLoginSuccess = useCallback((tokenResponse) => {
    if (import.meta.env.DEV) {
      console.log("Sending Access Token to Backend...", tokenResponse);
    }
    // The apps sign in natively: Google brings an ID token (Android and iOS
    // app), Sign in with Apple its identity token (iOS app). The web sign-in
    // brings a Google access token.
    const payload = tokenResponse.apple
      ? { apple: tokenResponse.apple }
      : tokenResponse.id_token
        ? { idToken: tokenResponse.id_token }
        : { token: tokenResponse.access_token };
    sendMessage({ type: "LOGIN", payload });
  }, [sendMessage]);

  // An error the page found itself, shown like one from the server.
  const showError = useCallback((message, code = null) => {
    if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
    setLastError(message);
    setLastErrorCode(code);
    setLastErrorTimestamp(Date.now());
    errorClearTimer.current = setTimeout(() => {
      setLastError(null);
      setLastErrorCode(null);
      errorClearTimer.current = null;
    }, 5000);
  }, []);

  // A one-time nonce from the server for the app's Google sign-in (the
  // server's login-nonce.js). Resolves with null when the socket is not open
  // or no answer comes within `timeoutMs`.
  // The server refuses an app's sign-in without one, so the caller does not
  // start it then and tells the person to try again.
  const requestLoginNonce = useCallback(({ timeoutMs = 5000 } = {}) => new Promise((resolve) => {
    const socket = ws.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      resolve(null);
      return;
    }
    const waiter = (nonce) => {
      clearTimeout(timer);
      resolve(nonce);
    };
    const timer = setTimeout(() => {
      nonceWaiters.current = nonceWaiters.current.filter((w) => w !== waiter);
      resolve(null);
    }, timeoutMs);
    nonceWaiters.current.push(waiter);
    socket.send(JSON.stringify({ type: "GET_LOGIN_NONCE" }));
  }), []);

  // The account signed out by hand, on this page or in another tab. What the
  // browser has stored is not touched: by the time another tab's sign-out
  // arrives here, a new sign-in can stand there.
  const signOut = useCallback(() => {
    loginRef.current = null;
    const token = sessionTokenRef.current;
    if (token) {
      signOutsRef.current.set(token, Infinity);
      if (ws.current && ws.current.readyState === WebSocket.OPEN) sendSignOuts(ws.current);
      sessionTokenRef.current = null;
      endedTokenRef.current = token;
    }
    setUser(null);
    setSignInExpired(false);
    userRef.current = null;
    signOutOfAndroidApp();
    // What another account of this tab left, signed out by its expired
    // session, stays for it.
    roomChanges.current = roomChanges.current.filter(change => change.account !== accountRef.current);
    accountRef.current = null;
    forgetProgrammes();
    // The owner got into their channel without its password, and whoever uses
    // this page next may not know it: the server takes them out (index.js,
    // LOGOUT), and RoomBody joins anew, which asks for the password.
    if (!roomShownRef.current || ownsLockedRef.current) forgetRoom();
    // Signing out drops the account, not the ability to take part: pick the
    // guest identity back up so voting keeps working in an open room.
    if (joinedRoomRef.current) {
      sendMessage({
        type: "GUEST_SESSION",
        payload: guestTokenRef.current ? { token: guestTokenRef.current } : {},
      });
    }
  }, [sendMessage, sendSignOuts, forgetRoom]);

  const handleLogout = useCallback(() => {
    if (sessionTokenRef.current) localStorage.removeItem(SESSION_KEY);
    signOut();
  }, [signOut]);

  // A page that slept hears nothing of another tab: it looks once it is awake.
  const followSignOut = useCallback(() => {
    if (sessionTokenRef.current && localStorage.getItem(SESSION_KEY) === null) signOut();
  }, [signOut]);
  useEffect(() => {
    const handleStorage = (event) => {
      const removed = event.newValue === null && (event.key === SESSION_KEY || event.key === null);
      if (removed && sessionTokenRef.current) signOut();
    };
    // Back in the browser's history can bring the whole page out of its
    // memory, as someone left it. Its room shows again once the server has
    // let the page in anew.
    const handlePageShow = (event) => {
      if (!event.persisted) return;
      followSignOut();
      setState(null);
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', followSignOut);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', followSignOut);
    };
  }, [signOut, followSignOut]);

  useEffect(() => {
    let reconnectTimeout = null;
    let reconnectDelay = 1000;
    const MAX_RECONNECT_DELAY = 10000;
    let lastResumeTime = 0;
    // Set on unmount. The close event of the socket we close in the cleanup
    // arrives AFTER the cleanup ran, and handleClose would otherwise schedule
    // a reconnect from this dead closure — a zombie connection that shares
    // our persisted clientId and evicts the next provider instance's socket
    // in an endless fight (e.g. after the consent flip remounts the tree).
    let disposed = false;

    let activePingInterval = null;
    let activeVisibilityHandler = null;
    let activeOnlineHandler = null;

    // The block a state or a delta shows. Once the block shown before is over
    // (programmeOver), the saves still waiting whose start has passed lose
    // it, before anything goes out again: a stop or a delete on another
    // device would be undone.
    const showProgramme = (programme) => {
      const roomId = roomIdRef.current;
      const id = programme?.id ?? null;
      const shown = {
        roomId, id, startsAt: programme?.startsAt, over: !programme || programme.phase === "ended", own: ownSaves.current.includes(id),
      };
      const blocks = shownBlocks.current;
      if (shown.id && !blocks.ids.includes(shown.id)) blocks.ids = [...blocks.ids.slice(-49), shown.id];
      if (shown.id) programmeShown(shown.id);
      if (programmeOver(shownProgrammeRef.current, shown)) {
        roomChanges.current = roomChanges.current.map(change => (startsAtOnce(change, roomId) ? withoutStart(change) : change));
      }
      // A change held for its account to sign in again may wait for hours, and
      // one the host left behind on the way to the start page goes out with
      // nobody watching. It is void once the room shows another block than the
      // one it was made on, or none: the host went on on another device, and
      // that must not be undone. A held save the room shows needs no answer
      // any more, and a stop of a block that is over nothing to stop, once
      // the database holds what the room shows: a server that starts anew
      // knows only that. Until that account is signed in again, the room shows
      // the page what guests see: no list its host has yet to plan.
      roomChanges.current = roomChanges.current.filter((change) => {
        if (!sameRoom(change.roomId, roomId) || (!change.held && roomShownRef.current)) return true;
        const { type, payload } = change.message;
        if (type === "PROGRAMME_SAVE" && payload?.id === shown.id) return !change.held || !!programme.unsaved;
        if (type === "PROGRAMME_STOP" && shown.over) return !!programme?.unsaved;
        if (change.held && !mayGoOut(change)) return true;
        return shown.own || change.shown === shown.id;
      });
      shownProgrammeRef.current = shown;
    };

    const cleanupConnectionListeners = () => {
      if (activePingInterval) { clearInterval(activePingInterval); activePingInterval = null; }
      if (activeVisibilityHandler) { document.removeEventListener('visibilitychange', activeVisibilityHandler); activeVisibilityHandler = null; }
      if (activeOnlineHandler) { window.removeEventListener('online', activeOnlineHandler); activeOnlineHandler = null; }
    };

    const connect = () => {
      if (disposed) return;
      cleanupConnectionListeners();
      // Resume and online do not wait for a dead socket to finish closing, and
      // handleClose ignores its late close. The page still has to see the gap:
      // a room joins again only when a connection follows none.
      if (ws.current) setIsConnected(false);
      forgetLoginNonces();

      const wsUrl = new URL(WEBSOCKET_URL);
      wsUrl.searchParams.append("clientId", clientId);
      // This client can show the rules sheet, so the server may ask it to
      // accept the rules before a suggestion or a new channel. Clients from
      // before the sheet do not send it and are not asked until they reload.
      wsUrl.searchParams.append("caps", "rules");

      const socket = new WebSocket(wsUrl.toString());
      ws.current = socket;

      const handleOpen = () => {
        console.log("WebSocket connected");
        // A new socket is in no room until the server sends the room's state.
        inRoomRef.current = false;
        setIsConnected(true);
        // First: signing out takes this socket's identity away.
        sendSignOuts(socket);
        followSignOut();
        const token = sessionTokenRef.current;
        if (token) {
          socket.send(JSON.stringify({ type: "RESUME_SESSION", payload: { token } }));
        } else if (joinedRoomRef.current) {
          // Nobody is signed in and this page is (or was) in a room: claim the
          // guest identity before the queued JOIN_ROOM goes out, so the first
          // tap on a vote button works instead of bouncing off an auth wall.
          socket.send(guestSessionMessage(guestTokenRef.current));
        }
        const login = loginRef.current;
        if (login && Date.now() - login.at < LOGIN_RESEND_MS) {
          socket.send(JSON.stringify(login.message));
        } else if (login) {
          loginRef.current = null;
          showError("Login failed. Please try again.", "LOGIN_FAILED");
        }
        while (messageQueue.current.length > 0) {
          const queued = messageQueue.current.shift();
          socket.send(JSON.stringify(queued));
        }
        // Only reset the backoff after the socket survives 10s. Without this, a server
        // that closes immediately after opening (e.g. rate limit at server/index.js:169)
        // keeps resetting reconnectDelay back to 1s, sustaining a 1-2s reload loop.
        socket._stabilityTimer = setTimeout(() => {
          setReconnectAttempt(0);
          reconnectDelay = 1000;
        }, 10000);
      };

      const handleClose = (event) => {
        console.log("WebSocket disconnected", { code: event?.code, reason: event?.reason, wasClean: event?.wasClean });
        if (socket._stabilityTimer) clearTimeout(socket._stabilityTimer);
        // Late close from a socket that connect() has already replaced — the
        // resume/online handlers reconnect while a dead socket is still in
        // CLOSING, so its close can arrive after the next socket went live.
        // It must not tear down the live socket's shared listeners, flip
        // isConnected, or schedule another connect: the server evicts
        // same-clientId sockets, so that extra connect starts an endless
        // evict/reconnect fight (sibling of the disposed guard below).
        if (ws.current !== socket) return;
        inRoomRef.current = false;
        cleanupConnectionListeners();
        if (disposed) return; // provider unmounted — don't resurrect the connection
        setIsConnected(false);
        forgetLoginNonces();
        setReconnectAttempt(prev => prev + 1);
        if (reconnectTimeout) clearTimeout(reconnectTimeout);
        reconnectTimeout = setTimeout(connect, reconnectDelay);
        const jitter = Math.random() * 0.3 * reconnectDelay;
        reconnectDelay = Math.min(reconnectDelay * 2 + jitter, MAX_RECONNECT_DELAY);
      };

      const handleError = (error) => {
        console.error("WebSocket error:", error);
      };

      // A page that shows no room and was in one until a gap in the
      // connection, as after its host went to the start page: a change that
      // waits for that room would go out only once they open it again. So the
      // page joins it once more. joinedForChange is that room until its answer.
      let joinedForChange = null;
      let busyJoins = 0;
      const joinForChange = () => {
        if (ws.current !== socket || socket.readyState !== WebSocket.OPEN || inRoomRef.current || roomShownRef.current) return;
        const waiting = roomChanges.current.find(mayGoOut);
        if (!waiting) return;
        joinedForChange = waiting.roomId;
        wantsRoomRef.current = true;
        socket.send(JSON.stringify({ type: "JOIN_ROOM", payload: { roomId: joinedForChange } }));
      };

      const handleMessage = (event) => {
        try {
          const message = JSON.parse(event.data);

          if (message.type === "PONG") {
            const latency = Date.now() - (socket.lastPingSent || Date.now());
            socket.lastPong = Date.now();
            // A connection can be dead for seconds before anyone notices. The
            // server has a LOGOUT once it answers a ping sent after it; until
            // then the next connection sends it again.
            for (const [token, sentAt] of signOutsRef.current) {
              if (socket.lastPingSent > sentAt) signOutsRef.current.delete(token);
            }
            if (latency < 300) setConnectionQuality('good');
            else if (latency < 1000) setConnectionQuality('fair');
            else setConnectionQuality('poor');
            return;
          }

          if (message.type === "ACK") {
            pendingAcks.current.delete(message.msgId);
            const answered = roomChanges.current.find(change => change.message.msgId === message.msgId);
            if (message.replaced && answered && answered.message.type === "PROGRAMME_SAVE" && answered.message.payload?.id) {
              replacedSaves.current = [...replacedSaves.current.slice(-49), answered.message.payload.id];
            }
            const waiting = roomChanges.current.length;
            roomChanges.current = roomChanges.current.filter(change => change.message.msgId !== message.msgId);
            if (roomChanges.current.length !== waiting) setRoomChangesAnswered(count => count + 1);
            return;
          }

          // Whoever signed out while the answer to their resumed session was
          // on its way stays signed out.
          if (message.type === "LOGIN_SUCCESS" && message.payload.sessionToken
            && (signOutsRef.current.has(message.payload.sessionToken) || message.payload.sessionToken === endedTokenRef.current)) return;

          // The answer to joinForChange, which nobody asked for: the room is
          // gone, or the server cannot give it right now. Neither the page nor
          // a listener hears of it.
          if (message.type === "error" && ["ROOM_NOT_FOUND", "ROOM_CLOSED", "SERVER_BUSY"].includes(message.code) && sameRoom(message.roomId, joinedForChange)) {
            joinedForChange = null;
            if (message.code !== "SERVER_BUSY") roomChanges.current = roomChanges.current.filter(change => !sameRoom(change.roomId, message.roomId));
            else setTimeout(joinForChange, (Math.min(++busyJoins, 30) + Math.random()) * 1000);
            return;
          }

          // Listeners hear every message as it arrives: none is lost when
          // React batches two into one render, and none is replayed to a
          // component that subscribes later (see `lastMessage`).
          for (const listener of listenersRef.current) {
            try {
              listener(message);
            } catch (err) {
              console.error("[WebSocket] A message listener failed:", err);
            }
          }

          if (message.type === "state") {
            joinedForChange = null;
            if (wantsRoomRef.current) setState(message.payload);
            roomIdRef.current = message.payload?.roomId ?? null;
            ownsLockedRef.current = !!(message.payload?.isOwner && message.payload.hasPassword);
            stateAccountRef.current = userRef.current?.id === accountRef.current ? accountRef.current : null;
            if (!inRoomRef.current) setJoins(count => count + 1);
            if (message.payload?.isPlaying) setPlaysTold(count => count + 1);
            inRoomRef.current = true;
            if (shownBlocks.current.instance !== (message.payload?.instance ?? null)) {
              shownBlocks.current = { instance: message.payload?.instance ?? null, ids: [] };
            }
            showProgramme(message.payload?.programme);
            // What waits for this room goes out now, in the order it was made,
            // and so does what went out on an earlier socket without an ACK.
            // What went out on this socket is on its way: a full state comes
            // on login, logout and resume too.
            roomChanges.current = roomChanges.current.filter(change => sameRoom(change.roomId, roomIdRef.current));
            for (const change of roomChanges.current) {
              if (change.socket !== socket && socket.readyState === WebSocket.OPEN && mayGoOut(change)) {
                socket.send(JSON.stringify(change.message));
                change.socket = socket;
                change.sentAt = performance.now();
                change.resends = 0;
              }
            }
            progressRef.current = message.payload.progress || 0;
            progressAtRef.current = Date.now();
            // Another room: its player has yet to be settled.
            if (message.payload?.roomId !== leaseRoomRef.current) {
              leaseRoomRef.current = message.payload?.roomId ?? null;
              setApplePlayerLease(null);
            }
          } else if (message.type === "state_delta") {
            setState(prev => prev && { ...prev, ...message.payload });
            if (message.payload?.isPlaying) setPlaysTold(count => count + 1);
            if (message.payload && "programme" in message.payload) showProgramme(message.payload.programme);
            if ('progress' in message.payload) {
              progressRef.current = message.payload.progress || 0;
              progressAtRef.current = Date.now();
            }
          } else if (message.type === "progress") {
            progressRef.current = message.payload;
            progressAtRef.current = Date.now();
          } else if (message.type === "FEATURES") {
            // What this server offers, sent once per connection (Sign in
            // with Apple). A server from before this message offers none.
            setServerFeatures(message.payload && typeof message.payload === "object" ? message.payload : {});
          } else if (message.type === "APPLE_PLAYER_LEASE") {
            setApplePlayerLease(!!message.payload?.active);
          } else if (message.type === "LOGIN_SUCCESS") {
            // Auth handled inline rather than via setLastMessage, because the
            // shared `lastMessage` state can be overwritten by a subsequent
            // message (e.g. ROOM_LIST arriving microseconds after LOGIN_SUCCESS)
            // before its useEffect runs, silently dropping the auth update
            // under React 18 auto-batching. Observed on Safari with multi-tab
            // reconnect storms: server logged "Resume Session OK" every time,
            // but the client never showed the user as logged in.
            if (import.meta.env.DEV) {
              console.log("Backend Login Success:", message.payload.user);
            }
            loginRef.current = null;
            const account = message.payload.user?.id ?? null;
            // Someone else signs in on this page. A state from before a gap in
            // the connection is still the last account's view of the room,
            // with what only the owner may see, until this socket has the
            // room's state.
            if (!inRoomRef.current && stateAccountRef.current && stateAccountRef.current !== account) setState(null);
            setUser(message.payload.user);
            setSignInExpired(false);
            userRef.current = message.payload.user;
            accountRef.current = account;
            keepProgrammesOf(account);
            if (message.payload.sessionToken) {
              sessionTokenRef.current = message.payload.sessionToken;
              localStorage.setItem(SESSION_KEY, message.payload.sessionToken);
            }
            joinForChange();
          } else if (message.type === "GUEST_SESSION_OK") {
            // Same inline handling as LOGIN_SUCCESS, and for the same reason:
            // routing identity through `lastMessage` loses it to batching.
            if (message.payload.guestToken) {
              guestTokenRef.current = message.payload.guestToken;
              localStorage.setItem(GUEST_KEY, message.payload.guestToken);
            }
            setUser(message.payload.user);
            userRef.current = message.payload.user;
          } else if (message.type === "LOGIN_NONCE") {
            const waiter = nonceWaiters.current.shift();
            if (waiter) waiter(typeof message.payload?.nonce === 'string' ? message.payload.nonce : null);
          } else if (message.type === "SESSION_INVALID") {
            console.warn("Session Invalid/Expired");
            // Another tab may have signed in anew since. Emptied, not removed:
            // other tabs take a removal for a sign-out.
            if (sessionTokenRef.current && localStorage.getItem(SESSION_KEY) === sessionTokenRef.current) localStorage.setItem(SESSION_KEY, "");
            sessionTokenRef.current = null;
            setUser(null);
            setSignInExpired(accountRef.current !== null);
            userRef.current = null;
            for (const change of roomChanges.current) change.held = true;
            // A page that shows the room keeps it, and with it its player.
            if (!roomShownRef.current) forgetRoom();
            // An expired session must not drop someone in a room back to having
            // no identity at all — fall back to a guest one.
            if (joinedRoomRef.current && socket.readyState === WebSocket.OPEN) {
              socket.send(guestSessionMessage(guestTokenRef.current));
            }
          } else if (message.type === "DELETE_ACCOUNT_SUCCESS") {
            // The account is gone, and with it what this device has of it.
            handleLogout();
          } else if (message.type === "CONSENT_KEPT") {
            // For a listener alone (SafetyProvider). In `lastMessage` it took
            // the place of the channels that the start page waits for: both
            // come right after the connection.
          } else {
            setLastMessage(message);
            if (message.type === "error" && LOGIN_REFUSALS.includes(message.code)) loginRef.current = null;
            // A join the server is too busy for goes again by itself, and the
            // password prompt says so (useJoinRetry): nothing went wrong yet.
            if (message.type === "error" && message.code !== "SERVER_BUSY") {
              if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
              setLastError(message.message);
              setLastErrorCode(message.code || null);
              setLastErrorTimestamp(Date.now());
              console.warn("[CLIENT TRACE] <<< ERROR:", message.message);
              errorClearTimer.current = setTimeout(() => {
                setLastError(null);
                setLastErrorCode(null);
                errorClearTimer.current = null;
              }, 5000);
            }
          }
        } catch (error) {
          console.error("Failed to parse WebSocket message:", error);
          if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
          setLastError("JSON PARSE ERROR: " + error.message);
          setLastErrorCode("UNREADABLE");
          setLastErrorTimestamp(Date.now());
          errorClearTimer.current = setTimeout(() => {
            setLastError(null);
            setLastErrorCode(null);
            errorClearTimer.current = null;
          }, 5000);
        }
      };

      socket.addEventListener("open", handleOpen);
      socket.addEventListener("close", handleClose);
      socket.addEventListener("error", handleError);
      socket.addEventListener("message", handleMessage);

      socket.lastPong = Date.now();
      let wasHidden = false;

      const pingInterval = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          // Room changes this socket took and did not answer
          // (ROOM_CHANGE_RESEND_MS), also while the page is hidden: a change
          // the server dropped would else wait until the host comes back,
          // maybe hours later.
          // Once one is due, all of them go out again, in their order: one
          // sent again on its own could reach the room before a change made
          // earlier that the room has not taken yet, as when it could not
          // read its programme.
          if (ws.current === socket && inRoomRef.current) {
            const at = performance.now();
            const unanswered = roomChanges.current.filter(change => change.socket === socket && sameRoom(change.roomId, roomIdRef.current) && mayGoOut(change));
            const due = unanswered.some(change =>
              change.sentAt <= at - (change.resends < ROOM_CHANGE_RESENDS ? ROOM_CHANGE_RESEND_MS : ROOM_CHANGE_RESEND_LATER_MS));
            if (due) {
              for (const change of unanswered) {
                socket.send(JSON.stringify(change.message));
                change.sentAt = at;
                change.resends += 1;
              }
            }
          }

          if (wasHidden) return;

          socket.lastPingSent = Date.now();
          socket.send(JSON.stringify({ type: "PING" }));

          const now = Date.now();
          const inGracePeriod = lastResumeTime > 0 && (now - lastResumeTime < 15000);
          if (!inGracePeriod && socket.lastPong && (now - socket.lastPong > 12000)) {
            console.warn("[WS] Heartbeat timeout! No PONG in 12s. Force closing.");
            socket.close();
          }
        }
      }, 5000);
      activePingInterval = pingInterval;

      const handleResume = () => {
        lastResumeTime = Date.now();

        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({ type: "PING" }));
          } catch { /* socket may be closing */ }

          setTimeout(() => {
            if (socket.readyState !== WebSocket.OPEN) return;
            if (Date.now() - (socket.lastPong || 0) > 8000) {
              console.warn("[WS] Connection stale after resume. Reconnecting.");
              socket.close();
            }
          }, 4000);
        } else if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
          if (reconnectTimeout) clearTimeout(reconnectTimeout);
          reconnectDelay = 1000;
          reconnectTimeout = setTimeout(connect, 500);
        }
      };

      const handleVisibilityChange = () => {
        if (!document.hidden) {
          wasHidden = false;
          handleResume();
        } else {
          wasHidden = true;
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      activeVisibilityHandler = handleVisibilityChange;

      const handleOnline = () => {
        console.log("[WS] Browser came back online. Reconnecting immediately.");
        if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
          if (reconnectTimeout) clearTimeout(reconnectTimeout);
          reconnectDelay = 1000;
          reconnectTimeout = setTimeout(connect, 300);
        } else if (socket.readyState === WebSocket.OPEN) {
          handleResume();
        }
      };
      window.addEventListener('online', handleOnline);
      activeOnlineHandler = handleOnline;

      window.cuevoteReconnect = handleResume;
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      cleanupConnectionListeners();
      delete window.cuevoteReconnect;
      if (ws.current) {
        try { ws.current.close(); } catch { /* already closed */ }
      }
    };
  }, [clientId, mayGoOut, forgetRoom, followSignOut, handleLogout, sendSignOuts, showError]);

  // The newest change of this type for this room that has no ACK yet: the
  // programme editor, opened again, goes on from a save still on its way.
  const waitingRoomChange = useCallback((type) => {
    const waiting = roomChanges.current.filter(change => change.message.type === type && sameRoom(change.roomId, roomIdRef.current));
    return waiting.length > 0 ? waiting[waiting.length - 1].message : null;
  }, []);

  // The newest change of this type for this room that has not gone out on a
  // socket yet. A newer change of the same type replaces it before it does.
  const unsentRoomChange = useCallback((type) => {
    const waiting = roomChanges.current.filter(change => change.message.type === type && !change.socket && sameRoom(change.roomId, roomIdRef.current));
    return waiting.length > 0 ? waiting[waiting.length - 1].message : null;
  }, []);

  // Whether any change for this room has no ACK yet.
  const roomChangeWaits = useCallback(() => roomChanges.current.some(change => sameRoom(change.roomId, roomIdRef.current)), []);

  // Whether the room took this save of the page, as far as the page knows: it
  // showed it, or answered it as replaced. A room woken after an unload or a
  // restart of the server is another instance and took none of the saves the
  // last one did not write: it takes such a save when it comes again.
  const roomTookSave = useCallback((id) => !!id && (shownBlocks.current.ids.includes(id) || replacedSaves.current.includes(id)), []);

  // What the room said before is no answer to what goes out now.
  const clearError = useCallback(() => {
    setLastError(null);
    setLastErrorCode(null);
  }, []);

  return (
    <WebSocketContext.Provider value={{ state, isConnected, joins, playsTold, showRoom, forgetJoin, sendMessage, subscribe, waitingRoomChange, unsentRoomChange, roomChangeWaits, roomTookSave, lastError, lastErrorCode, lastErrorTimestamp, lastMessage, clientId, user, signInExpired, handleLoginSuccess, handleLogout, requestLoginNonce, showError, serverFeatures, clearMessage: () => setLastMessage(null), clearError, reconnectAttempt, forceReconnect: () => { if (window.cuevoteReconnect) window.cuevoteReconnect(); }, connectionQuality, progressRef, progressAtRef, applePlayerLease }}>
      {children}
    </WebSocketContext.Provider>
  );
}
