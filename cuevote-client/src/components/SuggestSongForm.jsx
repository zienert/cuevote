// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useState, useEffect, useRef } from "react";
import PropTypes from "prop-types";
import { CheckCircle, Send, Clock, Lock, Search } from "lucide-react";
import { Language } from '../contexts/LanguageContext';
import { useLatestRef } from '../hooks/useLatestRef';
import { isAnnouncement, serverText } from '../utils/participation';
import { Spinner } from './Spinner';
import { VERSION_NOTE_MS, versionReason } from '../utils/otherVersion';

// The room forgets an error after this time (WebSocketProvider.jsx). So does
// this form where an offer waits behind it.
const ERROR_MS = 5000;

// `docked`: the form as the room's bar at the bottom of a phone. It is always
// there, one row with a round send button, and under it it shows only the
// server's answer to its own entry: a refused vote is the room's notice, not
// this field's. `lock`: this guest cannot add a title now; the sentence says
// when they can again, in the place of the words that ask for a title.
export function SuggestSongForm({ onSongSuggested, onShowSuggest, serverError, serverMessage, isOwner, suggestionsEnabled, lock = null, isConnected = true, isAppleRoom = false, docked = false }) {
  const [songSuggestion, setSongSuggestion] = useState("");
  const [submissionSuccess, setSubmissionSuccess] = useState(false);
  const [suggestionError, setSuggestionError] = useState("");
  const [answerError, setAnswerError] = useState("");
  // A music video that YouTube shows only on its own site, { link, text }: the
  // server offers to look for another version of its song. The offer stays
  // until the next entry, and no other error takes it away.
  const [offer, setOffer] = useState(null);
  const [infoMessage, setInfoMessage] = useState("");
  // Words that meant a music video YouTube shows only on its own site: the
  // server added another version, { videoId, code }. The answer says so, or
  // a still cover would show up in the list with no word about it.
  const [versionOf, setVersionOf] = useState(null);
  const [isSubmittingSuggestion, setIsSubmittingSuggestion] = useState(false);
  const isSubmittingRef = useLatestRef(isSubmittingSuggestion);
  const inputRef = useRef(null);
  const answerRef = useRef(null);
  // Whether the keyboard is on the button of the offer.
  const byKeyboardRef = useRef(false);
  // The end of "Added". It comes without the form as well: until then the room
  // holds back its own notices.
  const doneTimer = useRef(0);
  // The end of the sentence about another version, which stays longer.
  const noteTimer = useRef(0);
  // Somebody went into the field, or an error came, while the sentence stands:
  // then the form stays open when the sentence goes.
  const staysOpen = useRef(false);
  // Whoever pressed "Look for another version" knows the reason already.
  const askedForVersion = useRef(false);
  const { t } = Language.useLanguage();

  const stopNote = useCallback(() => {
    clearTimeout(noteTimer.current);
    noteTimer.current = 0;
  }, []);

  // What stands under the field is about the last entry.
  const clearAnswer = useCallback(() => {
    clearTimeout(doneTimer.current);
    stopNote();
    setSubmissionSuccess(false);
    setSuggestionError("");
    setAnswerError("");
    setInfoMessage("");
    setVersionOf(null);
  }, [stopNote]);

  // Only the sentence kept the form open. Without its header (cinema mode)
  // both go now: the room holds back its own notices while the form is open.
  useEffect(() => () => {
    if (!noteTimer.current) return;
    stopNote();
    onShowSuggest(false);
  }, [stopNote, onShowSuggest]);

  // A field that never lost its focus hears of the click alone.
  const keepOpen = () => { staysOpen.current = true; };

  const handleInputChange = (e) => {
    setSongSuggestion(e.target.value);
    clearAnswer();
    setOffer(null);
  };

  // Reset state if connection drops
  useEffect(() => {
    if (!isConnected && isSubmittingSuggestion) {
      setIsSubmittingSuggestion(false);
      setSuggestionError(t('app.noInternet'));
    }
  }, [isConnected, isSubmittingSuggestion, t]);

  // Safety Timeout to prevent hanging. Longer than the server may take, or its
  // answer would come after this and be taken for the next entry's: 20 s for
  // YouTube (SUGGESTION_TIMEOUT_MS in Room.js), and twice 8 s for a link to
  // Apple Music from another country (apple-catalog.js).
  useEffect(() => {
    let timeout;
    if (isSubmittingSuggestion) {
      timeout = setTimeout(() => {
        setIsSubmittingSuggestion(false);
        setSuggestionError(t('app.takingTooLong'));
      }, 25000);
    }
    return () => clearTimeout(timeout);
  }, [isSubmittingSuggestion, t]);

  const send = useCallback((input, options) => {
    if (!isConnected) {
      setSuggestionError(t('app.noInternet'));
      return;
    }

    clearAnswer();
    askedForVersion.current = !!options?.otherVersion;
    setIsSubmittingSuggestion(true);

    // Delegate everything to server (Validation, Search, Metadata). The room
    // answers false when it did not send the entry (it says why itself): then
    // no answer will come. Where the rules come first, the entry goes out
    // after "Agree", and the form waits for its answer from then on.
    if (onSongSuggested(input, { ...options, onSent: () => setIsSubmittingSuggestion(true) }) === false) {
      setIsSubmittingSuggestion(false);
    }

    // Optimistic Success REMOVED.
    // We now rely entirely on server messages ("success" or "info" or "error")
    // to drive the UI state. This ensures we don't auto-close on errors (duplicates etc).
  }, [onSongSuggested, isConnected, clearAnswer, t]);

  const handleSubmitSuggestion = useCallback(() => {
    const input = songSuggestion.trim();

    if (!input && isConnected) {
      // What to enter depends on the channel's music source. An Apple Music
      // channel answers with the words the server uses for a wrong entry.
      setSuggestionError(isAppleRoom ? t('errors.appleMusicRoom') : t('suggest.error'));
      return;
    }

    setOffer(null);
    send(input);
  }, [songSuggestion, send, isConnected, isAppleRoom, t]);

  // Another error stands in the place of the offer until it was read.
  useEffect(() => {
    if (!offer || !(suggestionError || answerError)) return undefined;
    const timer = setTimeout(() => {
      setSuggestionError("");
      setAnswerError("");
    }, ERROR_MS);
    return () => clearTimeout(timer);
  }, [offer, suggestionError, answerError]);

  const handleKeyPress = useCallback(
    (event) => {
      if (event.key === "Enter") {
        handleSubmitSuggestion();
      }
    },
    [handleSubmitSuggestion],
  );

  // Track processed messages to avoid reacting to stale state on remount
  const processedMessageRef = useRef(serverMessage);

  // Handle Server Messages (Error or Info)
  useEffect(() => {
    // Skip if we've already processed this exact message object (or it's the specific stale one from mount)
    if (serverMessage === processedMessageRef.current) {
      return;
    }
    // Mark as processed
    processedMessageRef.current = serverMessage;

    // An error that arrives while an entry is on its way answers it.
    if (serverMessage?.type === "error" && isSubmittingRef.current) {
      // The room's words come first: it knows when guests can suggest again.
      const text = serverError || serverText(serverMessage, t);
      if (serverMessage.otherVersionOf) {
        setOffer({ link: serverMessage.otherVersionOf, text });
      } else {
        setAnswerError(text);
        if (serverMessage.code === "NO_OTHER_VERSION") setOffer(null);
      }
    }

    if (serverError) {
      staysOpen.current = true;
      setSubmissionSuccess(false);
      setIsSubmittingSuggestion(false); // Stop spinning/disabled
    }

    if ((serverMessage?.type === "info" && !isAnnouncement(serverMessage)) || serverMessage?.type === "success") {
      // "Submitted" waits for the host's approval and says so. "Added" shows
      // as the green check alone.
      clearTimeout(doneTimer.current);
      stopNote();
      staysOpen.current = false;
      const version = !askedForVersion.current && versionReason(serverMessage.versionOf, t) ? serverMessage.versionOf : null;
      setVersionOf(version);
      setInfoMessage(serverMessage.type === "info" ? serverText(serverMessage, t) : "");
      setSubmissionSuccess(true);
      setSongSuggestion("");
      setOffer(null);
      setIsSubmittingSuggestion(false);

      // The button is itself again after a moment. With a sentence to read,
      // the words under the field stay, and the form stays open for them.
      doneTimer.current = setTimeout(() => {
        setSubmissionSuccess(false);
        if (version) return;
        setInfoMessage("");
        onShowSuggest(false); // Auto-minimize fast
      }, 1500);
      if (version) {
        noteTimer.current = setTimeout(() => {
          noteTimer.current = 0;
          setInfoMessage("");
          setVersionOf(null);
          if (!docked && !staysOpen.current) onShowSuggest(false);
        }, VERSION_NOTE_MS);
      }
    }
  }, [serverError, serverMessage, onShowSuggest, isSubmittingRef, stopNote, docked, t]);

  // Docked, the bar never opens or closes. "Open" then means: an entry is on
  // its way or its answer is showing, and the room holds back its own notices
  // for that long, as it does while the desktop bar is open. Without the bar,
  // on a phone that was turned, the answer is a notice of the room.
  useEffect(() => {
    if (!docked) return undefined;
    onShowSuggest(isSubmittingSuggestion || submissionSuccess);
    return () => onShowSuggest(false);
  }, [docked, isSubmittingSuggestion, submissionSuccess, onShowSuggest]);

  const isDisabled = (!suggestionsEnabled && !isOwner) || !!lock;
  const error = suggestionError || (docked ? answerError : serverError);
  const isOffered = !!offer && !isDisabled && (!error || error === offer.text);
  const isSearching = isOffered && isSubmittingSuggestion;
  // The button of the offer goes with the answer, or while another error is
  // read. Whoever was on it with the keyboard goes on in the field.
  useEffect(() => {
    if (isOffered || isSubmittingSuggestion || !byKeyboardRef.current) return;
    byKeyboardRef.current = false;
    if (document.activeElement === document.body) inputRef.current?.focus();
  }, [isOffered, isSubmittingSuggestion]);
  const activeError = isOffered ? offer.text : error;
  // A plain "added" shows in the button alone: a line of text here would push
  // the docked bar up for a moment. Errors and "waits for approval" say
  // something the button cannot, so they keep their line. So does the reason
  // another version was added: not an error, so not in red.
  // Beside it "waits for approval" keeps its line on a computer too, whose
  // button says that for a moment only.
  const note = versionOf && !activeError ? versionReason(versionOf, t) : "";
  const waits = !activeError && (docked || note) ? infoMessage : "";
  const answer = activeError || waits || note;
  // In a low window the docked bar scrolls with the room (index.css): then
  // what stands under the field comes into sight by itself.
  useEffect(() => {
    if (docked && answer) answerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [docked, answer]);
  // One colour in every state: the icon and the words say what happened.
  const submitColor = "bg-accent text-accent-ink hover:bg-[#fb8b3c]";

  return (
    <div className={`keep-open w-full max-w-5xl mx-auto ${docked ? "" : "mt-3 animate-fadeIn"}`}>
      <div className="keep-open flex items-center gap-2">
        {/* Said aloud when the queue closes for a programme and when its time
            changes. It is in the page before the sentence comes, or a screen
            reader would not notice it; the visible sentence is not read twice. */}
        <span role="status" className="sr-only">{lock || ""}</span>
        {lock ? (
          // The time is what the sentence is for, so nothing cuts it off: a
          // sentence too long for the narrowest phones takes a second line.
          <div aria-hidden="true" className={`keep-open flex min-w-0 flex-1 items-center gap-2 rounded-[22px] border border-line bg-card px-4 py-1 text-base leading-5 text-ink-2 ${docked ? "min-h-11" : "min-h-10"}`}>
            <Lock size={18} className="flex-none text-ink-3" aria-hidden="true" />
            <span className="min-w-0 text-balance tabular-nums">{lock}</span>
          </div>
        ) : (
        <input
          ref={inputRef}
          type="text"
          data-suggest-input=""
          value={songSuggestion}
          onChange={handleInputChange}
          onFocus={keepOpen}
          onClick={keepOpen}
          onKeyDown={handleKeyPress}
          enterKeyHint={docked ? "send" : undefined}
          aria-label={docked ? t('header.suggest') : undefined}
          placeholder={isDisabled ? t('suggest.disabledPlaceholder') : t('suggest.placeholder')}
          disabled={isSubmittingSuggestion || isDisabled}
          className={`keep-open flex-1 min-w-0 px-4 rounded-full bg-card text-ink placeholder:text-ink-3 border border-line transition-[border-color,box-shadow] duration-150 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent/70 text-base disabled:opacity-60 disabled:cursor-not-allowed ${docked ? "h-11" : "h-10"}`}
        />
        )}
        {docked ? (
          <button
            type="button"
            aria-label={t('suggest.submit')}
            onClick={(event) => {
              event.stopPropagation();
              handleSubmitSuggestion();
            }}
            disabled={isSubmittingSuggestion || isDisabled}
            className={`keep-open flex h-11 w-11 flex-none items-center justify-center rounded-full transition-[background-color,opacity,transform] duration-150 ease-cv active:scale-90 disabled:cursor-not-allowed disabled:opacity-60 ${submitColor}`}
          >
            {isSubmittingSuggestion && !isSearching ? (
              <span className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-accent-ink/30 border-t-accent-ink" aria-hidden="true" />
            ) : submissionSuccess ? (
              infoMessage ? <Clock size={18} /> : <CheckCircle size={18} />
            ) : (
              <Send size={18} />
            )}
          </button>
        ) : (
          <button
            onClick={(event) => {
              event.stopPropagation();
              handleSubmitSuggestion();
            }}
            disabled={isSubmittingSuggestion || isDisabled}
            className={`keep-open flex h-10 items-center gap-2 whitespace-nowrap rounded-full px-5 text-sm font-semibold transition-[background-color,opacity,transform] duration-150 ease-cv active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-70 ${submitColor}`}
          >
            {submissionSuccess ? (
              <>
                {infoMessage ? <Clock size={18} /> : <CheckCircle size={18} />}
                {infoMessage || t('suggest.added')}
              </>
            ) : (
              <>
                <Send size={18} /> {isSubmittingSuggestion && !isSearching ? t('suggest.adding') : t('suggest.submit')}
              </>
            )}
          </button>
        )}
      </div>
      {/* In the page before its first sentence comes, or a screen reader would
          not notice that one. */}
      <div role="status">
        {/* "Added" shows in the button alone. A screen reader hears it here,
            and before the sentence about another version, which does not
            say that the title was added. */}
        {submissionSuccess && !activeError && !waits && (
          <span className="sr-only">{infoMessage || t('suggest.added')}</span>
        )}
        {answer && (
          <div ref={answerRef} className={`keep-open flex flex-wrap items-center gap-x-3 gap-y-1.5 ${docked ? "scroll-mb-2 px-3 pt-1.5" : "pt-2"}`}>
            <p dir="auto" className={`keep-open cv-bidi min-w-0 text-sm ${activeError ? "text-red-400" : "text-ink"}`}>{answer}</p>
            {/* Under "waits for approval", not behind it. */}
            {note && waits && <p dir="auto" className="keep-open cv-bidi min-w-0 basis-full text-sm text-ink">{note}</p>}
            {/* A way out, not the form's main action: grey, and lower than the
                field. It stands beside the sentence where both fit in one row,
                and under it where they do not. It keeps its place and the
                focus while the server searches. */}
            {isOffered && (
              <button
                type="button"
                aria-disabled={isSearching}
                onFocus={(event) => { byKeyboardRef.current = event.currentTarget.matches(':focus-visible'); }}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!isSearching) send(offer.link, { otherVersion: true });
                }}
                className={`keep-open cv-btn ${isSearching ? "cv-btn-waiting cursor-not-allowed" : "cv-btn-quiet"} cv-hit h-auto min-h-8 max-w-full px-3 py-1`}
              >
                {/* The ring takes the place of the glass, so the label stays where it is. */}
                {isSearching ? <Spinner className="h-[16px] w-[16px]" /> : <Search size={16} className="flex-none" aria-hidden="true" />}
                {t('suggest.otherVersion')}
              </button>
            )}
          </div>
        )}
      </div>

    </div >
  );
}
SuggestSongForm.propTypes = {
  onSongSuggested: PropTypes.func.isRequired,
  onShowSuggest: PropTypes.func.isRequired,
  serverError: PropTypes.string,
  serverMessage: PropTypes.object,
  isOwner: PropTypes.bool,
  suggestionsEnabled: PropTypes.bool,
  lock: PropTypes.string,
  suggestionMode: PropTypes.string,
  isConnected: PropTypes.bool,
  isAppleRoom: PropTypes.bool,
  docked: PropTypes.bool,
};
