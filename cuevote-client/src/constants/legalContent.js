// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

import { legalProfile } from './legalProfile';

// Helper takes en reference as argument so we never close over LEGAL_CONTENT (avoids "Cannot access before initialization" with bundlers).
const withEnglishContent = (enRef, overrides) => ({
	...enRef,
	...overrides,
	terms: enRef.terms,
	privacy: enRef.privacy,
	imprint: enRef.imprint,
	dates: enRef.dates
});

// When each tab's text last changed (ISO dates), per language, because a
// translation can lag behind the English text. LegalPage formats them.
const EN_DATES = {
	terms: '2026-12-19',
	privacy: '2026-12-23',
	imprint: '2026-05-17',
	attributions: '2026-11-13',
};

// English content defined first so LEGAL_CONTENT is built in one assignment (no mutation = no TDZ).
const enContent = {
	title: "Transparency & Trust",
		subtitle: "We believe in open communication. Here's everything you need to know about how we operate, protect your data, and respect your rights.",
		back: "Back",
		center: "Legal Center",
		lastUpdated: "Last updated",
		dates: EN_DATES,
		tabs: {
			terms: { label: 'Terms of Service', desc: "Agreements & Usage" },
			privacy: { label: 'Privacy Policy', desc: "GDPR & Data" },
			imprint: { label: 'Colophon', desc: "Company Info" },
			attributions: { label: 'Attributions', desc: "Third-Party Software" },
		},
		// Removed "Note on Language:" prefix to avoid duplication if we want to include it in the string,
		// or we will just use this string as the full alert content.
		disclaimer: "Note on Language: These texts are legally binding in their English version. Any translations provided are for convenience only. In the event of a discrepancy, the English original prevails.",
		terms: {
			intro: "Welcome to CueVote. These terms govern your use of our platform. By accessing CueVote, you agree to these terms and the YouTube Terms of Service. Hosts of Apple Music channels also agree to Apple's Media Services Terms and Conditions.",
			sections: [
				{
					title: "1. Service & Usage",
					content: `CueVote is a social interface for consuming content via third-party APIs (YouTube, and Apple Music in Apple Music channels). We do not host, store, or distribute media files. The underlying source code is licensed under the <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License</a>.<br /><br />The standard service at <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a> is designed for personal, private use. Please note that third-party content providers have their own strict rules regarding how their media can be consumed. We do not authorize, endorse, or grant any licenses for public performance or commercial use of third-party content.`
				},
				{
					title: "2. Integration with Third-Party Platforms (YouTube)",
					content: `By using CueVote, you explicitly agree to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>. Please be aware that YouTube's Terms of Service generally prohibit the use of their service for public performance or commercial use without proper licensing.<br /><br />It is your sole responsibility to ensure that your specific use case complies with YouTube's TOS. CueVote merely provides the interface and assumes no liability for copyright claims, API restrictions, or legal actions resulting from how you choose to use the platform.`
				},
				{
					title: "3. Apple Music Channels",
					content: `Apple Music channels play music videos and songs from Apple Music. Music plays only on the host's device, through Apple's MusicKit and the host's own Apple Music subscription; guests suggest, vote and play short previews without an Apple account. Hosts agree to Apple's <a href="https://www.apple.com/legal/internet-services/itunes/" target="_blank" rel="noopener noreferrer">Media Services Terms and Conditions</a>, which allow Apple Music for personal, non-commercial use only and not for public performance. CueVote charges nothing for Apple Music channels and shows no advertising in them. CueVote is not affiliated with or endorsed by Apple; Apple Music is a trademark of Apple Inc.<br /><br />In Apple Music channels, Apple processes data under the <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>; our Privacy Policy describes what reaches Apple.`
				},
				{
					title: "4. User Responsibilities",
					list: [
						"You must be at least 16 years of age.",
						"You are responsible for the security of your session and account.",
						"You agree not to abuse the platform, harass users, or attempt to reverse-engineer our code."
					]
				},
				{
					title: "5. Content Rules, Reports & Blocking",
					content: `CueVote has zero tolerance for objectionable content and abusive behavior. Do not post, suggest or show anything hateful or discriminatory, sexual, violent or threatening, harassing, or spam and fraud. This covers channel names, the name others see and the videos and songs you suggest. A word filter looks for some words. It refuses a new channel name with one of them, and the lobby does not list a channel whose name has one. A shown name with one of them is not refused, but others do not see it. The filter cannot catch everything, so we also rely on your reports.<br /><br /><strong>Report:</strong> open a song in a channel and tap Report, or use Report channel in the lobby or in the channel's menu. You can report a channel, a queue entry or the person who suggested it. The person you report and the channel owner never learn who reported. We keep the sender only as a pseudonym that we can match to an account or guest ID (see Reports in the Privacy Policy).<br /><br /><strong>Block:</strong> open a song and tap Block. That person's songs and suggestions disappear from your queue. Songs of theirs that are playing or have played show without their name. The “Hosted by …” line of a channel in the lobby can still show their name. They are not told. Channel owners can also remove a person from their channel. The removal applies to that account or guest ID, which stays out until the owner lets it back in.<br /><br /><strong>Review:</strong> we review reports within 24 hours. We remove content that breaks these rules and may close the channel.<br /><br /><strong>Consequences:</strong> if you break these rules, we may remove your content, close your channels and ban your account or guest ID from creating channels, suggesting and voting. Before you first create a channel or suggest a song, CueVote asks you to accept these rules.<br /><br /><strong>Contact:</strong> write to <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a> about a channel or a person.`
				},
				{
					title: "6. Disclaimer & Liability",
					content: `The service is provided "as is". CueVote disclaims all warranties. To the fullest extent permitted by Dutch law, we shall not be liable for any indirect damages arising from your use of the service.`
				},
				{
					title: "7. Google Privacy Policy",
					content: `Since we utilize YouTube API Services, you acknowledge that by using those services, your data may be processed in accordance with the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>.`,
				},
				{
					title: "8. Governing Law",
					content: `These terms are governed by the laws of <strong>The Netherlands</strong>. Any disputes shall be subject to the exclusive jurisdiction of the courts in Amsterdam, unless mandatory consumer protection laws dictate otherwise.`
				}
			]
		},
		privacy: {
			summary: {
				title: "GDPR & Google Data Summary",
				text: "We collect minimal data to make the app work and use YouTube's API (and Apple Music in Apple Music channels) for content. We don't sell your data. We respect your privacy rights under European Law (AVG/GDPR)."
			},
			sections: [
				{
					title: "1. Who We Are",
					content: `Data Controller:<br />
                            <strong>${legalProfile.entityName}</strong><br />
                            ${legalProfile.addressLines.join('<br />')}<br />
                            The Netherlands<br />
                            Contact: <a href="mailto:${legalProfile.controllerEmail}">${legalProfile.controllerEmail}</a>`
				},
				{
					title: "2. Data Collection & Purpose",
					intro: "We process data for specific, legitimate purposes:",
					list: [
						{ title: "Google Account Information", text: "When you login via Google, we verify your identity and store your email, name, and avatar URL to display your profile in rooms. For each sign-in we also keep a keyed hash of its email address, so that we can find your account when you ask about your data without access to it. We also store the time of your last sign-in. Retention: data is kept until you delete your account; we do not perform automated deletion based on inactivity. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Sign in with Apple (iOS app)", text: "In the iOS app you can sign in with your Apple ID instead of Google. Apple confirms your identity to our server with a signed token that contains a user ID Apple creates for CueVote and the email address you chose to share: your own or a relay address from Apple that forwards to you. Apple sends your name once, on your first sign-in, if you share it. We store the Apple user ID, that email address and the name to show your profile in channels, as for a Google account. If the address already belongs to another CueVote account, we store only a keyed hash of it (as for Google, to find your account when you ask about your data). If Apple sends no address, or one it has not confirmed, we store none. Sign in with Apple always opens an account of its own: it is never joined to a Google account, not even one with the same address. We also store, encrypted, a token Apple gives us for this sign-in, so that we can tell Apple to end CueVote's access when you delete your account; if Apple does not confirm this at once, we keep the token, still encrypted, and try again for at most 30 days. Apple tells our server when you delete your Apple ID or stop using it with CueVote (we then delete your CueVote account, or sign you out and delete the token), and when you turn the forwarding of a relay address off or on (we note which). To ignore notices older than your last sign-in, we keep its time. Retention: until you delete your account; if Apple does not confirm the end of CueVote's access at once, the encrypted token at most 30 days longer. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Guest Participation", text: "You can vote and suggest songs without an account. Your browser then gets a random guest ID from our server and keeps it in local storage, so each vote counts once and stays yours after a reconnect. Others in the channel see your suggestions as “Guest” plus a four-character code derived from this ID. The ID is not linked to your name, email or Google account. If you sign in while you are in a channel, your votes and suggestions there move to your account. Songs that have already played do not move, and neither do your votes and suggestions in other channels. Our server also stores the ID when someone reports you or one of your suggestions, when a signed-in person blocks you, when a channel owner removes you from their channel and when we ban the ID for breaking our rules; when you send a report, it stores a keyed hash of the ID instead (see Reports, Blocks and Removals, and Bans below). Retention: the ID stays in your browser until you clear the site data. On our server it is kept with a channel's queue until the track has played or been removed; with the track that ended last, in memory only, until the next one has ended or the channel has been empty for a few minutes; with a suggestion that waits for approval until the channel's owner has approved or declined it, for at most 28 days; in a report until 30 days after we decide it, and at most 90 days while it is open; in a person's block list until they unblock you or delete their account; in a removal until the owner lets you back in or the channel is deleted; in a ban for 90 days. Backups keep it for up to 15 days longer. Legal basis: Contract (Art. 6.1.b GDPR); reports, blocks, removals and bans: the legal basis named in those items." },
						{ title: "Channels and Suggestions", text: "A channel stores its name, its settings and its owner's account ID and name. The lobby shows the names of the channel and its owner to everybody, unless the channel is unlisted. A song in the queue and a suggestion that waits for approval hold who suggested it: the account or guest ID and the name shown. Everybody in the channel sees that name in the queue and, once the song has played, in the library; a suggestion that waits is shown only to the channel's owner. The channel also keeps which videos its owner approved or banned, without a name. Retention: a song in the queue until it has played or been removed; who suggested a song in the library until the channel has been empty for a few minutes; a waiting suggestion until the owner has decided on it, at most 28 days; the rest until the channel is deleted. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Usage Statistics", text: "We log a history of which videos were played in which rooms to improve recommendations. Votes are saved with the channel's queue so that a server restart does not lose them, and are deleted once the track has played or been removed. This data is internal to CueVote. Retention: room history is retained for the lifetime of the associated room; rooms with an empty history are deleted automatically after 7 days without use. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						{ title: "YouTube API Data", text: "When you search or play songs, we send requests to YouTube's API. YouTube may collect data on your viewing behavior via their embedded player. Retention: cached video metadata (titles, thumbnails, durations) is cleared after 28 days; search and related-video caches are deleted after 28 days. Video IDs may be retained as part of room history and of a channel's lists of approved and banned videos. Legal basis: Contract/Consent (via your use of YouTube)." },
						{ title: "Apple Music Channels", text: "In Apple Music channels our server looks suggestions up in Apple's catalog: Apple receives the search term or link and the host's country, not your IP address. As a guest you load nothing from Apple until you turn on cover art and previews in the channel. From then on your browser loads cover art and, when you play a preview, Apple's MusicKit player and the preview directly from Apple's servers, so Apple receives your IP address and browser details. The host's browser loads cover art and Apple's MusicKit player without a separate consent, since playing Apple Music is what the host chose by creating the channel: the host signs in to Apple Music on Apple's own page, Apple keeps a sign-in token in the host's browser, and Apple processes what the host plays. We store the host's Apple Music country (a two-letter code) with the channel: the country of the host's Apple account once their player has connected, until then the country Cloudflare derives from the owner's connection. Participants' browsers receive this code, so that previews come from the same catalog as the host's music. We also store track IDs, titles and cover-art links in the queue and history like any other track. Retention: the country code until the channel is deleted; cached track metadata is cleared after 28 days, as for YouTube. Legal basis: Consent (Art. 6.1.a GDPR) for loading content from Apple as a guest; Contract (Art. 6.1.b GDPR) for the host's playback and for looking up suggestions." },
						{ title: "Reports", text: "When you report a channel, a queue entry or a person, we store what the report is about: the channel and its name; for a channel, also its owner's account ID; for a queue entry or a person, also the video and its title and the account or guest ID of the person who suggested the song, with the name shown at that moment. We also store the reason, your optional note and the time. We store who sent it as a pseudonym: a keyed hash of your account or guest ID, together with whether you were a guest and whether your account was at least 7 days old. The hash is not anonymous: we hold the key and can match it to an account or guest ID. We use it so that repeated reports from one person count once, and so that a channel leaves the lobby, for up to 72 hours until we decide, only when three different accounts at least 7 days old report it. When we decide that a report needs no action, we keep a short entry for up to 30 days: your pseudonym, what the report was about (the channel ID, the video ID or the reported person's account or guest ID) and the reason. If you report the same thing for the same reason while we keep it, we do not store the new report and tell you that we already reviewed it. A report with another reason goes through. But while we keep an entry about a channel, your reports about that channel do not count for taking it out of the lobby. Once we keep three such entries of yours about channels, none of your reports counts for this. When many reports about the same thing for the same reason already wait for our review, we do not store further ones from guests and accounts younger than 7 days, because we look at it anyway. When we cannot take any more reports from guests and such accounts, the app says so and names our email address. The person you report and the channel owner never learn who reported. Our report limits count per account or guest ID; these counters are kept in memory only and never written to disk. Purpose: reviewing reports, enforcing our rules and keeping reported channels out of the lobby until we decide. Retention: a decided report is deleted within 30 days after the decision, an open report after 90 days at the latest, the entry for a report that needed no action within 30 days after the decision. If the reported person deletes their account, we delete the decided reports about them and their channels at once. We keep the open ones until we have decided them, at most 30 more days, so that we can finish the review. Legal basis: Legitimate Interest (Art. 6.1.f GDPR) in keeping CueVote safe for everyone." },
						{ title: "Blocks and Removals", text: "When you block someone while signed in, we store that your account blocked that account or guest ID, with the name you saw, so the block works on all your devices. As a guest, the list is stored only in your browser's local storage (an encrypted reference and the name you saw). Your browser also sends it to our server, which keeps it in memory while you are connected and does not store it. When you sign in, the list moves to your account. When a channel owner removes someone, we store the channel, the removed account or guest ID, the name shown and the time. If the blocked or removed person deletes their account, we keep the block or removal only as a keyed hash of their sign-in identity (the sign-in provider and the account ID there, never the name or email address) with its time, at most 2 years, so it applies again when the same identity signs in again. The entry in your list then has no name, because we no longer have it. Retention: a block until you unblock or delete your account; a removal until the owner lets the person back in or the channel is deleted. Legal basis: Contract (Art. 6.1.b GDPR); for the hashes after a deletion, Legitimate Interest (Art. 6.1.f GDPR) in keeping a block or removal in force for the person who set it." },
						{ title: "Bans and Acceptance of the Rules", text: "If we ban someone for breaking our rules, we store the banned account or guest ID, the reason, the time and the report it came from. When you accept our rules, we store the version and the time with your account; as a guest, your browser stores the version. If we turn on notifications for new reports, our server sends at most one message a minute to a notification service we choose (for example a chat service's webhook), as data and as a short text. For a single report, the message has the event type, the report number, the kind of report, the reason, how many open reports the target has and whether the channel is now out of the lobby. If more reports arrive within that minute, the next message only says how many and whether a channel is now out of the lobby. A message also says when we cannot take any more reports from guests and new accounts. No message has names, email addresses, account or guest IDs, channel names or notes. Our operator tools write each operator action, such as a ban, a decision on a report or an account deletion, to an audit log. It names accounts only as a keyed hash, and a channel by its ID. This ID contains the channel's name, so the name stays in the log even after the channel is deleted. We keep the entries of the log for at most 1 year. If a banned account is deleted, we keep a keyed hash of its sign-in identity (the sign-in provider and the account ID there, never the name or email address) together with the reason, so the ban also applies to a new account of the same identity when it signs in. If we ban someone after they deleted their account, because of a report about them that is still open, we keep only this hash and the reason. Retention: a ban on an account until we lift it or the account is deleted; after the deletion, the hashed ban until we lift it, at most 2 years from the deletion; a ban on a guest ID for 90 days; the acceptance as long as the account exists. Legal basis: Legitimate Interest (Art. 6.1.f GDPR) for bans, the hashed ban after deletion (keeping banned people from coming back protects other users), notifications and the audit log; Contract (Art. 6.1.b GDPR) for the acceptance." },
						{ title: "AI DJ (Connect your AI)", text: "You can let an AI assistant of your choice act for you on CueVote. It can list and join channels, suggest songs and vote, and in your own channels skip and pause. To connect it, you sign in on our “Connect your AI” page and approve the assistant. It then gets two keys for your account: an access key that works for 1 hour and a renewal key that works for 30 days. With the renewal key, the assistant gets a new access key and a new renewal key for another 30 days. The old renewal key then stops working. So the access has no fixed end: it lasts as long as the assistant renews it at least once every 30 days. Our server keeps both keys in memory only, never on disk, and a restart of our server ends them. The assistant can revoke each key on its own. After it revokes the renewal key, an access key it already holds still works until its hour is up. If it revokes only the access key, the renewal key stays valid. To act for you, our server opens CueVote sessions for your account, as if you had signed in. Each session works for 1 hour and is stored in our database like your own sign-ins; we delete expired sessions once a day. If your account is banned, our server gives the assistant no new session. If your account is deleted, the keys end with it: the next time the assistant wants to act for you, it gets no session and our server deletes both keys. They do not work for an account you open later either. We write each action the assistant takes for you to the same audit log as our operator actions (see Bans and Acceptance of the Rules): the time, the channel by its ID, which contains the channel's name, your account as a keyed hash (never your name or email address), and for a suggestion the search text or link it sent, for a vote the entry and the vote. The log also records the steps of connecting: an assistant's registration (its name and return addresses), each request for your approval, your approval or a failed attempt, each time keys are issued, each request to revoke a key and when keys end because the account is deleted. Where these entries name your account, they show only the keyed hash. The hash is not anonymous: we hold the key and can match it to an account. What the assistant does with what it reads on CueVote is up to you and its provider. Purpose: carrying out what you ask your assistant to do, and finding and stopping misuse, such as an app that tricks people into approving it. Retention: keys and sessions as described above; log entries for at most 1 year. Legal basis: Contract (Art. 6.1.b GDPR) for the actions; Legitimate Interest (Art. 6.1.f GDPR) for the log." },
						{ title: "Server Logs & Security", text: "To ensure the stability and security of our service (e.g., defense against DDoS attacks), we process technical connection data (IP address and timestamp). This connection data is initially processed by our CDN provider (Cloudflare) at the network edge for security and routing purposes before reaching our servers. Retention: server access logs (nginx) are rotated daily by standard Debian logrotate and retained for approximately 14 days. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						{ title: "Database Backups", text: "We perform automated daily snapshots of our database to protect against data loss. Backups are stored on the same EU server as the application, and once a week an encrypted copy of the server is stored with our hosting provider in a separate EU data center (France). The daily snapshots contain all data described above that is in our database (including your Google account information and room history). The audit log and the two keys of an AI assistant are not in the database. The weekly copy of the server also holds the audit log and the access logs (see Server Logs & Security). Retention: daily snapshots are deleted automatically after 7 to 8 days; the weekly copy is replaced every week, so data deleted on the server is gone from all backups within 15 days. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." }
					]
				},
				{
					title: "3. Third-Party Processors",
					content: `We engage trusted third parties to operate our infrastructure. We ensure they are GDPR compliant.`,
					listSimple: [
						`<strong>Google/YouTube</strong> (Auth & Content API; Gmail inbox for emails to our domain) - USA. <br /><span class="text-sm">Emails sent to addresses on our domain are ultimately delivered to a Google (Gmail) inbox, where we read and reply to them. See <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>.</span>`,
						`<strong>Apple Inc.</strong> (Sign in with Apple; only in the iOS app) - USA. <br /><span class="text-sm">Apple confirms your identity to our server. Our server sends Apple the sign-in code from the app and, when you delete your account, the request to end CueVote's access. Apple sends our server notices about your Apple ID and CueVote (see Sign in with Apple). Apple processes your Apple ID as an independent controller. See <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>.</span>`,
						`<strong>Apple</strong> (Apple Music catalog API, MusicKit player, cover art and previews; only in Apple Music channels) - Ireland (Apple Distribution International Ltd.) and USA (Apple Inc.). <br /><span class="text-sm">Apple provides Apple Music as an independent controller. See <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>.</span>`,
						`<strong>Cloudflare, Inc.</strong> (CDN, Reverse Proxy, DDoS Protection, Email Routing) - USA. <br /><span class="text-sm">All traffic to cuevote.com is routed through Cloudflare's global network for security and performance. Additionally, email sent to addresses on our domain (e.g. privacy@cuevote.com) is received and forwarded by Cloudflare Email Routing to our email provider (see below); email content is processed solely for delivery purposes and not permanently stored by Cloudflare. Cloudflare is certified under the EU-US Data Privacy Framework. See <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare Privacy Policy</a>.</span>`,
						`<strong>mailbox.org (Heinlein Hosting GmbH)</strong> (Email Provider) - Germany (EU). <br /><span class="text-sm">Email forwarded by Cloudflare Email Routing is received by our mailbox.org account, which in turn forwards it to the Google (Gmail) inbox noted above. mailbox.org processes the email content solely to receive, store, and forward your message. See <a href="https://mailbox.org/en/data-protection/" target="_blank" rel="noopener noreferrer">mailbox.org Data Protection Notice</a>.</span>`,
						`<strong>Hosting Provider</strong> (Server Infrastructure & self-hosted SQLite database on the same server, encrypted weekly backup copy in a separate data center) - EU.`
					]
				},
				{
					title: "4. Your Rights",
					content: `Under the GDPR, you have the following rights regarding your personal data:
                    <br /><br />
                    <strong>Right of access (Art. 15)</strong> – obtain confirmation and a copy of your personal data.<br />
                    <strong>Right to rectification (Art. 16)</strong> – correct inaccurate or incomplete data.<br />
                    <strong>Right to erasure / "Right to be Forgotten" (Art. 17)</strong> – request deletion of your data.<br />
                    <strong>Right to restriction of processing (Art. 18)</strong> – limit how we process your data.<br />
                    <strong>Right to data portability (Art. 20)</strong> – request a copy of your data in a structured, machine-readable format (handled manually upon written request to our contact email).<br />
                    <strong>Right to object (Art. 21)</strong> – object at any time to processing based on legitimate interest (e.g. usage statistics, server logs).<br />
                    <strong>Right to withdraw consent (Art. 7.3)</strong> – withdraw any consent you have given, without affecting the lawfulness of processing prior to withdrawal.
                    <br /><br />
                    To exercise these rights, contact us at the email provided above. You can also revoke our access to your Google Data via the <a href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">Google Security Settings</a> page.
                    <br /><br />
                    <strong>Right to lodge a complaint (Art. 77):</strong> You have the right to lodge a complaint with a supervisory authority. The competent authority for CueVote is the Dutch Data Protection Authority – <a href="https://autoriteitpersoonsgegevens.nl" target="_blank" rel="noopener noreferrer">Autoriteit Persoonsgegevens</a>.`
				},
				{
					title: "5. Delete Your Account",
					id: "delete-account",
					content: `<strong>With an account:</strong> open the menu behind your profile picture or initial (top right, in the app or, if you signed in with Google, also at <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a>), choose Delete account and confirm. We delete your account, your sessions and your channels at once, remove your name from the queues of other channels, and delete the blocks you set, the reports you sent and bans on your account. Open reports about you or your channels stay until we have decided them, at most 30 more days, with your account ID, the name you showed and, for a channel, its name and ID (see Reports). Blocks and channel removals that others set against you stay only as a keyed hash of your sign-in identity, at most 2 years (see Blocks and Removals). If your account is banned, or we ban you because of such an open report, only a keyed hash of your sign-in identity and the reason stay, at most 2 years (see Bans and Acceptance of the Rules). If you signed in with Apple, we also tell Apple to end CueVote's access to your Apple ID. Copies in backups are gone within 15 days (see Database Backups).<br /><br /><strong>Without access to your account:</strong> write to <a href="mailto:${legalProfile.controllerEmail}">${legalProfile.controllerEmail}</a> from the email address of your Google account, or of your Apple ID if you shared it through Sign in with Apple, and we delete the account within one month. If you hid your address from us, Apple shows the relay address it made for CueVote in your Apple ID settings, under Sign in with Apple: name that address in your message. If we cannot match your message to an account, we tell you.<br /><br /><strong>As a guest:</strong> you have no account. Clear this site's data in your browser, or uninstall the app, to remove your guest ID. What our server keeps about a guest ID is deleted on the schedules above.`
				},
				{
					title: "6. Cookies",
					content: `We use only essential local storage to maintain your session (e.g. your login token, or your guest ID if you take part without an account) and to remember your consent choices, which are kept separately for YouTube and for Apple Music channels. It also keeps the version of our rules you accepted and, as a guest, the list of people you blocked. Our CDN provider Cloudflare may set the essential <code>__cf_bm</code> cookie (30 minute lifetime) for bot mitigation purposes; this cookie does not store personal data and is classified as strictly necessary. We do not use third-party tracking cookies for advertising (marketing cookies) on our own domain, though third-party embeds (YouTube) may set their own cookies. In Apple Music channels, Apple's MusicKit keeps the host's Apple Music sign-in token in the host's browser storage, and a player ID in the browser storage of anyone who plays a preview.`
				},
				{
					title: "7. Security Measures",
					content: `In accordance with Art. 32 GDPR, we implement appropriate technical and organizational measures to protect your personal data:
                    <br /><br />
                    <strong>Encryption in transit:</strong> All traffic is served over HTTPS (TLS) and terminated by Cloudflare.<br />
                    <strong>Authentication:</strong> Authentication is handled via Google OAuth 2.0 and, in the iOS app, Sign in with Apple; we do not store user passwords.<br />
                    <strong>Session tokens:</strong> Sessions are protected by cryptographically random 32-byte tokens.<br />
                    <strong>Room passwords:</strong> Optional room passwords are hashed using bcrypt before storage.<br />
                    <strong>Database access:</strong> The database file is stored on a dedicated EU server with restricted file-system permissions.<br />
                    <strong>Logging:</strong> Structured server logs redact sensitive fields (tokens, emails, passwords) at the logger level.<br />
                    <strong>Backups:</strong> Daily database backups stay on the same server and are deleted after 7 to 8 days; an encrypted weekly copy is kept in a separate EU data center and replaced every week.`
				},
				{
					title: "8. Data Breach Notification",
					content: `In the event of a personal data breach that is likely to result in a risk to your rights and freedoms, we will notify the competent supervisory authority (Autoriteit Persoonsgegevens) within 72 hours of becoming aware of the breach, as required by Art. 33 GDPR. Where the breach is likely to result in a <strong>high risk</strong> to your rights and freedoms, we will also inform affected users directly without undue delay (Art. 34 GDPR).`
				}
			]
		},
		imprint: {
			operatorHeading: "Operator",
			registeredOfficeHeading: "Registered Office",
			managedBy: "Managed by",
			abuse: "Report Abuse",
			country: "The Netherlands",
			contact: "Contact",
			liability: {
				title: "Liability for Content:",
				text: "While we strive for accuracy, we cannot guarantee the completeness or correctness of the information on this website. We are not liable for the content of external links."
			},
			odr: {
				title: "Online Dispute Resolution:",
				text: `The European Commission provides a platform for ODR at <a href="https://ec.europa.eu/consumers/odr" class="text-neutral-400 underline hover:text-white">ec.europa.eu/consumers/odr</a>. We are not obliged to participate in dispute settlement proceedings.`
			}
		},
		attributions: {
			intro: "CueVote runs on components from the wider open-source ecosystem. Every component is used under a permissive license (MIT, ISC, BSD-2-Clause, BSD-3-Clause, or Apache-2.0). The complete, machine-generated list — with versions, license texts, copyright holders, and upstream sources — is maintained in the NOTICES file in our repository.",
			noticesLinkLabel: "View full third-party notices",
			noticesUrl: "https://github.com/zienert/cuevote/blob/main/NOTICES.md",
			highlights: {
				title: "Notable components",
				frontend: {
					title: "Frontend",
					items: [
						"React & React DOM (MIT) — Meta Platforms, Inc.",
						"react-router-dom (MIT) — Remix Software",
						"@react-oauth/google (MIT) — Mo'men Sherif",
						"lucide-react (ISC) — Eric Fennis et al.",
						"qrcode.react (ISC) — Paul O'Shannessy",
						"jwt-decode (MIT) — Auth0"
					]
				},
				backend: {
					title: "Backend",
					items: [
						"pino (MIT) — Matteo Collina",
						"ws (MIT) — Einar Otto Stangvik",
						"better-sqlite3 (MIT) — Joshua Wise",
						"bcryptjs (BSD-3-Clause) — Daniel Wirtz",
						"zod (MIT) — Colin McDonnell",
						"transliteration (MIT)",
						"dotenv (BSD-2-Clause) — motdotla"
					]
				},
				services: {
					title: "External services",
					items: [
						`YouTube Data API + IFrame Player — Google LLC (subject to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>)`,
						`Google OAuth 2.0 — Google LLC (subject to the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>)`,
						`Sign in with Apple — Apple Inc. (subject to the <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>)`,
						`Apple Music API + MusicKit on the Web — Apple Inc. (subject to the <a href="https://www.apple.com/legal/internet-services/itunes/" target="_blank" rel="noopener noreferrer">Apple Media Services Terms and Conditions</a>)`,
						`Cloudflare CDN, Email Routing & Bot Mitigation — Cloudflare, Inc. (subject to the <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare Privacy Policy</a>)`
					]
				}
			},
			ownLicense: `CueVote's own source code is licensed under the <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License 1.0.0</a>.`
		}
};

const nlContent = {
	title: "Transparantie & Vertrouwen",
		subtitle: "Wij geloven in open communicatie. Hier is alles wat u moet weten over hoe wij werken, uw gegevens beschermen en uw rechten respecteren.",
		back: "Terug",
		center: "Juridisch Centrum",
		lastUpdated: "Laatst bijgewerkt",
		tabs: {
			terms: { label: 'Algemene Voorwaarden', desc: "Overeenkomsten & Gebruik" },
			privacy: { label: 'Privacybeleid', desc: "AVG & Gegevens" },
			imprint: { label: 'Colofon', desc: "Bedrijfsinformatie" },
			attributions: { label: 'Attributies', desc: "Software van Derden" },
		},
		disclaimer: "Taalclausule: Deze voorwaarden zijn juridisch bindend in hun Engelse versie. Eventuele vertalingen zijn uitsluitend voor het gemak. In geval van een discrepantie is het Engelse origineel leidend.",
		terms: {
			intro: "Welkom bij CueVote. Deze voorwaarden regelen uw gebruik van ons platform. Door toegang te krijgen tot CueVote, gaat u akkoord met deze voorwaarden en de Servicevoorwaarden van YouTube. Hosts van Apple Music-kanalen gaan ook akkoord met de Media Services-voorwaarden van Apple.",
			sections: [
				{
					title: "1. Dienst & Gebruik",
					content: `CueVote is een sociale interface voor het consumeren van inhoud via API's van derden (YouTube, en Apple Music in Apple Music-kanalen). Wij hosten, bewaren of distribueren geen mediabestanden. De onderliggende broncode is gelicentieerd onder de <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License</a>.<br /><br />De standaarddienst op <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a> is ontworpen voor persoonlijk, privégebruik. Houd er rekening mee dat externe contentproviders hun eigen strikte regels hebben over hoe hun media geconsumeerd mag worden. Wij autoriseren, onderschrijven of verlenen geen licenties voor openbare uitvoering of commercieel gebruik van content van derden.`
				},
				{
					title: "2. Integratie met Platforms van Derden (YouTube)",
					content: `Door CueVote te gebruiken, gaat u uitdrukkelijk akkoord met de <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Servicevoorwaarden</a>. Houd er rekening mee dat de Servicevoorwaarden van YouTube over het algemeen het gebruik van hun dienst voor openbare uitvoering of commercieel gebruik zonder de juiste licenties verbieden.<br /><br />Het is uitsluitend uw verantwoordelijkheid om ervoor te zorgen dat uw specifieke gebruik voldoet aan de YouTube TOS. CueVote biedt slechts de interface en aanvaardt geen aansprakelijkheid voor auteursrechtclaims, API-beperkingen of juridische acties die voortvloeien uit de manier waarop u het platform gebruikt.`
				},
				{
					title: "3. Apple Music-kanalen",
					content: `Apple Music-kanalen spelen muziekvideo's en nummers van Apple Music. De muziek speelt alleen op het apparaat van de host, via MusicKit van Apple en het eigen Apple Music-abonnement van de host; gasten stellen voor, stemmen en beluisteren korte voorbeelden zonder Apple-account. Hosts gaan akkoord met de <a href="https://www.apple.com/legal/internet-services/itunes/" target="_blank" rel="noopener noreferrer">Media Services-voorwaarden</a> van Apple, die Apple Music alleen toestaan voor persoonlijk, niet-commercieel gebruik en niet voor openbare uitvoering. CueVote rekent niets voor Apple Music-kanalen en toont er geen advertenties. CueVote is niet gelieerd aan of goedgekeurd door Apple; Apple Music is een handelsmerk van Apple Inc.<br /><br />In Apple Music-kanalen verwerkt Apple gegevens volgens het <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>; ons Privacybeleid beschrijft wat Apple bereikt.`
				},
				{
					title: "4. Verantwoordelijkheden van de Gebruiker",
					list: [
						"U moet ten minste 16 jaar oud zijn.",
						"U bent verantwoordelijk voor de veiligheid van uw sessie en account.",
						"U gaat ermee akkoord het platform niet te misbruiken, gebruikers lastig te vallen of te proberen onze code te reverse-engineeren."
					]
				},
				{
					title: "5. Disclaimer & Aansprakelijkheid",
					content: `De dienst wordt geleverd "zoals deze is". CueVote wijst alle garanties af. Voor zover toegestaan door de Nederlandse wet, zijn wij niet aansprakelijk voor enige indirecte schade die voortvloeit uit uw gebruik van de dienst.`
				},
				{
					title: "6. Google Privacybeleid",
					content: `Aangezien wij gebruikmaken van YouTube API Services, erkent u dat door het gebruik van die diensten uw gegevens kunnen worden verwerkt in overeenstemming met het <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>.`
				},
				{
					title: "7. Toepasselijk Recht",
					content: `Deze voorwaarden worden beheerst door de wetten van <strong>Nederland</strong>. Eventuele geschillen vallen onder de exclusieve bevoegdheid van de rechtbanken in Amsterdam, tenzij dwingende consumentenbeschermingswetten anders voorschrijven.`
				}
			]
		},
		privacy: {
			summary: {
				title: "AVG & Google Gegevens Samenvatting",
				text: "Wij verzamelen minimale gegevens om de app te laten werken en gebruiken de API van YouTube (en Apple Music in Apple Music-kanalen) voor inhoud. Wij verkopen uw gegevens niet. Wij respecteren uw privacyrechten onder de Europese wetgeving (AVG/GDPR)."
			},
			sections: [
				{
					title: "1. Wie Wij Zijn",
					content: `Verwerkingsverantwoordelijke:<br />
                            <strong>${legalProfile.entityName}</strong><br />
                            ${legalProfile.addressLines.join('<br />')}<br />
                            Nederland<br />
                            Contact: <a href="mailto:${legalProfile.controllerEmail}">${legalProfile.controllerEmail}</a>`
				},
				{
					title: "2. Gegevensverzameling & Doel",
					intro: "Wij verwerken gegevens voor specifieke, legitieme doeleinden:",
					list: [
						{ title: "Google Accountinformatie", text: "Wanneer u inlogt via Google, verifiëren wij uw identiteit en slaan uw e-mail, naam en avatar-URL op om uw profiel in kamers weer te geven. Wij bewaren ook het tijdstip waarop u voor het laatst hebt ingelogd. Bewaartermijn: gegevens worden bewaard totdat u uw account verwijdert; wij voeren geen geautomatiseerde verwijdering uit op basis van inactiviteit. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Deelnemen als gast", text: "U kunt zonder account stemmen en nummers voorstellen. Uw browser krijgt dan van onze server een willekeurige gast-ID en bewaart die in de lokale opslag, zodat elke stem één keer telt en na een nieuwe verbinding van u blijft. Anderen in het kanaal zien uw voorstellen als “Gast” met een code van vier tekens die van deze ID is afgeleid. De ID is niet gekoppeld aan uw naam, e-mailadres of Google-account. Als u inlogt terwijl u in een kanaal bent, gaan uw stemmen en voorstellen daar over naar uw account. Nummers die al zijn afgespeeld, gaan niet mee, en uw stemmen en voorstellen in andere kanalen ook niet. Bewaartermijn: de ID blijft in uw browser tot u de sitegegevens wist. Op onze server wordt hij alleen opgeslagen samen met de wachtrij van een kanaal, tot het nummer is afgespeeld of verwijderd; samen met een voorstel dat op goedkeuring wacht, tot de eigenaar van het kanaal het heeft goedgekeurd of afgewezen, maar niet langer dan 28 dagen; en in back-ups, tot 15 dagen langer. Bij het nummer dat als laatste is geëindigd, blijft hij alleen in het geheugen, tot het volgende nummer is geëindigd of het kanaal enkele minuten leeg is. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Kanalen en voorstellen", text: "Een kanaal slaat zijn naam en instellingen op, en de account-ID en naam van de eigenaar. De lobby toont de naam van het kanaal en die van de eigenaar aan iedereen, behalve bij een verborgen kanaal. Bij een nummer in de wachtrij en bij een voorstel dat op goedkeuring wacht, wordt opgeslagen wie het heeft voorgesteld: de account- of gast-ID en de getoonde naam. Iedereen in het kanaal ziet die naam in de wachtrij en, zodra het nummer is afgespeeld, in de bibliotheek; een voorstel dat wacht, is alleen te zien voor de eigenaar van het kanaal. Het kanaal bewaart ook welke video's de eigenaar heeft goedgekeurd of geblokkeerd, zonder naam. Bewaartermijn: een nummer in de wachtrij tot het is afgespeeld of verwijderd; wie een nummer in de bibliotheek heeft voorgesteld, tot het kanaal enkele minuten leeg is; een voorstel dat wacht, tot de eigenaar erover heeft beslist, maar niet langer dan 28 dagen; de rest tot het kanaal wordt verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Gebruiksstatistieken", text: "Wij loggen een geschiedenis van welke video's in welke kamers zijn afgespeeld om aanbevelingen te verbeteren. Stemmen worden samen met de wachtrij van het kanaal opgeslagen, zodat een herstart van de server ze niet verliest, en worden verwijderd zodra het nummer is afgespeeld of verwijderd. Deze gegevens zijn intern voor CueVote. Bewaartermijn: kamergeschiedenis wordt bewaard zolang de bijbehorende kamer bestaat; kamers met een lege geschiedenis worden automatisch verwijderd als ze 7 dagen niet zijn gebruikt. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						{ title: "YouTube API Gegevens", text: "Wanneer u zoekt of nummers afspeelt, sturen wij verzoeken naar de API van YouTube. YouTube kan gegevens verzamelen over uw kijkgedrag via hun embedded speler. Bewaartermijn: gecachte videometadata (titels, thumbnails, duur) wordt na 28 dagen gewist; zoek- en gerelateerde-video-caches worden na 28 dagen verwijderd. Video-ID's kunnen worden bewaard als onderdeel van de kamergeschiedenis en van de lijsten met goedgekeurde en geblokkeerde video's van een kanaal. Rechtsgrond: Overeenkomst/Toestemming (via uw gebruik van YouTube)." },
						{ title: "Apple Music-kanalen", text: "In Apple Music-kanalen zoekt onze server voorstellen op in de catalogus van Apple: Apple ontvangt de zoekterm of link en het land van de host, niet uw IP-adres. Als gast laadt u niets van Apple totdat u in het kanaal albumhoezen en voorbeelden aanzet. Vanaf dat moment laadt uw browser albumhoezen en, wanneer u een voorbeeld afspeelt, de MusicKit-speler van Apple en het voorbeeld rechtstreeks van de servers van Apple, waardoor Apple uw IP-adres en browsergegevens ontvangt. De browser van de host laadt albumhoezen en de MusicKit-speler van Apple zonder aparte toestemming, omdat de host met het aanmaken van het kanaal voor Apple Music heeft gekozen: de host logt in bij Apple Music op een eigen pagina van Apple, Apple bewaart een inlogtoken in de browser van de host en Apple verwerkt wat de host afspeelt. Wij slaan het Apple Music-land van de host (een code van twee letters) op bij het kanaal: het land van het Apple-account van de host zodra diens speler verbonden is, tot dan het land dat Cloudflare afleidt uit de verbinding van de eigenaar. De browsers van deelnemers ontvangen deze code, zodat voorbeelden uit dezelfde catalogus komen als de muziek van de host. Ook slaan wij track-ID's, titels en links naar albumhoezen op in de wachtrij en geschiedenis, zoals bij elk ander nummer. Bewaartermijn: de landcode tot het kanaal wordt verwijderd; gecachte trackmetadata wordt na 28 dagen gewist, zoals bij YouTube. Rechtsgrond: Toestemming (Art. 6.1.a AVG) voor het laden van inhoud van Apple als gast; Overeenkomst (Art. 6.1.b AVG) voor het afspelen door de host en het opzoeken van voorstellen." },
						{ title: "Serverlogs & Beveiliging", text: "Om de stabiliteit en veiligheid van onze dienst te garanderen (bijv. verdediging tegen DDoS-aanvallen), verwerken wij technische verbindingsgegevens (IP-adres en tijdstempel). Deze verbindingsgegevens worden eerst door onze CDN-provider (Cloudflare) verwerkt aan de rand van het netwerk voor beveiligings- en routeringsdoeleinden voordat ze onze servers bereiken. Bewaartermijn: server-toegangslogs (nginx) worden dagelijks geroteerd via standaard Debian logrotate en ongeveer 14 dagen bewaard. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						{ title: "Database Back-ups", text: "Wij maken dagelijks geautomatiseerde snapshots van onze database ter bescherming tegen gegevensverlies. Back-ups worden opgeslagen op dezelfde EU-server als de applicatie, en eenmaal per week wordt een versleutelde kopie van de server bij onze hostingprovider opgeslagen in een apart EU-datacenter (Frankrijk). De dagelijkse snapshots bevatten alle hierboven beschreven gegevens die in onze database staan (inclusief uw Google-accountinformatie en kamergeschiedenis). Bewaartermijn: dagelijkse snapshots worden automatisch na 7 tot 8 dagen verwijderd; de wekelijkse kopie wordt elke week vervangen, zodat gegevens die op de server zijn verwijderd binnen 15 dagen uit alle back-ups verdwenen zijn. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." }
					]
				},
				{
					title: "3. Derde Verwerkers",
					content: `Wij schakelen vertrouwde derden in om onze infrastructuur te beheren. Wij zorgen ervoor dat zij AVG-compliant zijn.`,
					listSimple: [
						`<strong>Google/YouTube</strong> (Auth & Content API; Gmail-postvak voor e-mail aan ons domein) - VS. <br /><span class="text-sm">E-mail die naar adressen op ons domein wordt verzonden, wordt uiteindelijk bezorgd in een Google (Gmail) postvak, waar wij deze lezen en beantwoorden. Zie <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>.</span>`,
						`<strong>Apple</strong> (Apple Music-catalogus-API, MusicKit-speler, albumhoezen en voorbeelden; alleen in Apple Music-kanalen) - Ierland (Apple Distribution International Ltd.) en VS (Apple Inc.). <br /><span class="text-sm">Apple levert Apple Music als zelfstandige verwerkingsverantwoordelijke. Zie <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>.</span>`,
						`<strong>Cloudflare, Inc.</strong> (CDN, Reverse Proxy, DDoS-bescherming, Email Routing) - VS. <br /><span class="text-sm">Al het verkeer naar cuevote.com wordt via het wereldwijde netwerk van Cloudflare geleid voor beveiliging en prestaties. Daarnaast wordt e-mail die naar adressen op ons domein wordt verzonden (bijv. privacy@cuevote.com) ontvangen en door Cloudflare Email Routing doorgestuurd naar onze e-mailprovider (zie hieronder); e-mailinhoud wordt uitsluitend voor bezorgingsdoeleinden verwerkt en niet permanent door Cloudflare opgeslagen. Cloudflare is gecertificeerd onder het EU-US Data Privacy Framework. Zie <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare Privacybeleid</a>.</span>`,
						`<strong>mailbox.org (Heinlein Hosting GmbH)</strong> (E-mailprovider) - Duitsland (EU). <br /><span class="text-sm">E-mail die door Cloudflare Email Routing wordt doorgestuurd, wordt ontvangen door ons mailbox.org-account, dat deze op zijn beurt doorstuurt naar het hierboven genoemde Google (Gmail) postvak. mailbox.org verwerkt de e-mailinhoud uitsluitend om uw bericht te ontvangen, op te slaan en door te sturen. Zie <a href="https://mailbox.org/en/data-protection/" target="_blank" rel="noopener noreferrer">mailbox.org Gegevensbeschermingsverklaring</a>.</span>`,
						`<strong>Hosting Provider</strong> (Server Infrastructuur & zelf-gehoste SQLite-database op dezelfde server, versleutelde wekelijkse back-upkopie in een apart datacenter) - EU.`
					]
				},
				{
					title: "4. Uw Rechten",
					content: `Onder de AVG heeft u de volgende rechten met betrekking tot uw persoonlijke gegevens:
                    <br /><br />
                    <strong>Recht op inzage (Art. 15)</strong> – bevestiging verkrijgen en een kopie van uw persoonlijke gegevens.<br />
                    <strong>Recht op rectificatie (Art. 16)</strong> – onjuiste of onvolledige gegevens corrigeren.<br />
                    <strong>Recht op gegevenswissing / "Recht om vergeten te worden" (Art. 17)</strong> – verzoek tot verwijdering van uw gegevens.<br />
                    <strong>Recht op beperking van de verwerking (Art. 18)</strong> – beperken hoe wij uw gegevens verwerken.<br />
                    <strong>Recht op gegevensoverdraagbaarheid (Art. 20)</strong> – vraag een kopie op van uw gegevens in een gestructureerd, machineleesbaar formaat (handmatig verwerkt op schriftelijk verzoek aan ons contact-e-mailadres).<br />
                    <strong>Recht van bezwaar (Art. 21)</strong> – te allen tijde bezwaar maken tegen verwerking op basis van gerechtvaardigd belang (bijv. gebruiksstatistieken, serverlogs).<br />
                    <strong>Recht om toestemming in te trekken (Art. 7.3)</strong> – elke gegeven toestemming intrekken, zonder afbreuk te doen aan de rechtmatigheid van de verwerking vóór de intrekking.
                    <br /><br />
                    Om deze rechten uit te oefenen, neem contact met ons op via het bovenstaande e-mailadres. U kunt ook onze toegang tot uw Google Gegevens intrekken via de <a href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">Google Beveiligingsinstellingen</a> pagina.
                    <br /><br />
                    <strong>Recht om een klacht in te dienen (Art. 77):</strong> U heeft het recht om een klacht in te dienen bij een toezichthoudende autoriteit. De bevoegde autoriteit voor CueVote is de Nederlandse toezichthoudende autoriteit – <a href="https://autoriteitpersoonsgegevens.nl" target="_blank" rel="noopener noreferrer">Autoriteit Persoonsgegevens</a>.`
				},
				{
					title: "5. Cookies",
					content: `Wij gebruiken alleen essentiële lokale opslag om uw sessie te onderhouden (bijv. uw login token, of uw gast-ID als u zonder account meedoet) en om uw toestemmingskeuzes te onthouden, die apart worden bewaard voor YouTube en voor Apple Music-kanalen. Onze CDN-provider Cloudflare kan het essentiële <code>__cf_bm</code> cookie (30 minuten levensduur) plaatsen voor bot-mitigatiedoeleinden; dit cookie slaat geen persoonlijke gegevens op en wordt geclassificeerd als strikt noodzakelijk. Wij gebruiken geen tracking cookies van derden voor advertenties op ons eigen domein, hoewel embeds van derden (YouTube) hun eigen cookies kunnen plaatsen. In Apple Music-kanalen bewaart MusicKit van Apple het Apple Music-inlogtoken van de host in de browseropslag van de host, en een speler-ID in de browseropslag van iedereen die een voorbeeld afspeelt.`
				},
				{
					title: "6. Beveiligingsmaatregelen",
					content: `In overeenstemming met Art. 32 AVG implementeren wij passende technische en organisatorische maatregelen om uw persoonlijke gegevens te beschermen:
                    <br /><br />
                    <strong>Versleuteling tijdens overdracht:</strong> Al het verkeer wordt aangeboden via HTTPS (TLS) en beëindigd door Cloudflare.<br />
                    <strong>Authenticatie:</strong> Authenticatie wordt uitsluitend afgehandeld via Google OAuth 2.0; wij slaan geen gebruikerswachtwoorden op.<br />
                    <strong>Sessietokens:</strong> Sessies worden beschermd door cryptografisch willekeurige 32-byte tokens.<br />
                    <strong>Kamerwachtwoorden:</strong> Optionele kamerwachtwoorden worden gehasht met bcrypt voordat ze worden opgeslagen.<br />
                    <strong>Database-toegang:</strong> Het databasebestand wordt opgeslagen op een toegewijde EU-server met beperkte bestandssysteemrechten.<br />
                    <strong>Logging:</strong> Gestructureerde serverlogs maskeren gevoelige velden (tokens, e-mails, wachtwoorden) op loggerniveau.<br />
                    <strong>Back-ups:</strong> Dagelijkse database-back-ups blijven op dezelfde server en worden na 7 tot 8 dagen verwijderd; een versleutelde wekelijkse kopie wordt in een apart EU-datacenter bewaard en elke week vervangen.`
				},
				{
					title: "7. Melding van Datalekken",
					content: `In het geval van een inbreuk in verband met persoonsgegevens die waarschijnlijk een risico inhoudt voor uw rechten en vrijheden, zullen wij de bevoegde toezichthoudende autoriteit (Autoriteit Persoonsgegevens) binnen 72 uur na kennisname van de inbreuk op de hoogte stellen, zoals vereist door Art. 33 AVG. Wanneer de inbreuk waarschijnlijk een <strong>hoog risico</strong> inhoudt voor uw rechten en vrijheden, zullen wij ook getroffen gebruikers zonder onnodige vertraging rechtstreeks informeren (Art. 34 AVG).`
				}
			]
		},
		imprint: {
			operatorHeading: "Beheerder",
			registeredOfficeHeading: "Vestigingsadres",
			managedBy: "Beheerd door",
			abuse: "Misbruik melden",
			country: "Nederland",
			contact: "Contact",
			liability: {
				title: "Aansprakelijkheid voor Inhoud:",
				text: "Hoewel wij streven naar nauwkeurigheid, kunnen wij de volledigheid of juistheid van de informatie op deze website niet garanderen. Wij zijn niet aansprakelijk voor de inhoud van externe links."
			},
			odr: {
				title: "Online Geschillenbeslechting:",
				text: `De Europese Commissie biedt een platform voor ODR op <a href="https://ec.europa.eu/consumers/odr" class="text-neutral-400 underline hover:text-white">ec.europa.eu/consumers/odr</a>. Wij zijn niet verplicht deel te nemen aan geschillenbeslechtingsprocedures.`
			}
		},
		attributions: {
			intro: "CueVote draait op componenten uit het bredere open-source-ecosysteem. Elke component wordt gebruikt onder een permissieve licentie (MIT, ISC, BSD-2-Clause, BSD-3-Clause of Apache-2.0). De volledige, automatisch gegenereerde lijst — met versies, licentieteksten, auteursrechthouders en bron-URLs — wordt bijgehouden in het NOTICES-bestand in onze repository.",
			noticesLinkLabel: "Volledige attributies bekijken",
			noticesUrl: "https://github.com/zienert/cuevote/blob/main/NOTICES.md",
			highlights: {
				title: "Belangrijke componenten",
				frontend: {
					title: "Frontend",
					items: [
						"React & React DOM (MIT) — Meta Platforms, Inc.",
						"react-router-dom (MIT) — Remix Software",
						"@react-oauth/google (MIT) — Mo'men Sherif",
						"lucide-react (ISC) — Eric Fennis e.a.",
						"qrcode.react (ISC) — Paul O'Shannessy",
						"jwt-decode (MIT) — Auth0"
					]
				},
				backend: {
					title: "Backend",
					items: [
						"pino (MIT) — Matteo Collina",
						"ws (MIT) — Einar Otto Stangvik",
						"better-sqlite3 (MIT) — Joshua Wise",
						"bcryptjs (BSD-3-Clause) — Daniel Wirtz",
						"zod (MIT) — Colin McDonnell",
						"transliteration (MIT)",
						"dotenv (BSD-2-Clause) — motdotla"
					]
				},
				services: {
					title: "Externe diensten",
					items: [
						`YouTube Data API + IFrame Player — Google LLC (valt onder de <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Servicevoorwaarden</a>)`,
						`Google OAuth 2.0 — Google LLC (valt onder het <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>)`,
						`Apple Music API + MusicKit on the Web — Apple Inc. (valt onder de <a href="https://www.apple.com/legal/internet-services/itunes/" target="_blank" rel="noopener noreferrer">Media Services-voorwaarden van Apple</a>)`,
						`Cloudflare CDN, Email Routing & Bot Mitigation — Cloudflare, Inc. (valt onder het <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare Privacybeleid</a>)`
					]
				}
			},
			ownLicense: `De broncode van CueVote zelf is gelicentieerd onder de <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License 1.0.0</a>.`
		}
};

// --- Language Variants ---
// Coverage tiers:
//   - Fully localised legal text: en, nl
//   - UI chrome translated (title/back/center/lastUpdated/disclaimer); terms,
//     privacy and imprint remain in English by design — the English version is
//     the legally binding one (see `disclaimer` field):
//     de, fr, es, it, pt, zh-CN, zh-TW, ja, ko
//   - All other UI languages fall back to English here. LegalPage.jsx handles
//     this via `legalContent[language] ?? legalContent.en`. To upgrade a
//     language to tier-2, add it below with withEnglishContent({...}).
// Single export: no mutation of LEGAL_CONTENT, so no TDZ when bundler evaluates modules.

export const LEGAL_CONTENT = {
	en: enContent,
	// The Dutch terms and privacy policy above lack the sections added for the
	// app stores (reporting, blocking, bans, account deletion and its
	// #delete-account anchor). Until a Dutch translation of them is approved,
	// Dutch shows the English terms and privacy policy inside the Dutch page;
	// the colophon stays Dutch.
	nl: {
		...nlContent,
		terms: enContent.terms,
		privacy: enContent.privacy,
		disclaimer: "Let op: de Nederlandse vertaling van de voorwaarden en het privacybeleid wordt bijgewerkt. Tot die tijd tonen we hier de Engelse versie. Alleen de Engelse versie is juridisch bindend.",
		dates: { ...EN_DATES, imprint: '2026-05-17' },
	},
	de: withEnglishContent(enContent, {
		title: "Transparenz & Vertrauen",
		subtitle: "Wir glauben an offene Kommunikation. Hier finden Sie alles, was Sie darüber wissen müssen, wie wir arbeiten, Ihre Daten schützen und Ihre Rechte respektieren.",
		back: "Zurück",
		center: "Rechtszentrum",
		lastUpdated: "Zuletzt aktualisiert",
		disclaimer: "Hinweis: Diese Texte sind nur in englischer Sprache verfügbar. Die englische Version ist allein rechtlich bindend."
	}),
	fr: withEnglishContent(enContent, {
		title: "Transparence & Confiance",
		subtitle: "Nous croyons en une communication ouverte. Voici tout ce que vous devez savoir sur notre fonctionnement, la protection de vos données et le respect de vos droits.",
		back: "Retour",
		center: "Centre Juridique",
		lastUpdated: "Dernière mise à jour",
		disclaimer: "Note : Ces textes sont uniquement disponibles en anglais. La version anglaise est la seule juridiquement contraignante."
	}),
	es: withEnglishContent(enContent, {
		title: "Transparencia y Confianza",
		subtitle: "Creemos en la comunicación abierta. Aquí tienes todo lo que necesitas saber sobre cómo operamos, protegemos tus datos y respetamos tus derechos.",
		back: "Atrás",
		center: "Centro Legal",
		lastUpdated: "Última actualización",
		disclaimer: "Nota: Estos textos solo están disponibles en inglés. La versión en inglés es la única legalmente vinculante."
	}),
	it: withEnglishContent(enContent, {
		title: "Trasparenza e Fiducia",
		subtitle: "Crediamo nella comunicazione aperta. Ecco tutto ciò che devi sapere su come operiamo, proteggiamo i tuoi dati e rispettiamo i tuoi diritti.",
		back: "Indietro",
		center: "Centro Legale",
		lastUpdated: "Ultimo aggiornamento",
		disclaimer: "Nota: Questi testi sono disponibili solo in inglese. La versione inglese è l'unica giuridicamente vincolante."
	}),
	pt: withEnglishContent(enContent, {
		title: "Transparência e Confiança",
		subtitle: "Acreditamos na comunicação aberta. Aqui está tudo o que você precisa saber sobre como operamos, protegemos seus dados e respeitamos seus direitos.",
		back: "Voltar",
		center: "Centro Legal",
		lastUpdated: "Última atualização",
		disclaimer: "Nota: Estes textos estão disponíveis apenas em inglês. A versão em inglês é a única legalmente vinculativa."
	}),
	'zh-CN': withEnglishContent(enContent, {
		title: "透明度与信任",
		subtitle: "我们相信开放的沟通。这里有您需要了解的关于我们要如何运作、保护您的数据以及尊重您的权利的所有信息。",
		back: "返回",
		center: "法律中心",
		lastUpdated: "最后更新",
		disclaimer: "注意：这些文本仅提供英文版本。英文版本具有唯一法律约束力。"
	}),
	'zh-TW': withEnglishContent(enContent, {
		title: "透明度與信任",
		subtitle: "我們相信開放的溝通。這裡有您需要了解的關於我們要如何運作、保護您的數據以及尊重您的權利的所有信息。",
		back: "返回",
		center: "法律中心",
		lastUpdated: "最後更新",
		disclaimer: "注意：這些文本僅提供英文版本。英文版本具有唯一法律約束力。"
	}),
	ja: withEnglishContent(enContent, {
		title: "透明性と信頼",
		subtitle: "私たちはオープンなコミュニケーションを信じています。私たちがどのように運営し、データを保護し、権利を尊重しているかについて知っておくべきすべての情報がここにあります。",
		back: "戻る",
		center: "法務センター",
		lastUpdated: "最終更新",
		disclaimer: "注：これらの文書は英語でのみ利用可能です。英語版のみが法的拘束力を持ちます。"
	}),
	ko: withEnglishContent(enContent, {
		title: "투명성 및 신뢰",
		subtitle: "우리는 열린 소통을 믿습니다. 우리가 운영하는 방식, 데이터를 보호하는 방식, 그리고 귀하의 권리를 존중하는 방식에 대해 알아야 할 모든 것이 여기에 있습니다.",
		back: "뒤로",
		center: "법률 센터",
		lastUpdated: "마지막 업데이트",
		disclaimer: "참고: 이 문서는 영어로만 제공됩니다. 영어 버전만이 법적 구속력이 있습니다."
	})
};
