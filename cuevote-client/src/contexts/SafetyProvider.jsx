// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Reports, blocks, an owner's removals, the one-time terms and the word that an
// account is deleted, for the lobby and the room alike. The server decides
// everything (moderation.js); this keeps the sheets, the answers, and what a
// device has to remember itself: a guest's block list and that a guest accepted
// the terms here.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import { SafetyContext } from "./SafetyContext";
import { Language } from "./LanguageContext";
import { useWebSocketContext } from "../hooks/useWebSocketContext";
import { useLatestRef } from "../hooks/useLatestRef";
import { Toast } from "../components/Toast";
import { ReportSheet, BlockedSheet, TermsSheet, RoomMenuSheet, RemovedSheet } from "../components/safety/SafetySheets";
import { TERMS_VERSION, TERMS_KEY, BLOCKS_KEY, MAX_BLOCKS } from "../constants/safety";

function readLocal(key, fallback) {
	try {
		const raw = localStorage.getItem(key);
		return raw ? JSON.parse(raw) : fallback;
	} catch {
		return fallback;
	}
}

function writeLocal(key, value) {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Private mode or a full disk: this visit still works.
	}
}

// How long a report may wait for the server's answer before the sheet says
// it was not sent. The answer normally comes within a second.
const REPORT_TIMEOUT_MS = 15000;

// Errors that answer nothing this sends: a join the server is too busy for goes
// again by itself and shows no error (useJoinRetry), the host removes this
// person meanwhile, or the server is going to restart. The answer still comes,
// or the connection ends.
const NO_ANSWER = ["SERVER_BUSY", "REMOVED_FROM_ROOM", "SERVER_RESTARTING"];

const storedBlocks = () => {
	const list = readLocal(BLOCKS_KEY, []);
	return Array.isArray(list) ? list.filter((item) => item && typeof item.token === "string") : [];
};

// What the server needs to apply a device's list: the sealed tokens.
const syncPayload = (list) => ({
	items: list.slice(-MAX_BLOCKS).map(({ token, name }) => ({ token, name: typeof name === "string" ? name : null })),
});

// The value while it is set, and the last one after it went back to null, so
// a closing sheet keeps its content until it has slid away.
// After the rules, focus goes to the field for suggestions when the place it
// came from is gone (the person was about to suggest a song).
const suggestField = () => document.querySelector("[data-suggest-input]");

function useLastValue(value) {
	const [last, setLast] = useState(value);
	if (value != null && value !== last) setLast(value);
	return value ?? last;
}

