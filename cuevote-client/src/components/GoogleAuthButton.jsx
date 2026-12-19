// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useRef } from 'react';
import { useGoogleLogin } from '@react-oauth/google';
import { Consent } from '../contexts/ConsentContext';
import { GoogleGIcon } from './GoogleGIcon';
import { canSignInWithAndroidApp, iosAppCan, signInWithAndroidApp, signInWithGoogleInIOSApp } from '../utils/nativeBridge';
import { useWebSocketContext } from '../hooks/useWebSocketContext';
import { useLoginNonce } from '../hooks/useLoginNonce';
import { Language } from '../contexts/LanguageContext';

// Answers of the iOS app that need no word from the page: the person closed
// Google's sign-in, a sign-in is open already, or the app has shown its own
// message (WebView.swift).
const QUIET_IOS_ERRORS = new Set(['canceled', 'busy', 'failed']);
// Answers after which no sign-in has used the nonce: the app did not take
// the request, did not open Google's sign-in, or the person closed it before
// Google gave a token. The next try reuses that nonce.
const UNUSED_NONCE_ERRORS = new Set(['canceled', 'busy', 'no-user-activation', 'unreachable']);

// Logic-only component that uses the hook (must be inside GoogleOAuthProvider)
function RealAuthButton({ onLoginSuccess, onError, className, render }) {
	const login = useGoogleLogin({
		onSuccess: onLoginSuccess,
		onError: (err) => console.error("Google Login Error:", err),
	});

	const { requestLoginNonce, showError } = useWebSocketContext() ?? {};
	const { t } = Language.useLanguage();
	const signsInInIOSApp = iosAppCan('googleIdToken');
	// The iOS app's nonce, fetched while this button is on screen.
	const { takeNonce, giveBack, refill } = useLoginNonce(signsInInIOSApp);
	const iosSignInOpen = useRef(false);

	// The sign-in cannot start: said next to the button when the caller shows
	// messages there (the sign-in sheet), otherwise as the page's error.
	const reportUnavailable = () => {
		const message = t('errors.signInUnavailable');
		if (onError) onError(message);
		else showError?.(message, 'SIGN_IN_UNAVAILABLE');
	};

	// Android app 1.1.0 and later: Google's sign-in refuses to run in a
	// WebView, so the app signs in with Credential Manager and hands back an
	// ID token. Older app versions fall through to the web sign-in below.
	// iOS app 1.0 and later: the same, through ASWebAuthenticationSession.
	// The token carries a one-time nonce from the server, so it cannot be
	// used a second time. Without a nonce the server refuses the token, so
	// the sign-in does not start and the person is asked to try again.
	const startLogin = canSignInWithAndroidApp()
		? () => {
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
		}
		: signsInInIOSApp
			? async () => {
				// The app opens Google's sign-in only within a few seconds of
				// the tap. The nonce is ready from when the sheet opened, so
				// the request goes out right away; without one there is one
				// short try, and then the sign-in does not start. Resolves when
				// the sign-in has ended.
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
			}
			: login;

	if (render) {
		// Early iOS builds: their own handler, which answers with an access
		// token. The server still accepts those.
		const isNativeWrapper = !iosAppCan('googleIdToken') && window.webkit?.messageHandlers?.nativeGoogleLogin;

		if (isNativeWrapper) {
			const performNativeLogin = () => {
				const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
				// Define Global Handler
				window.handleNativeGoogleLogin = (token) => {
					// Mock the response object expected by GoogleOAuthProvider/User
					onLoginSuccess({ access_token: token });
					// Cleanup
					delete window.handleNativeGoogleLogin;
				};
				// Call iOS
				window.webkit.messageHandlers.nativeGoogleLogin.postMessage({ clientId });
			};
			return render(performNativeLogin, false);
		}

		return render(startLogin, false); // disabled = false
	}

	// Fallback button for callers that do not supply `render`. Multi-colour G icon
	// + "Sign in with Google" text per Google Branding Guidelines.
	return (
		<button onClick={() => startLogin()} className={className}>
			<GoogleGIcon className="w-5 h-5" />
			Sign in with Google
		</button>
	);
}

// Wrapper that handles "No Consent" state (can be used anywhere).
// `onError(message)`: where to say that the sign-in cannot start; without it
// the page shows its error message.
export function GoogleAuthButton({ onLoginSuccess, onError, className, render }) {
	const { hasConsent, askForConsent } = Consent.useConsent();
	const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

	if (!hasConsent || !clientId) {
		// Return a disabled button
		const noOp = () => {
			// Optional: Clicking disabled button might trigger banner shake or something? 
			// But user asked for unclickable.
			askForConsent();
		};

		if (render) {
			return render(noOp, true); // disabled = true
		}

		return (
			<button onClick={noOp} className={`${className} opacity-50 cursor-not-allowed`} title="Accept cookies to sign in">
				<GoogleGIcon className="w-5 h-5" />
				Sign in with Google
			</button>
		);
	}

	return (
		<RealAuthButton
			onLoginSuccess={onLoginSuccess}
			onError={onError}
			className={className}
			render={render}
		/>
	);
}
