// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import PropTypes from 'prop-types';
import { GoogleAuthButton } from './GoogleAuthButton';
import { useSignIn } from '../hooks/useSignIn';

// A sign-in button. `render(start, disabled, kind)` draws it: kind "google"
// signs in with Google (disabled until the cookie consent), kind "choice"
// opens the sheet with Apple and Google (iOS app, see SignInProvider.jsx).
export function SignInButton({ onLoginSuccess, render }) {
	const { offersApple, openSignIn } = useSignIn();
	if (offersApple) return render(openSignIn, false, 'choice');
	return (
		<GoogleAuthButton
			onLoginSuccess={onLoginSuccess}
			render={(start, disabled) => render(start, disabled, 'google')}
		/>
	);
}

SignInButton.propTypes = {
	onLoginSuccess: PropTypes.func.isRequired,
	render: PropTypes.func.isRequired,
};
