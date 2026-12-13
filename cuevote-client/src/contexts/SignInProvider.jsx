// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { SignInContext } from './SignInContext';
import { useWebSocketContext } from '../hooks/useWebSocketContext';
import { iosAppCan } from '../utils/nativeBridge';
import { SignInSheet } from '../components/SignInSheet';

// Sign in with Apple, next to Google, in the iOS app (App Store Review
// Guideline 4.8). Where the app and the server both offer it, every sign-in
// button opens one sheet with both choices, Apple first; elsewhere the
// buttons sign in with Google as before.
export function SignInProvider({ children }) {
	const { serverFeatures, handleLoginSuccess } = useWebSocketContext();
	const [open, setOpen] = useState(false);
	const offersApple = serverFeatures?.appleSignIn === true && iosAppCan('appleSignIn');

	const openSignIn = useCallback(() => setOpen(true), []);
	const close = useCallback(() => setOpen(false), []);
	const value = useMemo(() => ({ offersApple, openSignIn }), [offersApple, openSignIn]);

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
