// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The queue's ordering rule, in one place.
//
// Index 0 is the track that is playing: the client mirrors it as currentTrack,
// so reordering it skips a song mid-play with nothing in the logs to say why.
// Three separate call sites used to re-implement "slice off the head, sort the
// rest, put the head back", which is three chances to get that invariant wrong.

// suggestedBy of the tracks the Auto-DJ ("Channel Mix") queues from history.
const AUTO_DJ = 'System';

const isAutoDjPick = (track) => track.suggestedBy === AUTO_DJ;

/**
 * Ordering for the upcoming part of the queue: an owner's priority pick first,
 * then the songs people asked for, then the Auto-DJ's picks, each by highest
 * score, and a wish on its second try after all of them (it could not play
 * the first time, see Room#requeueEntry). Ties keep their arrival order,
 * because Array#sort is stable — that is what makes the queue
 * first-come-first-served at equal votes.
 *
 * The Auto-DJ only fills gaps. It queues up to half the queue size at once, so
 * a song asked for after a refill would otherwise wait behind all of it.
 */
function compareUpcoming(a, b) {
    if (!!a.retried !== !!b.retried) return a.retried ? 1 : -1;
    if (a.isOwnerPriority && !b.isOwnerPriority) return -1;
    if (!a.isOwnerPriority && b.isOwnerPriority) return 1;
    if (isAutoDjPick(a) !== isAutoDjPick(b)) return isAutoDjPick(a) ? 1 : -1;
    return (b.score || 0) - (a.score || 0);
}

/**
 * A new queue array with everything after index 0 reordered.
 *
 * Never mutates the input and never moves the head. A queue of fewer than two
 * tracks comes back as a copy: there is nothing to order, and the head is not
 * something to touch.
 */
function sortUpcoming(queue) {
    if (!Array.isArray(queue)) return queue;
    if (queue.length < 2) return [...queue];

    const [current, ...upcoming] = queue;
    upcoming.sort(compareUpcoming);
    return [current, ...upcoming];
}

/**
 * The queue while a programme block plays (Room#isProgrammePlaying). Its head
 * is not what plays then. It keeps its place only if the block interrupted it
 * (then it has a start time); a title added during the block is ranked with
 * the others.
 */
function sortDuringBlock(queue) {
    if (queue.length > 0 && queue[0].startedAt == null) return [...queue].sort(compareUpcoming);
    return sortUpcoming(queue);
}

/**
 * Takes people out of what is still to come: the entries they suggested after
 * index 0 and their pending suggestions leave, and their votes on the entries
 * that stay are taken back. The head plays on, votes and all, but not while a
 * programme block plays (`duringBlock`): then it is still to come as well.
 * `isGone(id)` says who goes. One rule for a loaded room
 * (Room.purgeParticipant), a room whose state is loaded (Room's constructor)
 * and a stored state (cleanup-helpers.purgeParticipantsFromState).
 *
 * Returns { queue, pendingSuggestions, removed }, or null when nothing changes.
 */
function withoutParticipants(queue, pendingSuggestions, isGone, duringBlock = false) {
    const list = Array.isArray(queue) ? queue : [];
    const pending = Array.isArray(pendingSuggestions) ? pendingSuggestions : [];
    const goes = (track) => !!track && typeof track === 'object' && !!track.suggestedBy && isGone(track.suggestedBy);
    const head = duringBlock ? [] : list.slice(0, 1);
    const kept = list.slice(head.length).filter((track) => !goes(track));
    const keptPending = pending.filter((track) => !goes(track));
    const removed = (list.length - head.length - kept.length) + (pending.length - keptPending.length);

    let votesTaken = false;
    const upcoming = kept.map((track) => {
        if (!track || !track.voters || typeof track.voters !== 'object') return track;
        let voters = null;
        let score = track.score || 0;
        for (const [id, vote] of Object.entries(track.voters)) {
            if (!isGone(id)) continue;
            voters = voters || { ...track.voters };
            delete voters[id];
            score -= vote === 'up' ? 1 : -1;
        }
        if (!voters) return track;
        votesTaken = true;
        return { ...track, voters, score };
    });
    if (!removed && !votesTaken) return null;
    const sort = duringBlock ? sortDuringBlock : sortUpcoming;
    return { queue: sort([...head, ...upcoming]), pendingSuggestions: keptPending, removed };
}

module.exports = { sortUpcoming, sortDuringBlock, withoutParticipants, AUTO_DJ };
