// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The videos that play in no channel, whatever its host allows. YouTube tells
// which ones in its answer to videos.list, parts status and contentDetails:
//
// - The owner allows no player on other sites.
// - It has an age limit. The player on another site shows some of these to
//   anyone, without asking for an age, so CueVote has to look for itself.
// - It is made for kids. YouTube wants every site to look that up before it
//   shows a video, and to treat such a video with special care (Developer
//   Policies, III.E.4.j). CueVote is for people aged 16 and over.
//
// The videos table notes which videos were looked at (migrations/015).

/** Why a video of YouTube's answer never plays here, or null if it may. */
function refusalOf(item) {
    const status = item.status || {};
    const rating = (item.contentDetails && item.contentDetails.contentRating) || {};
    if (status.embeddable === false) return 'not_embeddable';
    if (rating.ytRating === 'ytAgeRestricted') return 'age_restricted';
    if (status.madeForKids === true) return 'made_for_kids';
    return null;
}

module.exports = { refusalOf };
