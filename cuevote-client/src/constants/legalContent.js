// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

import { legalProfile } from './legalProfile';

// Helper takes en reference as argument so we never close over LEGAL_CONTENT (avoids "Cannot access before initialization" with bundlers).
const withEnglishContent = (enRef, overrides) => ({
	...enRef,
	...overrides,
	terms: enRef.terms,
	privacy: enRef.privacy,
	imprint: enRef.imprint
});

// English content defined first so LEGAL_CONTENT is built in one assignment (no mutation = no TDZ).
const enContent = {
	title: "Transparency & Trust",
		subtitle: "We believe in open communication. Here's everything you need to know about how we operate, protect your data, and respect your rights.",
		back: "Back",
		center: "Legal Center",
		lastUpdated: "Last updated",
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
					content: `CueVote is a social interface for consuming content via third-party APIs (YouTube, and Apple Music in Apple Music channels). We do not host, store, or distribute media files. The underlying source code is licensed under the <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License</a>.<br /><br />The standard service at <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a> is designed for personal, non-commercial use. Please note that third-party content providers have their own strict rules regarding how their media can be consumed. We do not authorize, endorse, or grant any licenses for public performance or commercial use of third-party content.`
				},
				{
					title: "2. Integration with Third-Party Platforms (YouTube)",
					content: `By using CueVote, you explicitly agree to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>. YouTube's Terms of Service allow personal, non-commercial use only. You may not screen its videos to an audience in public, for example on a TV in a bar. A music license does not change this.<br /><br />It is your sole responsibility to ensure that your specific use case complies with YouTube's TOS. CueVote merely provides the interface and assumes no liability for copyright claims, API restrictions, or legal actions resulting from how you choose to use the platform.`
				},
				{
					title: "3. Programmes",
					content: `In private YouTube channels, the host can plan a programme: a list of links to YouTube videos that plays at a set time. Each video plays in YouTube's own player on every device that plays it, like every other video in CueVote. A programme contains links, not media files; CueVote does not copy, store or distribute the videos.<br /><br />The host chooses the videos and the time of a programme and is solely responsible for that choice, including that it complies with YouTube's Terms of Service and applicable law. CueVote does not compile programmes and does not add anything to them.<br /><br />A programme is only for people you know, such as family, friends, or the members of your own association. Share the channel's link, and its password if it has one, only with them. Do not post them in public. In some countries, a scheduled programme for the general public can count as broadcasting. It may then need a license, or you may have to notify the media regulator.<br /><br />Everything in these terms also applies to programmes. In particular:`,
					list: [
						"Programmes are for personal, private use. Do not use a programme for a business or a paid event. Do not show it on one screen to people beyond your family and friends, for example in a bar, a shop or a clubhouse, or at a public event.",
						"Do not record or download a programme, do not save it as a file, and do not rebroadcast it.",
						"Do not earn money with a programme, for example through advertising, sponsorship, admission fees or paid placement of videos."
					]
				},
				{
					title: "4. Apple Music Channels",
					content: `Apple Music channels play music videos and songs from Apple Music. Music plays only on the host's device, through Apple's MusicKit and the host's own Apple Music subscription; guests suggest, vote and play short previews without an Apple account. Hosts agree to Apple's <a href="https://www.apple.com/legal/internet-services/itunes/" target="_blank" rel="noopener noreferrer">Media Services Terms and Conditions</a>, which allow Apple Music for personal, non-commercial use only and not for public performance. CueVote charges nothing for Apple Music channels and shows no advertising in them. CueVote is not affiliated with or endorsed by Apple; Apple Music is a trademark of Apple Inc.<br /><br />In Apple Music channels, Apple processes data under the <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>; our Privacy Policy describes what reaches Apple.`
				},
				{
					title: "5. User Responsibilities",
					list: [
						"You must be at least 16 years of age.",
						"You are responsible for the security of your session and account.",
						"You agree not to abuse the platform, harass users, or attempt to reverse-engineer our code.",
						"If you run a public channel, the law of your country may ask more of you, for example to show your name and address or to protect minors. You are responsible for that."
					]
				},
				{
					title: "6. Content Rules, Reports & Blocking",
					id: "content-rules",
					content: `CueVote has zero tolerance for objectionable content and abusive behavior. Do not post, suggest or show anything that is hateful, discriminatory, sexually explicit, threatening or harassing, that glorifies violence or shows real cruelty, or that is spam or fraud. Do not post, suggest or show anything that breaks the law or infringes other people's rights, for example videos uploaded without the rightholder's permission. Terrorist content is forbidden. We remove it as soon as we learn of it, and follow removal orders from the authorities. All of this covers channel names, programme names, the name others see, and the videos and songs you suggest or plan. A word filter looks for some words. It refuses a new channel name or programme name with one of them, and the lobby does not list a channel whose name has one. A shown name with one of them is not refused, but others do not see it. The filter cannot catch everything, so we also rely on your reports.<br /><br /><strong>Report:</strong> open a song in a channel and tap Report, or use Report channel in the lobby or in the channel's menu. You can report a channel, a queue entry or the person who suggested it. If it is about a programme, report the channel. The person you report and the channel owner never learn who reported. We keep the sender only as a pseudonym that we can match to an account or guest ID (see Reports in the Privacy Policy).<br /><br /><strong>Illegal content:</strong> anyone can report content that breaks the law or infringes their rights, even without an account. Write to <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>. Tell us the link to the channel, the link to the video or song on YouTube or Apple Music, and why you think it is illegal. Please confirm that, to the best of your knowledge, your report is accurate and complete. Your name helps us, but it is optional. We confirm that we received your email. A person decides, and we tell you the decision and what you can do if you disagree. You can also use Report in the app. We review those reports too, but the app cannot send you a reply.<br /><br /><strong>Block:</strong> open a song and tap Block. That person's songs and suggestions disappear from your queue. Songs of theirs that are playing or have played show without their name. The “Hosted by …” line of a channel in the lobby can still show their name. They are not told. Channel owners can also remove a person from their channel. The removal applies to that account or guest ID, which stays out until the owner lets it back in.<br /><br /><strong>Review:</strong> we usually review reports within 24 hours. We remove content that breaks these rules. We may also take a channel out of the lobby, block a video or song in all channels, stop a programme or close the channel.<br /><br /><strong>Consequences:</strong> if you break these rules, we may remove your content, stop your programmes, close your channels and ban your account or guest ID from creating channels, planning programmes, suggesting and voting. While your account is banned, your channels are not in the lobby. Before you first create a channel, plan a programme or suggest a song, CueVote asks you to accept these rules.<br /><br /><strong>If we restrict your account, channel or content:</strong> if you have an account, we tell you what we restricted, for how long, why, and whether software was involved: in the app if software did it, otherwise by email if we have an address that reaches you. If three accounts that are at least 7 days old report a channel, software takes it out of the lobby. It comes back after 72 hours at the latest, unless a person has decided otherwise. If you disagree with a decision, write to <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a> and a person looks at it again. You can also go to court.<br /><br /><strong>Contact:</strong> write to <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a> about a channel or a person.`
				},
				{
					title: "7. Disclaimer & Liability",
					content: `The service is provided "as is". CueVote disclaims all warranties. To the fullest extent permitted by Dutch law, we shall not be liable for any indirect damages arising from your use of the service.`
				},
				{
					title: "8. Google Privacy Policy",
					content: `Since we utilize YouTube API Services, you acknowledge that by using those services, your data may be processed in accordance with the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>.`,
				},
				{
					title: "9. Governing Law",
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
					intro: "You do not have to give us any data by law. Without signing in you can take part in most channels as a guest, but not create channels of your own. We process data for specific, legitimate purposes:",
					list: [
						{ title: "Google Account Information", text: "When you log in via Google, we verify your identity and store your Google account ID, email, name and avatar URL, so that we recognize you and can show your profile in rooms. We also store when your account was created. In the iOS app you sign in on Google's own page, in the Android app in a window of Google Play services. Both open only when you choose Google. Others see your name in channels, never your email address. We use that address to find your account when you contact us, and to write to you about your account, for example when we remove something or restrict your account. An address belongs to the account that signed in with it last. We therefore also keep a keyed hash of the address, so that we still find your account after another one has signed in with it. We also store the time of your last sign-in. Retention: data is kept until you delete your account; we do not perform automated deletion based on inactivity. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Sign in with Apple (iOS app)", text: "In the iOS app you can sign in with your Apple Account instead of Google. Apple confirms your identity to our server with a signed token. It contains a user ID that Apple creates for CueVote and the email address you chose to share: your own, or a relay address from Apple that forwards to you. Apple sends your name once, on your first sign-in, if you share it. We store the Apple user ID, the name, the address and a keyed hash of the address, and use them as for a Google account (see above). If Apple sends no address, or one it has not confirmed, we store none. Sign in with Apple always opens an account of its own: we never join it to a Google account, not even to one with the same address.<br /><br />We also store, encrypted, a token Apple gives us for this sign-in, so that we can tell Apple to end CueVote's access when you delete your account. If Apple does not confirm this at once, we keep the token, still encrypted, and try again for at most 30 days. Apple tells our server when you delete your Apple Account or stop using it with CueVote: we then delete your CueVote account, or sign you out and delete the token. Apple also tells us when you turn the forwarding of a relay address off or on, and we note which. To ignore notices older than your last sign-in, we keep its time. Retention: until you delete your account; if Apple does not confirm the end of CueVote's access at once, the encrypted token at most 30 days longer. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Guest Participation", text: "You can vote and suggest songs without an account. Your browser then gets a random guest ID from our server and keeps it in local storage, so each vote counts once and stays yours after a reconnect. Others in the channel see your suggestions as “Guest” plus a four-character code derived from this ID. The ID is not linked to your name, email or account. If you sign in, your guest votes and suggestions in the channel you are in, or have just left, move to your account. Songs that have already played do not move, and neither do your votes and suggestions in other channels.<br /><br />Our server also stores the ID when someone reports you or one of your suggestions, when a signed-in person blocks you, when a channel owner removes you from their channel and when we ban the ID for breaking our rules; when you send a report, it stores a keyed hash of the ID instead (see Reports, Blocks and Removals, and Bans below). Retention: the ID stays in your browser until you clear the site data. On our server it is kept with a channel's queue until the track has played or been removed; with the track that ended last, in memory only, until the next one has ended or the channel has been empty for a few minutes; with a suggestion that waits for approval until the channel's owner has approved or declined it, for at most 28 days; in a report until 30 days after we decide it, and at most 90 days while it is open; in a person's block list until they unblock you or delete their account; in a removal until the owner lets you back in or the channel is deleted; in a ban for 90 days. Backups keep it for up to 15 days longer. Legal basis: Contract (Art. 6.1.b GDPR); reports, blocks, removals and bans: the legal basis named in those items." },
						{ title: "Channels and Suggestions", text: "A channel stores its name, its settings and its owner's account ID and name. The lobby lists public channels and channels with a password. Everyone can see, also without an account: the channel's name, the line “Hosted by” with the name of the owner's account if the owner shows it, how many devices are connected and whether the channel is active. For public YouTube channels, everyone also sees the video that is playing or that played last, for up to 28 days. A song in the queue and a suggestion that waits for approval hold who suggested it: the account or guest ID and the name shown. Everybody in the channel sees that name in the queue and, once the song has played, in the library; a suggestion that waits is shown only to the channel's owner. The channel also keeps which videos its owner approved or banned, without a name. Retention: a song in the queue until it has played or been removed; who suggested a song in the library until the channel has been empty for a few minutes; a waiting suggestion until the owner has decided on it, at most 28 days; the rest until the channel is deleted. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Usage Statistics", text: "We keep a history of which videos were played in which channel. The Auto-DJ and the library of that channel use it. Votes are saved with the channel's queue so that a server restart does not lose them, and are deleted once the track has played or been removed. This data is internal to CueVote. Retention: room history is retained for the lifetime of the associated room; rooms with an empty history are deleted automatically after 7 days without use. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						{ title: "YouTube API Data", text: "When you search or play songs, we send requests to YouTube's API. YouTube may collect data on your viewing behavior via their embedded player. In the iOS app, the player runs in YouTube's privacy-enhanced mode. According to YouTube, the ads in it are not personalized, and what you watch there is not used for personalized ads elsewhere. Retention: cached video metadata (titles, thumbnails, durations) is cleared after 28 days; search and related-video caches are deleted after 28 days. Video IDs may be retained as part of room history and of a channel's lists of approved and banned videos. Legal basis: Consent (Art. 6.1.a GDPR) for loading pictures, the sign-in button and the player from Google; Contract (Art. 6.1.b GDPR) for the requests our server sends to YouTube." },
						{ title: "Programmes", text: "When the host of a private YouTube channel plans a programme, we store its title, its start time and its list of video links with their start and end points with the channel. To check whether each video may play in the host's country, we also store the country Cloudflare derives from the host's connection (a two-letter code); participants do not receive it. Before the start, and when the channel loads again, our server asks YouTube's API about the videos, as described above. Retention: the country code until 28 days after the programme's start; the programme until the host deletes it or plans a new one, or until the channel is deleted. An unused channel with a programme is deleted 28 days after the programme's start at the earliest. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Apple Music Channels", text: "In Apple Music channels our server looks suggestions up in Apple's catalog: Apple receives the search term or link and the host's country, not your IP address. As a guest you load nothing from Apple until you turn on cover art and previews in the channel. From then on your browser loads cover art and, when you play a preview, Apple's MusicKit player and the preview directly from Apple's servers, so Apple receives your IP address and browser details. The host's browser loads cover art and Apple's MusicKit player without a separate consent, since playing Apple Music is what the host chose by creating the channel: the host signs in to Apple Music on Apple's own page, Apple keeps a sign-in token in the host's browser, and Apple processes what the host plays. We store the host's Apple Music country (a two-letter code) with the channel: the country of the host's Apple account once their player has connected, until then the country Cloudflare derives from the owner's connection. Participants' browsers receive this code, so that previews come from the same catalog as the host's music. We also store track IDs, titles and cover-art links in the queue and history like any other track. Retention: the country code until the channel is deleted; cached track metadata is cleared after 28 days, as for YouTube. Legal basis: Consent (Art. 6.1.a GDPR) for loading content from Apple as a guest; Contract (Art. 6.1.b GDPR) for the host's playback and for looking up suggestions." },
						{ title: "Camera (Apps)", text: "The apps use the camera only while you scan a channel's QR code. Your device reads the code. The picture is not stored and not sent to us or anyone else." },
						{ title: "Sharing into a Channel (Apps)", text: "When you share something with CueVote from another app, our app takes only the link out of it and sends that to our server. The server adds the video to the channel you are in, as if you had suggested it there. For this the app keeps a random key for that channel, the channel's name and its own messages until you leave the channel, for 12 hours at most. If you are in no channel, the app keeps the link until you open CueVote. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Reports", text: "When you report a channel, a queue entry or a person, we store what the report is about: the channel and its name; for a channel, also its owner's account ID; for a queue entry or a person, also the video and its title and the account or guest ID of the person who suggested the song, with the name shown at that moment. We also store the reason, your optional note and the time. When we decide a report, we also store the decision, its time and a short note of our own. If you later report the same thing again because it breaks the law, this takes the place of your earlier report. We delete the title of a video 28 days after we got it from YouTube or Apple. We store who sent it as a pseudonym: a keyed hash of your account or guest ID, together with whether you were a guest and whether your account was at least 7 days old. The hash is not anonymous: we hold the key and can match it to an account or guest ID. We use it so that repeated reports from one person count once, and so that a channel leaves the lobby, for up to 72 hours until we decide, only when three different accounts at least 7 days old report it. Reports can do this to a channel only once in 30 days. For this we store with the channel when it last happened, until the channel is deleted.<br /><br />When we decide that a report needs no action, we keep a short entry for up to 30 days: your pseudonym, what the report was about (the channel ID; for a queue entry the channel ID and the video ID; for a person their account or guest ID) and the reason. If you report the same thing for the same reason while we keep it, we do not store the new report and tell you that we already reviewed it. A report with another reason goes through. But while we keep an entry about a channel, your reports about that channel do not count for taking it out of the lobby. Once we keep three such entries of yours about channels, none of your reports counts for this. When we cannot take any more reports from guests and accounts younger than 7 days, the app says so and names our email address.<br /><br />The person you report and the channel owner never learn who reported. If reports take a channel out of the lobby, its owner sees which reasons were given, but not by whom. Our report limits count per account or guest ID. How many you send in a short time is counted in memory only. How many of yours are open at once is counted from the stored reports, by your pseudonym. Purpose: reviewing reports, enforcing our rules and keeping reported channels out of the lobby until we decide. Retention: a decided report is deleted within 30 days after the decision, an open report after 90 days at the latest, the entry for a report that needed no action within 30 days after the decision. If the reported person deletes their account, we delete the decided reports about them and their channels at once. We keep the open ones until we have decided them, at most 30 more days, so that we can finish the review. Legal basis: Legitimate Interest (Art. 6.1.f GDPR) in keeping CueVote safe for everyone." },
						{ title: "Blocks and Removals", text: "When you block someone while signed in, we store that your account blocked that account or guest ID, with the name you saw and the time, so the block works on all your devices. As a guest, the list is stored only in your browser's local storage (an encrypted reference and the name you saw). Your browser also sends it to our server, which keeps it in memory while you are connected and does not store it. If you sign in, the blocks you set on this page in the last 10 minutes move to your account. Older ones stay in the browser, for guests on this device. When a channel owner removes someone, we store the channel, the removed account or guest ID, the name shown and the time.<br /><br />If the blocked or removed person deletes their account, we keep the block or removal only as a keyed hash of their sign-in identity (the sign-in provider and the account ID there, never the name or email address) with its time, at most 2 years, so it applies again when the same identity signs in again. The entry in your list then has no name, because we no longer have it. Retention: a block until you unblock or delete your account; a removal until the owner lets the person back in or the channel is deleted. Legal basis: Contract (Art. 6.1.b GDPR); for the hashes after a deletion, Legitimate Interest (Art. 6.1.f GDPR) in keeping a block or removal in force for the person who set it." },
						{ title: "Bans and Acceptance of the Rules", text: "If we ban someone for breaking our rules, we store the banned account or guest ID, the reason, the time and the report it came from. If we take a channel out of the lobby or close it, we store the reason and the date with the channel, until we take that back or the channel is deleted. A closed channel that was never used stays for at least 6 months, so that its owner can object. When you accept our rules, we store the version and the time with your account; as a guest, your browser stores the version.<br /><br />If we turn on notifications for new reports, our server sends at most one message a minute to a notification service we choose (for example a chat service's webhook), as data and as a short text. For a single report, the message has the event type, the report number, the kind of report, the reason (and the earlier one, if the report takes its place), how many open reports the target has and whether the channel is now out of the lobby. If more reports arrive within that minute, the next message only says how many, how many earlier ones now say that something breaks the law, and whether a channel is now out of the lobby. A message also says when we cannot take any more reports from guests and new accounts. No message has names, email addresses, account or guest IDs, channel names or notes.<br /><br />When we use our operator tools, each action, such as a ban, a decision on a report or an account deletion, is written to an audit log. An action we start directly on the server is not in this log. The log names accounts only as a keyed hash, and a channel by its ID. This ID contains the channel's name, so the name stays in the log even after the channel is deleted. We keep the entries of the log for at most 1 year.<br /><br />If a banned account is deleted, we keep a keyed hash of its sign-in identity (the sign-in provider and the account ID there, never the name or email address) together with the reason, so the ban also applies to a new account of the same identity when it signs in. If we ban someone after they deleted their account, because of a report about them that is still open, we keep only this hash and the reason. Retention: a ban on an account until we lift it or the account is deleted; after the deletion, the hashed ban until we lift it, at most 2 years from the deletion; a ban on a guest ID for 90 days; the acceptance as long as the account exists. Legal basis: Legitimate Interest (Art. 6.1.f GDPR) for bans, decisions about a channel, the hashed ban after deletion (keeping banned people from coming back protects other users), notifications and the audit log; Contract (Art. 6.1.b GDPR) for the acceptance." },
						{ title: "AI DJ (Connect your AI)", text: "You can let an AI assistant of your choice act for you on CueVote. It can list and join channels, suggest songs and vote, and in your own channels skip, pause and resume. It learns the name of your account. To connect it, you sign in with Google on our “Connect your AI” page in a browser and approve the assistant. It then gets two keys for your account: an access key that works for 1 hour and a renewal key that works for 30 days. With the renewal key, the assistant gets a new access key and a new renewal key for another 30 days. The old renewal key then stops working. So the access has no fixed end: it lasts as long as the assistant renews it at least once every 30 days. Our server keeps both keys in memory only, never on disk, and a restart of our server ends them. The assistant can revoke each key on its own. After it revokes the renewal key, an access key it already holds still works until its hour is up. If it revokes only the access key, the renewal key stays valid.<br /><br />To act for you, our server opens CueVote sessions for your account, as if you had signed in. Each session works for 1 hour and is stored in our database like your own sign-ins; we delete expired sessions once a day. If your account is banned, our server gives the assistant no new session. If your account is deleted, the keys end with it: the next time the assistant wants to act for you, it gets no session and our server deletes both keys. They do not work for an account you open later either.<br /><br />We write each action the assistant takes for you to the same audit log as our operator actions (see Bans and Acceptance of the Rules): the time, the channel by its ID, which contains the channel's name, your account as a keyed hash (never your name or email address), and for a suggestion the search text or link it sent, for a vote the entry and the vote. The log also records the steps of connecting: an assistant's registration (its name and return addresses), each request for your approval, your approval or a failed attempt, each time keys are issued, each request to revoke a key and when keys end because the account is deleted. Where these entries name your account, they show only the keyed hash. The hash is not anonymous: we hold the key and can match it to an account.<br /><br />What the assistant does with what it reads on CueVote is up to you and its provider. Purpose: carrying out what you ask your assistant to do, and finding and stopping misuse, such as an app that tricks people into approving it. Retention: keys and sessions as described above; log entries for at most 1 year. Legal basis: Contract (Art. 6.1.b GDPR) for the actions; Legitimate Interest (Art. 6.1.f GDPR) for the log." },
						{ title: "Server Logs & Security", text: "To ensure the stability and security of our service (e.g., defense against DDoS attacks), we process technical connection data (IP address and timestamp). This connection data is initially processed by our CDN provider (Cloudflare) at the network edge for security and routing purposes before reaching our servers. Our server also keeps its own log: which channel a connection opens, a random ID of the browser tab, search words, video titles, channel names and errors. Retention: the access logs of the web server (nginx) and our own log are both kept for approximately 14 days. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						...(legalProfile.phone ? [{ title: "Phone Calls", text: `If you call us, an automated assistant answers and writes down your message. The <a href="https://zienert.nl/legal" target="_blank" rel="noopener noreferrer">privacy notice of the phone line</a> says what happens to your number and your message, who receives them and how long they are kept. Legal basis: Legitimate Interest (Art. 6.1.f GDPR).` }] : []),
						{ title: "Database Backups", text: "We perform automated daily snapshots of our database to protect against data loss. Backups are stored on the same EU server as the application, and once a week an encrypted copy of the server is stored with our hosting provider in a separate EU data center (France). The daily snapshots contain all data described above that is in our database (including your account information and room history). The audit log and the two keys of an AI assistant are not in the database. The weekly copy of the server also holds the audit log, the access logs and our own log (see Server Logs & Security). Retention: daily snapshots are deleted automatically after 7 to 8 days; the weekly copy is replaced every week, so data deleted on the server is gone from all backups within 15 days. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						{ title: "Emails to Us", text: "If you write to us, we store your email address and your message to answer you, to handle follow-up questions and to be able to show how we dealt with your request. Retention: at most one year after the last message, longer only if we need it for a legal claim. Legal basis: Legitimate Interest (Art. 6.1.f GDPR); for requests about your data and reports of illegal content, our Legal Obligation to answer them (Art. 6.1.c GDPR)." }
					]
				},
				{
					title: "3. Third-Party Processors",
					content: `We engage trusted third parties to operate our infrastructure. We ensure they are GDPR compliant.`,
					listSimple: [
						`<strong>Google/YouTube</strong> (Auth & Content API; Gmail inbox for emails to our domain) - USA. <br /><span class="text-sm">Emails sent to addresses on our domain are ultimately delivered to a Google (Gmail) inbox, where we read and reply to them. Google may process data in the United States. The European Commission has decided that companies certified under the EU-US Data Privacy Framework protect data adequately (Decision (EU) 2023/1795). Google LLC is certified. See <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>.</span>`,
						`<strong>Apple</strong> (Apple Music catalog API, MusicKit player, cover art and previews; only in Apple Music channels) - Ireland (Apple Distribution International Ltd.) and USA (Apple Inc.). <br /><span class="text-sm">Apple provides Apple Music as an independent controller. Apple passes data on to Apple Inc. in the USA under the EU's standard contractual clauses (Art. 46 GDPR). See <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>.</span>`,
						`<strong>Apple</strong> (Sign in with Apple; only in the iOS app) - Ireland (Apple Distribution International Ltd.) and USA (Apple Inc.). <br /><span class="text-sm">Apple confirms your identity to our server. Our server sends Apple the sign-in code from the app and, when you delete your account, the request to end CueVote's access. Apple sends our server notices about your Apple Account and CueVote (see Sign in with Apple). Apple processes your Apple Account as an independent controller. Apple passes data on to Apple Inc. in the USA under the EU's standard contractual clauses (Art. 46 GDPR). See <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>.</span>`,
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
                    <strong>Right to withdraw consent (Art. 7.3)</strong> – withdraw any consent you have given, without affecting the lawfulness of processing prior to withdrawal. For YouTube, Google sign-in and Apple Music, use “Withdraw my consent” at the end of the list in a channel or at the bottom of the lobby.
                    <br /><br />
                    To exercise these rights, contact us at the email provided above. You can also revoke our access to your Google Data via the <a href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">Google Security Settings</a> page, and to your Apple Account in its settings under Sign in with Apple.
                    <br /><br />
                    <strong>Right to lodge a complaint (Art. 77):</strong> You have the right to lodge a complaint with a supervisory authority. The competent authority for CueVote is the Dutch Data Protection Authority – <a href="https://autoriteitpersoonsgegevens.nl" target="_blank" rel="noopener noreferrer">Autoriteit Persoonsgegevens</a>.`
				},
				{
					title: "5. Delete Your Account",
					id: "delete-account",
					content: `<strong>With an account:</strong> open the menu behind your profile picture or initial (top right, in the app or, if you signed in with Google, also at <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a>), choose Delete account and confirm. We delete your account, your sessions and your channels at once, remove your name from the queues of other channels, and delete the blocks you set, the reports you sent and bans on your account. Open reports about you or your channels stay until we have decided them, at most 30 more days, with your account ID, the name you showed and, for a channel, its name and ID (see Reports). Blocks and channel removals that others set against you stay only as a keyed hash of your sign-in identity, at most 2 years (see Blocks and Removals). If your account is banned, or we ban you because of such an open report, only a keyed hash of your sign-in identity and the reason stay, at most 2 years (see Bans and Acceptance of the Rules). If you signed in with Apple, we also tell Apple to end CueVote's access to your Apple Account. Until Apple confirms this, we keep the encrypted token, at most 30 days (see Sign in with Apple). Entries in our audit log stay for at most 1 year: about your account only with a keyed hash, about your channels with the channel's name (see Bans and Acceptance of the Rules, and AI DJ). Our server log, with channel names, search words and video titles, is kept for about 14 days (see Server Logs & Security). Copies in backups are gone within 15 days (see Database Backups).<br /><br /><strong>Without access to your account:</strong> write to <a href="mailto:${legalProfile.controllerEmail}">${legalProfile.controllerEmail}</a> from the email address of your Google account, or of your Apple Account if you shared it through Sign in with Apple. If you hid your address from us, name the relay address Apple made for CueVote; the settings of your Apple Account show it under Sign in with Apple. We check that the account is yours, for example by asking for something only you know, and delete it within one month. If we cannot match your message to an account, we tell you.<br /><br /><strong>As a guest:</strong> you have no account. Clear this site's data in your browser, or uninstall the app, to remove your guest ID. What our server keeps about a guest ID is deleted on the schedules above.`
				},
				{
					title: "6. Cookies",
					content: `We store only what the service needs in your browser: your login token, or your guest ID if you take part without an account; your language; a random ID of the browser tab; the password of the channel you are in, until you leave it or close the tab; a note that you closed a message; the version of our rules that you accepted; if you are a guest, the list of people you blocked; and what you agreed to: our terms and this policy, YouTube, and Apple Music channels, each on its own, with the time and the version of our texts. Our CDN provider Cloudflare may set the essential <code>__cf_bm</code> cookie (30 minute lifetime) for bot mitigation purposes; this cookie does not store personal data and is classified as strictly necessary. We do not set advertising cookies ourselves. If you allow YouTube, Google stores its own cookies and similar data on your device, for example to recognize your browser, prevent abuse and show ads. Google also reads them. Some end when you close the browser, most last up to 6 months and some up to 13 months. If you sign in with Google, its security cookies last up to 2 years. See <a href="https://policies.google.com/technologies/cookies" target="_blank" rel="noopener noreferrer">Google's list of cookies</a>. In Apple Music channels, Apple's MusicKit keeps the host's Apple Music sign-in token in the host's browser storage, and a player ID in the browser storage of anyone who plays a preview.`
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
			postalAddress: "Postal address",
			managedBy: "Managed by",
			abuse: "Report Abuse",
			country: "The Netherlands",
			contact: "Contact",
			contactPoint: {
				title: "Contact Point for Users and Authorities",
				content: `Digital Services Act, Articles 11 and 12: <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>${legalProfile.phone ? `, or call ${legalProfile.phone}` : ''}. You can contact us in Dutch, English or German. A person reads every email.${legalProfile.phone ? ' An automated assistant answers the phone and takes your message.' : ''}`
			},
			removalOrders: {
				title: "Removal Orders for Terrorist Content",
				content: `Regulation (EU) 2021/784, Article 15: <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>, in Dutch or English.`
			},
			liability: {
				title: "Liability for Content:",
				text: "While we strive for accuracy, we cannot guarantee the completeness or correctness of the information on this website. We are not liable for the content of external links."
			}
		},
		attributions: {
			intro: "CueVote runs on components from the wider open-source ecosystem, almost all under a permissive license (MIT, ISC, BSD-2-Clause, BSD-3-Clause, or Apache-2.0). The Android app also contains Google libraries for signing in, under Google's Android Software Development Kit License. The machine-generated list — with versions, license texts, copyright holders, and upstream sources — is maintained in the NOTICES file in our repository; for the Android app it names the libraries we add directly.",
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
		disclaimer: "Taalclausule: Deze teksten zijn juridisch bindend in hun Engelse versie. Eventuele vertalingen zijn uitsluitend voor het gemak. In geval van een discrepantie is het Engelse origineel leidend.",
		terms: {
			intro: "Welkom bij CueVote. Deze voorwaarden regelen uw gebruik van ons platform. Door toegang te krijgen tot CueVote, gaat u akkoord met deze voorwaarden en de Servicevoorwaarden van YouTube. Hosts van Apple Music-kanalen gaan ook akkoord met de Media Services-voorwaarden van Apple.",
			sections: [
				{
					title: "1. Dienst & Gebruik",
					content: `CueVote is een sociale interface voor het consumeren van inhoud via API's van derden (YouTube, en Apple Music in Apple Music-kanalen). Wij hosten, bewaren of distribueren geen mediabestanden. De onderliggende broncode is gelicentieerd onder de <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License</a>.<br /><br />De standaarddienst op <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a> is ontworpen voor persoonlijk, niet-commercieel gebruik. Houd er rekening mee dat externe contentproviders hun eigen strikte regels hebben over hoe hun media geconsumeerd mag worden. Wij autoriseren, onderschrijven of verlenen geen licenties voor openbare uitvoering of commercieel gebruik van content van derden.`
				},
				{
					title: "2. Integratie met Platforms van Derden (YouTube)",
					content: `Door CueVote te gebruiken, gaat u uitdrukkelijk akkoord met de <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Servicevoorwaarden</a>. Volgens de Servicevoorwaarden van YouTube zijn de video's alleen voor persoonlijk, niet-commercieel gebruik. U mag ze niet op een scherm voor publiek vertonen, bijvoorbeeld op een tv in een café. Een muzieklicentie verandert dat niet.<br /><br />Het is uitsluitend uw verantwoordelijkheid om ervoor te zorgen dat uw specifieke gebruik voldoet aan de YouTube TOS. CueVote biedt slechts de interface en aanvaardt geen aansprakelijkheid voor auteursrechtclaims, API-beperkingen of juridische acties die voortvloeien uit de manier waarop u het platform gebruikt.`
				},
				{
					title: "3. Programma's",
					content: `In privékanalen met YouTube kan de host een programma plannen: een lijst met links naar YouTube-video's die op een vast tijdstip speelt. Elke video speelt in de eigen speler van YouTube op elk apparaat dat hem afspeelt, net als elke andere video in CueVote. Een programma bevat links, geen mediabestanden; CueVote kopieert, bewaart of verspreidt de video's niet.<br /><br />De host kiest de video's en het tijdstip van een programma en is als enige verantwoordelijk voor die keuze, ook voor de naleving van de Servicevoorwaarden van YouTube en de toepasselijke wetgeving. CueVote stelt geen programma's samen en voegt er niets aan toe.<br /><br />Een programma is alleen voor mensen die u kent, zoals familie, vrienden of de leden van uw eigen vereniging. Deel de link van het kanaal, en het wachtwoord als er een is, alleen met hen. Zet ze niet openbaar online. In sommige landen kan een programma op een vast tijdstip voor het algemene publiek als omroepdienst gelden. Dan kan toestemming of een melding bij de toezichthouder nodig zijn.<br /><br />Alles in deze voorwaarden geldt ook voor programma's. In het bijzonder:`,
					list: [
						"Programma's zijn alleen voor persoonlijk gebruik. Gebruik een programma niet voor een bedrijf of een betaald evenement. Laat het niet op één scherm zien aan mensen buiten uw familie en vrienden, bijvoorbeeld in een café, een winkel of een clubhuis, of op een openbaar evenement.",
						"Neem een programma niet op, download het niet, sla het niet op als bestand en zend het niet door.",
						"Verdien geen geld met een programma, bijvoorbeeld via advertenties, sponsoring, entreegeld of betaalde plaatsing van video's."
					]
				},
				{
					title: "4. Apple Music-kanalen",
					content: `Apple Music-kanalen spelen muziekvideo's en nummers van Apple Music. De muziek speelt alleen op het apparaat van de host, via MusicKit van Apple en het eigen Apple Music-abonnement van de host; gasten stellen voor, stemmen en beluisteren korte voorbeelden zonder Apple-account. Hosts gaan akkoord met de <a href="https://www.apple.com/legal/internet-services/itunes/" target="_blank" rel="noopener noreferrer">Media Services-voorwaarden</a> van Apple, die Apple Music alleen toestaan voor persoonlijk, niet-commercieel gebruik en niet voor openbare uitvoering. CueVote rekent niets voor Apple Music-kanalen en toont er geen advertenties. CueVote is niet gelieerd aan of goedgekeurd door Apple; Apple Music is een handelsmerk van Apple Inc.<br /><br />In Apple Music-kanalen verwerkt Apple gegevens volgens het <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>; ons Privacybeleid beschrijft wat Apple bereikt.`
				},
				{
					title: "5. Verantwoordelijkheden van de Gebruiker",
					list: [
						"U moet ten minste 16 jaar oud zijn.",
						"U bent verantwoordelijk voor de veiligheid van uw sessie en account.",
						"U gaat ermee akkoord het platform niet te misbruiken, gebruikers lastig te vallen of te proberen onze code te reverse-engineeren.",
						"Hebt u een openbaar kanaal, dan kan de wet van uw land meer van u vragen, bijvoorbeeld dat u uw naam en adres toont of minderjarigen beschermt. Daarvoor bent u zelf verantwoordelijk."
					]
				},
				{
					title: "6. Regels voor Inhoud, Rapporten & Blokkeren",
					id: "content-rules",
					content: `CueVote tolereert geen aanstootgevende inhoud en geen misbruik. U mag niets plaatsen, voorstellen of tonen dat haatdragend, discriminerend, seksueel expliciet, bedreigend of intimiderend is, dat geweld verheerlijkt of echte wreedheid toont, of dat spam of oplichting is. U mag ook niets plaatsen, voorstellen of tonen dat in strijd is met de wet of inbreuk maakt op de rechten van anderen, bijvoorbeeld video's die zonder toestemming van de rechthebbende zijn geüpload. Terroristische inhoud is verboden. Wij verwijderen die zodra wij ervan weten en volgen verwijderingsbevelen van de autoriteiten op. Dit alles geldt voor kanaalnamen, voor programmanamen, voor de naam die anderen zien en voor de video's en nummers die u voorstelt of plant. Een woordfilter zoekt naar bepaalde woorden. Het weigert een nieuwe kanaalnaam of programmanaam met zo'n woord, en de lobby toont geen kanaal met zo'n woord in de naam. Een getoonde naam met zo'n woord wordt niet geweigerd, maar anderen zien hem niet. Het filter kan niet alles vinden. Daarom rekenen wij ook op uw rapporten.<br /><br /><strong>Rapporteren:</strong> open een nummer in een kanaal en tik op Rapporteren, of gebruik Kanaal rapporteren in de lobby of in het menu van het kanaal. U kunt een kanaal, een nummer in de wachtrij of de persoon die het heeft voorgesteld rapporteren. Gaat het om een programma, rapporteer dan het kanaal. De persoon die u rapporteert en de eigenaar van het kanaal komen nooit te weten wie het heeft gedaan. Wij bewaren de afzender alleen als pseudoniem dat wij aan een account of gast-ID kunnen koppelen (zie Rapporten in het privacybeleid).<br /><br /><strong>Illegale inhoud:</strong> iedereen kan inhoud melden die in strijd is met de wet of inbreuk maakt op zijn of haar rechten, ook zonder account. Schrijf naar <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>. Vermeld de link naar het kanaal, de link naar de video of het nummer op YouTube of Apple Music, en waarom de inhoud volgens u illegaal is. Bevestig ook dat uw melding naar uw beste weten juist en volledig is. Uw naam helpt ons, maar is niet verplicht. Wij bevestigen de ontvangst van uw e-mail. Een mens neemt een beslissing. Wij laten u weten wat er is besloten en wat u kunt doen als u het er niet mee eens bent. U kunt ook Rapporteren in de app gebruiken. Ook die rapporten beoordelen wij, maar de app kan u geen antwoord sturen.<br /><br /><strong>Blokkeren:</strong> open een nummer en tik op Blokkeren. De nummers en voorstellen van die persoon verdwijnen uit uw wachtrij. Nummers van die persoon die nu spelen of al zijn gespeeld, ziet u zonder naam. De regel “Host: …” van een kanaal in de lobby kan de naam nog wel tonen. De persoon krijgt hiervan geen bericht. De eigenaar van een kanaal kan iemand ook uit het kanaal zetten. Dat geldt voor dat account of die gast-ID, totdat de eigenaar de persoon weer toelaat.<br /><br /><strong>Beoordeling:</strong> meestal beoordelen wij rapporten binnen 24 uur. Wij verwijderen inhoud die tegen deze regels is. Wij kunnen ook een kanaal uit de lobby halen, een video of nummer in alle kanalen blokkeren, een programma stoppen of het kanaal sluiten.<br /><br /><strong>Gevolgen:</strong> overtreedt u deze regels, dan kunnen wij uw inhoud verwijderen, uw programma's stoppen, uw kanalen sluiten en uw account of gast-ID uitsluiten. U kunt dan geen kanalen meer aanmaken, geen programma's meer plannen, niets meer voorstellen en niet meer stemmen. Zolang uw account is uitgesloten, staan uw kanalen niet in de lobby. Voordat u voor het eerst een kanaal aanmaakt, een programma plant of een nummer voorstelt, vraagt CueVote u om deze regels te accepteren.<br /><br /><strong>Als wij uw account, kanaal of inhoud beperken:</strong> hebt u een account, dan laten wij u weten wat wij hebben beperkt, voor hoe lang, waarom, en of software daarbij een rol speelde: in de app als software het deed, anders per e-mail als wij een adres hebben waarop wij u kunnen bereiken. Als drie accounts die minstens 7 dagen oud zijn een kanaal rapporteren, haalt software het uit de lobby. Het staat uiterlijk na 72 uur weer in de lobby, tenzij een mens anders heeft beslist. Bent u het niet eens met een beslissing? Schrijf dan naar <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>. Dan kijkt een mens er opnieuw naar. U kunt ook naar de rechter gaan.<br /><br /><strong>Contact:</strong> schrijf naar <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a> over een kanaal of een persoon.`
				},
				{
					title: "7. Disclaimer & Aansprakelijkheid",
					content: `De dienst wordt geleverd "zoals deze is". CueVote wijst alle garanties af. Voor zover toegestaan door de Nederlandse wet, zijn wij niet aansprakelijk voor enige indirecte schade die voortvloeit uit uw gebruik van de dienst.`
				},
				{
					title: "8. Google Privacybeleid",
					content: `Aangezien wij gebruikmaken van YouTube API Services, erkent u dat door het gebruik van die diensten uw gegevens kunnen worden verwerkt in overeenstemming met het <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>.`
				},
				{
					title: "9. Toepasselijk Recht",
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
					intro: "U bent niet wettelijk verplicht om ons gegevens te geven. Zonder in te loggen kunt u als gast in de meeste kanalen meedoen, maar geen eigen kanalen aanmaken. Wij verwerken gegevens voor specifieke, legitieme doeleinden:",
					list: [
						{ title: "Google Accountinformatie", text: "Wanneer u inlogt via Google, verifiëren wij uw identiteit en slaan wij uw Google-account-ID, e-mail, naam en avatar-URL op, om u te herkennen en uw profiel in kamers weer te geven. Ook slaan wij op wanneer uw account is aangemaakt. In de iOS-app logt u in op een eigen pagina van Google, in de Android-app in een venster van Google Play-services. Beide openen pas als u voor Google kiest. Anderen zien uw naam in kanalen, nooit uw e-mailadres. Wij gebruiken dat adres om uw account te vinden als u contact opneemt, en om u over uw account te schrijven, bijvoorbeeld als wij iets verwijderen of uw account beperken. Een adres hoort bij het account dat er het laatst mee heeft ingelogd. Daarom bewaren wij ook een hash met sleutel van het adres, zodat wij uw account nog vinden als een ander account er later mee heeft ingelogd. Ook bewaren wij het tijdstip waarop u voor het laatst hebt ingelogd. Bewaartermijn: gegevens worden bewaard totdat u uw account verwijdert; wij voeren geen geautomatiseerde verwijdering uit op basis van inactiviteit. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Log in met Apple (iOS-app)", text: "In de iOS-app kunt u met uw Apple Account inloggen in plaats van met Google. Apple bevestigt uw identiteit aan onze server met een ondertekend token. Daarin staan een gebruikers-ID die Apple voor CueVote maakt en het e-mailadres dat u wilt delen: uw eigen adres, of een doorstuuradres van Apple dat naar u doorstuurt. Uw naam stuurt Apple één keer, bij de eerste keer inloggen, als u die deelt. Wij slaan de Apple-gebruikers-ID, de naam, het adres en een hash met sleutel van het adres op, en gebruiken ze zoals bij een Google-account (zie hierboven). Stuurt Apple geen adres, of een adres dat het niet heeft bevestigd, dan slaan wij er geen op. Log in met Apple opent altijd een eigen account: wij voegen het nooit samen met een Google-account, ook niet met een account met hetzelfde adres.<br /><br />Wij slaan ook versleuteld een token op dat Apple ons voor deze aanmelding geeft, zodat wij Apple kunnen vragen de toegang van CueVote te beëindigen als u uw account verwijdert. Bevestigt Apple dat niet meteen, dan bewaren wij het token, nog steeds versleuteld, en proberen wij het maximaal 30 dagen opnieuw. Apple meldt onze server wanneer u uw Apple Account verwijdert of niet meer met CueVote gebruikt: wij verwijderen dan uw CueVote-account, of loggen u uit en verwijderen het token. Apple meldt ook wanneer u het doorsturen van een doorstuuradres uit- of aanzet, en wij noteren welke van de twee. Om meldingen te negeren die ouder zijn dan de laatste keer dat u inlogde, bewaren wij dat tijdstip. Bewaartermijn: totdat u uw account verwijdert; bevestigt Apple het einde van de toegang van CueVote niet meteen, dan het versleutelde token maximaal 30 dagen langer. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Deelnemen als gast", text: "U kunt zonder account stemmen en nummers voorstellen. Uw browser krijgt dan van onze server een willekeurige gast-ID en bewaart die in de lokale opslag, zodat elke stem één keer telt en na een nieuwe verbinding van u blijft. Anderen in het kanaal zien uw voorstellen als “Gast” met een code van vier tekens die van deze ID is afgeleid. De ID is niet gekoppeld aan uw naam, e-mailadres of account. Als u inlogt, gaan uw stemmen en voorstellen als gast in het kanaal waarin u bent, of dat u net hebt verlaten, over naar uw account. Nummers die al zijn afgespeeld, gaan niet mee, en uw stemmen en voorstellen in andere kanalen ook niet.<br /><br />Onze server slaat de ID ook op als iemand u of een van uw voorstellen rapporteert, als iemand met een account u blokkeert, als de eigenaar van een kanaal u uit het kanaal zet en als wij de ID uitsluiten omdat u onze regels hebt overtreden. Rapporteert u zelf iets, dan slaat onze server in plaats daarvan een hash met sleutel van de ID op (zie Rapporten, Blokkades en verwijderingen, en Uitsluitingen). Bewaartermijn: de ID blijft in uw browser totdat u de sitegegevens wist. Op onze server blijft hij bewaard: bij de wachtrij van een kanaal totdat het nummer is afgespeeld of verwijderd; bij het nummer dat als laatste is geëindigd alleen in het geheugen, totdat het volgende nummer is geëindigd of het kanaal enkele minuten leeg is; bij een voorstel dat op goedkeuring wacht totdat de eigenaar heeft beslist, maximaal 28 dagen; in een rapport tot 30 dagen na onze beslissing, en maximaal 90 dagen zolang het open is; in een blokkadelijst totdat die persoon u deblokkeert of zijn of haar account verwijdert; bij een verwijdering uit een kanaal totdat de eigenaar u weer toelaat of het kanaal wordt verwijderd; bij een uitsluiting 90 dagen. In back-ups blijft hij tot 15 dagen langer. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG); voor rapporten, blokkades, verwijderingen en uitsluitingen de rechtsgrond die daar staat." },
						{ title: "Kanalen en voorstellen", text: "Een kanaal slaat zijn naam en instellingen op, en de account-ID en naam van de eigenaar. De lobby toont openbare kanalen en kanalen met een wachtwoord. Iedereen ziet, ook zonder account: de naam van het kanaal, de regel “Host” met de naam van het account van de eigenaar als de eigenaar die toont, hoeveel apparaten verbonden zijn en of het kanaal actief is. Bij openbare YouTube-kanalen ziet iedereen ook de video die nu loopt of het laatst liep, maximaal 28 dagen lang. Bij een nummer in de wachtrij en bij een voorstel dat op goedkeuring wacht, wordt opgeslagen wie het heeft voorgesteld: de account- of gast-ID en de getoonde naam. Iedereen in het kanaal ziet die naam in de wachtrij en, zodra het nummer is afgespeeld, in de bibliotheek; een voorstel dat wacht, is alleen te zien voor de eigenaar van het kanaal. Het kanaal bewaart ook welke video's de eigenaar heeft goedgekeurd of geblokkeerd, zonder naam. Bewaartermijn: een nummer in de wachtrij tot het is afgespeeld of verwijderd; wie een nummer in de bibliotheek heeft voorgesteld, tot het kanaal enkele minuten leeg is; een voorstel dat wacht, tot de eigenaar erover heeft beslist, maar niet langer dan 28 dagen; de rest tot het kanaal wordt verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Gebruiksstatistieken", text: "Wij bewaren welke video's in welk kanaal zijn afgespeeld. De Auto-DJ en de bibliotheek van dat kanaal gebruiken dit. Stemmen worden samen met de wachtrij van het kanaal opgeslagen, zodat een herstart van de server ze niet verliest, en worden verwijderd zodra het nummer is afgespeeld of verwijderd. Deze gegevens zijn intern voor CueVote. Bewaartermijn: kamergeschiedenis wordt bewaard zolang de bijbehorende kamer bestaat; kamers met een lege geschiedenis worden automatisch verwijderd als ze 7 dagen niet zijn gebruikt. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						{ title: "YouTube API Gegevens", text: "Wanneer u zoekt of nummers afspeelt, sturen wij verzoeken naar de API van YouTube. YouTube kan gegevens verzamelen over uw kijkgedrag via hun embedded speler. In de iOS-app draait de speler in de privacymodus van YouTube. Volgens YouTube zijn de advertenties daarin niet gepersonaliseerd en wordt wat u daar bekijkt niet gebruikt voor gepersonaliseerde advertenties elders. Bewaartermijn: gecachte videometadata (titels, thumbnails, duur) wordt na 28 dagen gewist; zoek- en gerelateerde-video-caches worden na 28 dagen verwijderd. Video-ID's kunnen worden bewaard als onderdeel van de kamergeschiedenis en van de lijsten met goedgekeurde en geblokkeerde video's van een kanaal. Rechtsgrond: Toestemming (Art. 6.1.a AVG) voor het laden van afbeeldingen, de inlogknop en de speler van Google; Overeenkomst (Art. 6.1.b AVG) voor de verzoeken die onze server naar YouTube stuurt." },
						{ title: "Programma's", text: "Wanneer de host van een privékanaal met YouTube een programma plant, slaan wij de titel, de starttijd en de lijst met videolinks met hun begin- en eindpunten op bij het kanaal. Om te controleren of elke video in het land van de host mag spelen, slaan wij ook het land op dat Cloudflare afleidt uit de verbinding van de host (een code van twee letters); deelnemers ontvangen deze code niet. Vóór de start, en wanneer het kanaal opnieuw laadt, vraagt onze server de API van YouTube naar de video's, zoals hierboven beschreven. Bewaartermijn: de landcode tot 28 dagen na de start van het programma; het programma totdat de host het verwijdert of een nieuw programma plant, of totdat het kanaal wordt verwijderd. Een ongebruikt kanaal met een programma wordt op zijn vroegst 28 dagen na de start van het programma verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Apple Music-kanalen", text: "In Apple Music-kanalen zoekt onze server voorstellen op in de catalogus van Apple: Apple ontvangt de zoekterm of link en het land van de host, niet uw IP-adres. Als gast laadt u niets van Apple totdat u in het kanaal albumhoezen en voorbeelden aanzet. Vanaf dat moment laadt uw browser albumhoezen en, wanneer u een voorbeeld afspeelt, de MusicKit-speler van Apple en het voorbeeld rechtstreeks van de servers van Apple, waardoor Apple uw IP-adres en browsergegevens ontvangt. De browser van de host laadt albumhoezen en de MusicKit-speler van Apple zonder aparte toestemming, omdat de host met het aanmaken van het kanaal voor Apple Music heeft gekozen: de host logt in bij Apple Music op een eigen pagina van Apple, Apple bewaart een inlogtoken in de browser van de host en Apple verwerkt wat de host afspeelt. Wij slaan het Apple Music-land van de host (een code van twee letters) op bij het kanaal: het land van het Apple-account van de host zodra diens speler verbonden is, tot dan het land dat Cloudflare afleidt uit de verbinding van de eigenaar. De browsers van deelnemers ontvangen deze code, zodat voorbeelden uit dezelfde catalogus komen als de muziek van de host. Ook slaan wij track-ID's, titels en links naar albumhoezen op in de wachtrij en geschiedenis, zoals bij elk ander nummer. Bewaartermijn: de landcode tot het kanaal wordt verwijderd; gecachte trackmetadata wordt na 28 dagen gewist, zoals bij YouTube. Rechtsgrond: Toestemming (Art. 6.1.a AVG) voor het laden van inhoud van Apple als gast; Overeenkomst (Art. 6.1.b AVG) voor het afspelen door de host en het opzoeken van voorstellen." },
						{ title: "Camera (apps)", text: "De apps gebruiken de camera alleen terwijl u de QR-code van een kanaal scant. Uw apparaat leest de code. Het beeld wordt niet opgeslagen en niet naar ons of iemand anders gestuurd." },
						{ title: "Delen naar een kanaal (apps)", text: "Als u vanuit een andere app iets met CueVote deelt, haalt onze app daar alleen de link uit en stuurt die naar onze server. De server voegt de video toe aan het kanaal waarin u zich bevindt, alsof u de video daar had voorgesteld. Daarvoor bewaart de app een willekeurige sleutel voor dat kanaal, de naam van het kanaal en de eigen meldingen totdat u het kanaal verlaat, maar hooguit 12 uur. Bent u in geen kanaal, dan bewaart de app de link totdat u CueVote opent. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Rapporten", text: "Als u een kanaal, een nummer in de wachtrij of een persoon rapporteert, slaan wij op waarover het rapport gaat: het kanaal en de naam ervan; bij een kanaal ook de account-ID van de eigenaar; bij een nummer of een persoon ook de video met de titel, en de account- of gast-ID van degene die het nummer heeft voorgesteld, met de naam die op dat moment werd getoond. Ook slaan wij de reden, uw eventuele toelichting en het tijdstip op. Als wij over een rapport beslissen, slaan wij ook de beslissing, het tijdstip en een korte eigen notitie op. Rapporteert u hetzelfde later opnieuw omdat het in strijd is met de wet, dan komt dat in de plaats van uw eerdere rapport. De titel van een video verwijderen wij 28 dagen nadat wij die van YouTube of Apple hebben gekregen. De afzender slaan wij op als pseudoniem: een hash met sleutel van uw account- of gast-ID. Daarbij bewaren wij of u gast was en of uw account minstens 7 dagen oud was. De hash is niet anoniem: wij hebben de sleutel en kunnen hem aan een account of gast-ID koppelen. Wij gebruiken hem voor twee dingen. Herhaalde rapporten van één persoon tellen maar één keer. En een kanaal verdwijnt alleen uit de lobby als drie verschillende accounts van minstens 7 dagen oud het rapporteren: totdat wij hebben beslist, maximaal 72 uur. Dat kan bij een kanaal maar één keer in de 30 dagen. Daarvoor slaan wij bij het kanaal op wanneer het voor het laatst gebeurde, totdat het kanaal wordt verwijderd.<br /><br />Als wij besluiten dat een rapport geen actie vraagt, bewaren wij maximaal 30 dagen een korte notitie: uw pseudoniem, waarover het rapport ging (de kanaal-ID; bij een nummer de kanaal-ID en de video-ID; bij een persoon de account- of gast-ID) en de reden. Rapporteert u in die tijd hetzelfde om dezelfde reden, dan slaan wij het nieuwe rapport niet op en laten wij u weten dat wij het al hebben beoordeeld. Een rapport met een andere reden komt wel aan. Zolang wij een notitie over een kanaal bewaren, tellen uw rapporten over dat kanaal niet mee om het uit de lobby te halen. Bewaren wij drie van zulke notities van u over kanalen, dan telt geen van uw rapporten hiervoor mee. Kunnen wij van gasten en van accounts die nog geen 7 dagen oud zijn geen rapporten meer aannemen, dan zegt de app dat en noemt zij ons e-mailadres.<br /><br />De persoon die u rapporteert en de eigenaar van het kanaal komen nooit te weten wie het rapport heeft verstuurd. Verdwijnt een kanaal door rapporten uit de lobby, dan ziet de eigenaar welke redenen zijn opgegeven, maar niet door wie. Onze limieten voor rapporten gelden per account of gast-ID. Hoeveel u er in korte tijd verstuurt, tellen wij alleen in het geheugen. Hoeveel er van u tegelijk openstaan, tellen wij aan de hand van de opgeslagen rapporten met uw pseudoniem. Doel: rapporten beoordelen, onze regels handhaven en gerapporteerde kanalen uit de lobby houden totdat wij hebben beslist. Bewaartermijn: een beoordeeld rapport verwijderen wij binnen 30 dagen na de beslissing, een open rapport uiterlijk na 90 dagen, de notitie bij een rapport dat geen actie vroeg binnen 30 dagen na de beslissing. Verwijdert de gerapporteerde persoon zijn of haar account, dan verwijderen wij de beoordeelde rapporten over die persoon en zijn of haar kanalen meteen. De open rapporten bewaren wij totdat wij hebben beslist, maximaal 30 dagen langer, zodat wij de beoordeling kunnen afronden. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG) om CueVote voor iedereen veilig te houden." },
						{ title: "Blokkades en verwijderingen", text: "Als u iemand blokkeert terwijl u bent ingelogd, slaan wij op dat uw account dat account of die gast-ID heeft geblokkeerd, met de naam die u zag en het tijdstip. Zo werkt de blokkade op al uw apparaten. Bent u gast, dan staat de lijst alleen in de lokale opslag van uw browser (een versleutelde verwijzing en de naam die u zag). Uw browser stuurt de lijst ook naar onze server. Die houdt haar in het geheugen zolang u verbonden bent en slaat haar niet op. Logt u in, dan gaan de blokkades die u de laatste 10 minuten op deze pagina hebt ingesteld over naar uw account. Oudere blijven in de browser staan, voor gasten op dit apparaat. Zet de eigenaar van een kanaal iemand uit het kanaal, dan slaan wij het kanaal, het account of de gast-ID van die persoon, de getoonde naam en het tijdstip op.<br /><br />Verwijdert iemand die is geblokkeerd of uit een kanaal is gezet zijn of haar account, dan bewaren wij de blokkade of verwijdering alleen nog als hash met sleutel van de inlogidentiteit (de inlogdienst en de account-ID daar, nooit de naam of het e-mailadres) met het tijdstip, maximaal 2 jaar. Zo geldt zij weer als dezelfde identiteit opnieuw inlogt. In uw lijst staat dan geen naam meer, omdat wij die niet meer hebben. Bewaartermijn: een blokkade totdat u haar opheft of uw account verwijdert; een verwijdering uit een kanaal totdat de eigenaar de persoon weer toelaat of het kanaal wordt verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG); voor de hashes na het verwijderen van een account Gerechtvaardigd Belang (Art. 6.1.f AVG), zodat een blokkade of verwijdering blijft gelden voor degene die haar heeft ingesteld." },
						{ title: "Uitsluitingen en acceptatie van de regels", text: "Als wij iemand uitsluiten omdat hij of zij onze regels heeft overtreden, slaan wij het account of de gast-ID op, met de reden, het tijdstip en het rapport dat de aanleiding was. Als wij een kanaal uit de lobby halen of sluiten, slaan wij de reden en de datum bij het kanaal op, totdat wij dat terugdraaien of het kanaal wordt verwijderd. Een gesloten kanaal dat nooit is gebruikt, blijft minstens 6 maanden bestaan, zodat de eigenaar bezwaar kan maken. Als u onze regels accepteert, slaan wij de versie en het tijdstip bij uw account op. Bent u gast, dan bewaart uw browser de versie.<br /><br />Als wij meldingen over nieuwe rapporten aanzetten, stuurt onze server hoogstens één bericht per minuut naar een meldingsdienst die wij kiezen (bijvoorbeeld de webhook van een chatdienst), als gegevens en als korte tekst. Bij één rapport staan in het bericht het soort gebeurtenis, het rapportnummer, het soort rapport, de reden (en de eerdere reden, als het rapport daarvoor in de plaats komt), hoeveel open rapporten er over hetzelfde zijn en of het kanaal nu uit de lobby is. Komen er binnen die minuut meer rapporten binnen, dan zegt het volgende bericht alleen hoeveel het er zijn, hoeveel eerdere rapporten nu zeggen dat iets in strijd is met de wet, en of een kanaal nu uit de lobby is. Een bericht zegt ook wanneer wij van gasten en nieuwe accounts geen rapporten meer kunnen aannemen. In geen enkel bericht staan namen, e-mailadressen, account- of gast-ID's, kanaalnamen of toelichtingen.<br /><br />Gebruiken wij onze beheertools, dan komt elke handeling, zoals een uitsluiting, een beslissing over een rapport of het verwijderen van een account, in een controlelogboek. Een handeling die wij rechtstreeks op de server starten, staat niet in dit logboek. Het logboek noemt accounts alleen als hash met sleutel en kanalen met hun ID. Die ID bevat de naam van het kanaal. De naam blijft dus in het logboek staan, ook nadat het kanaal is verwijderd. Wij bewaren de vermeldingen in het logboek maximaal 1 jaar.<br /><br />Wordt een uitgesloten account verwijderd, dan bewaren wij een hash met sleutel van de inlogidentiteit (de inlogdienst en de account-ID daar, nooit de naam of het e-mailadres) met de reden. Zo geldt de uitsluiting ook voor een nieuw account van dezelfde identiteit. Sluiten wij iemand uit die het account al heeft verwijderd, vanwege een rapport dat nog open is, dan bewaren wij alleen deze hash en de reden. Bewaartermijn: een uitsluiting van een account totdat wij haar opheffen of het account wordt verwijderd; daarna de gehashte uitsluiting totdat wij haar opheffen, maximaal 2 jaar na het verwijderen; een uitsluiting van een gast-ID 90 dagen; de acceptatie zolang het account bestaat. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG) voor uitsluitingen, voor beslissingen over een kanaal, voor de gehashte uitsluiting na het verwijderen (uitgesloten mensen weghouden beschermt andere gebruikers), voor de berichten over nieuwe rapporten en voor het controlelogboek; Overeenkomst (Art. 6.1.b AVG) voor de acceptatie." },
						{ title: "Verbind je AI", text: "U kunt een AI-assistent van uw keuze op CueVote voor u laten handelen. Die kan kanalen bekijken en betreden, nummers voorstellen en stemmen, en in uw eigen kanalen nummers overslaan, pauzeren en hervatten. Hij krijgt de naam van uw account te zien. Om hem te verbinden, logt u in een browser met Google in op onze pagina “Verbind je AI” en keurt u de assistent goed. Hij krijgt dan twee sleutels voor uw account: een toegangssleutel die 1 uur werkt en een verlengsleutel die 30 dagen werkt. Met de verlengsleutel krijgt hij een nieuwe toegangssleutel en een nieuwe verlengsleutel voor weer 30 dagen. De oude verlengsleutel werkt dan niet meer. De toegang heeft dus geen vast einde: hij blijft bestaan zolang de assistent hem minstens eens in de 30 dagen verlengt. Onze server bewaart beide sleutels alleen in het geheugen, nooit op schijf. Na een herstart van onze server zijn ze ongeldig. De assistent kan elke sleutel apart intrekken. Trekt hij de verlengsleutel in, dan werkt een toegangssleutel die hij al heeft nog totdat het uur om is. Trekt hij alleen de toegangssleutel in, dan blijft de verlengsleutel geldig.<br /><br />Om voor u te handelen, opent onze server sessies voor uw account, alsof u zelf had ingelogd. Elke sessie werkt 1 uur en wordt in onze database opgeslagen, net als wanneer u zelf inlogt. Verlopen sessies verwijderen wij eenmaal per dag. Is uw account uitgesloten, dan geeft onze server de assistent geen nieuwe sessie. Wordt uw account verwijderd, dan vervallen de sleutels: als de assistent daarna voor u wil handelen, krijgt hij geen sessie en verwijdert onze server beide sleutels. Ze werken ook niet voor een account dat u later opent.<br /><br />Wij schrijven elke handeling van de assistent in hetzelfde controlelogboek als onze eigen beheerhandelingen (zie Uitsluitingen en acceptatie van de regels): het tijdstip, het kanaal met zijn ID, waarin de naam van het kanaal staat, uw account als hash met sleutel (nooit uw naam of e-mailadres), bij een voorstel de zoektekst of link die de assistent stuurde, en bij een stem het nummer en de stem. Het logboek legt ook de stappen van het verbinden vast: de registratie van een assistent (zijn naam en de adressen waarnaar hij terugkeert), elk verzoek om uw goedkeuring, uw goedkeuring of een mislukte poging, elke keer dat sleutels worden uitgegeven, elk verzoek om een sleutel in te trekken, en wanneer sleutels vervallen omdat het account is verwijderd. Waar deze vermeldingen uw account noemen, tonen zij alleen de hash met sleutel. De hash is niet anoniem: wij hebben de sleutel en kunnen hem aan een account koppelen.<br /><br />Wat de assistent doet met wat hij op CueVote leest, bepalen u en zijn aanbieder. Doel: doen wat u uw assistent vraagt, en misbruik vinden en stoppen, zoals een app die mensen met een list om goedkeuring vraagt. Bewaartermijn: sleutels en sessies zoals hierboven beschreven; vermeldingen in het logboek maximaal 1 jaar. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG) voor de handelingen; Gerechtvaardigd Belang (Art. 6.1.f AVG) voor het logboek." },
						{ title: "Serverlogs & Beveiliging", text: "Om de stabiliteit en veiligheid van onze dienst te garanderen (bijv. verdediging tegen DDoS-aanvallen), verwerken wij technische verbindingsgegevens (IP-adres en tijdstempel). Deze verbindingsgegevens worden eerst door onze CDN-provider (Cloudflare) verwerkt aan de rand van het netwerk voor beveiligings- en routeringsdoeleinden voordat ze onze servers bereiken. Onze server houdt ook een eigen logboek bij: welk kanaal een verbinding opent, een willekeurige ID van het browsertabblad, zoekwoorden, videotitels, kanaalnamen en fouten. Bewaartermijn: de toegangslogs van de webserver (nginx) en ons eigen logboek worden allebei ongeveer 14 dagen bewaard. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						...(legalProfile.phone ? [{ title: "Telefoongesprekken", text: `Als u ons belt, neemt een automatische assistent op en noteert uw bericht. In de <a href="https://zienert.nl/legal" target="_blank" rel="noopener noreferrer">privacyverklaring van de telefoonlijn</a> staat wat er met uw nummer en uw bericht gebeurt, wie ze ontvangt en hoe lang ze worden bewaard. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG).` }] : []),
						{ title: "Database Back-ups", text: "Wij maken dagelijks geautomatiseerde snapshots van onze database ter bescherming tegen gegevensverlies. Back-ups worden opgeslagen op dezelfde EU-server als de applicatie, en eenmaal per week wordt een versleutelde kopie van de server bij onze hostingprovider opgeslagen in een apart EU-datacenter (Frankrijk). De dagelijkse snapshots bevatten alle hierboven beschreven gegevens die in onze database staan (inclusief uw accountinformatie en kamergeschiedenis). Het controlelogboek en de twee sleutels van een AI-assistent staan niet in de database. De wekelijkse kopie van de server bevat ook het controlelogboek, de toegangslogs en ons eigen logboek (zie Serverlogs & Beveiliging). Bewaartermijn: dagelijkse snapshots worden automatisch na 7 tot 8 dagen verwijderd; de wekelijkse kopie wordt elke week vervangen, zodat gegevens die op de server zijn verwijderd binnen 15 dagen uit alle back-ups verdwenen zijn. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						{ title: "E-mails aan ons", text: "Als u ons schrijft, slaan wij uw e-mailadres en uw bericht op om u te antwoorden, om vervolgvragen te behandelen en om te kunnen laten zien hoe wij uw verzoek hebben afgehandeld. Bewaartermijn: hoogstens één jaar na het laatste bericht, langer alleen als wij het nodig hebben voor een rechtsvordering. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG); voor verzoeken over uw gegevens en meldingen van illegale inhoud onze Wettelijke Verplichting om die te beantwoorden (Art. 6.1.c AVG)." }
					]
				},
				{
					title: "3. Derde Verwerkers",
					content: `Wij schakelen vertrouwde derden in om onze infrastructuur te beheren. Wij zorgen ervoor dat zij AVG-compliant zijn.`,
					listSimple: [
						`<strong>Google/YouTube</strong> (Auth & Content API; Gmail-postvak voor e-mail aan ons domein) - VS. <br /><span class="text-sm">E-mail die naar adressen op ons domein wordt verzonden, wordt uiteindelijk bezorgd in een Google (Gmail) postvak, waar wij deze lezen en beantwoorden. Google kan gegevens in de Verenigde Staten verwerken. De Europese Commissie heeft besloten dat bedrijven met een certificering onder het EU-US Data Privacy Framework gegevens passend beschermen (Besluit (EU) 2023/1795). Google LLC is gecertificeerd. Zie <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>.</span>`,
						`<strong>Apple</strong> (Apple Music-catalogus-API, MusicKit-speler, albumhoezen en voorbeelden; alleen in Apple Music-kanalen) - Ierland (Apple Distribution International Ltd.) en VS (Apple Inc.). <br /><span class="text-sm">Apple levert Apple Music als zelfstandige verwerkingsverantwoordelijke. Apple geeft gegevens door aan Apple Inc. in de VS op grond van de standaardcontractbepalingen van de EU (art. 46 AVG). Zie <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>.</span>`,
						`<strong>Apple</strong> (Log in met Apple; alleen in de iOS-app) - Ierland (Apple Distribution International Ltd.) en VS (Apple Inc.). <br /><span class="text-sm">Apple bevestigt uw identiteit aan onze server. Onze server stuurt Apple de inlogcode uit de app en, als u uw account verwijdert, het verzoek om de toegang van CueVote te beëindigen. Apple stuurt onze server meldingen over uw Apple Account en CueVote (zie Log in met Apple). Apple verwerkt uw Apple Account als zelfstandige verwerkingsverantwoordelijke. Apple geeft gegevens door aan Apple Inc. in de VS op grond van de standaardcontractbepalingen van de EU (art. 46 AVG). Zie <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>.</span>`,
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
                    <strong>Recht om toestemming in te trekken (Art. 7.3)</strong> – elke gegeven toestemming intrekken, zonder afbreuk te doen aan de rechtmatigheid van de verwerking vóór de intrekking. Voor YouTube, inloggen met Google en Apple Music gebruikt u “Mijn toestemming intrekken” aan het einde van de lijst in een kanaal of onderaan de lobby.
                    <br /><br />
                    Om deze rechten uit te oefenen, neem contact met ons op via het bovenstaande e-mailadres. U kunt ook onze toegang tot uw Google Gegevens intrekken via de <a href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">Google Beveiligingsinstellingen</a> pagina, en die tot uw Apple Account in de instellingen daarvan, onder Log in met Apple.
                    <br /><br />
                    <strong>Recht om een klacht in te dienen (Art. 77):</strong> U heeft het recht om een klacht in te dienen bij een toezichthoudende autoriteit. De bevoegde autoriteit voor CueVote is de Nederlandse toezichthoudende autoriteit – <a href="https://autoriteitpersoonsgegevens.nl" target="_blank" rel="noopener noreferrer">Autoriteit Persoonsgegevens</a>.`
				},
				{
					title: "5. Uw Account Verwijderen",
					id: "delete-account",
					content: `<strong>Met een account:</strong> open het menu achter uw profielfoto of beginletter (rechtsboven, in de app of, als u met Google hebt ingelogd, ook op <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a>), kies Account verwijderen en bevestig. Wij verwijderen meteen uw account, uw sessies en uw kanalen, halen uw naam uit de wachtrijen van andere kanalen, en verwijderen de blokkades die u hebt ingesteld, de rapporten die u hebt verstuurd en uitsluitingen van uw account. Open rapporten over u of uw kanalen blijven totdat wij hebben beslist, maximaal 30 dagen langer, met uw account-ID, de naam die u toonde en, bij een kanaal, de naam en de ID daarvan (zie Rapporten). Blokkades en verwijderingen die anderen tegen u hebben ingesteld, blijven alleen als hash met sleutel van uw inlogidentiteit, maximaal 2 jaar (zie Blokkades en verwijderingen). Is uw account uitgesloten, of sluiten wij u uit vanwege zo'n open rapport, dan blijven alleen een hash met sleutel van uw inlogidentiteit en de reden, maximaal 2 jaar (zie Uitsluitingen en acceptatie van de regels). Hebt u met Apple ingelogd, dan vragen wij Apple ook de toegang van CueVote tot uw Apple Account te beëindigen. Totdat Apple dat bevestigt, bewaren wij het versleutelde token, maximaal 30 dagen (zie Log in met Apple). Vermeldingen in ons controlelogboek blijven maximaal 1 jaar staan: over uw account alleen met een hash met sleutel, over uw kanalen met de naam van het kanaal (zie Uitsluitingen en acceptatie van de regels, en Verbind je AI). Ons serverlogboek met kanaalnamen, zoekwoorden en videotitels bewaren wij ongeveer 14 dagen (zie Serverlogs & Beveiliging). Kopieën in back-ups zijn binnen 15 dagen verdwenen (zie Database Back-ups).<br /><br /><strong>Zonder toegang tot uw account:</strong> schrijf naar <a href="mailto:${legalProfile.controllerEmail}">${legalProfile.controllerEmail}</a> vanaf het e-mailadres van uw Google-account, of van uw Apple Account als u dat bij Log in met Apple hebt gedeeld. Hebt u uw adres voor ons verborgen, noem dan het doorstuuradres dat Apple voor CueVote heeft gemaakt; het staat in de instellingen van uw Apple Account onder Log in met Apple. Wij controleren of het account van u is, bijvoorbeeld door te vragen naar iets dat alleen u weet, en verwijderen het binnen één maand. Kunnen wij uw bericht niet aan een account koppelen, dan laten wij u dat weten.<br /><br /><strong>Als gast:</strong> u hebt geen account. Wis de gegevens van deze site in uw browser of verwijder de app, dan is uw gast-ID weg. Wat onze server over een gast-ID bewaart, wordt verwijderd volgens de termijnen hierboven.`
				},
				{
					title: "6. Cookies",
					content: `Wij bewaren in uw browser alleen wat nodig is voor de dienst: uw inlogtoken, of uw gast-ID als u zonder account meedoet; uw taal; een willekeurige ID van het browsertabblad; het wachtwoord van het kanaal waarin u bent, totdat u het verlaat of het tabblad sluit; een notitie dat u een melding hebt gesloten; de versie van onze regels die u hebt geaccepteerd; als u gast bent, de lijst van mensen die u hebt geblokkeerd; en waar u mee akkoord bent gegaan: onze voorwaarden en dit beleid, YouTube, en Apple Music-kanalen, elk apart, met het tijdstip en de versie van onze teksten. Onze CDN-provider Cloudflare kan het essentiële <code>__cf_bm</code> cookie (30 minuten levensduur) plaatsen voor bot-mitigatiedoeleinden; dit cookie slaat geen persoonlijke gegevens op en wordt geclassificeerd als strikt noodzakelijk. Wij plaatsen zelf geen advertentiecookies. Als u YouTube toestaat, bewaart Google eigen cookies en vergelijkbare gegevens op uw apparaat, bijvoorbeeld om uw browser te herkennen, misbruik te voorkomen en advertenties te tonen. Google leest die ook uit. Sommige verdwijnen als u de browser sluit, de meeste blijven maximaal 6 maanden bewaard en sommige maximaal 13 maanden. Logt u in met Google, dan blijven de beveiligingscookies van Google maximaal 2 jaar bewaard. Zie de <a href="https://policies.google.com/technologies/cookies" target="_blank" rel="noopener noreferrer">cookielijst van Google</a>. In Apple Music-kanalen bewaart MusicKit van Apple het Apple Music-inlogtoken van de host in de browseropslag van de host, en een speler-ID in de browseropslag van iedereen die een voorbeeld afspeelt.`
				},
				{
					title: "7. Beveiligingsmaatregelen",
					content: `In overeenstemming met Art. 32 AVG implementeren wij passende technische en organisatorische maatregelen om uw persoonlijke gegevens te beschermen:
                    <br /><br />
                    <strong>Versleuteling tijdens overdracht:</strong> Al het verkeer wordt aangeboden via HTTPS (TLS) en beëindigd door Cloudflare.<br />
                    <strong>Authenticatie:</strong> Authenticatie wordt afgehandeld via Google OAuth 2.0 en, in de iOS-app, Log in met Apple; wij slaan geen gebruikerswachtwoorden op.<br />
                    <strong>Sessietokens:</strong> Sessies worden beschermd door cryptografisch willekeurige 32-byte tokens.<br />
                    <strong>Kamerwachtwoorden:</strong> Optionele kamerwachtwoorden worden gehasht met bcrypt voordat ze worden opgeslagen.<br />
                    <strong>Database-toegang:</strong> Het databasebestand wordt opgeslagen op een toegewijde EU-server met beperkte bestandssysteemrechten.<br />
                    <strong>Logging:</strong> Gestructureerde serverlogs maskeren gevoelige velden (tokens, e-mails, wachtwoorden) op loggerniveau.<br />
                    <strong>Back-ups:</strong> Dagelijkse database-back-ups blijven op dezelfde server en worden na 7 tot 8 dagen verwijderd; een versleutelde wekelijkse kopie wordt in een apart EU-datacenter bewaard en elke week vervangen.`
				},
				{
					title: "8. Melding van Datalekken",
					content: `In het geval van een inbreuk in verband met persoonsgegevens die waarschijnlijk een risico inhoudt voor uw rechten en vrijheden, zullen wij de bevoegde toezichthoudende autoriteit (Autoriteit Persoonsgegevens) binnen 72 uur na kennisname van de inbreuk op de hoogte stellen, zoals vereist door Art. 33 AVG. Wanneer de inbreuk waarschijnlijk een <strong>hoog risico</strong> inhoudt voor uw rechten en vrijheden, zullen wij ook getroffen gebruikers zonder onnodige vertraging rechtstreeks informeren (Art. 34 AVG).`
				}
			]
		},
		imprint: {
			operatorHeading: "Beheerder",
			postalAddress: "Postadres",
			managedBy: "Beheerd door",
			abuse: "Misbruik melden",
			country: "Nederland",
			contact: "Contact",
			contactPoint: {
				title: "Contactpunt voor Gebruikers en Autoriteiten",
				content: `Digitaledienstenverordening, artikelen 11 en 12: <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>${legalProfile.phone ? `, of bel ${legalProfile.phone}` : ''}. U kunt ons bereiken in het Nederlands, Engels of Duits. Een mens leest elke e-mail.${legalProfile.phone ? ' De telefoon wordt beantwoord door een automatische assistent, die uw bericht noteert.' : ''}`
			},
			removalOrders: {
				title: "Verwijderingsbevelen voor Terroristische Inhoud",
				content: `Verordening (EU) 2021/784, artikel 15: <a href="mailto:${legalProfile.abuseEmail}">${legalProfile.abuseEmail}</a>, in het Nederlands of Engels.`
			},
			liability: {
				title: "Aansprakelijkheid voor Inhoud:",
				text: "Hoewel wij streven naar nauwkeurigheid, kunnen wij de volledigheid of juistheid van de informatie op deze website niet garanderen. Wij zijn niet aansprakelijk voor de inhoud van externe links."
			}
		},
		attributions: {
			intro: "CueVote draait op componenten uit het bredere open-source-ecosysteem, bijna allemaal onder een permissieve licentie (MIT, ISC, BSD-2-Clause, BSD-3-Clause of Apache-2.0). De Android-app bevat daarnaast bibliotheken van Google om in te loggen, onder de Android Software Development Kit License van Google. De automatisch gegenereerde lijst — met versies, licentieteksten, auteursrechthouders en bron-URLs — wordt bijgehouden in het NOTICES-bestand in onze repository; voor de Android-app noemt die de bibliotheken die wij zelf toevoegen.",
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
						`Sign in with Apple — Apple Inc. (valt onder het <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>)`,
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
	nl: nlContent,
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
