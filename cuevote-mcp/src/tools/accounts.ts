// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Finding the accounts of an email address, for a request about a person's
// data (access, deletion). Every sign-in keeps a keyed hash of the address its
// provider reported, so an account that holds a placeholder (an Apple account
// whose address another account had first) is found as well as one that holds
// the address. Backed by the server admin API (POST
// /admin/accounts/find-by-email): the address travels in the request body,
// never in a URL, and is not printed, logged or written to the audit log. The
// result is account ids, providers and what matched.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { adminClient } from "../adminClient.js";
import { ok, guard, table } from "../util.js";
import { mapErr } from "./admin.js";

interface FoundAccount {
  userId: string;
  providers: string[];
  via: string[];
}

const MATCH: Record<string, string> = {
  identity: "sign-in",
  account: "account",
};

export function registerAccountTools(server: McpServer): void {
  server.registerTool(
    "find_accounts_by_email",
    {
      title: "Find accounts by email address",
      description:
        "Every CueVote account an email address belongs to, for a request about a person's data " +
        "(access or deletion). Prints account ids, sign-in providers and what matched: 'sign-in' " +
        "(the address the provider reported at the last sign-in, also for an account that holds a " +
        "placeholder because another account had the address first) or 'account' (the address the " +
        "account holds). Several accounts can belong to different people: confirm with the person " +
        "which are theirs before acting on one (gdpr_delete_user). The address is never printed or logged.",
      inputSchema: {
        email: z
          .string()
          .trim()
          .min(3)
          .max(320)
          .refine((s) => s.includes("@"), "an email address"),
      },
    },
    ({ email }) =>
      guard(async () => {
        const r = await adminClient.findAccountsByEmail(email);
        const e = mapErr(r);
        if (e) return e;
        const accounts = (r.json?.accounts ?? []) as FoundAccount[];
        if (accounts.length === 0) return ok("No account has this address.");
        const rows = accounts.map((a) => [
          a.userId,
          a.providers.length ? a.providers.join(", ") : "—",
          a.via.map((v) => MATCH[v] ?? "?").join(" + "),
        ]);
        return ok(
          `${accounts.length} account(s) with this address. Several can be different people: ` +
            "confirm which are the person's before acting.\n\n" +
            table(["account id", "providers", "matched on"], rows),
        );
      })(),
  );
}