export function SafetyProvider({ children }) {
	const { t } = Language.useLanguage();
	const { sendMessage, subscribe, isConnected, user } = useWebSocketContext();
	const userRef = useLatestRef(user);

	// One sheet at a time: { type: 'report' | 'blocked' | 'terms' | 'room' | 'removed', ... }.
	const [sheet, setSheet] = useState(null);
	const sheetRef = useLatestRef(sheet);
	const [busy, setBusy] = useState(false);
	// The sheet whose last request did not reach the server: no connection, or
	// no answer. The next sheet starts without that.
	const [notSentFrom, setNotSentFrom] = useState(null);
	const notSentIn = (type) => sheet?.type === type && notSentFrom === sheet;
	const reportTimerRef = useRef(null);
	const [toast, setToast] = useState(null);
	const [localBlocks, setLocalBlocks] = useState(storedBlocks);
	const [accountBlocks, setAccountBlocks] = useState(null);
	const [removed, setRemoved] = useState(null);
	const [localTerms, setLocalTerms] = useState(() => Number(readLocal(TERMS_KEY, 0)) || 0);
	// The account that agreed on this page, until its next sign-in brings the
	// stored version along.
	const [agreedAccount, setAgreedAccount] = useState(null);
	// What the next answer from the server belongs to.
	const pendingRef = useRef(null);
	const termsNextRef = useRef(null);
	// The last sheet of each kind, for Forward after Back (see Sheet).
	const lastSheetRef = useRef({});
	useEffect(() => {
		if (sheet) lastSheetRef.current[sheet.type] = sheet;
	}, [sheet]);

	const saveLocalBlocks = useCallback((list) => {
		setLocalBlocks(list);
		writeLocal(BLOCKS_KEY, list.length ? list : null);
	}, []);

	const stopReportTimer = useCallback(() => {
		if (reportTimerRef.current) {
			clearTimeout(reportTimerRef.current);
			reportTimerRef.current = null;
		}
	}, []);
	useEffect(() => stopReportTimer, [stopReportTimer]);

	// Nothing waits for a report any more: its form closes, or opens anew.
	const dropReport = useCallback(() => {
		stopReportTimer();
		if (pendingRef.current === "report") pendingRef.current = null;
		setBusy(false);
	}, [stopReportTimer]);

	const closeSheet = useCallback(() => {
		setSheet(null);
		dropReport();
		termsNextRef.current = null;
	}, [dropReport]);

	useEffect(() => subscribe((message) => {
		const payload = message.payload || {};
		switch (message.type) {
			case "LOGIN_SUCCESS": {
				// A list kept on this device while signed out moves into the
				// account (the server answers with BLOCK_LIST, imported).
				const list = storedBlocks();
				if (list.length) sendMessage({ type: "BLOCKS_SYNC", payload: syncPayload(list) });
				// Nothing about the rules goes either way: the device's answer
				// is a guest's and never counts for an account, and the
				// account's own answer (on the server, in payload.user) never
				// lands on the device, which the next person may use as a guest.
				setAccountBlocks(null);
				// A phone that was locked signs in again when it is back.
				if (sheetRef.current?.type === "blocked") sendMessage({ type: "LIST_BLOCKS" });
				break;
			}
			case "GUEST_SESSION_OK": {
				// A guest's blocks live here; the server hears them on every new identity.
				const list = storedBlocks();
				if (list.length) sendMessage({ type: "BLOCKS_SYNC", payload: syncPayload(list) });
				// So does a guest's acceptance of the rules, which the server
				// needs before a suggestion. The server forgets it at every
				// sign-in and sign-out, so a guest after a sign-out sends it
				// again; the device holds only what a guest agreed to here.
				if ((Number(readLocal(TERMS_KEY, 0)) || 0) >= TERMS_VERSION) {
					sendMessage({ type: "ACCEPT_TERMS", payload: { version: TERMS_VERSION } });
				}
				setAccountBlocks(null);
				break;
			}
			case "REPORT_RECEIVED":
				stopReportTimer();
				// Sent: Forward does not bring the form back to send it twice.
				delete lastSheetRef.current.report;
				if (pendingRef.current === "report") {
					pendingRef.current = null;
					setBusy(false);
					setSheet(null);
				}
				// Nothing was filed when the operator already looked at this
				// person's report about the same thing for the same reason: say
				// so, and say how to report something else.
				setToast(payload.reviewed
					? { type: "info", message: t("safety.reportAlreadyReviewed"), duration: 8000 }
					: { type: "success", message: t("safety.reportSent") });
				break;
			case "DELETE_ACCOUNT_SUCCESS":
				// Longer than the others: the page changes under it.
				setToast({ type: "success", message: t("lobby.accountDeleted"), duration: 8000 });
				break;
			case "BLOCKED": {
				if (pendingRef.current === "block") pendingRef.current = null;
				if (userRef.current?.isGuest) {
					saveLocalBlocks([...storedBlocks(), payload].slice(-MAX_BLOCKS));
				} else {
					setAccountBlocks((list) => (list ? [payload, ...list] : list));
				}
				setToast({ type: "success", message: t("safety.blockedToast") });
				break;
			}
			case "UNBLOCKED": {
				if (pendingRef.current === "unblock") pendingRef.current = null;
				const token = payload.token;
				const list = storedBlocks();
				if (list.some((item) => item.token === token)) saveLocalBlocks(list.filter((item) => item.token !== token));
				setAccountBlocks((current) => (current ? current.filter((item) => item.token !== token) : current));
				break;
			}
			case "BLOCK_LIST":
				if (payload.local) break;
				if (payload.imported) saveLocalBlocks([]);
				setAccountBlocks(Array.isArray(payload.items) ? payload.items : []);
				break;
			case "PARTICIPANT_REMOVED":
				if (pendingRef.current === "remove") pendingRef.current = null;
				setToast({ type: "success", message: t("safety.removedToast") });
				break;
			case "REMOVED_LIST":
				if (pendingRef.current === "letBackIn") pendingRef.current = null;
				setRemoved(Array.isArray(payload.items) ? payload.items : []);
				break;
			case "state":
				// In the channel, also again after the connection was gone: only
				// then does the server tell the owner whom they removed.
				if (sheetRef.current?.type === "removed") sendMessage({ type: "LIST_REMOVED" });
				break;
			case "error":
				if (NO_ANSWER.includes(message.code)) break;
				// The server wants the current rules accepted before a
				// suggestion or a new channel. Ask; the person tries again.
				if (message.code === "TERMS_REQUIRED") {
					pendingRef.current = null;
					termsNextRef.current = null;
					setBusy(false);
					setSheet({ type: "terms" });
					break;
				}
				// The lobby and the room show the refusal themselves, translated.
				// A report sheet steps aside so that it can be seen.
				if (pendingRef.current === "report") {
					stopReportTimer();
					pendingRef.current = null;
					setBusy(false);
					setSheet(null);
				} else if (pendingRef.current) {
					pendingRef.current = null;
				}
				break;
			default:
				break;
		}
	}), [subscribe, sendMessage, saveLocalBlocks, userRef, sheetRef, t, stopReportTimer]);

	// A guest by this device's answer, an account by its own.
	const isAccountUser = !!user && !user.isGuest;
	const termsAccepted = isAccountUser
		? (Number(user.terms_version) || 0) >= TERMS_VERSION || agreedAccount === user.id
		: localTerms >= TERMS_VERSION;

	// The lists of the people an account blocks and of those it removed from its
	// channel are the account's. Once that is signed out, by hand or because it
	// was deleted on another device, neither stays on the screen.
	const accountId = isAccountUser ? user.id : null;
	const accountRef = useRef(accountId);
	useEffect(() => {
		const before = accountRef.current;
		accountRef.current = accountId;
		if (before === null || before === accountId) return;
		setAccountBlocks(null);
		setRemoved(null);
		setSheet((current) => (current?.type === "blocked" || current?.type === "removed" ? null : current));
	}, [accountId]);

	// Runs `next` at once when the terms were accepted; otherwise asks first and
	// runs it after "Agree". Returns whether it ran now.
	const requireTerms = useCallback((next) => {
		if (termsAccepted) {
			next();
			return true;
		}
		termsNextRef.current = next;
		setSheet({ type: "terms" });
		return false;
	}, [termsAccepted]);

	const acceptTerms = useCallback(() => {
		const current = userRef.current;
		// Somebody without an identity yet has nothing to send: the device keeps
		// the answer for the one it gets.
		const sent = current ? sendMessage({ type: "ACCEPT_TERMS", payload: { version: TERMS_VERSION } }) : isConnected;
		if (!sent) {
			// Nothing is agreed, and what waits for it goes on waiting.
			setNotSentFrom(sheetRef.current);
			return;
		}
		// An account keeps its answer on the server only. A guest's stays on
		// this device too, and goes to the server with every new guest identity.
		if (current && !current.isGuest) {
			setAgreedAccount(current.id);
		} else {
			writeLocal(TERMS_KEY, TERMS_VERSION);
			setLocalTerms(TERMS_VERSION);
		}
		const next = termsNextRef.current;
		termsNextRef.current = null;
		setSheet(null);
		if (next) next();
	}, [sendMessage, isConnected, userRef, sheetRef]);

	const openReport = useCallback((target) => {
		dropReport();
		setSheet({ type: "report", target });
	}, [dropReport]);

	// A report is not queued for the next connection: the sheet stays open
	// with what the person chose and says it was not sent, so they can retry.
	const failReport = useCallback(() => {
		dropReport();
		setNotSentFrom(sheetRef.current);
	}, [dropReport, sheetRef]);

	const sendReport = useCallback((payload) => {
		stopReportTimer();
		setNotSentFrom(null);
		pendingRef.current = "report";
		setBusy(true);
		if (!sendMessage({ type: "REPORT", payload })) {
			failReport();
			return;
		}
		reportTimerRef.current = setTimeout(() => {
			reportTimerRef.current = null;
			if (pendingRef.current === "report") failReport();
		}, REPORT_TIMEOUT_MS);
	}, [sendMessage, stopReportTimer, failReport]);

	// Nor is any of these queued: a block that comes a minute later would
	// surprise. Said in the list the person has open, which covers the page,
	// or else over the page.
	const sayNotSent = useCallback(() => {
		pendingRef.current = null;
		const open = sheetRef.current;
		if (open?.type === "blocked" || open?.type === "removed") setNotSentFrom(open);
		else setToast({ type: "error", message: t("errors.notSent") });
	}, [sheetRef, t]);

	const request = useCallback((kind, type, payload) => {
		pendingRef.current = kind;
		setNotSentFrom(null);
		if (!sendMessage({ type, payload })) sayNotSent();
	}, [sendMessage, sayNotSent]);

	// The connection ended before the answer: none will come any more.
	useEffect(() => {
		if (isConnected || !pendingRef.current) return;
		if (pendingRef.current === "report") failReport();
		else sayNotSent();
	}, [isConnected, failReport, sayNotSent]);

	const block = useCallback((track) => {
		if (track?.id) request("block", "BLOCK_USER", { trackId: track.id });
	}, [request]);

	const unblock = useCallback((token) => request("unblock", "UNBLOCK_USER", { token }), [request]);

	const removeParticipant = useCallback((track) => {
		if (track?.id) request("remove", "REMOVE_PARTICIPANT", { trackId: track.id });
	}, [request]);

	const letBackIn = useCallback((removalId) => request("letBackIn", "UNREMOVE_PARTICIPANT", { removalId }), [request]);

	const openBlocked = useCallback(() => {
		// An account's list is on the server; a guest's is right here.
		if (userRef.current && !userRef.current.isGuest) {
			setAccountBlocks(null);
			sendMessage({ type: "LIST_BLOCKS" });
		}
		setSheet({ type: "blocked" });
	}, [sendMessage, userRef]);

	const openRemoved = useCallback(() => {
		setRemoved(null);
		sendMessage({ type: "LIST_REMOVED" });
		setSheet({ type: "removed" });
	}, [sendMessage]);

	const openRoomMenu = useCallback((room) => setSheet({ type: "room", room }), []);

	// Forward to a sheet that Back closed: the same sheet with what it showed,
	// lists asked for again. The terms are not shown again: what waited for
	// them was cancelled.
	const reopenReport = useCallback(() => {
		const last = lastSheetRef.current.report;
		if (!last) return false;
		openReport(last.target);
		return true;
	}, [openReport]);
	const reopenBlocked = useCallback(() => {
		openBlocked();
		return true;
	}, [openBlocked]);
	const reopenRemoved = useCallback(() => {
		openRemoved();
		return true;
	}, [openRemoved]);
	const reopenRoomMenu = useCallback(() => {
		const last = lastSheetRef.current.room;
		if (!last) return false;
		setSheet(last);
		return true;
	}, []);

	const isAccount = !!user && !user.isGuest;
	const sheetOpen = !!sheet;
	const value = useMemo(() => ({
		// Whether one of the sheets lies over the page: a channel's player
		// stops under it (RoomBody).
		sheetOpen,
		termsAccepted,
		requireTerms,
		openReport,
		openRoomMenu,
		openBlocked,
		openRemoved,
		block,
		removeParticipant,
	}), [sheetOpen, termsAccepted, requireTerms, openReport, openRoomMenu, openBlocked, openRemoved, block, removeParticipant]);

	const room = useLastValue(sheet?.type === "room" ? sheet.room : null);
	const reportTarget = useLastValue(sheet?.type === "report" ? sheet.target : null);
	// Stable, so that the toast's timer is not restarted by every render.
	const dismissToast = useCallback(() => setToast(null), []);

	return (
		<SafetyContext.Provider value={value}>
			{children}
			<ReportSheet
				open={sheet?.type === "report"}
				target={reportTarget}
				busy={busy}
				failed={notSentIn("report")}
				onSend={sendReport}
				onClose={closeSheet}
				onReopen={reopenReport}
			/>
			<BlockedSheet
				open={sheet?.type === "blocked"}
				items={isAccount ? accountBlocks : localBlocks}
				local={!isAccount}
				failed={notSentIn("blocked")}
				onUnblock={unblock}
				onClose={closeSheet}
				onReopen={reopenBlocked}
			/>
			<TermsSheet
				open={sheet?.type === "terms"}
				failed={notSentIn("terms")}
				onAccept={acceptTerms}
				onClose={closeSheet}
				fallbackFocus={suggestField}
			/>
			<RoomMenuSheet
				open={sheet?.type === "room"}
				isOwner={!!room?.isOwner}
				onReport={() => openReport({ kind: "room", roomId: room?.roomId, name: room?.name })}
				onBlocked={openBlocked}
				onClose={closeSheet}
				onReopen={reopenRoomMenu}
			/>
			<RemovedSheet
				open={sheet?.type === "removed"}
				items={removed}
				failed={notSentIn("removed")}
				onLetBackIn={letBackIn}
				onClose={closeSheet}
				onReopen={reopenRemoved}
			/>
			{toast && <Toast key={toast.message} shown={toast} message={toast.message} type={toast.type} onClose={dismissToast} duration={toast.duration ?? 4000} />}
		</SafetyContext.Provider>
	);
}

SafetyProvider.propTypes = {
	children: PropTypes.node,
};
