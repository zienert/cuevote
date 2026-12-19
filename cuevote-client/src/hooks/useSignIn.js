// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useContext } from 'react';
import { SignInContext } from '../contexts/SignInContext';

export function useSignIn() {
	return useContext(SignInContext);
}
