// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useEffect, useState } from "react";

const STEPS = [0, 0.01, 0.25, 0.5, 0.51, 0.75, 0.99, 1];

/** How much of an element is in the window: "all", "most" (more than half),
 *  "some" or "none". Takes the element itself (from a state used as its ref),
 *  as it can come and go; without one, and until it is measured, "all". */
export function useInView(element) {
	const [share, setShare] = useState("all");
	useEffect(() => {
		if (!element || typeof IntersectionObserver === "undefined") return undefined;
		const observer = new IntersectionObserver((entries) => {
			// Several changes can come at once, oldest first: the last one is now.
			const { intersectionRatio } = entries[entries.length - 1];
			setShare(intersectionRatio >= 0.99 ? "all" : intersectionRatio > 0.5 ? "most" : intersectionRatio > 0 ? "some" : "none");
		}, { threshold: STEPS });
		observer.observe(element);
		return () => {
			observer.disconnect();
			setShare("all");
		};
	}, [element]);
	return share;
}
