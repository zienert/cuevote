// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Sheet } from './Sheet';
import { GoogleAuthButton } from './GoogleAuthButton';
import { GoogleGIcon } from './GoogleGIcon';
import { AgreeLine, SMALL_PRINT, TermsChanged } from './ConsentParts';
import { Language } from '../contexts/LanguageContext';
import { Consent } from '../contexts/ConsentContext';
import { QUIET_IOS_ERRORS, signInWithAppleInIOSApp } from '../utils/nativeBridge';

// The two ways to sign in inside the iOS app. Both buttons have one size and
// one radius; Apple's comes first, in Apple's white style for dark
// backgrounds: the system font, the title at 43 % of the button's height
// (19 px in 44 px), logo and title in black (Human Interface Guidelines,
// "Sign in with Apple"). The logo is the Apple glyph of the system font,
// which only Apple's platforms draw; the sheet exists only in the iOS app.
const BUTTON = 'flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-[19px] font-medium leading-none transition-[background-color,opacity,transform] duration-150 ease-cv active:scale-[0.97] disabled:opacity-50 disabled:active:scale-100';

export function SignInSheet({ open, onClose, onLoginSuccess }) {
	const { t } = Language.useLanguage();
	const { agree } = Consent.useConsent();
	// One sign-in at a time: both buttons rest while one runs.
	const [busy, setBusy] = useState(false);
	const busyRef = useRef(false);
	// Why the last sign-in did not start, under the buttons until the next try.
	const [problem, setProblem] = useState(null);

	const close = () => {
		setProblem(null);
		onClose();
	};

	// Signed in is agreed: the line under the buttons says so to whoever signs
	// in, also where somebody else has agreed on this device before.
	const finish = (response) => {
		agree();
		close();
		onLoginSuccess(response);
	};

	const run = async (signIn) => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setProblem(null);
		try {
			await signIn();
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const signInWithApple = () => run(async () => {
		const { credential, error } = await signInWithAppleInIOSApp();
		if (credential) finish({ apple: credential });
		else if (!QUIET_IOS_ERRORS.has(error)) setProblem(t('errors.signInUnavailable'));
	});

	return (
		<Sheet open={open} onClose={close} title={t('auth.title')}>
			<TermsChanged className="mb-4 bg-page" />
			<p dir="auto" className="text-sm leading-relaxed text-ink-2">{t('auth.why')}</p>
			{/* Whoever signs in is named to the others in a channel. */}
			<p dir="auto" className={`mb-5 mt-2 ${SMALL_PRINT}`}>{t('cookie.signInName')}</p>
			<div className="space-y-3">
				<button
					type="button"
					onClick={signInWithApple}
					disabled={busy}
					className={`${BUTTON} bg-white text-black [font-family:-apple-system,system-ui,sans-serif]`}
				>
					<span aria-hidden="true" className="-mt-0.5">{''}</span>
					{t('auth.apple')}
				</button>
				<GoogleAuthButton
					onLoginSuccess={finish}
					onError={setProblem}
					render={(performLogin) => (
						<button
							type="button"
							onClick={() => run(performLogin)}
							disabled={busy}
							className={`${BUTTON} border border-line bg-raised text-ink`}
						>
							<GoogleGIcon className="h-5 w-5 flex-none" />
							{t('lobby.signInGoogle')}
						</button>
					)}
				/>
			</div>
			{/* Shown again on every failed try, so a second failure is seen too. */}
			{problem && <p role="alert" className="mt-3 animate-fadeIn text-sm leading-relaxed text-red-400">{problem}</p>}
			<AgreeLine words="signIn" className="mt-4" />
		</Sheet>
	);
}

SignInSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	onClose: PropTypes.func.isRequired,
	onLoginSuccess: PropTypes.func.isRequired,
};
