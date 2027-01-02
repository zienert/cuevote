// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { SignInContext } from './SignInContext';
import { useWebSocketContext } from '../hooks/useWebSocketContext';
import { iosAppCan, isIOSApp } from '../utils/nativeBridge';
import { SignInSheet } from '../components/SignInSheet';

// How the page offers sign-in, as `mode`:
//
// - "google": in a browser and the Android app, a button signs in with Google.
// - "choice": in the iOS app where the app and the server both offer Sign in
//   with Apple. Every sign-in button opens one sheet with both choices, Apple
//   first (App Store Review Guideline 4.8).
// - "none": in the iOS app without it (the server has no APPLE_* values, or
//   the app cannot). Google alone is not offered there, so there is no
//   sign-in at all; a short note stands where the button would be.
// - "pending": in the iOS app before the server has said what it offers
//   (FEATURES): nothing yet, so that no note flashes up before the button.
function signInMode(serverFeatures) {
	if (!isIOSApp()) return 'google';
	if (!serverFeatures) return 'pending';
	return serverFeatures.appleSignIn === true && iosAppCan('appleSignIn') ? 'choice' : 'none';
}

export function SignInProvider({ children }) {
	const { serverFeatures, handleLoginSuccess } = useWebSocketContext();
	const [open, setOpen] = useState(false);
	const mode = signInMode(serverFeatures);
	const offersApple = mode === 'choice';
	// Whether the sheet lies over the page: a channel's player stops under it
	// (RoomBody).
	const sheetOpen = offersApple && open;

	const openSignIn = useCallback(() => setOpen(true), []);
	const close = useCallback(() => setOpen(false), []);
	const value = useMemo(() => ({ mode, offersApple, sheetOpen, openSignIn }), [mode, offersApple, sheetOpen, openSignIn]);

	return (
		<SignInContext.Provider value={value}>
			{children}
			{offersApple && <SignInSheet open={open} onClose={close} onLoginSuccess={handleLoginSuccess} />}
		</SignInContext.Provider>
	);
}

SignInProvider.propTypes = {
	children: PropTypes.node,
};
