// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A picture from YouTube: the thumbnail of a video, shown as YouTube made it.
// YouTube's Developer Policies ask that a thumbnail stays unaltered, so this
// is the one component that draws one, and it does nothing to it:
//   - The whole picture in its own shape: 16:9, with square corners.
//   - In its own colors. Nothing dims it, fades it out, blurs it or lies on
//     it, and no row that is dimmed takes its picture along.
//   - From the one address the server sent (`thumbnail`). No address is put
//     together here, and no second one is tried (III.D.7).
// A title stored before the server took YouTube's 320 × 180 picture has one
// of 480 × 360, with black bars above and below the same picture: the 16:9
// box shows that picture without the bars.
//
// Without a picture (none sent, YouTube not agreed to on this device, or it
// does not load) a plain box of the same size stands in its place.
import React from 'react';
import PropTypes from 'prop-types';
import { Consent } from '../contexts/ConsentContext';
import { CoverImage } from './CoverImage';

/**
 * How wide the still of a row in a list is: 64 × 36 px, and 48 × 27 px in a
 * row under 22rem, where the title needs those 16 px more (a phone of 360 to
 * 400 px). Under 19.5rem the row has no room for a picture at all. The row
 * itself is the container (`[container-type:inline-size]`). Every kind of
 * row in one list takes this width, so their titles start in one line.
 */
export const ROW_STILL = 'w-16 [@container(max-width:21.99rem)]:w-12 [@container(max-width:19.49rem)]:hidden';

/**
 * `className` sets the width (the height follows: 16:9) and may place the
 * box. It must not round, cut, cover or recolor it.
 * `pending`: the video's title is still on its way, and so is its picture.
 * `onFail`: told when the picture does not load.
 * `children`: what the empty box shows, a quiet line icon at most.
 */
export function VideoStill({ src, alt = '', className = '', loading = 'lazy', pending = false, onFail, children = null }) {
	const { hasConsent } = Consent.useConsent();
	const box = `aspect-video flex-none ${className}`;
	if (pending) return <div className={`skeleton bg-raised ${box}`} aria-hidden="true" />;
	if (!src || !hasConsent) {
		return <div className={`flex items-center justify-center bg-raised ${box}`} aria-hidden="true">{children}</div>;
	}
	return <CoverImage src={src} alt={alt} className={box} loading={loading} onFail={onFail} />;
}

VideoStill.propTypes = {
	src: PropTypes.string,
	alt: PropTypes.string,
	className: PropTypes.string,
	loading: PropTypes.oneOf(['lazy', 'eager']),
	pending: PropTypes.bool,
	onFail: PropTypes.func,
	children: PropTypes.node,
};
