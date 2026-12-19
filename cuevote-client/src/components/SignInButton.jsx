// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from 'react';
import PropTypes from 'prop-types';
import { GoogleAuthButton } from './GoogleAuthButton';
import { useSignIn } from '../hooks/useSignIn';

// A sign-in button, or what stands in its place (see SignInProvider.jsx).
// `render(start, disabled, kind)` draws the button: kind "google" signs in
// with Google (disabled until the cookie consent), kind "choice" opens the
// sheet with Apple and Google (iOS app). `renderNote()` draws the short note
// that stands there while the iOS app offers no sign-in; without it, or
// before the server has said what it offers, nothing stands there.
export function SignInButton({ onLoginSuccess, render, renderNote }) {
	const { mode, openSignIn } = useSignIn();
	if (mode === 'choice') return render(openSignIn, false, 'choice');
	if (mode === 'none') return renderNote ? renderNote() : null;
	if (mode === 'pending') return null;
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
	renderNote: PropTypes.func,
};
