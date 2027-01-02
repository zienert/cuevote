// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useContext, useRef } from 'react';
import PropTypes from 'prop-types';
import { Consent } from '../contexts/ConsentContext';
import { GoogleSignInContext } from '../contexts/GoogleSignInContext';
import { GoogleGIcon } from './GoogleGIcon';
import { canSignInWithAndroidApp, iosAppCan, QUIET_IOS_ERRORS, signInWithAndroidApp, signInWithGoogleInIOSApp } from '../utils/nativeBridge';
import { useWebSocketContext } from '../hooks/useWebSocketContext';
import { useLoginNonce } from '../hooks/useLoginNonce';
import { Language } from '../contexts/LanguageContext';

// Answers after which no sign-in has used the nonce: the app did not take
// the request, did not open Google's sign-in, or the person closed it before
// Google gave a token. The next try reuses that nonce.
const UNUSED_NONCE_ERRORS = new Set(['canceled', 'busy', 'no-user-activation', 'unreachable']);

/**
 * Without the consent for Google, or without a client id, a press asks for the
 * consent instead. The button stays the same element when it is given: the
 * card that asked for it hands the focus back (CookieConsent.jsx). The iOS app
 * needs neither: there this page loads nothing from Google, the press opens
 * Google's own page in a window of the system, and that window names Google.
 *
 * `render(press, disabled)` draws the button. `press` returns a promise that
 * settles when the sign-in in the iOS app has ended. `onError(message)`: where
 * to say that the sign-in cannot start; without it the page shows its error
 * message.
 */
export function GoogleAuthButton({ onLoginSuccess, onError, className, render }) {
	const { hasConsent, askForConsent } = Consent.useConsent();
	const signIn = useContext(GoogleSignInContext);
	const { requestLoginNonce, showError } = useWebSocketContext() ?? {};
	const { t } = Language.useLanguage();
	const signsInInIOSApp = iosAppCan('googleIdToken');
	const isReady = signsInInIOSApp || (hasConsent && !!import.meta.env.VITE_GOOGLE_CLIENT_ID);
	// The iOS app's nonce, fetched while this button is on screen.
	const { takeNonce, giveBack, refill } = useLoginNonce(signsInInIOSApp);
	const iosSignInOpen = useRef(false);

	// Said next to the button when the caller shows messages there (the
	// sign-in sheet), otherwise as the page's error.
	const reportUnavailable = () => {
		const message = t('errors.signInUnavailable');
		if (onError) onError(message);
		else showError?.(message, 'SIGN_IN_UNAVAILABLE');
	};

	// Android app 1.1.0 and later: Google's sign-in refuses to run in a
	// WebView, so the app signs in with Credential Manager and hands back an
	// ID token. Older app versions fall through to the web sign-in below.
	// iOS app: the same, through ASWebAuthenticationSession.
	// The token carries a one-time nonce from the server, so it cannot be
	// used a second time. Without a nonce the server refuses the token, so
	// the sign-in does not start and the person is asked to try again.
	const signInWithTheAndroidApp = () => {
		Promise.resolve(requestLoginNonce ? requestLoginNonce() : null)
			.then((nonce) => {
				if (!nonce) {
					reportUnavailable();
					return null;
				}
				return signInWithAndroidApp(nonce);
			})
			.then((idToken) => {
				if (idToken) onLoginSuccess({ id_token: idToken });
			});
	};

	// The app opens Google's sign-in only within a few seconds of the tap. The
	// nonce is ready from when the sheet opened, so the request goes out right
	// away; without one there is one short try, and then the sign-in does not
	// start.
	const signInWithTheIOSApp = async () => {
		if (iosSignInOpen.current) return;
		iosSignInOpen.current = true;
		try {
			const nonce = await takeNonce();
			if (!nonce) {
				reportUnavailable();
				return;
			}
			const result = await signInWithGoogleInIOSApp(nonce);
			if (result.idToken) {
				onLoginSuccess({ id_token: result.idToken });
				return;
			}
			if (!QUIET_IOS_ERRORS.has(result.error)) reportUnavailable();
			// Otherwise that nonce may be spent: the next try gets a new one.
			if (UNUSED_NONCE_ERRORS.has(result.error)) giveBack(nonce);
			refill();
		} finally {
			iosSignInOpen.current = false;
		}
	};

	const press = async () => {
		if (signsInInIOSApp) await signInWithTheIOSApp();
		else if (!isReady) askForConsent();
		else if (canSignInWithAndroidApp()) signInWithTheAndroidApp();
		else signIn(onLoginSuccess);
	};

	if (render) return render(press, !isReady);

	// For callers that do not supply `render`. Multi-colour G icon and the words
	// "Sign in with Google" per Google's branding guidelines.
	return (
		<button onClick={press} className={`${className} ${isReady ? '' : 'opacity-50 cursor-not-allowed'}`} title={isReady ? undefined : 'Accept cookies to sign in'}>
			<GoogleGIcon className="w-5 h-5" />
			Sign in with Google
		</button>
	);
}

GoogleAuthButton.propTypes = {
	onLoginSuccess: PropTypes.func.isRequired,
	onError: PropTypes.func,
	className: PropTypes.string,
	render: PropTypes.func,
};
