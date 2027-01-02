// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import PropTypes from "prop-types";

// A sentence from the translations with a name in it ("Block {name}?"). The
// name sits in <bdi>, so a name in another script (Arabic, Hebrew) keeps its
// own direction and does not move the words and the "?" around it. The element
// around the sentence needs dir="auto": the page is laid out from left to right
// in every language, and an Arabic sentence would fall apart at the name. The
// name does not count for that direction, only the sentence's own words do.
export function TextWithName({ text, name }) {
	return text.split("{name}").map((part, index) => (
		<React.Fragment key={index}>
			{index > 0 && <bdi>{name}</bdi>}
			{part}
		</React.Fragment>
	));
}

TextWithName.propTypes = {
	// The translated sentence, with {name} where the name goes.
	text: PropTypes.string.isRequired,
	name: PropTypes.string.isRequired,
};
