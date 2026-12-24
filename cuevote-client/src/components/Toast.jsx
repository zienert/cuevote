// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useEffect } from 'react';
import { X, CheckCircle, AlertCircle, Info } from 'lucide-react';
import PropTypes from 'prop-types';
import { Language } from '../contexts/LanguageContext';
import { useMessagePlace } from '../hooks/useMessagePlace';

// What kind of message it is shows in the icon's shape and tone; the surface
// stays the same quiet one.
const KINDS = {
	info: { Icon: Info, tone: 'text-ink-2' },
	success: { Icon: CheckCircle, tone: 'text-accent' },
	error: { Icon: AlertCircle, tone: 'text-red-400' },
};

// `shown` is new whenever a message comes: the same one again gets its full time.
export function Toast({ message, shown = message, type = 'info', onClose, duration = 3000 }) {
	const { t } = Language.useLanguage();
	const hasPlace = useMessagePlace(shown);

	useEffect(() => {
		if (duration === null) return undefined; // it stays until it is closed
		const timer = setTimeout(onClose, duration);
		return () => clearTimeout(timer);
	}, [shown, duration, onClose]);

	if (!hasPlace) return null;

	const { Icon, tone } = KINDS[type] || KINDS.info;

	return (
		// Where it lies: .cv-message in index.css, never over a video. Above the
		// consent banner (z-100), so that the banner never hides a message; below
		// the dialogs (z-110 and up).
		<div
			role={type === 'error' ? 'alert' : 'status'}
			className="cv-message z-[105] flex items-center gap-2.5 rounded-xl border border-line bg-raised py-0.5 pl-3 pr-1.5 text-ink shadow-lg shadow-black/40 animate-in fade-in slide-in-from-right-5 duration-300 max-md:py-1"
		>
			<Icon size={18} className={`flex-none ${tone}`} aria-hidden="true" />
			{/* A text longer than its place scrolls. */}
			<div className="flex min-w-0 flex-1 self-stretch overflow-y-auto">
				<p className="my-auto min-w-0 break-words text-[0.8125rem] font-medium leading-[1.0625rem]">{message}</p>
			</div>
			<button
				onClick={onClose}
				aria-label={t('header.close')}
				className="cv-hit flex h-8 w-8 flex-none items-center justify-center rounded-lg text-ink-2 transition-colors duration-150 hover:bg-page hover:text-ink"
			>
				<X size={16} />
			</button>
		</div>
	);
}

Toast.propTypes = {
	message: PropTypes.string.isRequired,
	shown: PropTypes.any,
	type: PropTypes.oneOf(['info', 'success', 'error']),
	onClose: PropTypes.func.isRequired,
	duration: PropTypes.number
};
