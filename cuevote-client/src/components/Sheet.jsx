// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PropTypes from "prop-types";
import { X } from "lucide-react";
import { Language } from "../contexts/LanguageContext";
import { useLatestRef } from "../hooks/useLatestRef";
import { useSheetHistory } from "../hooks/useSheetHistory";

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// How long the way out takes (index.css, .cv-sheet): the sheet stays in the
// page until then.
const EXIT_MS = 260;

// Where focus goes back to, per open sheet: a sheet opened from another one
// (the menu opening "Blocked people") goes back to where the first came from.
const returnTargets = new WeakMap();
const canTakeFocus = (el) => el && typeof el.focus === "function" && el !== document.body && document.contains(el) && !el.disabled;

// A sheet: from the bottom edge on a phone, a card in the middle on a wider
// screen. Escape, a tap on the dimmed page, the close button and Back (the
// Android back button, the iOS back swipe, a browser's Back) all cancel; see
// useSheetHistory. Focus moves into the sheet and back to where it came
// from; Tab stays inside while it is open.
export function Sheet({ open, onClose, onReopen, fallbackFocus, title, children, footer }) {
	const { t } = Language.useLanguage();
	const titleId = useId();
	const panelRef = useRef(null);
	const returnFocusRef = useRef(null);
	const onCloseRef = useLatestRef(onClose);
	const fallbackFocusRef = useLatestRef(fallbackFocus);
	const leavesAtOnce = useSheetHistory(open, onClose, onReopen);

	// In the page from the moment it opens until its way out has ended.
	const [mounted, setMounted] = useState(open);
	const [visible, setVisible] = useState(false);
	if (open && !mounted) setMounted(true);

	useLayoutEffect(() => {
		if (!mounted) return undefined;
		if (open) {
			// The browser works out the closed position first (reading the
			// size makes it), so the change to open is a transition. No
			// animation frame: a page in the background gets none.
			panelRef.current?.getBoundingClientRect();
			setVisible(true);
			return undefined;
		}
		setVisible(false);
		// The iOS back swipe has already slid the page in: no second way out.
		if (leavesAtOnce()) {
			setMounted(false);
			return undefined;
		}
		const timer = setTimeout(() => setMounted(false), EXIT_MS);
		return () => clearTimeout(timer);
	}, [open, mounted, leavesAtOnce]);

	// Focus in on open, back out once it has left. The sheet itself takes the
	// focus, never one of its buttons: the Enter that opened it (a field's
	// submit, a button) must not also press "Agree" or pick a reason.
	useEffect(() => {
		if (!open || !mounted) return undefined;
		const from = document.activeElement;
		const host = from?.closest?.('[role="dialog"]');
		returnFocusRef.current = (host && returnTargets.get(host)) || from;
		if (panelRef.current) returnTargets.set(panelRef.current, returnFocusRef.current);
		panelRef.current?.focus({ preventScroll: true });
		const { overflow } = document.body.style;
		document.body.style.overflow = "hidden";
		// The latest one when it closes, not the one at opening.
		const fallback = fallbackFocusRef;
		return () => {
			document.body.style.overflow = overflow;
			const from = returnFocusRef.current;
			const back = canTakeFocus(from) ? from : fallback.current?.();
			if (canTakeFocus(back)) back.focus({ preventScroll: true });
		};
	}, [open, mounted, fallbackFocusRef]);

	useEffect(() => {
		if (!open) return undefined;
		const onKey = (event) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				onCloseRef.current();
				return;
			}
			if (event.key !== "Tab" || !panelRef.current) return;
			const items = [...panelRef.current.querySelectorAll(FOCUSABLE)];
			if (items.length === 0) {
				event.preventDefault();
				return;
			}
			const first = items[0];
			const last = items[items.length - 1];
			if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, onCloseRef]);

	if (!mounted) return null;

	return createPortal(
		<div className="fixed inset-0 z-[9999] flex items-end justify-center sm:items-center sm:p-4" inert={!open || undefined}>
			<div className="cv-scrim absolute inset-0 bg-black/60" data-open={visible || undefined} onClick={() => onCloseRef.current()} aria-hidden="true" />
			<div
				ref={panelRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				tabIndex={-1}
				data-open={visible || undefined}
				className="cv-sheet relative flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-card shadow-2xl shadow-black/50 focus:outline-none sm:max-w-md sm:rounded-2xl"
			>
				<div className="flex flex-none items-start justify-between gap-3 px-5 pb-2 pt-5">
					<h2 id={titleId} className="min-w-0 break-words text-lg font-semibold leading-6 text-ink">{title}</h2>
					<button
						type="button"
						onClick={() => onCloseRef.current()}
						aria-label={t("header.close")}
						className="cv-hit -mr-2 -mt-1.5 flex h-9 w-9 flex-none items-center justify-center rounded-lg text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
					>
						<X size={18} />
					</button>
				</div>
				<div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 ${footer ? "pb-5" : "pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-5"}`}>
					{children}
				</div>
				{footer && (
					<div className="flex flex-none flex-wrap-reverse gap-3 border-t border-line px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-4 sm:pb-4">
						{footer}
					</div>
				)}
			</div>
		</div>,
		document.body,
	);
}

Sheet.propTypes = {
	open: PropTypes.bool.isRequired,
	onClose: PropTypes.func.isRequired,
	// Forward to this sheet's entry after it closed: open it again with what
	// it showed. Returns false when it cannot.
	onReopen: PropTypes.func,
	// Where focus goes when the sheet closes and the place it came from is
	// gone or turned off.
	fallbackFocus: PropTypes.func,
	title: PropTypes.string.isRequired,
	children: PropTypes.node,
	footer: PropTypes.node,
};
