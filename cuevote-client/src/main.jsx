// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Routes, Route } from 'react-router-dom';
import { WebSocketProvider } from './contexts/WebSocketProvider.jsx';
import { SafetyProvider } from './contexts/SafetyProvider.jsx';
import { SignInProvider } from './contexts/SignInProvider.jsx';
import './index.css'
import { Lobby } from './components/Lobby.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import { SpinnerScreen } from './components/Spinner.jsx'

const App = lazy(() => import('./App.jsx'))
const LegalPage = lazy(() => import('./components/LegalPage.jsx').then(m => ({ default: m.LegalPage })))
const ConnectAI = lazy(() => import('./components/ConnectAI.jsx').then(m => ({ default: m.ConnectAI })))
// DEV-only: preview Android Venue Mode + the app-download footer without a backend.
const AndroidVenuePreview = import.meta.env.DEV ? lazy(() => import('./components/__AndroidVenuePreview.jsx')) : null;
// DEV-only: does this browser play full Apple Music videos and start the next one without a click?
const AppleMusicLab = import.meta.env.DEV ? lazy(() => import('./components/__AppleMusicLab.jsx')) : null;
// DEV-only: the lobby with mock YouTube and Apple Music channels, no backend needed.
const LobbyPreview = import.meta.env.DEV ? lazy(() => import('./components/__LobbyPreview.jsx')) : null;
// DEV-only: a room with mock data (YouTube or Apple Music, guest or host), no backend needed.
const RoomPreview = import.meta.env.DEV ? lazy(() => import('./components/__RoomPreview.jsx')) : null;
// DEV-only: the programme's strip, editor and settings row with mock data, no backend needed.
const ProgrammePreview = import.meta.env.DEV ? lazy(() => import('./components/__ProgrammePreview.jsx')) : null;

import { Consent } from './contexts/ConsentContext.jsx';
import { Language } from './contexts/LanguageContext.jsx';
import { ConditionalGoogleOAuthProvider } from './components/ConditionalGoogleOAuthProvider.jsx';

import { MobileRedirectGuard } from './components/MobileRedirectGuard.jsx';
// ... previous imports

// While #root is empty, the apps take the page for one whose script did not
// come, and load it again (WebView.swift, MainActivity.kt).
createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <Consent.ConsentProvider>
      <Language.LanguageProvider><ErrorBoundary>
        <BrowserRouter>
          <MobileRedirectGuard>
            <ConditionalGoogleOAuthProvider>
              <WebSocketProvider>
                <SafetyProvider>
                  <SignInProvider>
                    <Routes>
                      {import.meta.env.DEV && AndroidVenuePreview ? (
                        <Route path="/__android-preview" element={<Suspense fallback={null}><AndroidVenuePreview /></Suspense>} />
                      ) : null}
                      {import.meta.env.DEV && AppleMusicLab ? (
                        <Route path="/__apple-music-lab" element={<Suspense fallback={null}><AppleMusicLab /></Suspense>} />
                      ) : null}
                      {import.meta.env.DEV && LobbyPreview ? (
                        <Route path="/__lobby-preview" element={<Suspense fallback={null}><LobbyPreview /></Suspense>} />
                      ) : null}
                      {import.meta.env.DEV && RoomPreview ? (
                        <Route path="/__room-preview" element={<Suspense fallback={null}><RoomPreview /></Suspense>} />
                      ) : null}
                      {import.meta.env.DEV && ProgrammePreview ? (
                        <Route path="/__programme-preview" element={<Suspense fallback={null}><ProgrammePreview /></Suspense>} />
                      ) : null}
                      <Route path="/room/:roomId" element={<Suspense fallback={<SpinnerScreen />}><App /></Suspense>} />
                      <Route path="/legal" element={<Suspense fallback={<SpinnerScreen />}><LegalPage /></Suspense>} />
                      <Route path="/connect-ai" element={<Suspense fallback={<SpinnerScreen />}><ConnectAI /></Suspense>} />
                      <Route path="/" element={<Lobby />} />
                      {/* A mistyped or old link: an empty page would look to the apps like one whose script did not come. */}
                      <Route path="*" element={<Navigate to="/" replace />} />
                    </Routes>
                  </SignInProvider>
                </SafetyProvider>
              </WebSocketProvider>
            </ConditionalGoogleOAuthProvider>
          </MobileRedirectGuard>
        </BrowserRouter>
      </ErrorBoundary></Language.LanguageProvider>
    </Consent.ConsentProvider>
  </ErrorBoundary>,
)
