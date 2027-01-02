// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Mints a short-lived CueVote WS session for an authenticated user by calling
// the server's localhost internal API. The remote DJ MCP uses this (after OAuth)
// so a bridge can connect AS that user without ever holding their web session.
//
// The time of the approval goes along. The server answers an approval from
// before the account as it answers no account at all (404): a deleted account
// ends the approvals it gave, also when the same person signs in again. So
// does somebody who stops using Sign in with Apple with CueVote. The
// approval's keys go then, so the AI client has to ask the person anew.
import { config } from "./config.js";
import { endGrant, type Grant } from "./oauth/provider.js";

export async function mintSessionToken({ userId, grantId, approvedAt }: Grant): Promise<string> {
  if (!config.internal.enabled) {
    throw new Error("CUEVOTE_MINT_SECRET not configured.");
  }
  const res = await fetch(`${config.internal.url}/internal/mint-session`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.internal.secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ userId, approvedAt }),
  });
  if (!res.ok) {
    // Not every 404: a server without MCP_SESSION_SECRET answers one too.
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 404 && error === "user_not_found") endGrant(grantId);
    // The tools hand this message to the AI client, so it names no account.
    throw new Error(`mint-session failed (${res.status})`);
  }
  const json = (await res.json()) as { token?: string };
  if (!json.token) throw new Error("mint-session returned no token");
  return json.token;
}
