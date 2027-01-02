// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Where CueVote shows numbers and names of its own next to titles and pictures
// from YouTube, it says so in plain, visible words: they are CueVote's, not
// YouTube's (YouTube API Services Developer Policies, III.E.4.h). One line per
// list, where the list begins; never per row, never behind a tooltip, and
// never in an Apple Music channel, which shows nothing from YouTube.
import React from 'react';
import PropTypes from 'prop-types';
import { Language } from '../contexts/LanguageContext';
import { textDirection } from './programmeFormat';

// The sentence names only what the view shows. Every list of a channel names
// who suggested a title; `votes` and `programme` say what else it shows.
function sentence(t, about, votes, programme) {
	if (about === 'devices') return t('origin.devices');
	if (about === 'bans') return t('origin.bans');
	if (about === 'programme') return t('origin.programme');
	if (votes) return programme ? t('origin.votesSuggestionsProgramme') : t('origin.votesSuggestions');
	return programme ? t('origin.suggestionsProgramme') : t('origin.suggestions');
}

/**
 * `about`: what of CueVote's the view shows.
 *   'list'        (default) a list of a channel: who suggested a title, with
 *                 `votes` the votes, with `programme` the times of a programme
 *   'programme'   the times of a programme (its editor)
 *   'bans'        what the host banned, and when
 *   'devices'     how many devices are connected (the lobby)
 * 13 px in the second ink: a contrast of 7.5:1 and more on the page's color
 * and on a card's.
 */
export function OwnDataNote({ about = 'list', votes = false, programme = false, className = '' }) {
	const { t, language } = Language.useLanguage();
	return (
		<p dir={textDirection(language)} className={`text-balance text-[13px] leading-5 text-ink-2 ${className}`}>
			{sentence(t, about, votes, programme)}
		</p>
	);
}

OwnDataNote.propTypes = {
	about: PropTypes.oneOf(['list', 'programme', 'bans', 'devices']),
	votes: PropTypes.bool,
	programme: PropTypes.bool,
	className: PropTypes.string,
};
