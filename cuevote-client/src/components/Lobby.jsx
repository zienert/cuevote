// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from "react-router-dom";
import { Users, Sparkles, UserRound, AlertCircle, CircleAlert, X, LogOut, Search, Lock, Globe, ChevronLeft, ChevronRight, ChevronDown, Flag } from "lucide-react";
import { useWebSocketContext } from "../hooks/useWebSocketContext";
import { useLatestRef } from "../hooks/useLatestRef";
import { useJoinRetry, JOIN_REFUSALS } from "../hooks/useJoinRetry";
import { Consent } from '../contexts/ConsentContext';
import { Language } from '../contexts/LanguageContext';
import { DeleteAccountForm } from './DeleteAccountForm';
import { LanguageSwitcherExports } from './LanguageSwitcher';
const { LanguageSwitcher, languages } = LanguageSwitcherExports;
import { SignInButton } from './SignInButton';
import { useSignIn } from '../hooks/useSignIn';
import { GoogleGIcon } from './GoogleGIcon';
import { YouTubeLogo } from './YouTubeLogo';
import { OwnDataNote } from './OwnDataNote';
import { VideoStill } from './VideoStill';
import { channelLanguages, getFlagEmoji, hasFlag } from '../constants/channelLanguages';
import { formatCount } from '../utils/numbers';
import { Avatar } from './Avatar';

import { LoadingScreen } from './LoadingScreen';
import { BusyLabel } from './Spinner';
import { StatusBar } from './PlayerStatus';
import { textDirection } from './programmeFormat';
import { SegmentedControl } from './SegmentedControl';
import { Toggle } from './Toggle';
import { LegalLinks } from './LegalLinks';
import { ConsentWithdrawn } from './ConsentWithdrawn';
import { displayName, isSignedIn, lobbyNoticeText, participationErrorKey, serverText } from '../utils/participation';
import { programmeErrorKey } from '../utils/programme';
import { useSafety } from '../hooks/useSafety';
import { TextWithName } from './TextWithName';
import { leaveSheets, useAnySheetOpen, useSheetHistory } from '../hooks/useSheetHistory';
import { DEVELOPER_TOKEN_URL } from '../utils/musicKit';
import { forgetChannelPassword, keepChannelPassword } from '../utils/channelPassword';
import { deviceDetection } from '../utils/deviceDetection';
import { setNativeQrButton } from '../utils/nativeBridge';

function useLocalizedCountries(uiLanguage, international) {
    return useMemo(() => {
        const displayNames = new Intl.DisplayNames([uiLanguage, 'en'], { type: 'region' });
        const enDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
        return channelLanguages.map(lang => {
            if (lang.code === 'international') {
                return { ...lang, label: international, search: `${international}\tinternational`.toLowerCase() };
            }
            const localized = displayNames.of(lang.code) || lang.code;
            const english = enDisplayNames.of(lang.code) || lang.code;
            return {
                ...lang,
                label: localized,
                search: `${localized}\t${english}`.toLowerCase(),
            };
        });
    }, [uiLanguage, international]);
}

// The windows over the lobby. One that is taller than the screen, as on a phone
// on its side or with large text, scrolls as a room's do (Header.jsx).
const WINDOW = "fixed inset-0 z-50 flex items-center justify-center overflow-y-auto overscroll-contain bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200";
const WINDOW_CARD = "my-auto min-w-0 w-full bg-card border border-line rounded-2xl p-[min(1.5rem,7.5vw)] shadow-2xl scale-100 animate-in zoom-in-95 duration-200";

// Where the arrow keys can stand below the grid (see focusedIndex): on the
// entries of the footer, and under them on the note that the consent is
// withdrawn, while it is open.
const INDEX_TERMS = -20;
const INDEX_PRIVACY = -21;
const INDEX_WITHDRAW = -22;
const INDEX_NOTE = -23;
const FOOTER_ENTRIES = { [INDEX_TERMS]: 'terms', [INDEX_PRIVACY]: 'privacy', [INDEX_WITHDRAW]: 'withdraw' };

