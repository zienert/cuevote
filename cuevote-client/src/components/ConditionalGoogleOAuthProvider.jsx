// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useCallback, useImperativeHandle, useRef } from 'react';
import PropTypes from 'prop-types';
import { GoogleOAuthProvider, useGoogleLogin } from '@react-oauth/google';
import { useLocation } from 'react-router-dom';
import { Consent } from '../contexts/ConsentContext';
import { GoogleSignInContext } from '../contexts/GoogleSignInContext';
import { isIOSApp } from '../utils/nativeBridge';
import { CookieConsent } from './CookieConsent';

// Shows nothing: it only knows how to open Google's sign-in.
function GoogleSignIn({ opener, onSuccess }) {
	const open = useGoogleLogin({
		onSuccess: (answer) => onSuccess.current?.(answer),
		onError: (err) => console.error("Google Login Error:", err),
	});
	useImperativeHandle(opener, () => open, [open]);
	return null;
}

// Where the card comes without a click. A room asks on its own first screen.
// The page with the terms and the privacy policy loads nothing that needs a
// consent, and whoever reads there what they are asked to agree to has the
// whole page for it.
const asksOnItsOwn = (pathname) => !/^\/(room|legal)(\/|$)/.test(pathname);

const refObject = PropTypes.shape({ current: PropTypes.any });
GoogleSignIn.propTypes = {
	opener: refObject.isRequired,
	onSuccess: refObject.isRequired,
};

export function ConditionalGoogleOAuthProvider({ children }) {
	const { hasConsent, showBanner, giveConsent, postponeConsent, requestedOn } = Consent.useConsent();
	const { pathname } = useLocation();
	const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

	const opener = useRef(null);
	const onSuccess = useRef(null);
	const signIn = useCallback((then) => {
		onSuccess.current = then;
		opener.current?.();
	}, []);

	// Signing in with Google needs this consent, and the first screen of an
	// Apple channel does not ask for it (the button did nothing, 14.11.2026).
	const forSignIn = requestedOn === pathname;

	return (
		<GoogleSignInContext.Provider value={signIn}>
			{children}
			{/* Beside the page, not around it: a consent given in the middle of
			    something would build the whole page anew, and a half-written
			    suggestion or an open dialog would be gone. Not in the iOS app: it
			    signs in with Google itself (GoogleAuthButton). */}
			{hasConsent && clientId && !isIOSApp() && (
				<GoogleOAuthProvider clientId={clientId}>
					<GoogleSignIn opener={opener} onSuccess={onSuccess} />
				</GoogleOAuthProvider>
			)}
			{showBanner && (asksOnItsOwn(pathname) || forSignIn) && <CookieConsent onAccept={giveConsent} onLater={postponeConsent} forSignIn={forSignIn} />}
		</GoogleSignInContext.Provider>
	);
}

ConditionalGoogleOAuthProvider.propTypes = {
	children: PropTypes.node,
};
