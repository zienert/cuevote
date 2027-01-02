// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The sheets of SafetyProvider: report, blocked people, the terms, the
// channel's "More" menu, the one of a song that waits for the host, and an
// owner's removed people.
import React, { useEffect, useId, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Flag, UserX, UserMinus, Scale, Shield, ChevronRight, Mail } from "lucide-react";
import { Language } from "../../contexts/LanguageContext";
import { Sheet } from "../Sheet";
import { SegmentedControl } from "../SegmentedControl";
import { TextWithName } from "../TextWithName";
import { REPORT_REASONS, REPORT_NOTE_MAX } from "../../constants/safety";
import { legalProfile } from "../../constants/legalProfile";
import { personLabel, suggesterLabel } from "../../utils/participation";

// A person in a list and the button for them: the button moves under the
// name when both do not fit on one line.
const listRow = "flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl bg-page px-3.5 py-2";
const listButton = "cv-btn cv-btn-quiet h-auto min-h-9 flex-none px-3 py-1.5";

// Section 6 of the terms: the rules, how to report and block, whom to write to.
const CONTENT_RULES = "/legal#content-rules";

// Side by side while both labels fit, else stacked with the main action on
// top (the row that holds them wraps in reverse): long labels and large text
// wrap instead of being cut off.
const footerButton = "cv-btn h-auto min-h-11 min-w-0 flex-auto py-2 text-center leading-snug [overflow-wrap:anywhere]";

// A request did not reach the server. At the bottom edge, where it is seen even
// when the sheet has scrolled.
function NotSent({ text }) {
	return <p role="alert" dir="auto" className="cv-bidi text-sm text-red-400">{text}</p>;
}

NotSent.propTypes = {
	text: PropTypes.string.isRequired,
};

// ---- Report

