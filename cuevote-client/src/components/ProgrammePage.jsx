// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { ChevronLeft, ChevronUp, ChevronDown, X } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { YouTubeBrandSubtitle } from './YouTubeBrandSubtitle';
import { useProgrammeDraft } from '../hooks/useProgrammeDraft';
import { formatTime, fromDateTimeInputs, parseTime, parseVideoList, toDateInput, toTimeInput } from '../utils/programme';

// One entry of the list: its place, the video, the part of it that plays
// (start and end, as the YouTube player's own start and end), when it begins
// and what the check said about it.
function EntryRow({ entry, index, count, editable, locale, onMove, onRemove, onCut }) {
	const { t } = Language.useLanguage();
	const [start, setStart] = useState(formatTime(entry.start));
	const [end, setEnd] = useState(entry.end != null ? formatTime(entry.end) : '');
	const [invalid, setInvalid] = useState(false);
	const info = entry.info;
	const status = info ? info.status : null;

	const commit = (nextStart, nextEnd) => {
		const s = parseTime(nextStart);
		const e = parseTime(nextEnd);
		const bad = Number.isNaN(s) || Number.isNaN(e) || (e != null && e <= (s ?? 0));
		setInvalid(bad);
		if (!bad) onCut({ start: s ?? 0, end: e });
	};

	return (
		<li className="flex items-start gap-3 rounded-xl bg-card px-3 py-2.5">
			<span className="w-12 flex-none pt-0.5 text-[13px] tabular-nums text-ink-2">
				{entry.length > 0 ? new Date(entry.startsAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : ''}
			</span>
			<div className="min-w-0 flex-1">
				<p dir="auto" className="cv-bidi truncate text-[15px] font-medium text-ink">
					{info?.title || entry.videoId}
				</p>
				<p className="text-[13px] text-ink-2">
					{status == null ? t('programme.checking') : t(`programme.status.${status}`)}
					{entry.length > 0 && <span className="tabular-nums"> · {formatTime(entry.length)}</span>}
				</p>
				<div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
					<label className="flex items-center gap-1.5">
						{t('programme.from')}
						<input
							value={start}
							disabled={!editable}
							onChange={(e) => { setStart(e.target.value); commit(e.target.value, end); }}
							inputMode="numeric"
							className="w-20 rounded-lg border border-line bg-page px-2 py-1 tabular-nums text-ink"
						/>
					</label>
					<label className="flex items-center gap-1.5">
						{t('programme.to')}
						<input
							value={end}
							disabled={!editable}
							placeholder={t('programme.toEnd')}
							onChange={(e) => { setEnd(e.target.value); commit(start, e.target.value); }}
							inputMode="numeric"
							className="w-20 rounded-lg border border-line bg-page px-2 py-1 tabular-nums text-ink"
						/>
					</label>
					{invalid && <span className="text-red-400">{t('programme.badTime')}</span>}
				</div>
			</div>
			{editable && (
				<div className="flex flex-none items-center gap-1">
					<button onClick={() => onMove(-1)} disabled={index === 0} aria-label={t('programme.moveUp')} className="cv-hit flex h-8 w-8 items-center justify-center rounded-full text-ink-2 hover:bg-raised disabled:opacity-30">
						<ChevronUp size={16} aria-hidden="true" />
					</button>
					<button onClick={() => onMove(1)} disabled={index === count - 1} aria-label={t('programme.moveDown')} className="cv-hit flex h-8 w-8 items-center justify-center rounded-full text-ink-2 hover:bg-raised disabled:opacity-30">
						<ChevronDown size={16} aria-hidden="true" />
					</button>
					<button onClick={onRemove} aria-label={t('programme.remove')} className="cv-hit flex h-8 w-8 items-center justify-center rounded-full text-ink-2 hover:bg-raised">
						<X size={16} aria-hidden="true" />
					</button>
				</div>
			)}
		</li>
	);
}

EntryRow.propTypes = {
	entry: PropTypes.object.isRequired,
	index: PropTypes.number.isRequired,
	count: PropTypes.number.isRequired,
	editable: PropTypes.bool,
	locale: PropTypes.string,
	onMove: PropTypes.func.isRequired,
	onRemove: PropTypes.func.isRequired,
	onCut: PropTypes.func.isRequired,
};

/**
 * The programme editor, for the owner of a private YouTube channel: one
 * list block at a fixed time. Every change goes to the server a moment later
 * (useProgrammeDraft); the server checks each video with YouTube and sends
 * back what it found.
 */
export function ProgrammePage({ programme, onSave, onStop, onDelete, onClose, errorCode, errorAt, isConnected = true }) {
	const { t, language } = Language.useLanguage();
	const locale = language === 'sr' ? 'sr-Latn' : language;
	const running = programme?.phase === 'running';
	const editor = useProgrammeDraft(programme, onSave, { editable: !running && isConnected });
	const { draft } = editor;
	const [links, setLinks] = useState('');
	const [linkProblem, setLinkProblem] = useState(false);
	const [openedAt] = useState(() => Date.now());
	const [confirmDelete, setConfirmDelete] = useState(false);
	const showError = errorCode && errorAt && errorAt > openedAt;

	useEffect(() => () => editor.flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

	const addLinks = () => {
		const { ids, rejected } = parseVideoList(links);
		setLinkProblem(rejected > 0 && ids.length === 0);
		if (ids.length > 0) {
			editor.addVideos(ids);
			setLinks('');
		}
	};

	const dateValue = toDateInput(draft.startsAt);
	const timeValue = toTimeInput(draft.startsAt);

	return (
		<div className="fixed inset-0 z-[60] flex flex-col bg-page text-ink animate-in fade-in duration-200">
			<div className="flex items-center gap-3 border-b border-line px-3 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] sm:px-6">
				<button
					onClick={() => { editor.flush(); onClose(); }}
					className="cv-hit -ml-1 flex h-10 flex-none items-center gap-1 rounded-lg pl-1 pr-3 text-sm font-medium text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
				>
					<ChevronLeft size={18} aria-hidden="true" />
					{t('header.back')}
				</button>
				<div className="h-5 w-px flex-none bg-line" aria-hidden="true" />
				<div className="min-w-0">
					<h1 className="text-base font-semibold text-ink">{t('programme.title')}</h1>
					<YouTubeBrandSubtitle />
				</div>
				<span className="ml-auto text-[13px] text-ink-3">
					{editor.pending ? t('programme.saving') : ''}
				</span>
			</div>

			<div className="custom-scrollbar flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6">
				<div className="mx-auto w-full max-w-3xl space-y-4">
					{running && <p className="rounded-xl border border-line bg-card px-3 py-2.5 text-sm text-ink-2">{t('programme.runningLocked')}</p>}
					{showError && <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-sm text-red-300">{t(`programme.errors.${errorCode}`)}</p>}
					{editor.problem && !running && <p className="text-sm text-red-300">{t(`programme.problems.${editor.problem}`)}</p>}

					<div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto]">
						<label className="flex flex-col gap-1 text-[13px] text-ink-2">
							{t('programme.name')}
							<input
								value={draft.title}
								disabled={!editor.editable}
								onChange={(e) => editor.setTitle(e.target.value)}
								placeholder={t('programme.namePlaceholder')}
								className="rounded-lg border border-line bg-card px-3 py-2 text-[15px] text-ink"
							/>
						</label>
						<label className="flex flex-col gap-1 text-[13px] text-ink-2">
							{t('programme.date')}
							<input
								type="date"
								value={dateValue}
								disabled={!editor.editable}
								onChange={(e) => {
									const ms = fromDateTimeInputs(e.target.value, timeValue);
									if (ms) editor.setStartsAt(ms);
								}}
								className="rounded-lg border border-line bg-card px-3 py-2 text-[15px] text-ink"
							/>
						</label>
						<label className="flex flex-col gap-1 text-[13px] text-ink-2">
							{t('programme.time')}
							<input
								type="time"
								value={timeValue}
								disabled={!editor.editable}
								onChange={(e) => {
									const ms = fromDateTimeInputs(dateValue, e.target.value);
									if (ms) editor.setStartsAt(ms);
								}}
								className="rounded-lg border border-line bg-card px-3 py-2 text-[15px] text-ink"
							/>
						</label>
					</div>

					{editor.editable && !editor.full && (
						<div className="flex flex-col gap-2 sm:flex-row">
							<textarea
								value={links}
								onChange={(e) => { setLinks(e.target.value); setLinkProblem(false); }}
								placeholder={t('programme.linksPlaceholder')}
								rows={2}
								className="min-w-0 flex-1 rounded-lg border border-line bg-card px-3 py-2 text-[15px] text-ink"
							/>
							<button onClick={addLinks} disabled={!links.trim()} className="cv-btn cv-btn-accent cv-hit h-10 rounded-full px-5 font-semibold disabled:opacity-40">
								{t('programme.add')}
							</button>
						</div>
					)}
					{linkProblem && <p className="text-sm text-red-300">{t('programme.notALink')}</p>}

					{draft.entries.length === 0 ? (
						<p className="py-10 text-center text-sm text-ink-2">{t('programme.empty')}</p>
					) : (
						<ol className="space-y-1">
							{editor.entries.map((entry, index) => (
								<EntryRow
									key={entry.key}
									entry={entry}
									index={index}
									count={editor.entries.length}
									editable={editor.editable}
									locale={locale}
									onMove={(delta) => editor.move(entry.key, delta)}
									onRemove={() => editor.remove(entry.key)}
									onCut={(cut) => editor.setCut(entry.key, cut)}
								/>
							))}
						</ol>
					)}

					{draft.entries.length > 0 && (
						<p className="text-[13px] tabular-nums text-ink-2">
							{t('programme.total', { length: formatTime(editor.totalSeconds), time: new Date(editor.endsAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })}
						</p>
					)}

					{programme && (
						<div className="flex flex-wrap gap-2 border-t border-line pt-4">
							{running && (
								<button onClick={onStop} className="cv-btn cv-btn-quiet cv-hit h-10 rounded-full px-4">{t('programme.stop')}</button>
							)}
							{confirmDelete ? (
								<>
									<span className="self-center text-sm text-ink-2">{t('programme.confirmDelete')}</span>
									<button onClick={() => { setConfirmDelete(false); onDelete(); onClose(); }} className="cv-btn cv-hit h-10 rounded-full bg-red-500/15 px-4 text-red-300">{t('programme.delete')}</button>
									<button onClick={() => setConfirmDelete(false)} className="cv-btn cv-btn-quiet cv-hit h-10 rounded-full px-4">{t('programme.cancel')}</button>
								</>
							) : (
								<button onClick={() => setConfirmDelete(true)} className="cv-btn cv-btn-quiet cv-hit h-10 rounded-full px-4">{t('programme.delete')}</button>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

ProgrammePage.propTypes = {
	programme: PropTypes.object,
	onSave: PropTypes.func.isRequired,
	onStop: PropTypes.func.isRequired,
	onDelete: PropTypes.func.isRequired,
	onClose: PropTypes.func.isRequired,
	errorCode: PropTypes.string,
	errorAt: PropTypes.number,
	isConnected: PropTypes.bool,
};
