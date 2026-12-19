// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import PropTypes from "prop-types";

// A sentence from the translations with a name in it ("Block {name}?"). The
// name sits in <bdi>, so a name in another script (Arabic, Hebrew) keeps its
// own direction and does not move the words and the "?" around it. The
// sentence itself follows the direction of the app's language.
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