export function Lobby() {
    const navigate = useNavigate();
    const { sendMessage, subscribe, lastMessage, isConnected, lastError, lastErrorCode, user, handleLoginSuccess, handleLogout, state, reconnectAttempt, forceReconnect, roomChangeWaits, forgetJoin } = useWebSocketContext();
    const { mode: signInMode, openSignIn } = useSignIn();
    // The iOS app without Sign in with Apple offers no sign-in (SignInProvider.jsx).
    const appOffersNoSignIn = signInMode === 'none' || signInMode === 'pending';
    // Then a note stands in the header where the sign-in button would be. When
    // the text is large, it moves onto a line of its own instead of being
    // squeezed next to the wordmark.
    const signInNote = signInMode === 'none' && !isSignedIn(user);
    const { hasConsent, showBanner, isAsking, askForConsent, canWithdraw, withdrawConsent, withdrawn, closeWithdrawn } = Consent.useConsent();
    const { t, language, setLanguage } = Language.useLanguage();
    const localizedCountries = useLocalizedCountries(language, t('lobby.international'));
    const [rooms, setRooms] = useState([]);
    const [failedThumbnails, setFailedThumbnails] = useState(new Set());

    // The channel this tab was in is left.
    useEffect(() => forgetChannelPassword(), []);

    const [isOnline, setIsOnline] = useState(navigator.onLine);
    useEffect(() => {
        const update = () => setIsOnline(navigator.onLine);
        window.addEventListener('online', update);
        window.addEventListener('offline', update);
        return () => {
            window.removeEventListener('online', update);
            window.removeEventListener('offline', update);
        };
    }, []);

    // Debounce the LoadingScreen — brief mobile disconnects (< 2.5 s) shouldn't flash the overlay
    // and steal the rooms grid mid-scroll. A page that opens without a connection shows it at
    // once; coming back from a channel the connection is there, and so is the grid.
    const [showConnectingOverlay, setShowConnectingOverlay] = useState(!isConnected);
    useEffect(() => {
        if (isConnected) {
            setShowConnectingOverlay(false);
            return;
        }
        const timer = setTimeout(() => setShowConnectingOverlay(true), 2500);
        return () => clearTimeout(timer);
    }, [isConnected]);

    // The placeholders stay until the first list is there, so they hand over to
    // the channels and not to an empty grid. A server that does not answer
    // gets the grid anyway.
    const [hasList, setHasList] = useState(false);
    useEffect(() => {
        if (!isConnected || hasList) return undefined;
        const timer = setTimeout(() => setHasList(true), 4000);
        return () => clearTimeout(timer);
    }, [isConnected, hasList]);

    // The host's session ran out, and a change of the programme waits for
    // their next sign-in, as in the channel (RoomBody.jsx).
    const waitsForSignIn = !isSignedIn(user) && roomChangeWaits();
    const [signInBarClosed, setSignInBarClosed] = useState(false);
    if (signInBarClosed && !waitsForSignIn) setSignInBarClosed(false);

    // Native Bridge: Sync QR Button State (LOBBY ONLY)
    // The apps draw the QR button above the page, so it would cover the
    // buttons of a sheet or dialog: it hides while one is open.
    const sheetOpen = useAnySheetOpen();
    useEffect(() => {
        // The scanner needs no consent. Its button would only lie over the card
        // that asks for one, or over an open sheet.
        const showQR = !isAsking && !sheetOpen;

        // Android and iOS app, every generation (see nativeBridge.js).
        const sendBridgeMessage = () => setNativeQrButton(showQR);

        // Send immediately
        sendBridgeMessage();

        // Retry mechanics
        const t1 = setTimeout(sendBridgeMessage, 500);
        const t2 = setTimeout(sendBridgeMessage, 1500);
        const t3 = setTimeout(sendBridgeMessage, 3000);

        return () => {
            // Cleanup: Hide button when leaving Lobby
            setNativeQrButton(false);

            clearTimeout(t1);
            clearTimeout(t2);
            clearTimeout(t3);
        };
    }, [isAsking, sheetOpen]);



    // TV Auto-Redirect - DISABLED so user sees Lobby first
    /*
    useEffect(() => {
        if (isTV() && rooms.length > 0) {
            const tvRoom = rooms.find(r => r.name === "TV") || rooms.find(r => r.id === "tv-a56dfad8") || rooms[0];
            if (tvRoom) {
                console.log("[Lobby] TV Detected. Auto-joining:", tvRoom.name);
                navigate(`/room/${tvRoom.id}`);
            }
        }
    }, [rooms, navigate]);
    */

    // Creation State
    const [isCreatingRoom, setIsCreatingRoom] = useState(false);
    const [newRoomName, setNewRoomName] = useState("");
    // The new channel was sent and the server has not answered yet. The dialog
    // stays open with every entry until it has. In a ref too: two presses can
    // come before the next render.
    const [creating, setCreating] = useState(false);
    const creatingRef = useRef(false);
    // Why there is no channel yet: a name with a word that is not allowed is
    // marked at the name, everything else stands above the buttons (a text key).
    const [nameRefused, setNameRefused] = useState(false);
    const [createError, setCreateError] = useState(null);
    const safety = useSafety();
    const userRef = useLatestRef(user);
    const [isPrivate, setIsPrivate] = useState(true);
    const [createPassword, setCreatePassword] = useState("");
    const [languageFlag, setLanguageFlag] = useState('international');
    const [languageFlagOpen, setLanguageFlagOpen] = useState(false);
    const [createFlagSearch, setCreateFlagSearch] = useState("");
    const [provider, setProvider] = useState('youtube');
    // The lobby names the host only if they say so. Off again with every
    // opening of the dialog.
    const [showHost, setShowHost] = useState(false);
    // Whether the server has Apple Music: null until it has answered.
    const [appleMusic, setAppleMusic] = useState(null);
    const appleMusicAvailable = appleMusic === true;

    // The start page says once that the consent is withdrawn. Never beside the
    // consent card: once that is asked for, or a consent is given again, it
    // no longer holds and does not come back.
    const noteOpen = withdrawn && !showBanner && !canWithdraw;
    useEffect(() => {
        if (withdrawn && !noteOpen) closeWithdrawn();
    }, [withdrawn, noteOpen, closeWithdrawn]);

    // Apple Music rooms exist only where the server has a MusicKit key. Its token
    // route answers JSON then; anything else (404, an HTML fallback) means no.
    // Asked for the create dialog, and for the note above: its line about the
    // host of an Apple Music channel is left out where there are none.
    useEffect(() => {
        if (!(isCreatingRoom || noteOpen) || appleMusicAvailable) return undefined;
        let cancelled = false;
        fetch(DEVELOPER_TOKEN_URL, { method: 'HEAD', cache: 'no-store' })
            .then((res) => {
                const isJson = (res.headers.get('content-type') || '').includes('application/json');
                if (!cancelled) setAppleMusic(res.ok && isJson);
            })
            .catch(() => { /* stays YouTube-only */ });
        return () => { cancelled = true; };
    }, [isCreatingRoom, noteOpen, appleMusicAvailable]);

    // Joining State (Password)
    const [showPasswordModal, setShowPasswordModal] = useState(false);
    const [passwordRoomId, setPasswordRoomId] = useState(null);
    const [passwordInput, setPasswordInput] = useState("");
    const [passwordError, setPasswordError] = useState("");
    const sentPasswordRef = useRef(undefined); // The password of this prompt's latest join, undefined before its first
    const joinRetry = useJoinRetry();

    // Profile Modal State (GDPR)
    const [showProfileModal, setShowProfileModal] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    // View State
    const [channelType, setChannelType] = useState('public'); // 'public' | 'private'
    // With the note open the arrow keys start on it: Enter closes it, and the
    // page is free.
    const [focusedIndex, setFocusedIndex] = useState(noteOpen ? INDEX_NOTE : 0);
    // The focus ring belongs to the arrow keys (a TV remote, a keyboard). With a
    // mouse or a finger the card under it is marked by its hover and pressed
    // looks, and nothing is ringed before anyone has pointed at anything.
    const [keyboardFocus, setKeyboardFocus] = useState(() => deviceDetection.isTV());
    const [columns, setColumns] = useState(4);
    const [grid, setGrid] = useState(null);
    const isScrolling = useRef(false);
    // Default to 4 for lg screens
    const [searchQuery, setSearchQuery] = useState("");
    const [filterLanguageFlag, setFilterLanguageFlag] = useState('international');
    const [filterFlagOpen, setFilterFlagOpen] = useState(false);
    const [filterFlagSearch, setFilterFlagSearch] = useState("");
    const filterFlagRef = useRef(null);

    // Keyboard Navigation State
    const INDEX_LANGUAGE = -10;
    const INDEX_PROFILE = -11;
    const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
    const [languageMenuIndex, setLanguageMenuIndex] = useState(0);
    // Back closes these before it leaves the page, as it does a sheet:
    // the Android app answers its back button with the page's history
    // (useSheetHistory). The account deletion is a step inside the profile dialog.
    useSheetHistory(isCreatingRoom, () => setIsCreatingRoom(false));
    useSheetHistory(showPasswordModal, () => closePasswordPrompt());
    useSheetHistory(showProfileModal, () => {
        setShowProfileModal(false);
        setShowDeleteConfirm(false);
    });
    useSheetHistory(showProfileModal && showDeleteConfirm, () => setShowDeleteConfirm(false));
    // The lists that drop down here count as sheets too: Back closes them
    // first, and the apps' QR button gives way while one is open, because it
    // would lie over their rows. The country list belongs to the new-channel
    // dialog and shows only for a public channel.
    useSheetHistory(isCreatingRoom && !isPrivate && languageFlagOpen, () => {
        setLanguageFlagOpen(false);
        setCreateFlagSearch("");
    });
    useSheetHistory(filterFlagOpen, () => {
        setFilterFlagOpen(false);
        setFilterFlagSearch("");
    });
    useSheetHistory(languageMenuOpen, () => setLanguageMenuOpen(false));

    // Pagination State
    const [currentPage, setCurrentPage] = useState(1);
    const ITEMS_PER_PAGE = 18;

    /* 
    const login = useGoogleLogin({
        onSuccess: (tokenResponse) => {
            handleLoginSuccess(tokenResponse);
        },
        onError: () => console.log('Login Failed'),
    });
    */

    // "My channels" lists the account's. Once that is signed out, by hand or
    // because it was deleted on another device, the page shows the public ones,
    // and its profile closes, with the deletion in it.
    useEffect(() => {
        if (isSignedIn(user)) return;
        setChannelType((type) => (type === 'my_channels' ? 'public' : type));
        setShowProfileModal(false);
        setShowDeleteConfirm(false);
    }, [user]);

    // What was typed for a new channel is the account's too: name and password
    // do not wait for whoever signs in next on this device.
    const accountId = isSignedIn(user) ? user.id : null;
    useEffect(() => {
        setIsCreatingRoom(false);
        setNewRoomName("");
        setNameRefused(false);
        setCreateError(null);
        setCreatePassword("");
        setShowHost(false);
        setProvider('youtube');
        setLanguageFlag('international');
        setLanguageFlagOpen(false);
        setCreateFlagSearch("");
    }, [accountId]);

    // Handle Messages
    useEffect(() => {
        if (isConnected) {
            sendMessage({ type: "LIST_ROOMS", payload: { type: channelType } });
        }
    }, [isConnected, sendMessage, channelType]);

    useEffect(() => {
        if (lastMessage) {
            if (lastMessage.type === "ROOM_LIST") {
                setRooms(lastMessage.payload);
                setHasList(true);
            }
        }
    }, [lastMessage]);

    // Dismiss password modal if room no longer exists
    useEffect(() => {
        if (lastErrorCode === "ROOM_NOT_FOUND" && showPasswordModal) {
            setShowPasswordModal(false);
            setPasswordRoomId(null);
            setPasswordInput("");
        }
    }, [lastErrorCode, showPasswordModal]);

    // Handle Join Success (In-Lobby Password Check)
    useEffect(() => {
        if (state && passwordRoomId && state.roomId === passwordRoomId && showPasswordModal) {
            setShowPasswordModal(false);
            // The channel's page joins again, and the server asks again.
            keepChannelPassword(passwordRoomId, sentPasswordRef.current);
            navigate(`/room/${passwordRoomId}`);
        }
    }, [state, passwordRoomId, showPasswordModal, navigate]);


    // How many columns the cards stand in, for the arrow keys. The stylesheet
    // decides it (.cv-lobby-grid): as many as the design has, and fewer where
    // a card would get too narrow for its still. So the grid itself is asked;
    // before it is there, the design's number for this window stands in.
    useEffect(() => {
        const updateColumns = () => {
            const tracks = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter((track) => parseFloat(track) > 0).length : 0;
            if (tracks) setColumns(tracks);
            else if (window.innerWidth >= 1024) setColumns(4);
            else if (window.innerWidth >= 768) setColumns(3);
            else setColumns(2);
        };

        updateColumns();
        window.addEventListener('resize', updateColumns);
        const watch = grid && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateColumns) : null;
        watch?.observe(grid);
        return () => {
            window.removeEventListener('resize', updateColumns);
            watch?.disconnect();
        };
    }, [grid]);

    // Filter rooms based on search and language flag
    const filteredRooms = useMemo(() => {
        let result = rooms.filter(room =>
            room.name.toLowerCase().includes(searchQuery.toLowerCase())
        );

        if (filterLanguageFlag !== 'international') {
            result = result.filter(room => room.language_flag === filterLanguageFlag);
        }

        // Sort: Active First -> Most Listeners -> Alphabetical
        result.sort((a, b) => {
            if (a.isActive && !b.isActive) return -1;
            if (!a.isActive && b.isActive) return 1;

            const listenersA = a.listeners || 0;
            const listenersB = b.listeners || 0;
            if (listenersB !== listenersA) {
                return listenersB - listenersA;
            }

            return a.name.localeCompare(b.name);
        });

        return result;
    }, [rooms, searchQuery, filterLanguageFlag]);

    // Reset page to 1 when filter changes
    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, channelType, filterLanguageFlag]);

    // Calculate Pagination
    // Total virtual items = 1 (Create Button) + filteredRooms.length
    const totalItemsCount = 1 + filteredRooms.length;
    const totalPages = Math.ceil(totalItemsCount / ITEMS_PER_PAGE);

    // Get indices for current page
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;

    // Determine if Create Button is on this page
    const showCreateButton = startIndex === 0;

    // Calculate which rooms to show
    // If showCreateButton is true, we need to take items from filteredRooms starting at 0 to (ITEMS_PER_PAGE - 1)
    // If showCreateButton is false, we take from (startIndex - 1) to (endIndex - 1)
    const roomSliceStart = showCreateButton ? 0 : startIndex - 1;
    const roomSliceEnd = showCreateButton ? ITEMS_PER_PAGE - 1 : endIndex - 1;

    const visibleRooms = filteredRooms.slice(roomSliceStart, roomSliceEnd);

    // Creating a channel takes an account: offers the sign-in, or says how.
    const askToSignIn = () => {
        if (signInMode === 'choice') {
            openSignIn();
        } else if (appOffersNoSignIn) {
            alert(`${t('auth.unavailableInApp')} ${t('auth.guestsCanJoin')}`);
        } else if (!hasConsent) {
            // Signing in needs Google's script: ask for it first.
            askForConsent();
        } else {
            alert(t('lobby.loginToCreate'));
        }
    };

    const handleCreateRoomClick = () => {
        if (!isSignedIn(user)) {
            askToSignIn();
            return;
        }
        setIsCreatingRoom(true);
        setCreateError(null);
        setIsPrivate(true);
        setLanguageFlag('international');
        setCreatePassword("");
        setShowHost(false);
        // The dialog may have closed (Cancel, X, Escape or Back) while its
        // country list was open; the list must not open again by itself.
        setLanguageFlagOpen(false);
        setCreateFlagSearch("");
    };

    const handleRoomClick = (room) => {
        if (room.is_protected) {
            sentPasswordRef.current = undefined; // the last prompt's was for another room, or refused
            setPasswordRoomId(room.id);
            setShowPasswordModal(true);
            setPasswordInput("");
            setPasswordError("");
        } else {
            navigate(`/room/${room.id}`);
        }
    };

    // Handle Keyboard Navigation
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (isCreatingRoom || showPasswordModal || showProfileModal || showDeleteConfirm) return;
            // A sheet or dialog on top (report, rules, channel menu) owns the
            // keyboard: Enter must not open the channel behind it, nor "/"
            // jump to the search.
            if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return;

            // Language Menu Navigation
            if (languageMenuOpen) {
                e.preventDefault(); // Capture all keys when menu is open
                if (e.key === 'Escape' || e.key === 'ArrowLeft') {
                    setLanguageMenuOpen(false);
                    return;
                }
                if (e.key === 'ArrowDown') {
                    setLanguageMenuIndex(prev => Math.min(prev + 1, languages.length - 1));
                    return;
                }
                if (e.key === 'ArrowUp') {
                    setLanguageMenuIndex(prev => Math.max(prev - 1, 0));
                    return;
                }
                if (e.key === 'Enter') {
                    const selectedLang = languages[languageMenuIndex];
                    if (selectedLang) {
                        setLanguage(selectedLang.code);
                    }
                    setLanguageMenuOpen(false);
                    return;
                }
                return;
            }

            // Search Input Handling
            if (document.activeElement.tagName === 'INPUT') {
                if (e.key === 'Escape') {
                    e.target.blur();
                    return;
                }
                if (e.key === 'ArrowDown' || e.key === 'Enter') {
                    e.preventDefault();
                    document.activeElement.blur();
                    setFocusedIndex(-1); // Move focus to Private Filter
                    return;
                }
                if (e.key === 'ArrowLeft' && e.target.selectionStart === 0) {
                    e.preventDefault();
                    document.activeElement.blur();
                    // Go to right-most filter
                    if (isSignedIn(user)) setFocusedIndex(-4); // My Channels
                    else setFocusedIndex(-1); // Private
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    document.activeElement.blur();
                    setFocusedIndex(INDEX_PROFILE); // Go to Profile/Google Button
                }
                return; // Let user type in search
            }

            // The arrow keys move the ring, the Tab key moves the browser's own
            // focus. Enter belongs to the one that moved last: on the report
            // button of a card it opens the report sheet, not the channel.
            if (e.key.startsWith('Arrow')) document.activeElement.blur();
            else if (e.key === 'Enter' && document.activeElement.matches('a[href], button')) return;
            if (e.key.startsWith('Arrow') || e.key === 'Enter') setKeyboardFocus(true);

            // Total items on THIS page
            const currentItemsCount = (showCreateButton ? 1 : 0) + visibleRooms.length;
            const totalItems = currentItemsCount;

            if (e.key === 'ArrowRight') {
                e.preventDefault();
                // Header Navigation
                if (focusedIndex === INDEX_LANGUAGE) setFocusedIndex(INDEX_PROFILE);
                else if (focusedIndex === INDEX_PROFILE) { /* Stop or loop? Stop at Profile (Rightmost) */ }

                // Filter Navigation
                else if (focusedIndex === -2) setFocusedIndex(-1); // Public -> Private
                else if (focusedIndex === -1 && isSignedIn(user)) setFocusedIndex(-4); // Private -> My Channels
                else if (focusedIndex === -1 && !isSignedIn(user)) {
                    // Private -> Search (if no My Channels; a guest has none)
                    document.getElementById('channel-search')?.focus();
                    setFocusedIndex(-3);
                }
                else if (focusedIndex === -4) {
                    // My Channels -> Search
                    document.getElementById('channel-search')?.focus();
                    setFocusedIndex(-3);
                }
                // Footer: Terms -> Privacy -> Withdraw (only while there is a consent)
                else if (focusedIndex === INDEX_TERMS) setFocusedIndex(INDEX_PRIVACY);
                else if (focusedIndex === INDEX_PRIVACY && canWithdraw) setFocusedIndex(INDEX_WITHDRAW);
                else if (focusedIndex >= 0) setFocusedIndex(prev => Math.min(prev + 1, totalItems - 1));
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                // Header Navigation
                if (focusedIndex === INDEX_PROFILE) setFocusedIndex(INDEX_LANGUAGE);
                else if (focusedIndex === INDEX_LANGUAGE) { /* Stop at Language (Leftmost) */ }

                // Footer: Withdraw -> Privacy -> Terms
                else if (focusedIndex === INDEX_WITHDRAW) setFocusedIndex(INDEX_PRIVACY);
                else if (focusedIndex === INDEX_PRIVACY) setFocusedIndex(INDEX_TERMS);

                // Filter Navigation
                else if (focusedIndex === -1) setFocusedIndex(-2); // Private -> Public
                else if (focusedIndex === -4) setFocusedIndex(-1); // My Channels -> Private
                else if (focusedIndex === -2) { /* stay */ }
                else if (focusedIndex >= 0) setFocusedIndex(prev => Math.max(prev - 1, 0));
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                // Header -> Search
                if (focusedIndex === INDEX_LANGUAGE || focusedIndex === INDEX_PROFILE) {
                    document.getElementById('channel-search')?.focus();
                    setFocusedIndex(-3);
                }
                else if (focusedIndex === -3) { // Search -> Filters (handled in Input block mostly, but if focusedIndex is stuck)
                    setFocusedIndex(-1);
                }
                // Footer -> Note, the last stop
                else if (FOOTER_ENTRIES[focusedIndex]) {
                    if (noteOpen) setFocusedIndex(INDEX_NOTE);
                }
                else if (focusedIndex === INDEX_NOTE) { /* stay */ }
                else if (focusedIndex < 0) setFocusedIndex(0); // Filters -> Grid Start
                // Last row of the grid -> Footer
                else if (Math.floor(focusedIndex / columns) >= Math.floor(Math.max(totalItems - 1, 0) / columns)) setFocusedIndex(INDEX_TERMS);
                else {
                    setFocusedIndex(prev => {
                        return Math.min(prev + columns, totalItems - 1);
                    });
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                // Search -> Header
                if (focusedIndex === -3) setFocusedIndex(INDEX_PROFILE);

                // Note -> Footer -> Grid End
                else if (focusedIndex === INDEX_NOTE) setFocusedIndex(INDEX_TERMS);
                else if (FOOTER_ENTRIES[focusedIndex]) setFocusedIndex(Math.max(totalItems - 1, 0));

                // Filters -> Search
                else if (focusedIndex === -1 || focusedIndex === -2 || focusedIndex === -4) {
                    document.getElementById('channel-search')?.focus();
                    setFocusedIndex(-3);
                }
                // Grid -> Filters/Search
                else if (focusedIndex >= 0) {
                    if (focusedIndex < columns) {
                        // Top row -> Search
                        document.getElementById('channel-search')?.focus();
                        setFocusedIndex(-3);
                    } else {
                        setFocusedIndex(prev => prev - columns);
                    }
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (focusedIndex === INDEX_LANGUAGE) {
                    setLanguageMenuOpen(true);
                    // Find current language index
                    const idx = languages.findIndex(l => l.code === language);
                    setLanguageMenuIndex(idx >= 0 ? idx : 0);
                }
                else if (focusedIndex === INDEX_PROFILE) {
                    // A guest has a user object too, but no profile: sign in.
                    if (isSignedIn(user)) setShowProfileModal(true);
                    else {
                        // Trigger Google Login
                        // Since Google button is handled via SDK/Button click, we might need a simulated click or ref
                        // We put an id on the button: 'lobby-auth-button'
                        document.getElementById('lobby-auth-button')?.click();
                    }
                }
                else if (focusedIndex === -2) setChannelType('public');
                else if (focusedIndex === -1) setChannelType('private');
                else if (focusedIndex === -4) setChannelType('my_channels');
                else if (focusedIndex === INDEX_TERMS) navigate('/legal');
                else if (focusedIndex === INDEX_PRIVACY) navigate('/legal?tab=privacy');
                else if (focusedIndex === INDEX_WITHDRAW) { if (canWithdraw) withdrawConsent(); }
                else if (focusedIndex === INDEX_NOTE) closeWithdrawn();
                else if (focusedIndex >= 0 && focusedIndex < totalItems) {
                    if (focusedIndex === 0) {
                        // Create Room (Index 0)
                        handleCreateRoomClick();
                    } else {
                        // Join Room
                        let roomToJoin;
                        if (showCreateButton) {
                            roomToJoin = visibleRooms[focusedIndex - 1]; // Index 0 is safe-guarded above
                        } else {
                            roomToJoin = visibleRooms[focusedIndex];
                        }

                        if (roomToJoin) {
                            handleRoomClick(roomToJoin);
                        }
                    }
                }
            } else if (e.key === '/' || (e.ctrlKey && e.key === 'f') || (e.metaKey && e.key === 'k')) {
                // Focus search
                e.preventDefault();
                document.getElementById('channel-search')?.focus();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visibleRooms, columns, focusedIndex, isCreatingRoom, showPasswordModal, navigate, showCreateButton, user, languageMenuOpen, languageMenuIndex, language, setLanguage, showProfileModal, showDeleteConfirm, canWithdraw, noteOpen, withdrawConsent, closeWithdrawn]);

    // Reset focused index when filtered rooms change. The note keeps the focus
    // it starts with, also when the list arrives; the grid has it once the note
    // is closed.
    useEffect(() => {
        setFocusedIndex(prev => (prev === INDEX_NOTE ? prev : 0));
    }, [visibleRooms.length, currentPage]);
    useEffect(() => {
        setFocusedIndex(prev => (noteOpen ? INDEX_NOTE : prev === INDEX_NOTE ? 0 : prev));
    }, [noteOpen]);

    // Detect scrolling to prevent accidental mouse selection
    useEffect(() => {
        let scrollTimeout;
        const handleScroll = () => {
            isScrolling.current = true;
            clearTimeout(scrollTimeout);
            scrollTimeout = setTimeout(() => {
                isScrolling.current = false;
            }, 100);
        };

        window.addEventListener('scroll', handleScroll, { passive: true });
        return () => {
            window.removeEventListener('scroll', handleScroll);
            clearTimeout(scrollTimeout);
        };
    }, []);

    // Close filter flag dropdown on outside click
    useEffect(() => {
        if (!filterFlagOpen) return;
        const handleClick = (e) => {
            if (filterFlagRef.current && !filterFlagRef.current.contains(e.target)) {
                setFilterFlagOpen(false);
                setFilterFlagSearch("");
            }
        };
        document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, [filterFlagOpen]);

    // Auto-scroll to focused item
    useEffect(() => {
        if (focusedIndex >= 0) {
            const element = document.getElementById(`lobby-item-${focusedIndex}`);
            if (element) {
                element.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        } else if (focusedIndex === INDEX_LANGUAGE) {
            document.getElementById('lobby-language-switcher')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else if (focusedIndex === INDEX_PROFILE) {
            document.getElementById('lobby-profile-section')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else if (FOOTER_ENTRIES[focusedIndex]) {
            document.getElementById('lobby-footer')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focusedIndex]);

    // Closed by hand, the prompt lets nobody in any more: an answer still on
    // its way would open the channel for whoever taps it next.
    const closePasswordPrompt = useCallback(() => {
        setShowPasswordModal(false);
        if (sentPasswordRef.current !== undefined) forgetJoin();
    }, [forgetJoin]);

    // Handle Escape Key to Close Modals
    useEffect(() => {
        const handleEscape = (e) => {
            if (e.key === 'Escape') {
                if (isCreatingRoom) setIsCreatingRoom(false);
                if (showPasswordModal) closePasswordPrompt();
                if (showProfileModal) setShowProfileModal(false);
                if (showDeleteConfirm) setShowDeleteConfirm(false);
            }
        };

        window.addEventListener('keydown', handleEscape);
        return () => window.removeEventListener('keydown', handleEscape);
    }, [isCreatingRoom, showPasswordModal, closePasswordPrompt, showProfileModal, showDeleteConfirm]);

    // The password prompt was closed: nothing goes out for it any more.
    useEffect(() => {
        if (!showPasswordModal) joinRetry.reset();
    }, [showPasswordModal, joinRetry]);

    const sendPasswordJoin = () => {
        sendMessage({ type: "JOIN_ROOM", payload: { roomId: passwordRoomId, password: sentPasswordRef.current } });
    };

    // A refused join from the prompt, as in a room (RoomBody.jsx): 'busy' says
    // nothing about the password, so the same one goes again, for a while. Any
    // other reason shows in the prompt, which covers the toast. Before this
    // prompt has sent a password, the answer belongs to an earlier one.
    const handleJoinRefusalRef = useLatestRef((refusal) => {
        if (!showPasswordModal || sentPasswordRef.current === undefined) return;
        const again = refusal.code === "SERVER_BUSY" && joinRetry.schedule(refusal.retryAfter, sendPasswordJoin);
        if (again) setPasswordError("retrying");
        else setPasswordError(refusal.code === "PASSWORD_REQUIRED" ? "wrong" : serverText(refusal, t));
    });
    useEffect(() => subscribe((message) => {
        // Somebody the owner removed is told so here, too, and that a channel
        // is closed.
        if (message.type === "error" && [...JOIN_REFUSALS, "REMOVED_FROM_ROOM", "ROOM_CLOSED"].includes(message.code)) handleJoinRefusalRef.current(message);
    }), [subscribe, handleJoinRefusalRef]);

    // The create dialog. The lobby lists public channels, and private ones
    // with a password: everyone sees those, and their host may add their name.
    // A private channel without a password is not listed, so nothing is asked.
    // The name as the server writes it (hostLine in its index.js): none for an
    // account whose name nobody else sees.
    const hostName = user?.name_hidden ? '' : [...(user?.name || '').trim()].slice(0, 100).join('');
    const isListed = !isPrivate || createPassword !== '';
    const canShowHost = isListed && hostName !== '';

    const waitForChannel = useCallback((waiting) => {
        creatingRef.current = waiting;
        setCreating(waiting);
    }, []);
    // The answer to a new channel: the channel opens, or the dialog says why
    // not. A channel that was created opens even when its dialog was closed
    // meanwhile, so that nobody has one without knowing.
    const handleCreateAnswerRef = useLatestRef((message) => {
        if (message.type === "ROOM_CREATED") {
            const { id, is_public: isPublic } = message.payload;
            // Auto-share only for private channels (is_public === 0)
            leaveSheets((onSheet) => navigate(`/room/${id}`, { replace: onSheet, state: { showShareOnLoad: !isPublic } }));
            return;
        }
        // No answer to this: a join that goes again by itself, and a server
        // that restarts, where the next connection brings the button back.
        if (message.type !== "error" || !creatingRef.current || message.code === "SERVER_BUSY" || message.code === "SERVER_RESTARTING") return;
        waitForChannel(false);
        if (message.code === "TEXT_NOT_ALLOWED") setNameRefused(true);
        // The rules open over the dialog (SafetyProvider).
        else if (message.code !== "TERMS_REQUIRED") setCreateError(participationErrorKey(message.code) || "errors.failed");
    });
    useEffect(() => subscribe((message) => handleCreateAnswerRef.current(message)), [subscribe, handleCreateAnswerRef]);

    // The connection was lost before the answer came, and is back.
    useEffect(() => {
        if (!isConnected || !creatingRef.current) return;
        waitForChannel(false);
        setCreateError("errors.failed");
    }, [isConnected, waitForChannel]);

    // Signed out while this window, or the terms over it, was open: the
    // account was deleted on another device, or the session has ended.
    const canStillCreate = () => {
        if (isSignedIn(userRef.current)) return true;
        setIsCreatingRoom(false);
        askToSignIn();
        return false;
    };

    // The first channel waits for the terms; after "Agree" it is created.
    const submitCreateRoom = (e) => {
        e.preventDefault();
        if (creatingRef.current || !newRoomName.trim()) return;
        if (!canStillCreate()) return;
        safety.requireTerms(createRoomNow);
    };

    const createRoomNow = () => {
        if (!canStillCreate()) return;
        setNameRefused(false);
        setLanguageFlagOpen(false);
        setCreateFlagSearch("");
        const sent = sendMessage({
            type: "CREATE_ROOM",
            payload: {
                name: newRoomName,
                // The server writes the host's line itself, or none.
                showHost: canShowHost && showHost,
                color: "from-gray-700 to-black",
                isPrivate,
                ...(isPrivate ? { password: createPassword } : {}),
                languageFlag,
                provider: appleMusicAvailable ? provider : 'youtube'
            }
        });
        waitForChannel(sent);
        setCreateError(sent ? null : "errors.notSent");
    };

    const submitPasswordJoin = (e) => {
        e.preventDefault();
        setPasswordError("");
        joinRetry.reset();
        // Attempt to join directly from Lobby
        sentPasswordRef.current = passwordInput;
        sendPasswordJoin();
    };

    // Marked by the arrow keys (see keyboardFocus).
    const isFocused = (index) => keyboardFocus && focusedIndex === index;
    const pointAt = (index) => {
        if (isScrolling.current) return;
        if (keyboardFocus) setKeyboardFocus(false);
        if (focusedIndex !== index) setFocusedIndex(index);
    };
    const createLabel = isSignedIn(user)
        ? t('lobby.createChannel')
        : t(appOffersNoSignIn ? 'auth.unavailableInApp' : 'lobby.loginToCreate');
    // "Everywhere": on a phone a quiet line icon, so that the cards keep the
    // eye; from a tablet up the blue globe, a little light on the black page.
    const worldMark = (size, className = '') => (
        <>
            <Globe size={size} className={`sm:hidden ${className}`} />
            <span className="max-sm:hidden">{getFlagEmoji('international')}</span>
        </>
    );
    const tabClass = (active, index) =>
        `cv-hit flex h-9 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2 text-sm font-medium transition-colors duration-150 sm:flex-none sm:px-3 ${active ? 'bg-raised text-ink' : 'text-ink-2 hover:text-ink'} ${isFocused(index) ? 'relative z-10 text-ink ring-2 ring-accent' : ''}`;
    const avatar = (size) => <Avatar picture={user.picture} name={displayName(user, t)} className={size} />;
    // A channel whose host wants to be named carries the line "Hosted by
    // <name>"; say it in the reader's language. Anything else a channel carries
    // there shows as it is. Most channels carry none ('' or null), and one that
    // an older app created for an account without a name has none either:
    // "Hosted by null", "Hosted by undefined" or "Hosted by " with nothing
    // after it.
    const hostLine = (description) => {
        const text = typeof description === 'string' ? description.trim() : '';
        if (!text || text === 'null' || text === 'undefined') return null;
        const host = /^Hosted by(?:\s+(.*))?$/.exec(text);
        if (!host) return { text };
        const name = (host[1] ?? '').trim();
        if (!name || name === 'null' || name === 'undefined') return null;
        return { name };
    };

    return (
        <div className="min-h-screen bg-page text-ink flex flex-col items-center px-4 sm:px-8 pt-[calc(1.5rem+env(safe-area-inset-top))] sm:pt-[calc(2rem+env(safe-area-inset-top))] pb-[calc(2rem+max(env(safe-area-inset-bottom),var(--consent-note-h,0px)))]">


            <header className={`relative z-50 mb-8 flex w-full max-w-5xl items-center justify-between gap-2 sm:mb-10 sm:gap-4 flex-wrap gap-y-3 ${isSignedIn(user) ? 'sm:flex-nowrap' : ''}`}>
                <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-4">
                    <h1 className="text-[1.75rem] font-bold leading-8 tracking-tight text-accent">
                        CueVote
                    </h1>

                    {/* Language Switcher */}
                    <LanguageSwitcher
                        isOpen={languageMenuOpen}
                        onToggle={(val) => {
                            setLanguageMenuOpen(val);
                            if (val) setFocusedIndex(INDEX_LANGUAGE);
                        }}
                        focused={isFocused(INDEX_LANGUAGE)}
                        focusedLanguageIndex={languageMenuIndex}
                        compact={!isSignedIn(user)}
                    />
                </div>

                {/* Mobile User Profile (Visible only on small screens). The
                    sign-in button says "Sign in" beside Google's logo: the
                    longer "Sign in with Google" does not fit on a phone in
                    most languages. Where even that does not fit (large text, a
                    very narrow phone) the button moves to a row of its own. */}
                <div className={`sm:hidden ${isSignedIn(user) ? 'ms-auto flex-none' : signInNote ? 'min-w-[7rem] flex-[1_1_7rem]' : 'ms-auto min-w-0'}`}>
                    {isSignedIn(user) ? (
                        <button
                            onClick={() => setShowProfileModal(true)}
                            className={`cv-hit flex items-center rounded-full transition-transform duration-150 ease-cv active:scale-95 ${isFocused(INDEX_PROFILE) ? 'ring-2 ring-accent' : ''}`}
                            aria-label={t('header.profileSettings')}
                        >
                            {avatar('h-9 w-9')}
                        </button>
                    ) : (
                        <SignInButton
                            onLoginSuccess={handleLoginSuccess}
                            renderNote={() => (
                                <p className="ms-auto max-w-[10.5rem] text-end text-xs leading-4 text-ink-3">{t('auth.unavailableInApp')}</p>
                            )}
                            render={(performLogin, disabled, kind) => (
                                <button
                                    id="lobby-auth-button-mobile"
                                    type="button"
                                    onTouchEnd={(e) => {
                                        // iOS Fix: Trigger immediately on touch release preventing ghost clicks
                                        e.preventDefault();
                                        performLogin();
                                    }}
                                    onClick={performLogin}
                                    title={kind === 'google' ? t('lobby.signInGoogle') : undefined}
                                    className={`cv-hit flex h-9 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-raised px-2.5 text-xs font-medium text-ink transition-[background-color,transform] duration-150 ease-cv active:scale-95 ${disabled && !isFocused(INDEX_PROFILE) ? 'opacity-60' : 'hover:bg-[#2b2927]'} ${isFocused(INDEX_PROFILE) ? 'ring-2 ring-accent' : ''}`}
                                >
                                    {kind === 'google' && <GoogleGIcon className="h-3.5 w-3.5 flex-none" />}
                                    <span className="truncate">{t('auth.signIn')}</span>
                                </button>
                            )}
                        />
                    )}
                </div>

                {/* Desktop User Profile */}
                <div className={`hidden sm:block ${isSignedIn(user) ? 'min-w-0' : signInNote ? 'min-w-[7rem] flex-[1_1_7rem]' : 'ms-auto min-w-0'}`} id="lobby-profile-section">
                    {isSignedIn(user) ? (
                        <button
                            id="lobby-auth-button"
                            onClick={() => setShowProfileModal(true)}
                            className={`group flex h-10 max-w-full cursor-pointer items-center gap-2.5 rounded-full pl-1 pr-3.5 transition-colors duration-150 hover:bg-raised ${isFocused(INDEX_PROFILE) ? 'bg-raised ring-2 ring-accent' : ''}`}
                            title={t('header.profileSettings')}
                        >
                            {avatar('h-8 w-8')}
                            <span dir="auto" className="cv-bidi min-w-0 truncate text-sm font-medium text-ink-2 transition-colors duration-150 group-hover:text-ink">{displayName(user, t) ? `${t('lobby.welcome')}, ${displayName(user, t)}` : t('lobby.welcome')}</span>
                        </button>
                    ) : (
                        <SignInButton
                            onLoginSuccess={handleLoginSuccess}
                            renderNote={() => (
                                <p className="ms-auto max-w-[18rem] text-end text-sm leading-5 text-ink-3">
                                    {t('auth.unavailableInApp')} {t('auth.guestsCanJoin')}
                                </p>
                            )}
                            render={(performLogin, disabled, kind) => (
                                <button
                                    id="lobby-auth-button"
                                    onClick={performLogin}
                                    className={`cv-btn cv-btn-quiet rounded-full ${disabled && !isFocused(INDEX_PROFILE) ? 'opacity-60' : ''} ${isFocused(INDEX_PROFILE) ? 'ring-2 ring-accent' : ''}`}
                                >
                                    {kind === 'google' && <GoogleGIcon className="h-4 w-4" />}
                                    {kind === 'google' ? t('lobby.signInGoogle') : t('auth.signIn')}
                                </button>
                            )}
                        />
                    )}
                </div>
            </header>

            {waitsForSignIn && !signInBarClosed && (
                <div className="-mx-4 -mt-4 mb-6 self-stretch sm:-mx-8 sm:mb-8">
                    <StatusBar icon={CircleAlert} onClose={() => setSignInBarClosed(true)}>
                        <span dir={textDirection(language)}>{t('programme.signedOutUnsaved')}</span>
                    </StatusBar>
                </div>
            )}

            {/* The connection may send a dropped programme change again
                while the page shows the lobby (WebSocketProvider). A refusal
                of it reads as the channel's editor words it, not as the
                server's English. */}
            {lastError && (
                <div className="pointer-events-none fixed inset-x-0 top-20 z-50 flex justify-center px-4">
                    <div className="animate-fadeIn flex items-center gap-3 rounded-xl border border-red-500/40 bg-[#2a1311] px-4 py-3 text-ink shadow-2xl">
                        <AlertCircle size={18} className="flex-none text-red-400" />
                        <span className="text-sm font-medium">
                            {String(lastErrorCode || '').startsWith('PROGRAMME_')
                                ? `${t('programme.notSaved')}: ${t(programmeErrorKey(lastErrorCode))}`
                                : serverText({ code: lastErrorCode, message: lastError }, t)}
                        </span>
                    </div>
                </div>
            )}

            <main className="w-full max-w-5xl">
                <div className="mb-6 flex flex-col gap-4">
                    <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
                        <h2 className="text-2xl font-semibold leading-8 tracking-tight">{t('lobby.browseChannels')}</h2>

                        {/* Search Bar with integrated Language Filter */}
                        <div className="relative w-full md:w-80" ref={filterFlagRef}>
                            <button
                                type="button"
                                onClick={() => { setFilterFlagOpen(!filterFlagOpen); if (!filterFlagOpen) setFilterFlagSearch(""); }}
                                className={`absolute inset-y-0 left-0 z-10 flex items-center gap-1 rounded-l-xl pl-3 pr-2 transition-colors duration-150 ${filterLanguageFlag !== 'international' ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}`}
                                title={t('lobby.videoLanguage')}
                            >
                                <span className="flex items-center text-base leading-none">
                                    {filterLanguageFlag === 'international' ? worldMark(16) : getFlagEmoji(filterLanguageFlag)}
                                </span>
                                <ChevronDown size={12} className={`transition-transform duration-150 ${filterFlagOpen ? 'rotate-180' : ''}`} />
                            </button>
                            <input
                                id="channel-search"
                                type="text"
                                className={`block h-11 w-full rounded-xl border bg-card pl-14 pr-3 text-base text-ink sm:h-10 placeholder:text-ink-3 transition-[border-color,box-shadow] duration-150 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent/70 sm:text-sm ${filterFlagOpen ? 'border-accent/50' : 'border-line'}`}
                                placeholder={filterFlagOpen ? t('lobby.searchCountries') : t('lobby.searchPlaceholder')}
                                value={filterFlagOpen ? filterFlagSearch : searchQuery}
                                onChange={(e) => filterFlagOpen ? setFilterFlagSearch(e.target.value) : setSearchQuery(e.target.value)}
                            />
                            {filterFlagOpen && (
                                <div className="absolute left-0 top-full z-50 mt-1 w-full origin-top-left overflow-y-auto overscroll-contain rounded-xl border border-line bg-card py-1 shadow-xl animate-in fade-in zoom-in-95 duration-150 ease-cv" style={{ maxHeight: '20rem' }}>
                                    {localizedCountries.filter(lang =>
                                        lang.code === 'international' || lang.search.includes(filterFlagSearch.toLowerCase())
                                    ).map(lang => (
                                        <button
                                            key={lang.code}
                                            onClick={() => { setFilterLanguageFlag(lang.code); setFilterFlagOpen(false); setFilterFlagSearch(""); }}
                                            className={`flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-raised sm:min-h-0 ${filterLanguageFlag === lang.code ? 'bg-accent/10 font-medium text-accent' : 'text-ink'}`}
                                        >
                                            <span className="flex w-5 justify-center text-base leading-none">
                                                {lang.code === 'international' ? worldMark(16, 'text-ink-2') : lang.emoji}
                                            </span>
                                            <span>{lang.label}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Filters: three equal tabs on a phone, as wide as their words
                        above that. Words that do not fit beside each other (large
                        text) take a second row: a page wider than the screen would
                        push the windows out of it. YouTube's logo stands at the end
                        of their row, right above the channels and away from the
                        wordmark; on a phone it takes the next row. It ends where
                        the channels end: its free room on that side is the page's.
                        That next row is what the logo fits into: on a window
                        narrower than the logo (a phone at 200 % zoom) it is as
                        wide as the channels, down to the smallest YouTube
                        allows, and its free room on both sides is the page's.
                        What still has no room sticks out at the start, where it
                        makes no page wider. */}
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <div className="flex w-full flex-wrap gap-1 rounded-xl border border-line bg-card p-1 sm:w-fit">
                        <button onClick={() => setChannelType('public')} className={tabClass(channelType === 'public', -2)}>
                            <Globe size={16} className="max-sm:hidden" /> {t('lobby.public')}
                        </button>
                        <button onClick={() => setChannelType('private')} className={tabClass(channelType === 'private', -1)}>
                            <Lock size={16} className="max-sm:hidden" /> {t('lobby.private')}
                        </button>
                        {isSignedIn(user) && (
                            <button onClick={() => setChannelType('my_channels')} className={tabClass(channelType === 'my_channels', -4)}>
                                <UserRound size={16} className="max-sm:hidden" /> {t('lobby.myChannels')}
                            </button>
                        )}
                    </div>
                    <div className="flex justify-end max-sm:w-full max-sm:[container-type:inline-size] sm:ms-auto">
                        <YouTubeLogo fit className="-my-1 me-[calc(var(--word)*-0.6)]" />
                    </div>
                    </div>
                </div>

                {/* Why others do not find one of these channels. */}
                {channelType === 'my_channels' && !showConnectingOverlay && filteredRooms.filter((room) => room.lobbyNotice).map((room) => (
                    <p key={room.id} dir="auto" className="cv-bidi mb-4 max-w-3xl text-sm leading-relaxed text-ink-2">{lobbyNoticeText(room.name, room.lobbyNotice, t)}</p>
                ))}

                {showConnectingOverlay || !hasList ? (
                    <LoadingScreen embedded isOnline={isOnline} message={t('lobby.connecting')} reconnectAttempt={reconnectAttempt} onForceReconnect={forceReconnect} />
                ) : (<>
                    {/* How many devices are connected stands on the cards, next
                        to titles and pictures from YouTube: the list says first
                        that this number is CueVote's. */}
                    {visibleRooms.length > 0 && <OwnDataNote about="devices" className="mb-3" />}
                    <div ref={setGrid} className="cv-lobby-grid">
                        {/* Create Room Button - Only on First Page */}
                        {showCreateButton && (
                            <button
                                id="lobby-item-0"
                                onClick={() => {
                                    handleCreateRoomClick();
                                    setFocusedIndex(0);
                                }}
                                onMouseEnter={() => pointAt(0)}
                                onMouseMove={() => pointAt(0)}
                                className={`cv-lobby-create group order-first relative flex aspect-[4/3] w-full flex-col self-stretch items-center justify-center gap-3 scroll-mb-24 scroll-mt-56 rounded-2xl border border-accent bg-card px-2 py-2 sm:gap-4 sm:p-5 transition-[background-color,box-shadow,transform] duration-150 ease-cv active:scale-[0.98] ${isFocused(0) ? "ring-4 ring-accent" : "ring-2 ring-accent/50"} ${isSignedIn(user) ? "cursor-pointer hover:bg-raised" : "cursor-not-allowed"}`}
                                title={createLabel}
                            >
                                {/* The lobby's one lit tile: an orange outline, the icon in
                                    orange, the words in ink. The cookie banner below carries
                                    the cookie, so the tile keeps its sparkles in every state.
                                    Reached with the arrow keys (TV remote) the outline
                                    doubles in width. Every tile grows when its words
                                    need more room (large text, a very narrow phone). */}
                                <Sparkles className="h-7 w-7 flex-none text-accent sm:h-8 sm:w-8" strokeWidth={1.75} aria-hidden="true" />
                                <span className="max-w-full hyphens-auto text-center text-sm font-medium text-ink [overflow-wrap:anywhere] sm:text-base">
                                    {createLabel}
                                </span>
                            </button>
                        )}

                        {/* Filtered Rooms */}
                        {filteredRooms.length === 0 && searchQuery && (
                            <div className="col-span-full flex flex-col items-center py-12 text-center text-ink-2">
                                <Search className="mb-2 h-6 w-6 text-ink-3" />
                                <p>{t('lobby.noChannelsFound')} "{searchQuery}"</p>
                            </div>
                        )}

                        {visibleRooms.map((channel, i) => {
                            // Adjust index:
                            // If create button is shown, first room is index 1.
                            // If not, first room is index 0.
                            const actualIndex = showCreateButton ? i + 1 : i;
                            // The video that plays: its still as YouTube made it
                            // (VideoStill.jsx), with its title and its channel on
                            // YouTube under it. Not without the consent to load from
                            // YouTube, and not a picture that did not load: such a
                            // card is plain, as one without a video is.
                            const playing = channel.currentTrack;
                            const hasThumbnail = !!playing?.thumbnail && hasConsent && !failedThumbnails.has(playing.thumbnail);
                            const hosted = hostLine(channel.description);
                            // Every card names where its channel's videos come from,
                            // YouTube's as Apple's, in the same words and the same
                            // look: the lobby shows both side by side, and each
                            // card that shows something of YouTube's says so itself
                            // (YouTube's Developer Policies, III.F.2.b). Plain
                            // words, never translated; the logo with its link
                            // stands once, at the filters.
                            const source = channel.provider === 'apple' ? 'Apple Music' : 'YouTube';
                            const sourceLook = "flex-none font-semibold text-orange-400";
                            // Report this channel: shown on a touch screen, on hover
                            // or focus with a mouse. Not on one's own channels.
                            const reportButton = channelType !== 'my_channels' && !channel.isMine ? (place) => (
                                <button
                                    type="button"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        safety.openReport({ kind: 'room', roomId: channel.id, name: channel.name });
                                    }}
                                    aria-label={t('safety.reportChannelNamed', { name: channel.name })}
                                    title={t('safety.reportChannelNamed', { name: channel.name })}
                                    className={`cv-hit flex items-center justify-center rounded-lg transition-[opacity,background-color,color] duration-150 ease-cv focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 ${place}`}
                                >
                                    <Flag size={15} aria-hidden="true" />
                                </button>
                            ) : null;

                            return (
                                <div
                                    key={channel.id}
                                    id={`lobby-item-${actualIndex}`}
                                    onClick={() => {
                                        setFocusedIndex(actualIndex);
                                        handleRoomClick(channel); // Use handler instead of direct navigate
                                    }}
                                    onMouseEnter={() => pointAt(actualIndex)}
                                    onMouseMove={() => pointAt(actualIndex)}
                                    // A card with a still is as high as the still and its
                                    // words need; the plain cards of its row grow with it.
                                    className={`group relative flex w-full cursor-pointer flex-col self-stretch scroll-mb-24 scroll-mt-56 rounded-2xl border bg-card text-left transition-[border-color,transform] duration-150 ease-cv active:scale-[0.98] ${hasThumbnail ? "" : "aspect-[4/3]"} ${isFocused(actualIndex)
                                        ? "z-10 border-transparent ring-2 ring-accent"
                                        : "border-line hover:border-ink/25"
                                        }`}
                                >
                                    {/* Apple channels never send a thumbnail, so a warm glow
                                        from the label's corner fills the card instead. */}
                                    {channel.provider === 'apple' && (
                                        <div className="absolute inset-0 overflow-hidden rounded-[15px]">
                                            <div className="absolute inset-0 bg-[radial-gradient(130%_100%_at_0%_0%,rgba(249,115,22,0.22),transparent_60%)]" />
                                        </div>
                                    )}

                                    {/* On a plain card the report button has the corner. */}
                                    {!hasThumbnail && reportButton?.("absolute right-2 top-2 z-20 h-8 w-8 bg-black/35 text-white/75 backdrop-blur-sm hover:bg-black/55 hover:text-white")}

                                    <div className="relative z-10 flex flex-1 flex-col p-3 sm:p-5">
                                        {hasThumbnail ? (
                                            // The still stands in the card as in a frame, as far
                                            // from its edge as the words are. Nothing lies on it:
                                            // no shade, no label, no button.
                                            <div className="min-w-0 pb-3 sm:pb-4">
                                                <VideoStill
                                                    src={playing.thumbnail}
                                                    className="w-full"
                                                    onFail={() => setFailedThumbnails(prev => new Set(prev).add(playing.thumbnail))}
                                                />
                                                {playing.title && (
                                                    <p dir="auto" title={playing.title} className="cv-bidi mt-2 line-clamp-2 break-words text-[13px] font-medium leading-[18px] text-ink">
                                                        {playing.title}
                                                    </p>
                                                )}
                                                {/* The source leads the line and keeps its place;
                                                    a long name of the video's channel is what
                                                    gets cut. */}
                                                <p className="mt-0.5 flex min-w-0 items-baseline text-xs leading-4">
                                                    <span className={sourceLook}>{source}</span>
                                                    {playing.artist && (
                                                        <>
                                                            <span aria-hidden="true" className="flex-none whitespace-pre text-ink-3">{' · '}</span>
                                                            <span dir="auto" className="cv-bidi min-w-0 truncate text-ink-2">{playing.artist}</span>
                                                        </>
                                                    )}
                                                </p>
                                            </div>
                                        ) : (
                                            // The source in words, set like the rest of the card: Apple
                                            // allows its badges and icon only as links to Apple Music,
                                            // and the name stays "Apple Music" in every language. The
                                            // line also keeps a long name from under the report button.
                                            <span className={`min-h-6 text-xs ${sourceLook}`}>
                                                {source}
                                            </span>
                                        )}

                                        <div className="mt-auto min-w-0">
                                            {/* The whole name, on up to two lines. */}
                                            <h3 dir="auto" className="cv-bidi line-clamp-2 break-words text-base font-semibold leading-snug text-ink sm:text-lg sm:leading-6">
                                                {channel.name}
                                            </h3>
                                            {/* The host, where they chose to be named: one line, and none
                                                on a phone, where the card has no room for it. Most cards
                                                have none, and the name stands right above the numbers. */}
                                            {hosted && (
                                                <p dir="auto" className="cv-bidi mt-0.5 line-clamp-1 text-sm text-ink-2 max-sm:hidden">
                                                    {hosted.text ?? <TextWithName text={t('lobby.hostedBy')} name={hosted.name} />}
                                                </p>
                                            )}

                                            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs font-medium text-ink-2 sm:mt-3">
                                                <div className="flex items-center gap-1.5 tabular-nums">
                                                    <Users size={14} className="text-ink-3" /> <span>{formatCount(channel.listeners, language)} {t('lobby.live')}</span>
                                                </div>
                                                <div className="ms-auto flex items-center gap-2">
                                                    {/* Beside a still the report button stands here, with
                                                        the card's other small signs. */}
                                                    {hasThumbnail && reportButton?.("-my-2 h-7 w-7 text-ink-3 hover:bg-raised hover:text-ink")}
                                                    {channel.is_protected && <Lock size={14} className="text-ink-2" />}
                                                    <span className="flex h-4 items-center text-sm leading-none" title={localizedCountries.find(l => l.code === channel.language_flag)?.label || t('lobby.international')}>
                                                        {/* The globe also for a country the lobby has no flag for. */}
                                                        {hasFlag(channel.language_flag)
                                                            ? getFlagEmoji(channel.language_flag)
                                                            : worldMark(14, 'text-ink-3')}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </>)
                }

                {/* Pagination Controls */}
                {
                    totalPages > 1 && (
                        <div className="mt-8 flex items-center justify-center gap-4">
                            <button
                                onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                                disabled={currentPage === 1}
                                className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-card text-ink-2 transition-colors duration-150 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                <ChevronLeft size={18} />
                            </button>

                            <div className="text-sm font-medium tabular-nums text-ink-2">
                                <span className="text-ink">{currentPage}</span> / <span className="text-ink">{totalPages}</span>
                            </div>

                            <button
                                onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                                disabled={currentPage === totalPages}
                                className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-card text-ink-2 transition-colors duration-150 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                <ChevronRight size={18} />
                            </button>
                        </div>
                    )
                }
            </main >

            {/* Create Room Modal */}
            {
                isCreatingRoom && (
                    <div className={WINDOW}>
                        <div className={`${WINDOW_CARD} max-w-md`}>
                            <div className="flex justify-between items-center gap-3 mb-6">
                                <h3 className="min-w-0 text-xl font-semibold text-ink [overflow-wrap:anywhere]">{t('lobby.createNewChannel')}</h3>
                                <button onClick={() => setIsCreatingRoom(false)} aria-label={t('header.close')} className="shrink-0 text-ink-3 hover:text-ink transition-colors duration-150">
                                    <X size={24} />
                                </button>
                            </div>

                            <form onSubmit={submitCreateRoom}>
                                <div className="space-y-4">
                                    <div>
                                        <label className="block text-sm font-medium text-ink-2 mb-1.5">{t('lobby.channelName')}</label>
                                        <input
                                            type="text"
                                            value={newRoomName}
                                            onChange={(e) => {
                                                setNewRoomName(e.target.value.slice(0, 100));
                                                setNameRefused(false);
                                            }}
                                            aria-invalid={nameRefused || undefined}
                                            placeholder={t('lobby.channelNamePlaceholder')}
                                            maxLength={100}
                                            className="w-full bg-page border border-line rounded-xl px-4 py-3 text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent transition-colors duration-150"
                                            autoFocus
                                        />
                                        <div className="flex justify-end gap-3 mt-1">
                                            {nameRefused && <span role="alert" className="mr-auto text-xs text-red-400">{t('errors.textNotAllowed')}</span>}
                                            <span className={`text-xs ${newRoomName.length >= 100 ? 'text-red-500 font-bold' : 'text-ink-3'}`}>
                                                {newRoomName.length}/100
                                            </span>
                                        </div>
                                    </div>

                                    {/* The sources in words: Apple allows its badges and icon only
                                        as links to Apple Music, YouTube its logo only as a link to
                                        YouTube content, and neither is a link here. */}
                                    {appleMusicAvailable && (
                                        <div>
                                            <p id="create-source-label" className="block text-sm font-medium text-ink-2 mb-1.5">{t('appleMusic.source')}</p>
                                            <SegmentedControl
                                                labelledBy="create-source-label"
                                                value={provider}
                                                onChange={setProvider}
                                                options={[
                                                    { value: 'youtube', label: 'YouTube' },
                                                    { value: 'apple', label: 'Apple Music' },
                                                ]}
                                            />
                                            {provider === 'apple' && (
                                                <p className="mt-2 text-xs text-ink-2 animate-in fade-in slide-in-from-top-1 duration-200">{t('appleMusic.sourceHint')}</p>
                                            )}
                                        </div>
                                    )}

                                    <div>
                                        <p id="create-privacy-label" className="block text-sm font-medium text-ink-2 mb-1.5">{t('lobby.privacy')}</p>
                                        <SegmentedControl
                                            labelledBy="create-privacy-label"
                                            wrap
                                            value={isPrivate ? 'private' : 'public'}
                                            onChange={(choice) => {
                                                if (choice === 'public') {
                                                    setIsPrivate(false);
                                                    return;
                                                }
                                                setIsPrivate(true);
                                                setLanguageFlag('international');
                                                setLanguageFlagOpen(false);
                                            }}
                                            options={[
                                                { value: 'public', label: t('lobby.public'), icon: Globe },
                                                { value: 'private', label: t('lobby.private'), icon: Lock },
                                            ]}
                                        />
                                    </div>

                                    {!isPrivate && (
                                        <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                                            <label className="block text-sm font-medium text-ink-2 mb-1.5">{t('lobby.videoLanguage')}</label>
                                            <div className="relative">
                                                {languageFlagOpen ? (
                                                    <div className="w-full bg-page border border-accent/50 rounded-xl px-4 py-3 flex items-center gap-2">
                                                        <span className="text-lg">{getFlagEmoji(languageFlag)}</span>
                                                        <input
                                                            type="text"
                                                            className="min-w-0 flex-1 bg-transparent text-ink text-sm focus:outline-none placeholder:text-ink-3"
                                                            placeholder={t('lobby.searchCountries')}
                                                            value={createFlagSearch}
                                                            onChange={(e) => setCreateFlagSearch(e.target.value)}
                                                            autoFocus
                                                        />
                                                        <button type="button" onClick={() => { setLanguageFlagOpen(false); setCreateFlagSearch(""); }} className="text-ink-3 hover:text-ink">
                                                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => { setLanguageFlagOpen(true); setCreateFlagSearch(""); }}
                                                        className="w-full bg-page border border-line rounded-xl px-4 py-3 text-ink text-left flex items-center justify-between hover:border-ink/25 transition-colors duration-150"
                                                    >
                                                        <span className="flex min-w-0 items-center gap-2">
                                                            <span className="text-lg">{getFlagEmoji(languageFlag)}</span>
                                                            <span className="min-w-0 [overflow-wrap:anywhere]">{localizedCountries.find(l => l.code === languageFlag)?.label || t('lobby.international')}</span>
                                                        </span>
                                                        <svg className="w-4 h-4 shrink-0 text-ink-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                                                    </button>
                                                )}
                                                {languageFlagOpen && (
                                                    <div className="absolute z-50 mt-1 w-full bg-card border border-line rounded-xl shadow-xl animate-in fade-in zoom-in-95 duration-150 overflow-y-auto py-1" style={{ maxHeight: '14rem' }}>
                                                        {localizedCountries.filter(lang =>
                                                            lang.code === 'international' || lang.search.includes(createFlagSearch.toLowerCase())
                                                        ).map(lang => (
                                                            <button
                                                                key={lang.code}
                                                                type="button"
                                                                onClick={() => { setLanguageFlag(lang.code); setLanguageFlagOpen(false); setCreateFlagSearch(""); }}
                                                                className={`w-full text-left px-4 py-2 text-sm flex items-center gap-2 hover:bg-raised transition-colors duration-150 ${languageFlag === lang.code ? 'text-accent font-medium bg-accent/10' : 'text-ink'}`}
                                                            >
                                                                <span className="text-base">{lang.emoji}</span>
                                                                <span className="min-w-0 [overflow-wrap:anywhere]">{lang.label}</span>
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {isPrivate && (
                                        <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                                            <label className="block text-sm font-medium text-ink-2 mb-1.5">{t('lobby.passwordOptional')}</label>
                                            {/* 72: the server refuses a longer one. */}
                                            <input
                                                type="text"
                                                value={createPassword}
                                                onChange={(e) => setCreatePassword(e.target.value)}
                                                placeholder={t('lobby.passwordPlaceholder')}
                                                maxLength={72}
                                                className="w-full bg-page border border-line rounded-xl px-4 py-3 text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent transition-colors duration-150"
                                            />
                                        </div>
                                    )}

                                    {/* What the lobby shows of a listed channel: the channel
                                        itself, and the host's name only if they turn it on. The
                                        words on the switch are the line as the lobby will say it;
                                        the name keeps its own writing direction (U+2068, U+2069).
                                        It opens with the first letter of a password; the dialog
                                        grows instead of jumping. */}
                                    <div className={`!mt-0 grid transition-[grid-template-rows] duration-200 ease-cv motion-reduce:transition-none ${isListed ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                                        <div className="min-h-0 overflow-hidden" inert={!isListed}>
                                            <p className="mb-1.5 pt-4 text-sm font-medium text-ink-2">{t('lobby.listedNote')}</p>
                                            {hostName !== '' && (
                                                // With very large text the switch goes under the words.
                                                <div className="flex flex-wrap items-center justify-end gap-x-3 rounded-xl border border-line bg-page py-2 pl-4 pr-3">
                                                    <label id="create-host-label" htmlFor="create-host" className="min-w-0 flex-1 basis-36 cursor-pointer py-1 text-sm text-ink [overflow-wrap:anywhere]">
                                                        {t('lobby.showHost', { line: t('lobby.hostedBy', { name: `\u2068${hostName}\u2069` }) })}
                                                    </label>
                                                    <Toggle id="create-host" on={showHost} onChange={setShowHost} labelledBy="create-host-label" />
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                </div>

                                <div className="pt-4 border-t border-line mt-6">
                                    {createError && <p role="alert" className="mb-3 text-sm text-red-400">{t(createError)}</p>}
                                    <div className="flex flex-wrap justify-end gap-3">
                                        <button
                                            type="button"
                                            onClick={() => setIsCreatingRoom(false)}
                                            className="cv-btn cv-btn-ghost h-auto min-h-10 py-2"
                                        >
                                            {t('lobby.cancel')}
                                        </button>
                                        <button
                                            type="submit"
                                            disabled={creating || !newRoomName.trim()}
                                            className="cv-btn cv-btn-accent h-auto min-h-10 px-5 py-2 font-semibold"
                                        >
                                            <BusyLabel busy={creating}>{t('lobby.createChannel')}</BusyLabel>
                                        </button>
                                    </div>
                                </div>
                            </form>
                        </div>
                    </div >
                )
            }

            {
                showPasswordModal && (
                    <div className={WINDOW}>
                        <div className={`${WINDOW_CARD} max-w-sm`}>
                            <div className="flex justify-between items-center gap-3 mb-6">
                                <h3 className="min-w-0 text-xl font-semibold text-ink flex items-center gap-2 [overflow-wrap:anywhere]">
                                    <Lock size={18} className="shrink-0 text-ink-2" /> {t('app.privateChannel')}
                                </h3>
                                <button onClick={closePasswordPrompt} aria-label={t('header.close')} className="shrink-0 text-ink-3 hover:text-ink transition-colors duration-150">
                                    <X size={24} />
                                </button>
                            </div>

                            <form onSubmit={submitPasswordJoin} className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-ink-2 mb-1.5">{t('lobby.enterPassword')}</label>
                                    <input
                                        type="password"
                                        value={passwordInput}
                                        onChange={(e) => setPasswordInput(e.target.value)}
                                        placeholder={t('lobby.passwordInputPlaceholder')}
                                        className={`w-full bg-page border ${passwordError && passwordError !== "retrying" ? 'border-red-500 focus:border-red-500' : 'border-line focus:border-accent'} rounded-xl px-4 py-3 text-ink placeholder:text-ink-3 focus:outline-none transition-colors duration-150`}
                                        autoFocus
                                    />
                                    {passwordError && (
                                        <div className={`${passwordError === "retrying" ? 'text-ink-2' : 'text-red-500'} text-sm mt-2 font-medium animate-in slide-in-from-top-1`}>
                                            {passwordError === "wrong" ? t('lobby.wrongPassword') : passwordError === "retrying" ? t('app.retrying') : passwordError}
                                        </div>
                                    )}
                                </div>

                                <button
                                    type="submit"
                                    className="cv-btn cv-btn-accent mt-2 h-auto min-h-11 w-full py-2 font-semibold"
                                >
                                    {t('lobby.unlockJoin')}
                                </button>
                            </form>
                        </div>
                    </div>
                )
            }

            {/* Profile Modal (Copy from Header) */}
            {
                showProfileModal && (
                    <div
                        className={WINDOW}
                        onClick={() => { setShowProfileModal(false); setShowDeleteConfirm(false); }}
                    >
                        <div
                            className={`${WINDOW_CARD} max-w-sm`}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex flex-col items-center mb-6">
                                <Avatar picture={user?.picture} name={displayName(user, t)} className="mb-4 h-20 w-20" textClassName="text-3xl" />
                                {/* An account made with Sign in with Apple may have no name and,
                                    with a hidden address, no address the server shows. */}
                                <h3 dir="auto" className="cv-bidi text-xl font-semibold text-ink">{displayName(user, t) || t('auth.yourAccount')}</h3>
                                {user?.email && <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">{user.email}</p>}
                                {user?.name_hidden && <p dir="auto" className="cv-bidi mt-3 text-sm leading-relaxed text-ink-2">{t('safety.nameHidden')}</p>}
                            </div>

                            {!showDeleteConfirm ? (
                                <div className="space-y-3">
                                    <button
                                        onClick={() => {
                                            handleLogout();
                                            setShowProfileModal(false);
                                        }}
                                        className="cv-btn cv-btn-quiet h-auto min-h-11 w-full py-2"
                                    >
                                        <LogOut size={18} /> {t('lobby.signOut')}
                                    </button>

                                    <div className="pt-4 border-t border-line mt-4">
                                        <button
                                            onClick={() => setShowDeleteConfirm(true)}
                                            className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-red-900/30 text-red-500 hover:bg-red-950/30 hover:border-red-900/50 transition-colors text-sm font-medium"
                                        >
                                            {t('lobby.deleteAccount')}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <DeleteAccountForm onCancel={() => setShowDeleteConfirm(false)} />
                            )}
                        </div>
                    </div>
                )
            }

            <footer id="lobby-footer" className="mt-12 w-full max-w-5xl">
                <LegalLinks
                    marked={isFocused(focusedIndex) ? FOOTER_ENTRIES[focusedIndex] ?? null : null}
                />
            </footer>

            {noteOpen && (
                <ConsentWithdrawn
                    // For the host of an Apple Music channel Apple's player loads
                    // without this consent. Left out where the server has none.
                    appleHost={isSignedIn(user) && appleMusic !== false}
                    marked={isFocused(INDEX_NOTE)}
                    onClose={closeWithdrawn}
                />
            )}
        </div >
    );
}
