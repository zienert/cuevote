// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { isIOSApp } from "./nativeBridge";

// What the app uses of YouTube's embedded player. Only what YouTube describes
// counts (Developer Policies III.D.7): no getVideoData(), no `host` option, no
// caption track by setOption().
// https://developers.google.com/youtube/iframe_api_reference
// https://developers.google.com/youtube/player_parameters

/** onStateChange and getPlayerState(). */
export const YouTubeState = {
	UNSTARTED: -1,
	ENDED: 0,
	PLAYING: 1,
	PAUSED: 2,
	BUFFERING: 3,
	CUED: 5,
};

/** The id of the video a player holds, undefined while it says none: before
 *  the first video, and for a moment after each call. */
export function heldVideoId(player) {
	const address = player?.getVideoUrl?.();
	if (!address) return undefined;
	try {
		return new URL(address).searchParams.get("v") ?? undefined;
	} catch {
		return undefined;
	}
}

// In the iOS app the player comes from YouTube's privacy-enhanced mode: ads
// are not personalized there, and what somebody watches is not used for
// personalized ads elsewhere. For those the app would have to ask first (App
// Store Review Guideline 5.1.2, App Tracking Transparency). The consent card
// says so too (ConsentParts). YouTube describes that mode as another address in
// the embed code, so the page writes that code itself.
// https://support.google.com/youtube/answer/171780
const PRIVACY_PLAYER = "https://www.youtube-nocookie.com/embed/";

/**
 * Builds a player in `container`, an empty element.
 *
 * @param {object} YT YouTube's IFrame Player API
 * @param {HTMLElement} container
 * @param {{ playerVars: object, events: object }} options playerVars without a
 *   value are left out
 */
export function buildPlayer(YT, container, { playerVars, events }) {
	const given = Object.fromEntries(Object.entries(playerVars).filter(([, value]) => value !== undefined && value !== null));
	if (!isIOSApp()) return new YT.Player(container, { playerVars: given, events });
	const frame = document.createElement("iframe");
	frame.src = `${PRIVACY_PLAYER}?${new URLSearchParams({ ...given, enablejsapi: 1 })}`;
	frame.title = "YouTube video player";
	frame.className = container.className;
	frame.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen";
	frame.referrerPolicy = "strict-origin-when-cross-origin";
	container.append(frame);
	return new YT.Player(frame, { events });
}

/**
 * Finds out whether YouTube can be reached, by asking for its small script once
 * more. It is a script because the content security policy lets the page fetch
 * nothing else from there. Where the player is there already, it does nothing.
 *
 * @param {number} number makes the address a new one, so that no cache answers
 * @param {() => void} failed called once if it cannot
 * @param {number} [within] how long the answer may take, in milliseconds
 */
export function askYouTube(number, failed, within) {
	const probe = document.createElement("script");
	let timer;
	const end = (then) => () => {
		clearTimeout(timer);
		probe.onload = null;
		probe.onerror = null;
		probe.remove();
		then?.();
	};
	probe.src = `https://www.youtube.com/iframe_api?${number}`;
	probe.onload = end();
	probe.onerror = end(failed);
	if (within) timer = setTimeout(end(failed), within);
	document.head.appendChild(probe);
}

/** Takes a player off the page. YouTube puts its own frame's place back as it
 *  was; a frame the page wrote goes as well. */
export function destroyPlayer(player) {
	const frame = player?.getIframe?.();
	try {
		player?.destroy?.();
	} catch (error) {
		if (import.meta.env.DEV) console.error("Player cleanup error", error);
	}
	frame?.remove();
}
