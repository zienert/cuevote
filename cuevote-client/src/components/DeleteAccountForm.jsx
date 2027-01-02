// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useId, useState } from "react";
import PropTypes from "prop-types";
import { Language } from "../contexts/LanguageContext";
import { useWebSocketContext } from "../hooks/useWebSocketContext";
import { useLatestRef } from "../hooks/useLatestRef";
import { participationErrorKey } from "../utils/participation";
import { dangerousHtml } from "../utils/sanitizeHtml";
import { BusyLabel } from "./Spinner";

// Errors that come before the answer: the account's own channel goes first, and
// a server that restarts ends the connection.
const NO_ANSWER = ["ROOM_DELETED", "SERVER_RESTARTING"];

// What was typed, however a keyboard writes it: an accent in one piece or two,
// other capitals, spaces around it, a full stop at the end.
const bare = (text, language) => text
	.normalize("NFC")
	.toLocaleLowerCase(language)
	.replace(/[\s.。．｡।۔]+$/u, "")
	.trim();

/**
 * The last step before an account is deleted, inside the profile of the lobby
 * and of a channel. It stays until the server has confirmed. The account is
 * signed out then, its profile closes, and a message says that it is deleted
 * (SafetyProvider).
 */
export function DeleteAccountForm({ onCancel }) {
	const { t, language } = Language.useLanguage();
	const { sendMessage, subscribe, isConnected } = useWebSocketContext();
	const inputId = useId();
	const [typed, setTyped] = useState("");
	const [waiting, setWaiting] = useState(false);
	// Why the account is still there: the key of a text.
	const [failure, setFailure] = useState(null);

	const send = () => {
		const sent = sendMessage({ type: "DELETE_ACCOUNT", payload: {} });
		setWaiting(sent);
		setFailure(sent ? null : "errors.notSent");
	};

	const waitingRef = useLatestRef(waiting);
	useEffect(() => subscribe((message) => {
		if (message.type !== "error" || !waitingRef.current || NO_ANSWER.includes(message.code)) return;
		setWaiting(false);
		setFailure(participationErrorKey(message.code) || "errors.failed");
	}), [subscribe, waitingRef]);

	// The connection ended before the answer: none will come any more. An
	// account that is gone all the same is signed out by the next connection.
	useEffect(() => {
		if (isConnected || !waiting) return;
		setWaiting(false);
		setFailure("errors.failed");
	}, [isConnected, waiting]);

	const phrase = t("lobby.deleteAccountPhrase");
	return (
		<div className="text-center animate-in fade-in slide-in-from-bottom-2">
			<h4 dir="auto" className="text-lg font-bold text-red-500 mb-2">{t("lobby.deleteAccountConfirm")}</h4>
			<p dir="auto" className="text-sm text-ink-2 mb-3 leading-relaxed" dangerouslySetInnerHTML={dangerousHtml(t("lobby.deleteAccountWarning"))} />
			{/* YouTube asks for this (Developer Policies III.E.4.g). */}
			<p dir="auto" className="text-xs text-ink-2 mb-4 leading-relaxed">{t("lobby.deleteAccountYouTube")}</p>

			<div className="mb-6">
				<label htmlFor={inputId} dir="auto" className="block text-xs text-ink-2 mb-2 font-medium">
					{t("lobby.deleteAccountType")} <span className="text-ink font-semibold select-none">{phrase}</span> {t("lobby.deleteAccountToConfirm")}
				</label>
				<input
					id={inputId}
					type="text"
					dir="auto"
					value={typed}
					onChange={(e) => setTyped(e.target.value)}
					className="w-full bg-page border border-line rounded-lg px-3 py-2 text-sm text-ink focus:outline-none focus:border-red-500/50 transition-colors duration-150 placeholder:text-ink-3"
					placeholder={t("header.deleteChannelType")}
					autoComplete="off"
					autoFocus
				/>
			</div>

			{failure && <p role="alert" dir="auto" className="mb-3 text-sm text-red-400">{t(failure)}</p>}
			<div className="flex flex-wrap-reverse gap-3">
				{/* Once it is sent, there is nothing left to cancel. */}
				<button
					type="button"
					onClick={onCancel}
					disabled={waiting}
					className="cv-btn cv-btn-quiet flex-1 basis-24 py-2"
				>
					{t("lobby.cancel")}
				</button>
				<button
					type="button"
					onClick={send}
					disabled={waiting || bare(typed, language) !== bare(phrase, language)}
					className="flex-1 basis-24 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold transition-colors shadow-lg shadow-red-900/20 disabled:opacity-50 disabled:cursor-not-allowed disabled:bg-neutral-800 disabled:text-neutral-500 disabled:shadow-none"
				>
					<BusyLabel busy={waiting}>{t("lobby.delete")}</BusyLabel>
				</button>
			</div>
		</div>
	);
}

DeleteAccountForm.propTypes = {
	onCancel: PropTypes.func.isRequired,
};
