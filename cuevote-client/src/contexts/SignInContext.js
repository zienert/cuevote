// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { createContext } from 'react';

// { offersApple, openSignIn }: see SignInProvider.jsx.
export const SignInContext = createContext({ offersApple: false, openSignIn: () => {} });
