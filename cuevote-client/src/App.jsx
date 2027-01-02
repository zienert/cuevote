// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React, { lazy, Suspense, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Consent } from './contexts/ConsentContext';
import { Language } from './contexts/LanguageContext';
import { useWebSocketContext } from './hooks/useWebSocketContext';
import { JoinWelcome } from './components/JoinWelcome';
import { RoomSkeleton } from './components/Skeletons';

const RoomBody = lazy(() => import('./RoomBody'));

// Without an answer (an older server, a lost message) the channel counts as a
// YouTube one, as before.
const PROVIDER_TIMEOUT_MS = 4000;

// The music source of a channel, asked over the socket before joining: the
// screen before it asks about YouTube only where YouTube plays. undefined
// until known.
function useRoomProvider(roomId, needed) {
  const { sendMessage, lastMessage, isConnected } = useWebSocketContext();
  const [known, setKnown] = useState({ roomId: null, provider: undefined });

  useEffect(() => {
    if (!needed || !roomId || !isConnected) return;
    sendMessage({ type: 'ROOM_PROVIDER', payload: { roomId } });
  }, [needed, roomId, isConnected, sendMessage]);

  useEffect(() => {
    if (!needed || !roomId) return undefined;
    const timer = setTimeout(() => {
      setKnown(prev => (prev.roomId === roomId ? prev : { roomId, provider: 'youtube' }));
    }, PROVIDER_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [needed, roomId]);

  useEffect(() => {
    if (lastMessage?.type === 'ROOM_PROVIDER' && lastMessage.payload?.roomId === roomId) {
      setKnown({ roomId, provider: lastMessage.payload.provider === 'apple' ? 'apple' : 'youtube' });
    }
  }, [lastMessage, roomId]);

  return known.roomId === roomId ? known.provider : undefined;
}

function App() {
  const { roomId } = useParams();
  const { hasConsent, hasAgreed, giveConsent, agree, postponeConsent } = Consent.useConsent();
  const { t } = Language.useLanguage();
  // Taking part does not depend on YouTube (GDPR Art. 7(4)): whoever agrees to
  // the terms may leave its box empty, votes and suggests, and finds a button
  // that loads YouTube in the player's place (CookieBlockedPlaceholder).
  const isReady = hasConsent || hasAgreed;
  // Whoever comes to an Apple Music channel agrees to the terms as well, and
  // says that they are 16. About Apple nothing is asked before the channel: a
  // guest loads nothing from it until they turn its cover art and previews on
  // in there.
  const provider = useRoomProvider(roomId, !isReady);
  // An empty box is an answer too: the start page does not ask again in this tab.
  const join = (withYouTube) => {
    if (withYouTube) return giveConsent();
    agree();
    postponeConsent();
  };

  if (!isReady) return <JoinWelcome provider={provider ?? null} onJoin={provider === 'apple' ? () => agree() : join} />;

  return (
    <Suspense fallback={<RoomSkeleton label={t('app.connecting')} />}>
      <RoomBody />
    </Suspense>
  );
}
export default App;
