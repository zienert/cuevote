// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import PropTypes from 'prop-types';
import { Language } from '../contexts/LanguageContext';

/**
 * One choice out of a few, drawn as a single control with a sliding marker
 * that throws a little orange light under itself:
 * the create dialog's music source and privacy, and the views of a room on a
 * phone (`size="sm"` where three have to fit).
 *
 * With `wrap`, a label that does not fit goes onto a second line instead of
 * being cut off (where the choice has to be read in full, as in a report, and
 * where one word must not end in "…", as in a room's views on a narrow
 * screen). Words break at their syllables in the language they are in.
 *
 * Plain toggle buttons rather than a radio group: a radio group takes the
 * arrow keys for itself, and a TV remote needs them to move on to the next
 * field of the dialog.
 */
export function SegmentedControl({ labelledBy, options, value, onChange, size = 'md', wrap = false }) {
	const { language } = Language.useLanguage();
	const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
	const sizing = size === 'sm'
		? (wrap ? 'min-h-9 px-1.5 py-1 text-[13px] leading-4' : 'h-9 px-1.5 text-[13px]')
		: (wrap ? 'min-h-10 px-1.5 py-2 text-sm leading-snug' : 'h-10 px-3 text-sm');

	return (
		<div
			role="group"
			aria-labelledby={labelledBy}
			className="relative grid grid-flow-col auto-cols-fr rounded-xl border border-line bg-page p-1"
		>
			<span
				aria-hidden="true"
				className="pointer-events-none absolute inset-y-1 left-1 rounded-lg bg-accent shadow-[0_6px_18px_-6px_rgb(249_115_22/0.7)] transition-transform duration-[250ms] ease-cv-drawer motion-reduce:transition-none"
				style={{
					width: `calc((100% - 0.5rem) / ${options.length})`,
					transform: `translateX(${selectedIndex * 100}%)`,
				}}
			/>
			{options.map((option) => {
				const selected = option.value === value;
				const Icon = option.icon;
				return (
					<button
						key={option.value}
						type="button"
						aria-pressed={selected}
						onClick={() => onChange(option.value)}
						className={`cv-hit relative flex min-w-0 items-center justify-center gap-2 rounded-lg font-semibold transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/80 ${sizing} ${selected ? 'text-accent-ink' : 'text-ink-2 hover:text-ink'}`}
					>
						{Icon ? <Icon size={16} className="shrink-0" /> : null}
						<span lang={language} className={wrap ? "min-w-0 text-center hyphens-auto [overflow-wrap:anywhere]" : "truncate"}>{option.label}</span>
					</button>
				);
			})}
		</div>
	);
}

SegmentedControl.propTypes = {
	labelledBy: PropTypes.string.isRequired,
	options: PropTypes.arrayOf(PropTypes.shape({
		value: PropTypes.string.isRequired,
		label: PropTypes.string.isRequired,
		icon: PropTypes.elementType,
	})).isRequired,
	value: PropTypes.string.isRequired,
	onChange: PropTypes.func.isRequired,
	wrap: PropTypes.bool,
	size: PropTypes.oneOf(['md', 'sm']),
};
