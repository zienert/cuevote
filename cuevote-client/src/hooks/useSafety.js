// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { useContext } from 'react';
import { SafetyContext } from '../contexts/SafetyContext';

export function useSafety() {
	return useContext(SafetyContext);
}
