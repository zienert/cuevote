// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import { useGoogleLogin } from '@react-oauth/google';
import { Consent } from '../contexts/ConsentContext';
import { GoogleGIcon } from './GoogleGIcon';
import { canSignInWithAndroidApp, iosAppCan, signInWithAndroidApp, signInWithGoogleInIOSApp } from '../utils/nativeBridge';
import { useWebSocketContext } from '../hooks/useWebSocketContext';
import { Language } from '../contexts/LanguageContext';

// Logic-only component that uses the hook (must be inside GoogleOAuthProvider)
function RealAuthButton({ onLoginSuccess, className, render }) {
	const login = useGoogleLogin({
		onSuccess: onLoginSuccess,
		onError: (err) => console.error("Google Login Error:", err),
	});

	const { requestLoginNonce, showError } = useWebSocketContext() ?? {};
	const { t } = Language.useLanguage();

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
						showError?.(t('errors.signInUnavailable'), 'SIGN_IN_UNAVAILABLE');
						return null;
					}
					return signInWithAndroidApp(nonce);
				})
				.then((idToken) => {
					if (idToken) onLoginSuccess({ id_token: idToken });
				});
		}
		: iosAppCan('googleIdToken')
			? () => {
				// The app opens the sign-in only within a few seconds of the
				// tap, so the nonce gets a short wait; without one the
				// sign-in still works.
				Promise.resolve(requestLoginNonce ? requestLoginNonce({ timeoutMs: 1500 }) : null)
					.then((nonce) => signInWithGoogleInIOSApp(nonce))
					.then((idToken) => {
						if (idToken) onLoginSuccess({ id_token: idToken });
					});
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

// Wrapper that handles "No Consent" state (can be used anywhere)
export function GoogleAuthButton({ onLoginSuccess, className, render }) {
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
			className={className}
			render={render}
		/>
	);
}
