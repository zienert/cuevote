// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Sheet } from './Sheet';
import { GoogleAuthButton } from './GoogleAuthButton';
import { GoogleGIcon } from './GoogleGIcon';
import { Language } from '../contexts/LanguageContext';
import { Consent } from '../contexts/ConsentContext';
import { signInWithAppleInIOSApp } from '../utils/nativeBridge';

// The two ways to sign in inside the iOS app. Both buttons have one size and
// one radius; Apple's comes first, in Apple's white style for dark
// backgrounds: the system font, the title at 43 % of the button's height
// (19 px in 44 px), logo and title in black (Human Interface Guidelines,
// "Sign in with Apple"). The logo is the Apple glyph of the system font,
// which only Apple's platforms draw; the sheet exists only in the iOS app.
const BUTTON = 'flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-[19px] font-medium leading-none transition-[background-color,opacity,transform] duration-150 ease-cv active:scale-[0.97] disabled:opacity-50 disabled:active:scale-100';

export function SignInSheet({ open, onClose, onLoginSuccess }) {
	const { t } = Language.useLanguage();
	const { hasConsent } = Consent.useConsent();
	// One sign-in at a time: both buttons rest while one runs.
	const [busy, setBusy] = useState(false);
	const busyRef = useRef(false);
	// Why the last sign-in did not start, under the buttons until the next try.
	const [problem, setProblem] = useState(null);

	const close = () => {
		setProblem(null);
		onClose();
	};

	const finish = (response) => {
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
		const credential = await signInWithAppleInIOSApp();
		if (credential) finish({ apple: credential });
	});

	return (
		<Sheet open={open} onClose={close} title={t('auth.title')}>
			<p className="mb-5 text-sm leading-relaxed text-ink-2">{t('auth.why')}</p>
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
					render={(performLogin, disabled) => (
						<button
							type="button"
							onClick={() => run(performLogin)}
							disabled={busy}
							className={`${BUTTON} border border-line bg-raised text-ink ${disabled ? 'opacity-60' : ''}`}
						>
							<GoogleGIcon className="h-5 w-5 flex-none" />
							{t('lobby.signInGoogle')}
						</button>
					)}
				/>
			</div>
			{/* Shown again on every failed try, so a second failure is seen too. */}
			{problem && <p role="alert" className="mt-3 animate-fadeIn text-sm leading-relaxed text-red-400">{problem}</p>}
			{!hasConsent && <p className="mt-3 text-xs leading-relaxed text-ink-3">{t('auth.googleNeedsConsent')}</p>}
		</Sheet>
	);
}

SignInSheet.propTypes = {
	open: PropTypes.bool.isRequired,
	onClose: PropTypes.func.isRequired,
	onLoginSuccess: PropTypes.func.isRequired,
};
