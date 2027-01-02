// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What CueVote says at the player about its own way of playing a video from
// YouTube. Where an app limits what YouTube's player can do, YouTube's
// Developer Policies (III.C.7) ask for three things: the limit in plain words,
// that it is the app's and not YouTube's, and a way to the whole thing, which
// is the link to the video on YouTube. Four notes:
//   SyncNote         next to the player: everyone sees the same moment of the
//                    video at normal speed, and only the host moves it. The
//                    bar under the player opens it (SyncNoteButton).
//   RemoteNote       in a view without a player: this device shows the
//                    list, and why
//   HiddenPauseNote  the video paused because its tab was hidden
//   OutOfViewNote    the video waits until the player is in view: the next
//                    one, or the same one after a pause
// None of them lies over the player, a picture or the list. Each stands in the
// page, and what a note opens stands under it and moves the rest down.
import React, { useId, useState } from 'react';
import PropTypes from 'prop-types';
import { ChevronDown, Eye, EyeOff, Info } from 'lucide-react';
import { Language } from '../contexts/LanguageContext';
import { textDirection } from './programmeFormat';
import { StatusBar, StatusBarButton } from './PlayerStatus';

// Sentences that follow one another in a paragraph: a space between them, and
// none in Chinese and Japanese, whose full stop brings its own.
const sentenceGap = (language) => (/^(zh|ja)/.test(language) ? '' : ' ');

// A sentence that ends in the link to the video on YouTube. The link's text
// is the name "YouTube", in every language. Where a link opens nothing (a TV),
// the sentence stands without it and ends after the word YouTube: every
// language writes it "… YouTube: {link}."
function Watch({ text, href, linked = true }) {
	if (!linked) return text.replace(/\s*[:：]\s*\{link\}/, '');
	const [before, after = ''] = text.split('{link}');
	return (
		<>
			{before}
			<a
				href={href}
				target="_blank"
				rel="noopener noreferrer"
				// On its own in the line's direction: in Arabic and Hebrew it
				// stands after the colon, not before the word it follows.
				className="cv-hit font-medium text-ink underline decoration-ink-3 underline-offset-2 transition-colors duration-150 ease-cv [unicode-bidi:isolate] hover:decoration-ink"
			>
				YouTube
			</a>
			{after}
		</>
	);
}

Watch.propTypes = {
	text: PropTypes.string.isRequired,
	href: PropTypes.string.isRequired,
	linked: PropTypes.bool,
};

