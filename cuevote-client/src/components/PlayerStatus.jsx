// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import PropTypes from "prop-types";
import { X } from "lucide-react";
import { Language } from "../contexts/LanguageContext";
import { Spinner } from "./Spinner";

// What the app shows in place of what belongs there: a player that cannot
// play, a lobby or a channel that has no connection. Three weights:
// - waiting, for what passes on its own: the ring over one quiet line;
// - a card, when there is something to do (sign in, start, try again);
// - a slim bar, when the page is there and one line is worth knowing.

/** Something that passes on its own: the ring over one quiet line. */
export function StatusWaiting({ children }) {
	return (
		<div className="flex flex-col items-center gap-4 text-center">
			<Spinner />
			{children && <p className="text-sm text-neutral-400">{children}</p>}
		</div>
	);
}

StatusWaiting.propTypes = {
	children: PropTypes.node,
};

/**
 * A card: a symbol, what is going on, what to do about it.
 * `tone="attention"` marks a problem.
 */
export function StatusCard({ icon: Icon, tone = "neutral", title, text, children }) {
	return (
		<div className="w-full max-w-sm rounded-3xl border border-white/10 bg-neutral-950/80 p-6 text-center shadow-2xl md:max-w-md md:p-8">
			{Icon && (
				<div
					className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full md:h-14 md:w-14 ${tone === "attention"
						? "bg-orange-500/15 text-orange-400"
						: "bg-white/10 text-neutral-200"}`}
				>
					<Icon size={24} aria-hidden="true" />
				</div>
			)}
			{title && <p className="text-base font-semibold leading-snug text-white text-balance md:text-lg">{title}</p>}
			{text && <p className={`text-sm leading-relaxed text-neutral-300 text-balance md:text-base ${title ? "mt-1.5" : ""}`}>{text}</p>}
			{children && <div className="mt-5 flex flex-col gap-2">{children}</div>}
		</div>
	);
}

StatusCard.propTypes = {
	icon: PropTypes.elementType,
	tone: PropTypes.oneOf(["neutral", "attention"]),
	title: PropTypes.node,
	text: PropTypes.node,
	children: PropTypes.node,
};

/** A card's action. `busy` turns the symbol into a spinner and blocks the button. */
export function StatusButton({ variant = "primary", icon: Icon, busy = false, children, ...props }) {
	const look = variant === "primary"
		? "bg-gradient-to-r from-orange-500 to-orange-600 text-white shadow-lg shadow-orange-500/20 hover:from-orange-400 hover:to-orange-500"
		: "bg-white/10 text-white hover:bg-white/15";
	return (
		<button
			type="button"
			disabled={busy}
			className={`flex w-full items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold transition-[background-color,opacity,transform] duration-150 ease-cv active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-wait disabled:opacity-70 ${look}`}
			{...props}
		>
			{busy
				? <span className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
				: Icon && <Icon size={18} aria-hidden="true" />}
			{children}
		</button>
	);
}

StatusButton.propTypes = {
	variant: PropTypes.oneOf(["primary", "secondary"]),
	icon: PropTypes.elementType,
	busy: PropTypes.bool,
	children: PropTypes.node,
};

/** One quiet line, for a state that needs nothing. */
export function StatusLine({ icon: Icon, children }) {
	return (
		<p className="flex items-center justify-center gap-2.5 text-sm text-neutral-400">
			{Icon && <Icon size={18} aria-hidden="true" />}
			<span>{children}</span>
		</p>
	);
}

StatusLine.propTypes = {
	icon: PropTypes.elementType,
	children: PropTypes.node,
};

/**
 * A slim bar under the header or above the playlist: one line everyone in the
 * room should know. `busy` shows the ring in place of the symbol; `action` is
 * a small button at the end of the line; `onClose` adds a cross.
 */
export function StatusBar({ icon: Icon, busy = false, action, onClose, children }) {
	const { t } = Language.useLanguage();
	return (
		<div role="status" className="flex-none border-b border-neutral-800 bg-neutral-900/80 px-4 py-2">
			<div className="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs leading-snug text-neutral-300">
				{/* Text of two lines keeps its symbol beside the first one. */}
				<span className="flex min-w-0 items-start gap-2">
					{busy
						? <Spinner className="mt-px h-3.5 w-3.5 flex-none" />
						: Icon && <Icon size={14} className="mt-px flex-none text-orange-400" aria-hidden="true" />}
					<span className="min-w-0">{children}</span>
					{onClose && (
						<button
							type="button"
							onClick={onClose}
							aria-label={t('header.close')}
							className="cv-hit -my-0.5 flex h-5 w-5 flex-none items-center justify-center rounded text-neutral-400 transition-colors duration-150 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
						>
							<X size={14} aria-hidden="true" />
						</button>
					)}
				</span>
				{action}
			</div>
		</div>
	);
}

StatusBar.propTypes = {
	icon: PropTypes.elementType,
	busy: PropTypes.bool,
	action: PropTypes.node,
	onClose: PropTypes.func,
	children: PropTypes.node,
};

/** The action of a status bar. */
export function StatusBarButton({ children, ...props }) {
	return (
		<button
			type="button"
			className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 font-medium text-white transition-colors hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
			{...props}
		>
			{children}
		</button>
	);
}

StatusBarButton.propTypes = {
	children: PropTypes.node,
};
