// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useLayoutEffect, useState } from "react";

/** How tall an element is right now, 0 while it does not show. Takes the
 *  element itself (from a state used as its ref), as it can come and go. */
export function useElementHeight(element) {
	const [height, setHeight] = useState(0);
	useLayoutEffect(() => {
		if (!element) return undefined;
		const measure = () => setHeight(element.offsetHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => {
			observer.disconnect();
			setHeight(0);
		};
	}, [element]);
	return height;
}