export function ReportSheet({ open, target, busy, failed, onSend, onClose, onReopen }) {
	const { t } = Language.useLanguage();
	const choiceId = useId();
	const reasonId = useId();
	const noteId = useId();
	const isEntry = target?.kind === "entry";
	const canPickPerson = isEntry && !!target.track?.byPerson;
	const [about, setAbout] = useState("track");
	const [reason, setReason] = useState(null);
	const [note, setNote] = useState("");

	// A new target starts empty.
	const [shownFor, setShownFor] = useState(target);
	if (target !== shownFor) {
		setShownFor(target);
		setAbout("track");
		setReason(null);
		setNote("");
	}

	const send = () => {
		if (!reason || busy) return;
		const trimmed = note.trim();
		const extra = trimmed ? { note: trimmed } : {};
		if (isEntry) onSend({ kind: canPickPerson && about === "person" ? "person" : "track", trackId: target.track.id, reason, ...extra });
		else onSend({ kind: "room", roomId: target.roomId, reason, ...extra });
	};

	return (
		<Sheet
			open={open}
			onClose={onClose}
			onReopen={onReopen}
			title={isEntry ? t("safety.reportTitle") : t("safety.reportChannel")}
			footer={
				<div className="flex min-w-0 flex-1 flex-col gap-3">
					{failed && <NotSent text={t("safety.reportFailed")} />}
					<div className="flex flex-wrap-reverse gap-3">
						<button type="button" onClick={onClose} className={`${footerButton} cv-btn-quiet`}>{t("lobby.cancel")}</button>
						<button type="button" onClick={send} disabled={!reason || busy} className={`${footerButton} cv-btn-accent font-semibold`}>
							{busy ? t("safety.sending") : t("safety.sendReport")}
						</button>
					</div>
				</div>
			}
		>
			{isEntry && target.track?.title && (
				<p dir="auto" className="cv-bidi mb-4 line-clamp-2 break-words text-sm text-ink-2">{target.track.title}</p>
			)}
			{!isEntry && target?.name && (
				<p dir="auto" className="cv-bidi mb-4 line-clamp-2 break-words text-sm text-ink-2">{target.name}</p>
			)}

			{canPickPerson && (
				<div className="mb-5">
					<p id={choiceId} className="mb-2 text-sm font-medium text-ink">{t("safety.reportWhat")}</p>
					<SegmentedControl
						labelledBy={choiceId}
						options={[
							{ value: "track", label: t("safety.reportVideo") },
							{ value: "person", label: t("safety.reportPerson") },
						]}
						value={about}
						onChange={setAbout}
						wrap
					/>
				</div>
			)}

			<p id={reasonId} className="mb-2 text-sm font-medium text-ink">{t("safety.reasonTitle")}</p>
			{/* Toggle buttons, not a radio group: a TV remote needs the arrow
			    keys to move on (see SegmentedControl). */}
			<div role="group" aria-labelledby={reasonId} className="flex flex-col gap-2">
				{REPORT_REASONS.map((value) => {
					const selected = reason === value;
					return (
						<button
							key={value}
							type="button"
							aria-pressed={selected}
							onClick={() => setReason(value)}
							className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-[background-color,border-color,transform] duration-150 ease-cv active:scale-[0.98] ${selected ? "border-accent/70 bg-raised text-ink" : "border-line bg-page text-ink-2 [@media(hover:hover)]:hover:text-ink"}`}
						>
							<span className="min-w-0 break-words">{t(`safety.reason.${value}`)}</span>
							<span aria-hidden="true" className={`flex h-5 w-5 flex-none items-center justify-center rounded-full border transition-colors duration-150 ${selected ? "border-accent" : "border-ink/25"}`}>
								<span className={`h-2.5 w-2.5 rounded-full bg-accent transition-transform duration-150 ease-cv ${selected ? "scale-100" : "scale-0"}`} />
							</span>
						</button>
					);
				})}
			</div>
			<p dir="auto" className="cv-bidi mt-2 text-xs leading-relaxed text-ink-3">{t("safety.reasonHint")}</p>

			<label htmlFor={noteId} className="mb-2 mt-5 block text-sm font-medium text-ink">{t("safety.noteLabel")}</label>
			<textarea
				id={noteId}
				value={note}
				onChange={(event) => setNote(event.target.value.slice(0, REPORT_NOTE_MAX))}
				maxLength={REPORT_NOTE_MAX}
				rows={3}
				dir="auto"
				placeholder={t("safety.notePlaceholder")}
				className="w-full resize-none rounded-xl border border-line bg-page px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-3 transition-colors duration-150 focus:border-ink/30 focus:outline-none"
			/>
			<div className="mt-1.5 flex justify-between gap-3 text-xs text-ink-3">
				<span>{t("safety.reportPrivacy")}</span>
				<span className="flex-none tabular-nums">{note.length}/{REPORT_NOTE_MAX}</span>
			</div>
		</Sheet>
	);
}

ReportSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	target: PropTypes.object,
	busy: PropTypes.bool,
	failed: PropTypes.bool,
	onSend: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	onReopen: PropTypes.func,
};

// ---- Blocked people

export function BlockedSheet({ open, items, local, failed, onUnblock, onClose, onReopen }) {
	const { t } = Language.useLanguage();
	return (
		<Sheet open={open} onClose={onClose} onReopen={onReopen} title={t("safety.blockedPeople")} footer={failed && <NotSent text={t("errors.notSent")} />}>
			{items === null ? (
				<div className="space-y-2" aria-busy="true">
					<div className="skeleton h-12 rounded-xl bg-raised" />
					<div className="skeleton h-12 rounded-xl bg-raised" />
				</div>
			) : items.length === 0 ? (
				<p className="text-sm leading-relaxed text-ink-2">{t("safety.blockedEmpty")}</p>
			) : (
				<ul className="space-y-2">
					{items.map((item) => (
						<li key={item.token} className={listRow}>
							<span dir="auto" className="cv-bidi min-w-0 flex-1 basis-32 break-words text-sm font-medium text-ink">{personLabel(item, t)}</span>
							<button type="button" onClick={() => onUnblock(item.token)} className={listButton}>
								{t("safety.unblock")}
							</button>
						</li>
					))}
				</ul>
			)}
			{local && <p className="mt-4 text-xs leading-relaxed text-ink-3">{t("safety.blockedDeviceNote")}</p>}
		</Sheet>
	);
}

BlockedSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	items: PropTypes.array,
	local: PropTypes.bool,
	failed: PropTypes.bool,
	onUnblock: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	onReopen: PropTypes.func,
};

// ---- Terms

// `outdated`: the server has newer rules than this page, which has to load
// anew to show them. The apps have no button of their own for that.
export function TermsSheet({ open, outdated, failed, onAccept, onClose, fallbackFocus }) {
	const { t } = Language.useLanguage();
	const goOn = outdated ? () => window.location.reload() : onAccept;
	return (
		<Sheet
			open={open}
			onClose={onClose}
			fallbackFocus={fallbackFocus}
			title={t("safety.termsTitle")}
			footer={
				<div className="flex min-w-0 flex-1 flex-col gap-3">
					{failed && !outdated && <NotSent text={t("errors.notSent")} />}
					<div className="flex flex-wrap-reverse gap-3">
						<button type="button" onClick={onClose} className={`${footerButton} cv-btn-quiet`}>{t("lobby.cancel")}</button>
						<button type="button" onClick={goOn} className={`${footerButton} cv-btn-accent font-semibold`}>
							{outdated ? t("player.ipBlockRetry") : t("safety.termsAgree")}
						</button>
					</div>
				</div>
			}
		>
			{outdated ? (
				<p dir="auto" className="cv-bidi text-sm leading-relaxed text-ink-2">{t("errors.termsOutdated")}</p>
			) : (
				// dir="auto": "CueVote" in the middle would tear an Arabic or
				// Hebrew sentence apart.
				<div className="space-y-3 text-sm leading-relaxed text-ink-2">
					<p dir="auto" className="cv-bidi font-medium text-ink">{t("safety.termsZeroTolerance")}</p>
					<p dir="auto" className="cv-bidi">{t("safety.termsConsequences")}</p>
					<p dir="auto" className="cv-bidi">{t("safety.termsTools")}</p>
					<a
						href={CONTENT_RULES}
						target="_blank"
						rel="noopener"
						className="inline-block text-ink underline decoration-ink-3 underline-offset-4 transition-colors duration-150 hover:decoration-ink"
					>
						{t("safety.termsLink")}
					</a>
				</div>
			)}
		</Sheet>
	);
}

TermsSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	outdated: PropTypes.bool,
	failed: PropTypes.bool,
	onAccept: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	fallbackFocus: PropTypes.func,
};

// ---- The channel's "More" menu

function MenuRow({ icon, label, onClick, href, ref }) {
	const Icon = icon;
	const className = "flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-ink transition-[background-color,transform] duration-150 ease-cv active:scale-[0.98] [@media(hover:hover)]:hover:bg-raised";
	const inner = (
		<>
			<Icon size={18} className="flex-none text-ink-2" aria-hidden="true" />
			<span className="min-w-0 flex-1 break-words">{label}</span>
			<ChevronRight size={16} className="flex-none text-ink-3" aria-hidden="true" />
		</>
	);
	if (href) {
		return <a href={href} target="_blank" rel="noopener" className={className}>{inner}</a>;
	}
	return <button ref={ref} type="button" onClick={onClick} className={className}>{inner}</button>;
}

MenuRow.propTypes = {
	icon: PropTypes.elementType.isRequired,
	label: PropTypes.string.isRequired,
	onClick: PropTypes.func,
	href: PropTypes.string,
	ref: PropTypes.oneOfType([PropTypes.func, PropTypes.object]),
};

export function RoomMenuSheet({ open, isOwner, onReport, onBlocked, onClose, onReopen }) {
	const { t } = Language.useLanguage();
	const email = legalProfile.abuseEmail;
	return (
		<Sheet open={open} onClose={onClose} onReopen={onReopen} title={t("safety.moreTitle")}>
			<div className="-mx-2 flex flex-col">
				{!isOwner && <MenuRow icon={Flag} label={t("safety.reportChannel")} onClick={onReport} />}
				<MenuRow icon={UserX} label={t("safety.blockedPeople")} onClick={onBlocked} />
				<MenuRow icon={Scale} label={t("safety.rulesContact")} href={CONTENT_RULES} />
				{/* The header with this menu shows at any time, the last line of
				    the list (LegalLinks) only while the list is open. */}
				<MenuRow icon={Shield} label={t("lobby.privacyPolicy")} href="/legal?tab=privacy" />
			</div>
			<p className="mt-4 flex items-start gap-2 border-t border-line pt-4 text-xs leading-relaxed text-ink-3">
				<Mail size={14} className="mt-0.5 flex-none" aria-hidden="true" />
				<span dir="auto" className="cv-bidi">
					{t("safety.contactLine")}{" "}
					<a href={`mailto:${email}`} className="text-ink-2 underline decoration-ink-3 underline-offset-2 hover:text-ink">{email}</a>
				</span>
			</p>
		</Sheet>
	);
}

RoomMenuSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	isOwner: PropTypes.bool,
	onReport: PropTypes.func.isRequired,
	onBlocked: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	onReopen: PropTypes.func,
};

// ---- A song that waits for the host's approval
//
// What an opened row of the playlist offers (Track.jsx), for the list of
// requests, where a row has no room for it. As there, blocking and removing
// ask first.

export function EntrySheet({ open, target, onReport, onBlock, onRemove, onClose, onReopen }) {
	const { t } = Language.useLanguage();
	const questionId = useId();
	const track = target?.track;
	// "block" or "remove" while the sheet asks to confirm it.
	const [asks, setAsks] = useState(null);
	const [shownFor, setShownFor] = useState(target);
	if (target !== shownFor) {
		setShownFor(target);
		setAsks(null);
	}

	// The question takes the place of the row that asked it: the focus moves to
	// Cancel, the safe answer, and back to that row.
	const cancelRef = useRef(null);
	const blockRef = useRef(null);
	const removeRef = useRef(null);
	const askedRef = useRef(null);
	useEffect(() => {
		const asked = askedRef.current;
		askedRef.current = asks;
		if (asks) cancelRef.current?.focus();
		else if (asked && open) (asked === "block" ? blockRef : removeRef).current?.focus();
	}, [asks, open]);

	return (
		<Sheet
			open={open}
			onClose={onClose}
			onReopen={onReopen}
			title={t("safety.more")}
			footer={asks && (
				<div className="flex min-w-0 flex-1 flex-wrap-reverse gap-3">
					<button ref={cancelRef} type="button" onClick={() => setAsks(null)} aria-describedby={questionId} className={`${footerButton} cv-btn-quiet`}>{t("lobby.cancel")}</button>
					<button type="button" onClick={() => (asks === "block" ? onBlock : onRemove)(track)} className={`${footerButton} cv-btn-accent font-semibold`}>
						{t(asks === "block" ? "safety.blockAction" : "safety.removeAction")}
					</button>
				</div>
			)}
		>
			{track?.title && (
				<p dir="auto" className="cv-bidi mb-4 line-clamp-2 break-words text-sm text-ink-2">{track.title}</p>
			)}
			{asks ? (
				<p id={questionId} dir="auto" className="cv-bidi break-words text-sm leading-relaxed text-ink">
					<TextWithName text={t(asks === "block" ? "safety.blockConfirm" : "safety.removeConfirm")} name={suggesterLabel(track, t) || t("safety.thisPerson")} />
				</p>
			) : (
				<div className="-mx-2 flex flex-col">
					<MenuRow icon={Flag} label={t("safety.report")} onClick={() => onReport(track)} />
					{track?.byPerson && <MenuRow ref={blockRef} icon={UserX} label={t("safety.blockLabel")} onClick={() => setAsks("block")} />}
					{track?.byPerson && <MenuRow ref={removeRef} icon={UserMinus} label={t("safety.removeLabel")} onClick={() => setAsks("remove")} />}
				</div>
			)}
		</Sheet>
	);
}

EntrySheet.propTypes = {
	open: PropTypes.bool.isRequired,
	target: PropTypes.shape({ track: PropTypes.object }),
	onReport: PropTypes.func.isRequired,
	onBlock: PropTypes.func.isRequired,
	onRemove: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	onReopen: PropTypes.func,
};

// ---- Removed people (the owner's list)

export function RemovedSheet({ open, items, failed, onLetBackIn, onClose, onReopen }) {
	const { t, language } = Language.useLanguage();
	const date = (seconds) => {
		try {
			// Serbian is written in Latin script here; a bare "sr" formats in Cyrillic.
			return new Intl.DateTimeFormat(language === "sr" ? "sr-Latn" : language, { day: "numeric", month: "short", numberingSystem: "latn" }).format(new Date(seconds * 1000));
		} catch {
			return "";
		}
	};
	return (
		<Sheet open={open} onClose={onClose} onReopen={onReopen} title={t("safety.removedPeople")} footer={failed && <NotSent text={t("errors.notSent")} />}>
			{items === null ? (
				<div className="space-y-2" aria-busy="true">
					<div className="skeleton h-12 rounded-xl bg-raised" />
				</div>
			) : items.length === 0 ? (
				<p className="text-sm leading-relaxed text-ink-2">{t("safety.removedEmpty")}</p>
			) : (
				<ul className="space-y-2">
					{items.map((item) => (
						<li key={item.id} className={listRow}>
							<span className="min-w-0 flex-1 basis-32">
								<span dir="auto" className="cv-bidi block break-words text-sm font-medium text-ink">{personLabel(item, t)}</span>
								{item.at ? <span className="block text-xs text-ink-3">{date(item.at)}</span> : null}
							</span>
							<button type="button" onClick={() => onLetBackIn(item.id)} className={listButton}>
								{t("safety.letBackIn")}
							</button>
						</li>
					))}
				</ul>
			)}
		</Sheet>
	);
}

RemovedSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	items: PropTypes.array,
	failed: PropTypes.bool,
	onLetBackIn: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	onReopen: PropTypes.func,
};
