// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import PropTypes from "prop-types";
import { SignInButton } from "./SignInButton";
import { iosAppCan, shareInIOSApp } from "../utils/nativeBridge";
import { GoogleGIcon } from "./GoogleGIcon";
import { LogOut, Settings, List, Send, QrCode, Library, Copy, Check, Scale, ChevronLeft, Ellipsis, Lock, Share, UserRound } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Language } from '../contexts/LanguageContext';
import { deviceDetection } from '../utils/deviceDetection';
import { DeleteAccountForm } from './DeleteAccountForm';
import { YouTubeLogo } from './YouTubeLogo';
import { SegmentedControl } from './SegmentedControl';
import { displayName, isSignedIn } from '../utils/participation';
import { Avatar } from "./Avatar";
import { useSheetHistory } from "../hooks/useSheetHistory";


export function Header({
  onGoHome,
  onShowSuggest,
  user,
  onLoginSuccess,
  onLogout,
  isOwner,
  showQRCode,
  onShowQRCode,
  showSettings,
  onToggleSettings,
  onCloseSettings,
  mode,
  onPlaylist,
  onSuggest,
  onShare,
  onLibrary,
  onClosePlaylist,
  showSuggest,
  suggestionsEnabled,
  suggestLock,
  ownerBypass,
  playlistViewMode,
  onFullscreenOverlay,
  // An Apple Music room plays nothing from YouTube, so it carries no YouTube attribution.
  showYouTubeAttribution = true,
  // The row of YouTube's logo under a phone's tabs. Off where the room has
  // no room for it: the logo then stands in what the room opened instead
  // (the card with the waiting requests), or the window is too low for it.
  // From a tablet up the logo always stands in the header. `logoRowRef`: the
  // logo of that row, for the room's sums.
  logoRow = true,
  logoRowRef,
  // A phone held sideways: a low window, so its header is one row, and the
  // room has YouTube's logo beside its suggest field.
  sideways = false,
  // Phones: the channel's name, and whether this device has a player view
  // besides the playlist and the library.
  channelName,
  hasPlayerView = false,
  // The channel's "More": report it, blocked people, rules and contact.
  onMore,
  // How many requests wait that the room has no space to show; the settings
  // lead to them.
  waitingRequests = 0,
}) {
  const headerRef = React.useRef(null);
  const [showExitConfirm, setShowExitConfirm] = React.useState(false);
  const [showProfileModal, setShowProfileModal] = React.useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false); // Account Delete
  // Back closes these before it leaves the page, as it does a sheet:
  // the Android app answers its back button with the page's history
  // (useSheetHistory). The account deletion is a step inside the profile dialog.
  useSheetHistory(showExitConfirm, () => setShowExitConfirm(false));
  useSheetHistory(showProfileModal, () => {
    setShowProfileModal(false);
    setShowDeleteConfirm(false);
  });
  useSheetHistory(showProfileModal && showDeleteConfirm, () => setShowDeleteConfirm(false));
  // const [showDeleteChannelConfirm, setShowDeleteChannelConfirm] = React.useState(false); // Moved to SettingsView
  // const [deleteChannelText, setDeleteChannelText] = React.useState(""); // Moved to SettingsView

  const [exitConfirmIndex, setExitConfirmIndex] = React.useState(0); // 0 = Cancel, 1 = Leave
  // const [showQRCode, setShowQRCode] = React.useState(false); // Removed local state
  const [copied, setCopied] = React.useState(false);

  useEffect(() => {
    onFullscreenOverlay?.(showExitConfirm || showProfileModal);
    return () => onFullscreenOverlay?.(false);
  }, [showExitConfirm, showProfileModal, onFullscreenOverlay]);
  const pillsRef = useRef(null);
  const settingsPillRef = useRef(null);
  const dragRef = useRef({ startX: 0, startScrollLeft: 0, isDragging: false });
  const [isPillDragging, setIsPillDragging] = React.useState(false);
  // The profile, with the deletion in it, is the account's. It closes once that
  // is signed out, also because it was deleted on another device (as in the lobby).
  useEffect(() => {
    if (isSignedIn(user)) return;
    setShowProfileModal(false);
    setShowDeleteConfirm(false);
  }, [user]);
  const { t } = Language.useLanguage();
  const isTouchDevice = deviceDetection.isMobile() || deviceDetection.isTablet();

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (!headerRef.current) return;
      if (headerRef.current.contains(event.target)) return;
      if (event.target.closest(".keep-open")) return;
      // Do not close settings if exit confirm is open to avoid conflict
      if (showExitConfirm) return;
      // onShowSuggest(false); // User requested to keep suggest bar open on back key press (click outside)
      // setShowSettings(false); // Handled by onClose prop if we passed it, but for now we rely on explicit toggle or outside click logic in App? 
      // Actually App handles "click outside"? No, Header handles click outside for its own menus.
      // But SettingsView is now separate. Header doesn't control it.
      // So removing setShowSettings(false) here is correct.
      // Close QR code if clicked outside (unless it's the QR code modal content)
      if (!event.target.closest(".qr-code-modal")) {
        onShowQRCode(false);
        setCopied(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [onShowSuggest, showExitConfirm, onShowQRCode]); // Added onShowQRCode to dependency array

  // Handle Keyboard Navigation for Exit Confirmation
  useEffect(() => {
    if (!showExitConfirm) return;

    const handleKeyDown = (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setExitConfirmIndex(1); // Move to Leave
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setExitConfirmIndex(0); // Move to Cancel
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (exitConfirmIndex === 1) {
          onGoHome();
          setShowExitConfirm(false);
          onShowSuggest(false);
        } else {
          setShowExitConfirm(false);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setShowExitConfirm(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showExitConfirm, exitConfirmIndex, onGoHome, onShowSuggest]);

  // Handle Escape Key for other modals
  useEffect(() => {
    const handleEscape = (e) => {
      if (e.key === 'Escape') {
        // if (showSettings) setShowSettings(false); // Handled by App
        if (showProfileModal) setShowProfileModal(false);
        if (showDeleteConfirm) setShowDeleteConfirm(false);
        // We can safely call these even if not open, assuming they set boolean state
        onShowSuggest(false);
        onShowQRCode(false);
      }
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [showProfileModal, showDeleteConfirm, onShowSuggest, onShowQRCode]);

  // With large text the row is wider than its place: from its start again when
  // its buttons change, unless a count on the settings has to be seen.
  const requestsUnseen = waitingRequests > 0;
  useLayoutEffect(() => {
    const el = pillsRef.current;
    if (el) el.scrollLeft = 0;
    if (requestsUnseen) settingsPillRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [mode, isOwner, requestsUnseen]);

  useEffect(() => {
    const el = pillsRef.current;
    if (!el) return;
    const DRAG_THRESHOLD = 4;

    const onMouseMove = (e) => {
      const { startX, startScrollLeft, isDragging } = dragRef.current;
      const dx = e.clientX - startX;
      if (!isDragging && Math.abs(dx) > DRAG_THRESHOLD) {
        dragRef.current.isDragging = true;
        setIsPillDragging(true);
      }
      if (dragRef.current.isDragging) {
        e.preventDefault();
        el.scrollLeft = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, startScrollLeft - dx));
      }
    };

    const onMouseUp = () => {
      if (dragRef.current.isDragging) setIsPillDragging(false);
      dragRef.current = { startX: 0, startScrollLeft: 0, isDragging: false };
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    const onMouseDown = (e) => {
      dragRef.current = {
        startX: e.clientX,
        startScrollLeft: el.scrollLeft,
        isDragging: false,
      };
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    };

    el.addEventListener("mousedown", onMouseDown);
    return () => {
      el.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  const effectiveIsOwner = isOwner && ownerBypass;
  const suggestDisabled = !suggestionsEnabled && !effectiveIsOwner;

  // The room's views and actions: quiet buttons, the open one a step lighter.
  // Suggesting is the one thing everyone comes here to do, so it alone
  // carries the accent.
  const pillClass = (active, accent = false) =>
    `keep-open flex h-8 items-center gap-2 px-2.5 rounded-lg text-sm font-medium whitespace-nowrap transition-[background-color,color,transform] duration-150 ease-cv active:scale-[0.97] flex-shrink-0 ${
      active
        ? (accent ? "bg-accent/15 text-accent" : "bg-raised text-ink")
        : (accent ? "text-accent hover:bg-accent/10" : "text-ink-2 hover:bg-raised hover:text-ink")
    }`;

  const isPlaylistMode = mode === "playlist" || mode === "library";

  const settingsLabel = requestsUnseen
    ? `${t('header.settings')}: ${t('header.reviewRequests')} (${waitingRequests})`
    : t('header.settings');
  const settingsIcon = (size) => (
    <span className="relative flex">
      <Settings size={size} />
      {requestsUnseen && (
        <span className="absolute -top-2 start-2 min-w-4 rounded-full bg-accent px-1 text-center text-[0.6875rem] font-semibold leading-4 tabular-nums text-accent-ink">{waitingRequests}</span>
      )}
    </span>
  );

  // The suggest button and the lock take each other's place. Focus on the one
  // that goes moves to the one that comes, or a keyboard user is put back at
  // the top of the page. A button that loses focus while still in the page,
  // or to another element, lets go of it.
  const lockRef = useRef(null);
  const suggestRef = useRef(null);
  const swapFocus = useRef(false);
  const holdFocus = () => { swapFocus.current = true; };
  const releaseFocus = (event) => {
    if (event.relatedTarget || event.currentTarget.isConnected) swapFocus.current = false;
  };
  useEffect(() => {
    if (!swapFocus.current) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (suggestLock ? lockRef : suggestRef).current?.focus();
  }, [suggestLock]);
  const suggestFocus = { ref: suggestRef, onFocus: holdFocus, onBlur: releaseFocus };

  // While guests cannot add titles, the suggest button gives way to the time
  // they can again. It follows the row of buttons but stands outside it, so
  // the time stays in sight when the row scrolls.
  const suggestLockButton = suggestLock && (
    // aria-disabled, not disabled: a disabled button is out of the Tab order,
    // and a keyboard user would never hear when suggesting opens again.
    <button ref={lockRef} onFocus={holdFocus} onBlur={releaseFocus} type="button" aria-disabled="true" className="-ml-0.5 flex h-8 flex-shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-sm font-medium tabular-nums text-ink-2">
      <Lock size={16} className="text-ink-3" aria-hidden="true" />
      <span>{suggestLock}</span>
    </button>
  );

  // A tablet's browser shows it next to the playlist and the library. Upright,
  // most languages have no room for a third word there: the icon stands alone.
  const settingsPill = isOwner && (
    <button ref={settingsPillRef} data-room-settings onClick={onToggleSettings} title={hasPlayerView ? undefined : settingsLabel} aria-label={settingsLabel} className={pillClass(showSettings)}>
      {settingsIcon(16)}<span className={`${requestsUnseen ? "ms-2.5" : ""} ${hasPlayerView ? "" : "max-lg:hidden"}`}>{t('header.settings')}</span>
    </button>
  );

  const renderPills = ({ includeSuggest = !isTouchDevice && !suggestLock } = {}) => {
    if (isPlaylistMode) {
      return (
        <>
          <button onClick={onPlaylist} className={pillClass(mode === "playlist")}>
            <List size={16} /><span>{t('header.playlist')}</span>
          </button>
          <button onClick={onLibrary} className={pillClass(mode === "library")}>
            <Library size={16} /><span>{t('header.library')}</span>
          </button>
          {/* Without a player view (a tablet's browser) there is no other row
              of buttons to go back to. */}
          {!hasPlayerView && settingsPill}
          {/* Desktop guests in the playlist view (venue mode, every Apple
              room) suggest from here; touch devices have their own button. */}
          {includeSuggest && (
            <button {...suggestFocus} onClick={onSuggest} disabled={suggestDisabled} className={`${pillClass(showSuggest, true)} ${suggestDisabled ? "opacity-40" : ""}`}>
              <Send size={16} /><span>{t('header.suggest')}</span>
            </button>
          )}
        </>
      );
    }

    return (
      <>
        {!(playlistViewMode && !isOwner) && (
          <button onClick={onPlaylist} className={pillClass(false)}>
            <List size={16} /><span>{t('header.playlist')}</span>
          </button>
        )}
        {/* Next to the words about the lock a narrow window has no room for
            its own: the icon stands alone there. */}
        <button onClick={onShare} title={suggestLock ? t('header.share') : undefined} aria-label={t('header.share')} className={pillClass(false)}>
          <QrCode size={16} /><span className={suggestLock ? "max-lg:hidden" : undefined}>{t('header.share')}</span>
        </button>
        {settingsPill}
        {includeSuggest && (
          <button {...suggestFocus} onClick={onSuggest} disabled={suggestDisabled} className={`${pillClass(showSuggest, true)} ${suggestDisabled ? "opacity-40" : ""}`}>
            <Send size={16} /><span>{t('header.suggest')}</span>
          </button>
        )}
      </>
    );
  };

  const suggestButton = (
    <button {...suggestFocus} onClick={onSuggest} disabled={suggestDisabled} className={`${pillClass(showSuggest, true)} ${suggestDisabled ? "opacity-40" : ""}`}>
      <Send size={16} /><span>{t('header.suggest')}</span>
    </button>
  );

  const wordmark = (
    <h1 className="text-lg font-bold text-accent tracking-tight whitespace-nowrap flex-shrink-0">
      CueVote
    </h1>
  );

  const askToLeave = () => {
    setShowExitConfirm(true);
    setExitConfirmIndex(0);
    if (onCloseSettings) onCloseSettings();
  };

  const backButton = (
    <button
      onClick={() => {
        if (isPlaylistMode && onClosePlaylist) {
          onClosePlaylist();
        } else {
          askToLeave();
        }
      }}
      className="cv-hit flex h-8 w-8 items-center justify-center text-ink-2 hover:text-ink transition-colors duration-150 rounded-lg hover:bg-raised flex-shrink-0"
      title={isPlaylistMode && onClosePlaylist ? t('playlist.close') : t('header.leave')}
    >
      <ChevronLeft size={20} />
    </button>
  );

  // Phones switch between the room's views with tabs, so the arrow there only
  // ever leaves the channel.
  const leaveButton = (
    <button
      onClick={askToLeave}
      className="cv-hit flex h-8 w-8 items-center justify-center text-ink-2 hover:text-ink transition-colors duration-150 rounded-lg hover:bg-raised flex-shrink-0"
      title={t('header.leave')}
      aria-label={t('header.leave')}
    >
      <ChevronLeft size={20} />
    </button>
  );

  // The views of the room on a phone: the player where this device has one,
  // the playlist, the library. Icons only where they fit: not with three
  // tabs, and not in the one row of a phone held sideways.
  const hasTabIcons = !hasPlayerView && !sideways;
  const phoneTabs = [
    ...(hasPlayerView ? [{ value: "default", label: t('header.player') }] : []),
    { value: "playlist", label: t('header.playlist'), icon: hasTabIcons ? List : undefined },
    { value: "library", label: t('header.library'), icon: hasTabIcons ? Library : undefined },
  ];
  const selectPhoneTab = (view) => {
    if (view === "default") onClosePlaylist?.();
    else if (view === "playlist") onPlaylist();
    else onLibrary();
  };
  const phoneViews = (
    <SegmentedControl
      labelledBy="room-channel-name"
      options={phoneTabs}
      value={mode || "default"}
      onChange={selectPhoneTab}
      size={sideways || phoneTabs.length > 2 ? "sm" : "md"}
      wrap
    />
  );
  const phoneIconButton = "keep-open cv-hit flex h-9 w-9 flex-none items-center justify-center rounded-lg transition-[background-color,color,transform] duration-150 ease-cv active:scale-90";

  const userIdentity = isSignedIn(user) ? (
    <button
      onClick={() => setShowProfileModal(true)}
      className="cv-hit flex-shrink-0 rounded-full transition-transform duration-150 ease-cv active:scale-90"
      title={t('header.profileSettings')}
      aria-label={t('header.profileSettings')}
    >
      <Avatar picture={user.picture} name={displayName(user, t)} className="h-7 w-7" />
    </button>
  ) : (
    <SignInButton
      onLoginSuccess={onLoginSuccess}
      // The iOS app without Sign in with Apple: a note in the row of a tablet
      // or a computer. A phone's row has no room for it; the lobby says it.
      renderNote={() => (
        <p className="hidden max-w-[9rem] flex-shrink-0 text-xs leading-4 text-ink-3 md:block">{t('auth.unavailableInApp')}</p>
      )}
      render={(performLogin, disabled, kind) => (
        // Without the cookie consent performLogin asks for it. In the iOS app
        // with Sign in with Apple it opens the choice of Apple and Google.
        <button
          onClick={() => performLogin()}
          className={`cv-hit flex-shrink-0 flex items-center justify-center w-7 h-7 rounded-full border border-line bg-raised transition-[opacity,transform] duration-150 ease-cv ${disabled ? 'opacity-50' : 'active:scale-90'}`}
          title={t(kind === 'choice' ? 'auth.signIn' : 'header.signIn')}
        >
          {kind === 'choice' ? <UserRound size={16} className="text-ink-2" /> : <GoogleGIcon className="w-4 h-4" />}
        </button>
      )}
    />
  );

  return (
    <header
      ref={headerRef}
      className="px-2 py-1.5 md:px-3 md:py-2 w-full safe-pt"
    >
      {/* Desktop / tablet-landscape (≥ md): one row, with YouTube's logo at
          its far end from the wordmark. Where the buttons need that room (a
          narrow window, larger text, a language with long words), the logo
          wraps into a row of its own below, as under a phone's tabs. Its free
          room reaches into the header's own, so the row keeps its height. */}
      <div className="hidden md:flex flex-wrap items-center gap-y-2">
        <div className="flex min-w-0 flex-auto items-center gap-2">
          {wordmark}
          {backButton}
          {userIdentity}

          <div className="h-5 w-px bg-line flex-shrink-0" />

          <div
            ref={pillsRef}
            className={`${suggestLock ? "flex-initial" : "flex-1"} overflow-x-auto no-scrollbar overscroll-x-contain touch-pan-x touch-pan-y flex items-center gap-1.5 min-w-0 select-none ${isPillDragging ? "cursor-grabbing" : "cursor-grab"}`}
          >
            {renderPills()}
          </div>
          {suggestLock ? (
            <>
              {suggestLockButton}
              <div className="flex-1" />
            </>
          ) : isTouchDevice && (
            <div className="flex-shrink-0">
              {suggestButton}
            </div>
          )}
          {onMore && (
            <button
              onClick={onMore}
              title={t('safety.more')}
              aria-label={t('safety.more')}
              className="keep-open cv-hit flex h-9 w-9 flex-none items-center justify-center rounded-lg text-ink-2 transition-[background-color,color,transform] duration-150 ease-cv hover:bg-raised hover:text-ink active:scale-90"
            >
              <Ellipsis size={18} />
            </button>
          )}
        </div>
        {showYouTubeAttribution && <YouTubeLogo className="-my-2 ms-auto" />}
      </div>

      {/* Phones (< md): one slim row (leave, wordmark, the channel's name, under
          it "Apple Music" in such a channel, share, settings, account) and
          the room's views as tabs below it. Suggesting lives at the bottom
          of the screen there, see RoomBody.
          A narrow row keeps the name and every button on the screen, from
          280 px and at large text sizes (rem, so a larger root font counts
          as a narrower row): under 21.5rem the wordmark makes way for the
          name (screen readers still find it), and where the name would get
          less than 3rem the buttons move to a second row of their own.
          Held sideways the row has the tabs as well, between the name and
          the buttons, and the wordmark makes way for them. */}
      <div className="md:hidden [container-type:inline-size]">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {leaveButton}
          <div className={sideways ? "sr-only" : "flex-none [@container(max-width:21.49rem)]:sr-only"}>{wordmark}</div>
          <div className={`min-w-[3rem] flex-1 leading-tight ${sideways ? "ml-0.5" : "ml-2 [@container(max-width:21.49rem)]:ml-0.5"}`}>
            <p id="room-channel-name" dir="auto" title={channelName} className="cv-bidi truncate text-sm font-semibold text-ink">{channelName}</p>
            {!showYouTubeAttribution && <span className="block truncate text-[11px] font-semibold leading-4 text-orange-400">Apple Music</span>}
          </div>
          {sideways && <div className="mx-1 flex-none">{phoneViews}</div>}
          <div className="ml-auto flex flex-none items-center gap-1">
            <button
              onClick={onShare}
              title={t('header.share')}
              aria-label={t('header.share')}
              className={`${phoneIconButton} text-ink-2 hover:bg-raised hover:text-ink`}
            >
              <QrCode size={18} />
            </button>
            {onMore && (
              <button
                onClick={onMore}
                title={t('safety.more')}
                aria-label={t('safety.more')}
                className={`${phoneIconButton} text-ink-2 hover:bg-raised hover:text-ink`}
              >
                <Ellipsis size={18} />
              </button>
            )}
            {isOwner && (
              <button
                data-room-settings
                onClick={onToggleSettings}
                title={settingsLabel}
                aria-label={settingsLabel}
                className={`${phoneIconButton} ${showSettings ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"}`}
              >
                {settingsIcon(18)}
              </button>
            )}
            {userIdentity}
          </div>
        </div>
        {!sideways && <div className="mt-2 mb-0.5">{phoneViews}</div>}
      </div>

      {/* YouTube's logo in a row of its own, at the end of a phone's header:
          the rows above have no room for it at the size YouTube asks for. Its
          free room below is the header's own; above, it keeps clear of the
          light under the tabs. */}
      {showYouTubeAttribution && <YouTubeLogo ref={logoRowRef} className={`-mb-1.5 ms-auto mt-1.5 md:hidden ${logoRow ? "" : "max-md:hidden"}`} />}

      {
        showExitConfirm && createPortal(
          // This dialog and the two below scroll on a short screen instead
          // of reaching past the top and the bottom of the screen: my-auto
          // centres the card only while it fits.
          <div className="fixed inset-0 z-[9999] flex items-center justify-center overflow-y-auto overscroll-contain bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200">
            <div className="my-auto bg-card border border-line rounded-2xl w-full max-w-sm p-6 shadow-2xl scale-100 animate-in zoom-in-95 duration-200 text-center">
              <h3 className="text-xl font-semibold text-ink mb-2">{t('header.leaveChannel')}</h3>
              <p className="text-ink-2 mb-6">{t('header.leaveChannelConfirm')}</p>

              <div className="flex flex-wrap gap-3 justify-center">
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setShowExitConfirm(false);
                  }}
                  className={`cv-btn min-h-11 flex-1 border border-line bg-raised ${exitConfirmIndex === 0
                    ? "text-ink ring-2 ring-accent/60"
                    : "text-ink-2"
                    }`}
                  onMouseEnter={() => setExitConfirmIndex(0)}
                >
                  {t('lobby.cancel')}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (import.meta.env.DEV) {
                      console.log("[Header] Leave confirmed, navigating home...");
                    }
                    onGoHome();
                    setShowExitConfirm(false);
                    onShowSuggest(false);
                  }}
                  className={`cv-btn min-h-11 flex-1 font-semibold ${exitConfirmIndex === 1
                    ? "bg-accent text-accent-ink"
                    : "border border-line bg-raised text-ink"
                    }`}
                  onMouseEnter={() => setExitConfirmIndex(1)}
                >
                  {t('header.leave')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      }
      {/* QR Code Modal */}
      {
        showQRCode && createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center overflow-y-auto overscroll-contain bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200"
            onClick={() => onShowQRCode(false)}
          >
            <div
              className="qr-code-modal my-auto bg-card border border-line rounded-2xl w-full max-w-sm p-6 shadow-2xl scale-100 animate-in zoom-in-95 duration-200 text-center flex flex-col items-center"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-xl font-semibold text-accent mb-4">{t('header.share')}</h3>
              {/* Dark on white, with a quiet zone: a code drawn light on dark is
                  one that some phone cameras do not read. The orange of the
                  brand frames the white tile instead of colouring the code. */}
              <div className="mb-4 rounded-2xl border border-accent/60 p-1.5">
                <div className="rounded-xl bg-white p-3.5">
                  <QRCodeSVG
                    value={window.location.href}
                    size={200}
                    level={"H"}
                    includeMargin={false}
                    fgColor={"#0a0a09"}
                    bgColor={"#ffffff"}
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 mb-6 bg-page p-1.5 pl-3 rounded-xl w-full max-w-[280px] border border-line">
                <p className="text-ink-2 text-sm overflow-x-auto whitespace-nowrap flex-1 no-scrollbar">{window.location.href}</p>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(window.location.href)
                      .then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      })
                      .catch(() => { /* Clipboard denied or unavailable */ });
                  }}
                  className={`cv-hit flex h-8 w-8 items-center justify-center rounded-lg transition-[background-color,color,transform] duration-150 ease-cv active:scale-90 ${copied
                    ? "bg-accent/15 text-accent"
                    : "bg-raised text-ink-2 hover:text-ink"
                    }`}
                  title={t('header.copyUrl')}
                >
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                </button>
              </div>



              {/* The iOS app shares the link with the QR code through the
                  system's share sheet; it is then this card's main action. */}
              {iosAppCan('share') ? (
                <div className="flex w-full max-w-[280px] gap-3">
                  <button
                    onClick={() => onShowQRCode(false)}
                    className="cv-btn cv-btn-quiet flex-1"
                  >
                    {t('header.close')}
                  </button>
                  <button
                    onClick={(event) => {
                      shareInIOSApp({ url: window.location.href, title: channelName, from: event.currentTarget });
                    }}
                    className="cv-btn cv-btn-accent flex-1"
                  >
                    <Share size={16} />
                    {t('header.shareLink')}
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => onShowQRCode(false)}
                  className="cv-btn border border-accent/25 bg-raised px-6 text-accent hover:border-accent/50 hover:bg-[#2b2927]"
                >
                  {t('header.close')}
                </button>
              )}
            </div>
          </div>,
          document.body
        )
      }
      {
        showProfileModal && createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center overflow-y-auto overscroll-contain bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200"
            onClick={() => { setShowProfileModal(false); setShowDeleteConfirm(false); }}
          >
            <div
              className="my-auto bg-card border border-line rounded-2xl w-full max-w-sm p-6 shadow-2xl scale-100 animate-in zoom-in-95 duration-200"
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
                      onLogout();
                      setShowProfileModal(false);
                    }}
                    className="cv-btn cv-btn-quiet min-h-11 w-full"
                  >
                    <LogOut size={18} /> {t('lobby.signOut')}
                  </button>

                  <div className="pt-4 border-t border-line mt-4 space-y-3">
                    <a
                      href="/legal"
                      className="cv-btn cv-btn-quiet min-h-11 w-full text-ink-2 hover:text-ink"
                    >
                      <Scale size={18} /> {t('header.legal')}
                    </a>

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
          </div>,
          document.body
        )
      }
    </header >
  );
}

