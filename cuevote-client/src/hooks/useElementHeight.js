// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useLayoutEffect, useState } from "react";

/** How tall an element is right now, 0 while it does not show. Takes the
 *  element itself (from a state used as its ref), as it can come and go.
 *  Rounded up: rounded down, a bar would lie over the video's last pixels. */
export function useElementHeight(element) {
	const [height, setHeight] = useState(0);
	useLayoutEffect(() => {
		if (!element) return undefined;
		setHeight(element.offsetHeight);
		const observer = new ResizeObserver(([entry]) => setHeight(Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight)));
		observer.observe(element);
		return () => {
			observer.disconnect();
			setHeight(0);
		};
	}, [element]);
	return height;
}
