// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import { AlertTriangle } from "lucide-react";
import { LanguageContext } from "../contexts/LanguageContextValue";

class PlayerErrorBoundary extends React.Component {
	static contextType = LanguageContext;

	constructor(props) {
		super(props);
		this.state = { hasError: false };
	}

	static getDerivedStateFromError(error) { // eslint-disable-line no-unused-vars
		return { hasError: true };
	}

	componentDidCatch(error, errorInfo) {
		console.error("Player Error:", error, errorInfo);
	}

	render() {
		if (this.state.hasError) {
			const { t } = this.context;
			return (
				<div className="flex h-full w-full flex-col items-center justify-center bg-neutral-900 text-neutral-400 gap-2 p-4 text-center">
					<AlertTriangle size={32} className="text-orange-500" />
					<p dir="auto" className="font-medium">{t('player.errorGeneric')}</p>
					<button
						onClick={() => this.setState({ hasError: false })}
						className="text-xs text-orange-500 hover:text-orange-400 underline"
					>
						{t('app.retryPlayback')}
					</button>
				</div>
			);
		}

		return this.props.children;
	}
}

export default PlayerErrorBoundary;
