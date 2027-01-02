// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The proof of a consent to YouTube or Apple, as a browser tells it (migration
// 020). No account and no guest ID goes with it: only the random number of the
// consent itself.

const { BUDGETS, createTokenBuckets } = require('./limits');
const logger = require('./logger');
const { ConsentPayload } = require('./schemas');

/**
 * @param {object} options
 * @param {(proof: object) => void} options.keep stores it (db.keepConsent)
 */
function createConsentProofs({ keep, perDevice = BUDGETS.consentPerDevice, together = BUDGETS.consentsTogether, now = Date.now }) {
    const devices = createTokenBuckets(perDevice, { now });
    const everybody = createTokenBuckets(together, { now });
    return {
        /**
         * What the browser hears once its proof is stored, or null. Without an
         * answer it tells it again with its next connection.
         */
        take(deviceId, payload) {
            const parsed = ConsentPayload.safeParse(payload);
            if (!parsed.success || !devices.take(deviceId)) return null;
            if (!everybody.take('all')) {
                if (everybody.noteDenied('all') === 1) logger.warn('[Consent] More proofs than the server stores in a day. The others have to wait.');
                return null;
            }
            keep(parsed.data);
            return { id: parsed.data.id, withdrawn: parsed.data.withdrawnAgo !== undefined };
        },

        prune: () => devices.prune(),
    };
}

module.exports = { createConsentProofs };