// The part both quiet notes are made of: a first sentence that is always
// there, and the rest, which that sentence opens. As quiet as the line about
// CueVote's own numbers (OwnDataNote), so the two read as one group.
// `expanded`:
//   false   (default) the first sentence, with an arrow; it opens the rest
//   true    all of it, and nothing to open
//   'wide'  all of it where the note itself is at least 34rem wide, and the
//           first sentence elsewhere. The note then takes the whole width of
//           the place it stands in.
function Note({ lead, expanded = false, className = '', children }) {
	const { language } = Language.useLanguage();
	const [open, setOpen] = useState(false);
	const rest = useId();
	const all = expanded === true;
	const fits = expanded === 'wide';
	return (
		<div
			dir={textDirection(language)}
			className={`text-[13px] leading-5 text-ink-2 ${fits ? 'w-full [container-type:inline-size]' : ''} ${className}`}
		>
			{!all && (
				<button
					type="button"
					aria-expanded={open}
					aria-controls={rest}
					onClick={() => setOpen((is) => !is)}
					className={`cv-hit max-w-full rounded text-start transition-colors duration-150 ease-cv hover:text-ink active:text-ink ${fits ? '[@container(min-width:34rem)]:hidden' : ''}`}
				>
					{/* The arrow stays with the sentence's last word. */}
					{lead}{'\u00A0'}
					<ChevronDown
						size={14}
						aria-hidden="true"
						className={`inline-block align-[-2px] text-ink-3 transition-transform duration-150 ease-cv motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
					/>
				</button>
			)}
			{(all || fits) && <p className={all ? '' : 'hidden [@container(min-width:34rem)]:block'}>{lead}</p>}
			<div
				id={rest}
				className={`mt-1 space-y-1 ${all || open ? '' : (fits ? 'hidden [@container(min-width:34rem)]:block' : 'hidden')}`}
			>
				{children}
			</div>
		</div>
	);
}

const expandedType = PropTypes.oneOfType([PropTypes.bool, PropTypes.oneOf(['wide'])]);

Note.propTypes = {
	lead: PropTypes.string.isRequired,
	expanded: expandedType,
	className: PropTypes.string,
	children: PropTypes.node,
};

/**
 * Next to the player, on every device that shows one: everyone in the channel
 * sees the same moment of the video, at normal speed, only the host can move
 * it, that is CueVote's doing, and here is the video on YouTube.
 * `videoUrl`: the video that plays, on YouTube. Without it the sentence with
 * the link is left out.
 * `inProgramme`: a programme runs; the host may play only a part of a video.
 * `expanded`: false (default) shows the first sentence, which opens the rest;
 * true shows all of it; 'wide' shows all of it where the note is at least
 * 34rem wide.
 * `linked`: off where a link opens nothing (a TV). The sentence then only
 * says that the video is on YouTube.
 */
export function SyncNote({ videoUrl, inProgramme = false, expanded = false, linked = true, className = '' }) {
	const { t, language } = Language.useLanguage();
	const gap = sentenceGap(language);
	return (
		<Note lead={t('sync.lead')} expanded={expanded} className={className}>
			{/* What holds for everyone, then what the host can do, then whose
			    doing all of that is: the second paragraph speaks for the first
			    sentence and all of the first paragraph. */}
			<p>{t('sync.speed')}{gap}{t('sync.host')}{inProgramme && gap + t('sync.programme')}</p>
			<p>{t('sync.own')}{videoUrl && <>{gap}<Watch text={t('sync.watch')} href={videoUrl} linked={linked} /></>}</p>
		</Note>
	);
}

SyncNote.propTypes = {
	videoUrl: PropTypes.string,
	inProgramme: PropTypes.bool,
	expanded: expandedType,
	linked: PropTypes.bool,
	className: PropTypes.string,
};

/**
 * What opens the SyncNote from the bar under the player, after the title's
 * second line: the sign for a note, and its name in words where the bar is
 * at least 36rem wide. A phone's bar keeps the room for the title, and the
 * sign alone carries the name for a screen reader and a pointer that rests.
 * `open`, `controls` (the id of what it opens) and `onToggle` as for any
 * button that opens something.
 */
export function SyncNoteButton({ open, controls, onToggle, className = '' }) {
	const { t } = Language.useLanguage();
	return (
		<button
			type="button"
			aria-expanded={open}
			aria-controls={controls}
			aria-label={t('sync.label')}
			title={t('sync.label')}
			onClick={(event) => {
				event.stopPropagation();
				onToggle();
			}}
			className={`cv-hit flex flex-none items-center gap-1 rounded-md text-[12px] leading-5 transition-colors duration-150 ease-cv hover:text-ink ${open ? 'text-ink' : 'text-ink-2'} ${className}`}
		>
			<Info size={14} aria-hidden="true" className="flex-none" />
			<span className="hidden whitespace-nowrap [@container(min-width:36rem)]:inline">{t('sync.label')}</span>
		</button>
	);
}

SyncNoteButton.propTypes = {
	open: PropTypes.bool.isRequired,
	controls: PropTypes.string,
	onToggle: PropTypes.func.isRequired,
	className: PropTypes.string,
};

/**
 * In a view of a YouTube channel that has no player: what this device shows,
 * why, whose doing that is, and the video on YouTube. All of it always stands
 * there; nothing opens.
 * `reason`: why this device has no player.
 *   'browser'  a phone's or a tablet's browser: such browsers often block a
 *              video that starts by itself, so CueVote plays a channel's
 *              video on computers, on TVs and in its app
 *   'host'     (default) the host shows this channel's guests only the list
 * `videoUrl`: the video that plays, on YouTube. Without it the sentence with
 * the link is left out.
 */
export function RemoteNote({ reason = 'host', videoUrl, className = '' }) {
	const { t, language } = Language.useLanguage();
	const gap = sentenceGap(language);
	const browser = reason === 'browser';
	return (
		<Note lead={t('remote.lead')} expanded className={className}>
			<p>
				{t(browser ? 'remote.browser' : 'remote.host')}{gap}{t(browser ? 'remote.browserOwn' : 'remote.hostOwn')}
				{videoUrl && <>{gap}<Watch text={t('remote.watch')} href={videoUrl} /></>}
			</p>
		</Note>
	);
}

RemoteNote.propTypes = {
	reason: PropTypes.oneOf(['browser', 'host']),
	videoUrl: PropTypes.string,
	className: PropTypes.string,
};

/**
 * The video paused while its tab was hidden: a slim bar in the page, with a
 * cross. `onClose` takes it away.
 */
export function HiddenPauseNote({ onClose }) {
	const { t, language } = Language.useLanguage();
	return (
		<StatusBar icon={EyeOff} onClose={onClose}>
			<span dir={textDirection(language)} className="block text-balance">{t('playerNote.hiddenPause')}</span>
		</StatusBar>
	);
}

HiddenPauseNote.propTypes = {
	onClose: PropTypes.func,
};

/**
 * The player is not in view, and the video waits for it: a slim bar in
 * the page with one button. `onShowPlayer` brings the player into view.
 */
export function OutOfViewNote({ onShowPlayer }) {
	const { t, language } = Language.useLanguage();
	return (
		<StatusBar
			icon={Eye}
			action={<StatusBarButton onClick={onShowPlayer}>{t('playerNote.showPlayer')}</StatusBarButton>}
		>
			<span dir={textDirection(language)} className="block text-balance">{t('playerNote.outOfView')}</span>
		</StatusBar>
	);
}

OutOfViewNote.propTypes = {
	onShowPlayer: PropTypes.func,
};
