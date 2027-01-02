// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import { LanguageContext } from "./contexts/LanguageContextValue";

class ErrorBoundary extends React.Component {
  // It stands twice in main.jsx: inside the languages it speaks the reader's
  // own, and around everything, where they may be what failed, English.
  static contextType = LanguageContext;

  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) { // eslint-disable-line no-unused-vars
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    this.setState({ error, errorInfo });
    console.error("Uncaught Error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      const t = this.context?.t;
      return (
        <div className="min-h-screen bg-black text-red-500 p-10 font-mono overflow-auto">
          <h1 dir="auto" className="text-2xl font-bold mb-4">{t ? t('errors.failed') : 'Something went wrong.'}</h1>
          {import.meta.env.DEV && (
            <>
              <p className="bg-neutral-900 p-4 rounded mb-4 whitespace-pre-wrap">
                {this.state.error && this.state.error.toString()}
              </p>
              <details className="whitespace-pre-wrap text-sm text-neutral-500">
                {this.state.errorInfo && this.state.errorInfo.componentStack}
              </details>
            </>
          )}
          <button
            onClick={() => window.location.href = "/"}
            className="mt-6 bg-red-600 text-white px-4 py-2 rounded hover:bg-red-700"
          >
            {t ? t('app.goToLobby') : 'Go Back to Home'}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
