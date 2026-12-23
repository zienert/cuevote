// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

/** Rems in pixels: more of them where somebody has made the browser's text larger. */
export const remToPx = (rems) => rems * parseFloat(getComputedStyle(document.documentElement).fontSize);
