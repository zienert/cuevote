// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { createContext } from 'react';

// { mode, offersApple, sheetOpen, openSignIn }: see SignInProvider.jsx.
export const SignInContext = createContext({ mode: 'google', offersApple: false, sheetOpen: false, openSignIn: () => {} });