Header.propTypes = {
  onGoHome: PropTypes.func.isRequired,
  onShowSuggest: PropTypes.func.isRequired,
  user: PropTypes.object,
  onLoginSuccess: PropTypes.func,
  onLogout: PropTypes.func,
  isOwner: PropTypes.bool,
  showQRCode: PropTypes.bool,
  onShowQRCode: PropTypes.func,
  showSettings: PropTypes.bool,
  onToggleSettings: PropTypes.func,
  onCloseSettings: PropTypes.func,
  mode: PropTypes.string,
  onPlaylist: PropTypes.func,
  onSuggest: PropTypes.func,
  onShare: PropTypes.func,
  onLibrary: PropTypes.func,
  onClosePlaylist: PropTypes.func,
  showSuggest: PropTypes.bool,
  suggestionsEnabled: PropTypes.bool,
  suggestLock: PropTypes.string,
  ownerBypass: PropTypes.bool,
  playlistViewMode: PropTypes.bool,
  showYouTubeAttribution: PropTypes.bool,
  logoRow: PropTypes.bool,
  logoRowRef: PropTypes.func,
  sideways: PropTypes.bool,
  onFullscreenOverlay: PropTypes.func,
  channelName: PropTypes.string,
  hasPlayerView: PropTypes.bool,
  onMore: PropTypes.func,
  waitingRequests: PropTypes.number,
};
