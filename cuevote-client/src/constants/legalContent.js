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
		disclaimer: "Note on Language: Those terms are legally binding in their English version. Any translations provided are for convenience only. In the event of a discrepancy, the English original prevails.",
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
					content: `In private YouTube channels, the host can plan a programme: a list of links to YouTube videos that plays at a set time. Each video plays in YouTube's own player on every device that plays it, like every other video in CueVote. A programme contains links, not media files; CueVote does not copy, store or distribute the videos.<br /><br />The host chooses the videos and the time of a programme and is solely responsible for that choice, including that it complies with YouTube's Terms of Service and applicable law. CueVote does not compile programmes and does not add anything to them.<br /><br />A programme is only for people you know, such as family, friends, or the members of your own association or class. Share the channel's link, and its password if it has one, only with them. Do not post them in public. In some countries, a scheduled programme for the general public can count as broadcasting. It may then need a license, or you may have to notify the media regulator.<br /><br />Everything in these terms also applies to programmes. In particular:`,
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
						"You agree not to abuse the platform, harass users, or attempt to reverse-engineer our code."
					]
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
						{ title: "Google Account Information", text: "When you login via Google, we verify your identity and store your email, name, and avatar URL to display your profile in rooms. Others see your name in channels, never your email address. We use that address to find your account when you contact us, and to write to you about your account, for example when we remove something or restrict your account. Retention: data is kept until you delete your account; we do not perform automated deletion based on inactivity. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Guest Participation", text: "You can vote and suggest songs without an account. Your browser then gets a random guest ID from our server and keeps it in local storage, so each vote counts once and stays yours after a reconnect. Others in the channel see your suggestions as “Guest” plus a four-character code derived from this ID. The ID is not linked to your name, email or Google account. If you sign in later, your guest votes and suggestions move to your account. Retention: the ID stays in your browser until you clear the site data. On our server it is stored only with a channel's queue, until the track has played or been removed; with a suggestion that waits for approval, until the channel's owner has approved or declined it, for at most 28 days; and in backups, for up to 14 days. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Channels and Suggestions", text: "A channel stores its name, its settings and its owner's account ID and name. The lobby lists public channels and channels with a password. Everyone can see, also without an account: the channel's name, the line “Hosted by” with the name of the owner's account if the owner shows it, how many devices are connected and whether the channel is active. For public YouTube channels, everyone also sees the video that is playing or that played last, for up to 28 days. A song in the queue and a suggestion that waits for approval hold who suggested it: the account or guest ID and the name shown. Everybody in the channel sees that name in the queue and, once the song has played, in the library; a suggestion that waits is shown only to the channel's owner. The channel also keeps which videos its owner approved or banned, without a name. Retention: a song in the queue until it has played or been removed; who suggested a song in the library until the channel has been empty for a few minutes; a waiting suggestion until the owner has decided on it, at most 28 days; the rest until the channel is deleted. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Usage Statistics", text: "We keep a history of which videos were played in which channel. The Auto-DJ and the library of that channel use it. Votes are saved with the channel's queue so that a server restart does not lose them, and are deleted once the track has played or been removed. This data is internal to CueVote. Retention: room history is retained for the lifetime of the associated room; rooms with an empty history are deleted automatically after 7 days without use. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						{ title: "YouTube API Data", text: "When you search or play songs, we send requests to YouTube's API. YouTube may collect data on your viewing behavior via their embedded player. Retention: cached video metadata (titles, thumbnails, durations) is cleared after 28 days; search and related-video caches are deleted after 28 days. Video IDs may be retained as part of room history and of a channel's lists of approved and banned videos. Legal basis: Contract/Consent (via your use of YouTube)." },
						{ title: "Programmes", text: "When the host of a private YouTube channel plans a programme, we store its title, its start time and its list of video links with their start and end points with the channel. To check whether each video may play in the host's country, we also store the country Cloudflare derives from the host's connection (a two-letter code); participants do not receive it. Before the start, and when the channel loads again, our server asks YouTube's API about the videos, as described above. Retention: the country code until 28 days after the programme's start; the programme until the host deletes it or plans a new one, or until the channel is deleted. An unused channel with a programme is deleted 28 days after the programme's start at the earliest. Legal basis: Contract (Art. 6.1.b GDPR)." },
						{ title: "Apple Music Channels", text: "In Apple Music channels our server looks suggestions up in Apple's catalog: Apple receives the search term or link and the host's country, not your IP address. As a guest you load nothing from Apple until you turn on cover art and previews in the channel. From then on your browser loads cover art and, when you play a preview, Apple's MusicKit player and the preview directly from Apple's servers, so Apple receives your IP address and browser details. The host's browser loads cover art and Apple's MusicKit player without a separate consent, since playing Apple Music is what the host chose by creating the channel: the host signs in to Apple Music on Apple's own page, Apple keeps a sign-in token in the host's browser, and Apple processes what the host plays. We store the host's Apple Music country (a two-letter code) with the channel: the country of the host's Apple account once their player has connected, until then the country Cloudflare derives from the owner's connection. Participants' browsers receive this code, so that previews come from the same catalog as the host's music. We also store track IDs, titles and cover-art links in the queue and history like any other track. Retention: the country code until the channel is deleted; cached track metadata is cleared after 28 days, as for YouTube. Legal basis: Consent (Art. 6.1.a GDPR) for loading content from Apple as a guest; Contract (Art. 6.1.b GDPR) for the host's playback and for looking up suggestions." },
						{ title: "Connect Your AI", text: "You can let an AI assistant of your choice act for you on CueVote. It can list and join channels, suggest songs and vote, and in your own channels skip and pause. To connect it, you sign in on our “Connect your AI” page and approve the assistant. It then gets two keys for your account: an access key that works for 1 hour and a renewal key that works for 30 days. With the renewal key it gets two new keys, so the access lasts as long as the assistant renews it at least once every 30 days. You end it in your assistant. Our server keeps the keys in memory only, and a restart ends them. Without your account they do nothing; if you open an account with the same Google account again, a key that is still valid works for it. To act for you, our server opens sessions for your account. Each works for 1 hour and is stored in our database like your own sign-ins; expired sessions are deleted once a day. A log records the steps of connecting and what the assistant does for you: the time, your account ID, the channel, the link or search text of a song it suggests, the vote it gives, and that it skips or pauses. Only we can read the log. What the assistant does with what it reads on CueVote is up to you and its provider. Purpose: doing what you ask your assistant to do, and finding and stopping misuse. Retention: keys and sessions as described above; the log has a fixed size, and when it is full the oldest entries are deleted first. Legal basis: Contract (Art. 6.1.b GDPR); for the log, Legitimate Interest (Art. 6.1.f GDPR)." },
						{ title: "Server Logs & Security", text: "To ensure the stability and security of our service (e.g., defense against DDoS attacks), we process technical connection data (IP address and timestamp). This connection data is initially processed by our CDN provider (Cloudflare) at the network edge for security and routing purposes before reaching our servers. Our server also keeps its own log: which channel a connection opens, a random ID of the browser tab, search words, video titles, channel names and errors. Retention: the access logs of the web server (nginx) and our own log are both kept for approximately 14 days. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." },
						...(legalProfile.phone ? [{ title: "Phone Calls", text: `If you call us, an automated assistant answers and writes down your message. The <a href="https://zienert.nl/legal" target="_blank" rel="noopener noreferrer">privacy notice of the phone line</a> says what happens to your number and your message, who receives them and how long they are kept. Legal basis: Legitimate Interest (Art. 6.1.f GDPR).` }] : []),
						{ title: "Database Backups", text: "We perform automated daily snapshots of our database to protect against data loss. Backups are stored on the same EU server as the application, and once a week an encrypted copy of the server is stored with our hosting provider in a separate EU data center (France). Backups contain all data described above (including your Google account information and room history). Retention: daily snapshots are automatically pruned after 7 days; the weekly copy is replaced every week, so data deleted on the server is gone from all backups within 14 days. Legal basis: Legitimate Interest (Art. 6.1.f GDPR)." }
					]
				},
				{
					title: "3. Third-Party Processors",
					content: `We engage trusted third parties to operate our infrastructure. We ensure they are GDPR compliant.`,
					listSimple: [
						`<strong>Google/YouTube</strong> (Auth & Content API; Gmail inbox for emails to our domain) - USA. <br /><span class="text-sm">Emails sent to addresses on our domain are ultimately delivered to a Google (Gmail) inbox, where we read and reply to them. Google may process data in the United States. The European Commission has decided that companies certified under the EU-US Data Privacy Framework protect data adequately (Decision (EU) 2023/1795). Google LLC is certified. See <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>.</span>`,
						`<strong>Apple</strong> (Apple Music catalog API, MusicKit player, cover art and previews; only in Apple Music channels) - Ireland (Apple Distribution International Ltd.) and USA (Apple Inc.). <br /><span class="text-sm">Apple provides Apple Music as an independent controller. See <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacy Policy</a>.</span>`,
						`<strong>Cloudflare, Inc.</strong> (CDN, Reverse Proxy, DDoS Protection, Web Analytics, Email Routing) - USA. <br /><span class="text-sm">All traffic to cuevote.com is routed through Cloudflare's global network for security, performance, and privacy-friendly analytics. Additionally, email sent to addresses on our domain (e.g. privacy@cuevote.com) is received and forwarded by Cloudflare Email Routing to our email provider (see below); email content is processed solely for delivery purposes and not permanently stored by Cloudflare. Cloudflare is certified under the EU-US Data Privacy Framework. See <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare Privacy Policy</a>.</span>`,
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
					title: "5. Cookies",
					content: `We store only what the service needs in your browser: your login token, or your guest ID if you take part without an account; your language; a random ID of the browser tab; the password of the channel you are in, until you leave it or close the tab; a note that you closed a message; and your consent choices, which are kept separately for YouTube and for Apple Music channels. Our CDN provider Cloudflare may set the essential <code>__cf_bm</code> cookie (30 minute lifetime) for bot mitigation purposes; this cookie does not store personal data and is classified as strictly necessary. We do not use third-party tracking cookies for advertising (marketing cookies) on our own domain, though third-party embeds (YouTube) may set their own cookies. In Apple Music channels, Apple's MusicKit keeps the host's Apple Music sign-in token in the host's browser storage, and a player ID in the browser storage of anyone who plays a preview.`
				},
				{
					title: "6. Security Measures",
					content: `In accordance with Art. 32 GDPR, we implement appropriate technical and organizational measures to protect your personal data:
                    <br /><br />
                    <strong>Encryption in transit:</strong> All traffic is served over HTTPS (TLS) and terminated by Cloudflare.<br />
                    <strong>Authentication:</strong> Authentication is handled exclusively via Google OAuth 2.0; we do not store user passwords.<br />
                    <strong>Session tokens:</strong> Sessions are protected by cryptographically random 32-byte tokens.<br />
                    <strong>Room passwords:</strong> Optional room passwords are hashed using bcrypt before storage.<br />
                    <strong>Database access:</strong> The database file is stored on a dedicated EU server with restricted file-system permissions.<br />
                    <strong>Logging:</strong> Structured server logs redact sensitive fields (tokens, emails, passwords) at the logger level.<br />
                    <strong>Backups:</strong> Daily database backups stay on the same server and are pruned after 7 days; an encrypted weekly copy is kept in a separate EU data center and replaced every week.`
				},
				{
					title: "7. Data Breach Notification",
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
					content: `CueVote is een sociale interface voor het consumeren van inhoud via API's van derden (YouTube, en Apple Music in Apple Music-kanalen). Wij hosten, bewaren of distribueren geen mediabestanden. De onderliggende broncode is gelicentieerd onder de <a href="https://polyformproject.org/licenses/noncommercial/1.0.0" target="_blank" rel="noopener noreferrer">PolyForm Noncommercial License</a>.<br /><br />De standaarddienst op <a href="https://cuevote.com" target="_blank" rel="noopener noreferrer">cuevote.com</a> is ontworpen voor persoonlijk, niet-commercieel gebruik. Houd er rekening mee dat externe contentproviders hun eigen strikte regels hebben over hoe hun media geconsumeerd mag worden. Wij autoriseren, onderschrijven of verlenen geen licenties voor openbare uitvoering of commercieel gebruik van content van derden.`
				},
				{
					title: "2. Integratie met Platforms van Derden (YouTube)",
					content: `Door CueVote te gebruiken, gaat u uitdrukkelijk akkoord met de <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Servicevoorwaarden</a>. Volgens de Servicevoorwaarden van YouTube zijn de video's alleen voor persoonlijk, niet-commercieel gebruik. U mag ze niet op een scherm voor publiek vertonen, bijvoorbeeld op een tv in een café. Een muzieklicentie verandert dat niet.<br /><br />Het is uitsluitend uw verantwoordelijkheid om ervoor te zorgen dat uw specifieke gebruik voldoet aan de YouTube TOS. CueVote biedt slechts de interface en aanvaardt geen aansprakelijkheid voor auteursrechtclaims, API-beperkingen of juridische acties die voortvloeien uit de manier waarop u het platform gebruikt.`
				},
				{
					title: "3. Programma's",
					content: `In privékanalen met YouTube kan de host een programma plannen: een lijst met links naar YouTube-video's die op een vast tijdstip speelt. Elke video speelt in de eigen speler van YouTube op elk apparaat dat hem afspeelt, net als elke andere video in CueVote. Een programma bevat links, geen mediabestanden; CueVote kopieert, bewaart of verspreidt de video's niet.<br /><br />De host kiest de video's en het tijdstip van een programma en is als enige verantwoordelijk voor die keuze, ook voor de naleving van de Servicevoorwaarden van YouTube en de toepasselijke wetgeving. CueVote stelt geen programma's samen en voegt er niets aan toe.<br /><br />Een programma is alleen voor mensen die u kent, zoals familie, vrienden of de leden van uw eigen vereniging of klas. Deel de link van het kanaal, en het wachtwoord als er een is, alleen met hen. Zet ze niet openbaar online. In sommige landen kan een programma op een vast tijdstip voor het algemene publiek als omroepdienst gelden. Dan kan toestemming of een melding bij de toezichthouder nodig zijn.<br /><br />Alles in deze voorwaarden geldt ook voor programma's. In het bijzonder:`,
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
						"U gaat ermee akkoord het platform niet te misbruiken, gebruikers lastig te vallen of te proberen onze code te reverse-engineeren."
					]
				},
				{
					title: "6. Disclaimer & Aansprakelijkheid",
					content: `De dienst wordt geleverd "zoals deze is". CueVote wijst alle garanties af. Voor zover toegestaan door de Nederlandse wet, zijn wij niet aansprakelijk voor enige indirecte schade die voortvloeit uit uw gebruik van de dienst.`
				},
				{
					title: "7. Google Privacybeleid",
					content: `Aangezien wij gebruikmaken van YouTube API Services, erkent u dat door het gebruik van die diensten uw gegevens kunnen worden verwerkt in overeenstemming met het <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>.`
				},
				{
					title: "8. Toepasselijk Recht",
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
						{ title: "Google Accountinformatie", text: "Wanneer u inlogt via Google, verifiëren wij uw identiteit en slaan uw e-mail, naam en avatar-URL op om uw profiel in kamers weer te geven. Anderen zien uw naam in kanalen, nooit uw e-mailadres. Wij gebruiken dat adres om uw account te vinden als u contact opneemt, en om u over uw account te schrijven, bijvoorbeeld als wij iets verwijderen of uw account beperken. Bewaartermijn: gegevens worden bewaard totdat u uw account verwijdert; wij voeren geen geautomatiseerde verwijdering uit op basis van inactiviteit. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Deelnemen als gast", text: "U kunt zonder account stemmen en nummers voorstellen. Uw browser krijgt dan van onze server een willekeurige gast-ID en bewaart die in de lokale opslag, zodat elke stem één keer telt en na een nieuwe verbinding van u blijft. Anderen in het kanaal zien uw voorstellen als “Gast” met een code van vier tekens die van deze ID is afgeleid. De ID is niet gekoppeld aan uw naam, e-mailadres of Google-account. Als u later inlogt, gaan uw stemmen en voorstellen als gast over naar uw account. Bewaartermijn: de ID blijft in uw browser tot u de sitegegevens wist. Op onze server wordt hij alleen opgeslagen samen met de wachtrij van een kanaal, tot het nummer is afgespeeld of verwijderd; samen met een voorstel dat op goedkeuring wacht, tot de eigenaar van het kanaal het heeft goedgekeurd of afgewezen, maar niet langer dan 28 dagen; en in back-ups, tot 14 dagen. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Kanalen en voorstellen", text: "Een kanaal slaat zijn naam en instellingen op, en de account-ID en naam van de eigenaar. De lobby toont openbare kanalen en kanalen met een wachtwoord. Iedereen ziet, ook zonder account: de naam van het kanaal, de regel “Host” met de naam van het account van de eigenaar als de eigenaar die toont, hoeveel apparaten verbonden zijn en of het kanaal actief is. Bij openbare YouTube-kanalen ziet iedereen ook de video die nu loopt of het laatst liep, maximaal 28 dagen lang. Bij een nummer in de wachtrij en bij een voorstel dat op goedkeuring wacht, wordt opgeslagen wie het heeft voorgesteld: de account- of gast-ID en de getoonde naam. Iedereen in het kanaal ziet die naam in de wachtrij en, zodra het nummer is afgespeeld, in de bibliotheek; een voorstel dat wacht, is alleen te zien voor de eigenaar van het kanaal. Het kanaal bewaart ook welke video's de eigenaar heeft goedgekeurd of geblokkeerd, zonder naam. Bewaartermijn: een nummer in de wachtrij tot het is afgespeeld of verwijderd; wie een nummer in de bibliotheek heeft voorgesteld, tot het kanaal enkele minuten leeg is; een voorstel dat wacht, tot de eigenaar erover heeft beslist, maar niet langer dan 28 dagen; de rest tot het kanaal wordt verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Gebruiksstatistieken", text: "Wij bewaren welke video's in welk kanaal zijn afgespeeld. De Auto-DJ en de bibliotheek van dat kanaal gebruiken dit. Stemmen worden samen met de wachtrij van het kanaal opgeslagen, zodat een herstart van de server ze niet verliest, en worden verwijderd zodra het nummer is afgespeeld of verwijderd. Deze gegevens zijn intern voor CueVote. Bewaartermijn: kamergeschiedenis wordt bewaard zolang de bijbehorende kamer bestaat; kamers met een lege geschiedenis worden automatisch verwijderd als ze 7 dagen niet zijn gebruikt. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						{ title: "YouTube API Gegevens", text: "Wanneer u zoekt of nummers afspeelt, sturen wij verzoeken naar de API van YouTube. YouTube kan gegevens verzamelen over uw kijkgedrag via hun embedded speler. Bewaartermijn: gecachte videometadata (titels, thumbnails, duur) wordt na 28 dagen gewist; zoek- en gerelateerde-video-caches worden na 28 dagen verwijderd. Video-ID's kunnen worden bewaard als onderdeel van de kamergeschiedenis en van de lijsten met goedgekeurde en geblokkeerde video's van een kanaal. Rechtsgrond: Overeenkomst/Toestemming (via uw gebruik van YouTube)." },
						{ title: "Programma's", text: "Wanneer de host van een privékanaal met YouTube een programma plant, slaan wij de titel, de starttijd en de lijst met videolinks met hun begin- en eindpunten op bij het kanaal. Om te controleren of elke video in het land van de host mag spelen, slaan wij ook het land op dat Cloudflare afleidt uit de verbinding van de host (een code van twee letters); deelnemers ontvangen deze code niet. Vóór de start, en wanneer het kanaal opnieuw laadt, vraagt onze server de API van YouTube naar de video's, zoals hierboven beschreven. Bewaartermijn: de landcode tot 28 dagen na de start van het programma; het programma totdat de host het verwijdert of een nieuw programma plant, of totdat het kanaal wordt verwijderd. Een ongebruikt kanaal met een programma wordt op zijn vroegst 28 dagen na de start van het programma verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG)." },
						{ title: "Apple Music-kanalen", text: "In Apple Music-kanalen zoekt onze server voorstellen op in de catalogus van Apple: Apple ontvangt de zoekterm of link en het land van de host, niet uw IP-adres. Als gast laadt u niets van Apple totdat u in het kanaal albumhoezen en voorbeelden aanzet. Vanaf dat moment laadt uw browser albumhoezen en, wanneer u een voorbeeld afspeelt, de MusicKit-speler van Apple en het voorbeeld rechtstreeks van de servers van Apple, waardoor Apple uw IP-adres en browsergegevens ontvangt. De browser van de host laadt albumhoezen en de MusicKit-speler van Apple zonder aparte toestemming, omdat de host met het aanmaken van het kanaal voor Apple Music heeft gekozen: de host logt in bij Apple Music op een eigen pagina van Apple, Apple bewaart een inlogtoken in de browser van de host en Apple verwerkt wat de host afspeelt. Wij slaan het Apple Music-land van de host (een code van twee letters) op bij het kanaal: het land van het Apple-account van de host zodra diens speler verbonden is, tot dan het land dat Cloudflare afleidt uit de verbinding van de eigenaar. De browsers van deelnemers ontvangen deze code, zodat voorbeelden uit dezelfde catalogus komen als de muziek van de host. Ook slaan wij track-ID's, titels en links naar albumhoezen op in de wachtrij en geschiedenis, zoals bij elk ander nummer. Bewaartermijn: de landcode tot het kanaal wordt verwijderd; gecachte trackmetadata wordt na 28 dagen gewist, zoals bij YouTube. Rechtsgrond: Toestemming (Art. 6.1.a AVG) voor het laden van inhoud van Apple als gast; Overeenkomst (Art. 6.1.b AVG) voor het afspelen door de host en het opzoeken van voorstellen." },
						{ title: "Verbind je AI", text: "U kunt een AI-assistent van uw keuze op CueVote voor u laten handelen. Die kan kanalen bekijken en betreden, nummers voorstellen en stemmen, en in uw eigen kanalen nummers overslaan en pauzeren. Om hem te verbinden, logt u in op onze pagina “Verbind je AI” en keurt u de assistent goed. Hij krijgt dan twee sleutels voor uw account: een toegangssleutel die 1 uur werkt en een verlengsleutel die 30 dagen werkt. Met de verlengsleutel krijgt hij twee nieuwe sleutels; de toegang blijft dus bestaan zolang de assistent hem minstens eens in de 30 dagen verlengt. U beëindigt de verbinding in uw assistent. Onze server bewaart de sleutels alleen in het geheugen; na een herstart zijn ze ongeldig. Zonder uw account doen ze niets; opent u met hetzelfde Google-account opnieuw een account, dan werkt een nog geldige sleutel daarvoor. Om voor u te handelen, opent onze server sessies voor uw account. Elke sessie werkt 1 uur en wordt in onze database opgeslagen, net als wanneer u zelf inlogt; verlopen sessies worden eenmaal per dag verwijderd. Een logboek legt de stappen van het verbinden vast en wat de assistent voor u doet: het tijdstip, uw account-ID, het kanaal, de link of zoektekst van een nummer dat hij voorstelt, de stem die hij geeft, en dat hij een nummer overslaat of pauzeert. Alleen wij kunnen het logboek lezen. Wat de assistent doet met wat hij op CueVote leest, bepalen u en zijn aanbieder. Doel: doen wat u uw assistent vraagt, en misbruik vinden en stoppen. Bewaartermijn: sleutels en sessies zoals hierboven; het logboek heeft een vaste grootte, en als het vol is, worden de oudste regels het eerst verwijderd. Rechtsgrond: Overeenkomst (Art. 6.1.b AVG); voor het logboek gerechtvaardigd belang (Art. 6.1.f AVG)." },
						{ title: "Serverlogs & Beveiliging", text: "Om de stabiliteit en veiligheid van onze dienst te garanderen (bijv. verdediging tegen DDoS-aanvallen), verwerken wij technische verbindingsgegevens (IP-adres en tijdstempel). Deze verbindingsgegevens worden eerst door onze CDN-provider (Cloudflare) verwerkt aan de rand van het netwerk voor beveiligings- en routeringsdoeleinden voordat ze onze servers bereiken. Onze server houdt ook een eigen logboek bij: welk kanaal een verbinding opent, een willekeurige ID van het browsertabblad, zoekwoorden, videotitels, kanaalnamen en fouten. Bewaartermijn: de toegangslogs van de webserver (nginx) en ons eigen logboek worden allebei ongeveer 14 dagen bewaard. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." },
						...(legalProfile.phone ? [{ title: "Telefoongesprekken", text: `Als u ons belt, neemt een automatische assistent op en noteert uw bericht. In de <a href="https://zienert.nl/legal" target="_blank" rel="noopener noreferrer">privacyverklaring van de telefoonlijn</a> staat wat er met uw nummer en uw bericht gebeurt, wie ze ontvangt en hoe lang ze worden bewaard. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG).` }] : []),
						{ title: "Database Back-ups", text: "Wij maken dagelijks geautomatiseerde snapshots van onze database ter bescherming tegen gegevensverlies. Back-ups worden opgeslagen op dezelfde EU-server als de applicatie, en eenmaal per week wordt een versleutelde kopie van de server bij onze hostingprovider opgeslagen in een apart EU-datacenter (Frankrijk). Back-ups bevatten alle hierboven beschreven gegevens (inclusief uw Google-accountinformatie en kamergeschiedenis). Bewaartermijn: dagelijkse snapshots worden automatisch na 7 dagen verwijderd; de wekelijkse kopie wordt elke week vervangen, zodat gegevens die op de server zijn verwijderd binnen 14 dagen uit alle back-ups verdwenen zijn. Rechtsgrond: Gerechtvaardigd Belang (Art. 6.1.f AVG)." }
					]
				},
				{
					title: "3. Derde Verwerkers",
					content: `Wij schakelen vertrouwde derden in om onze infrastructuur te beheren. Wij zorgen ervoor dat zij AVG-compliant zijn.`,
					listSimple: [
						`<strong>Google/YouTube</strong> (Auth & Content API; Gmail-postvak voor e-mail aan ons domein) - VS. <br /><span class="text-sm">E-mail die naar adressen op ons domein wordt verzonden, wordt uiteindelijk bezorgd in een Google (Gmail) postvak, waar wij deze lezen en beantwoorden. Google kan gegevens in de Verenigde Staten verwerken. De Europese Commissie heeft besloten dat bedrijven met een certificering onder het EU-US Data Privacy Framework gegevens passend beschermen (Besluit (EU) 2023/1795). Google LLC is gecertificeerd. Zie <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacybeleid</a>.</span>`,
						`<strong>Apple</strong> (Apple Music-catalogus-API, MusicKit-speler, albumhoezen en voorbeelden; alleen in Apple Music-kanalen) - Ierland (Apple Distribution International Ltd.) en VS (Apple Inc.). <br /><span class="text-sm">Apple levert Apple Music als zelfstandige verwerkingsverantwoordelijke. Zie <a href="https://www.apple.com/legal/privacy/" target="_blank" rel="noopener noreferrer">Apple Privacybeleid</a>.</span>`,
						`<strong>Cloudflare, Inc.</strong> (CDN, Reverse Proxy, DDoS-bescherming, Web Analytics, Email Routing) - VS. <br /><span class="text-sm">Al het verkeer naar cuevote.com wordt via het wereldwijde netwerk van Cloudflare geleid voor beveiliging, prestaties en privacyvriendelijke analyses. Daarnaast wordt e-mail die naar adressen op ons domein wordt verzonden (bijv. privacy@cuevote.com) ontvangen en door Cloudflare Email Routing doorgestuurd naar onze e-mailprovider (zie hieronder); e-mailinhoud wordt uitsluitend voor bezorgingsdoeleinden verwerkt en niet permanent door Cloudflare opgeslagen. Cloudflare is gecertificeerd onder het EU-US Data Privacy Framework. Zie <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare Privacybeleid</a>.</span>`,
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
					content: `Wij bewaren in uw browser alleen wat nodig is voor de dienst: uw inlogtoken, of uw gast-ID als u zonder account meedoet; uw taal; een willekeurige ID van het browsertabblad; het wachtwoord van het kanaal waarin u bent, totdat u het verlaat of het tabblad sluit; een notitie dat u een melding hebt gesloten; en uw toestemmingskeuzes, die apart worden bewaard voor YouTube- en voor Apple Music-kanalen. Onze CDN-provider Cloudflare kan het essentiële <code>__cf_bm</code> cookie (30 minuten levensduur) plaatsen voor bot-mitigatiedoeleinden; dit cookie slaat geen persoonlijke gegevens op en wordt geclassificeerd als strikt noodzakelijk. Wij gebruiken geen tracking cookies van derden voor advertenties op ons eigen domein, hoewel embeds van derden (YouTube) hun eigen cookies kunnen plaatsen. In Apple Music-kanalen bewaart MusicKit van Apple het Apple Music-inlogtoken van de host in de browseropslag van de host, en een speler-ID in de browseropslag van iedereen die een voorbeeld afspeelt.`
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
                    <strong>Back-ups:</strong> Dagelijkse database-back-ups blijven op dezelfde server en worden na 7 dagen verwijderd; een versleutelde wekelijkse kopie wordt in een apart EU-datacenter bewaard en elke week vervangen.`
				},
				{
					title: "7. Melding van Datalekken",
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
	nl: nlContent,
	de: withEnglishContent(enContent, {
		title: "Transparenz & Vertrauen",
		subtitle: "Wir glauben an offene Kommunikation. Hier finden Sie alles, was Sie darüber wissen müssen, wie wir arbeiten, Ihre Daten schützen und Ihre Rechte respektieren.",
		back: "Zurück",
		center: "Rechtszentrum",
		lastUpdated: "Zuletzt aktualisiert",
		disclaimer: "Hinweis: Diese Bedingungen sind nur in englischer Sprache verfügbar. Die englische Version ist allein rechtlich bindend."
	}),
	fr: withEnglishContent(enContent, {
		title: "Transparence & Confiance",
		subtitle: "Nous croyons en une communication ouverte. Voici tout ce que vous devez savoir sur notre fonctionnement, la protection de vos données et le respect de vos droits.",
		back: "Retour",
		center: "Centre Juridique",
		lastUpdated: "Dernière mise à jour",
		disclaimer: "Note : Ces conditions sont uniquement disponibles en anglais. La version anglaise est la seule juridiquement contraignante."
	}),
	es: withEnglishContent(enContent, {
		title: "Transparencia y Confianza",
		subtitle: "Creemos en la comunicación abierta. Aquí tienes todo lo que necesitas saber sobre cómo operamos, protegemos tus datos y respetamos tus derechos.",
		back: "Atrás",
		center: "Centro Legal",
		lastUpdated: "Última actualización",
		disclaimer: "Nota: Estos términos solo están disponibles en inglés. La versión en inglés es la única legalmente vinculante."
	}),
	it: withEnglishContent(enContent, {
		title: "Trasparenza e Fiducia",
		subtitle: "Crediamo nella comunicazione aperta. Ecco tutto ciò che devi sapere su come operiamo, proteggiamo i tuoi dati e rispettiamo i tuoi diritti.",
		back: "Indietro",
		center: "Centro Legale",
		lastUpdated: "Ultimo aggiornamento",
		disclaimer: "Nota: Questi termini sono disponibili solo in inglese. La versione inglese è l'unica giuridicamente vincolante."
	}),
	pt: withEnglishContent(enContent, {
		title: "Transparência e Confiança",
		subtitle: "Acreditamos na comunicação aberta. Aqui está tudo o que você precisa saber sobre como operamos, protegemos seus dados e respeitamos seus direitos.",
		back: "Voltar",
		center: "Centro Legal",
		lastUpdated: "Última atualização",
		disclaimer: "Nota: Estes termos estão disponíveis apenas em inglês. A versão em inglês é a única legalmente vinculativa."
	}),
	'zh-CN': withEnglishContent(enContent, {
		title: "透明度与信任",
		subtitle: "我们相信开放的沟通。这里有您需要了解的关于我们要如何运作、保护您的数据以及尊重您的权利的所有信息。",
		back: "返回",
		center: "法律中心",
		lastUpdated: "最后更新",
		disclaimer: "注意：这些条款仅提供英文版本。英文版本具有唯一法律约束力。"
	}),
	'zh-TW': withEnglishContent(enContent, {
		title: "透明度與信任",
		subtitle: "我們相信開放的溝通。這裡有您需要了解的關於我們要如何運作、保護您的數據以及尊重您的權利的所有信息。",
		back: "返回",
		center: "法律中心",
		lastUpdated: "最後更新",
		disclaimer: "注意：這些條款僅提供英文版本。英文版本具有唯一法律約束力。"
	}),
	ja: withEnglishContent(enContent, {
		title: "透明性と信頼",
		subtitle: "私たちはオープンなコミュニケーションを信じています。私たちがどのように運営し、データを保護し、権利を尊重しているかについて知っておくべきすべての情報がここにあります。",
		back: "戻る",
		center: "法務センター",
		lastUpdated: "最終更新",
		disclaimer: "注：これらの条件は英語でのみ利用可能です。英語版のみが法的拘束力を持ちます。"
	}),
	ko: withEnglishContent(enContent, {
		title: "투명성 및 신뢰",
		subtitle: "우리는 열린 소통을 믿습니다. 우리가 운영하는 방식, 데이터를 보호하는 방식, 그리고 귀하의 권리를 존중하는 방식에 대해 알아야 할 모든 것이 여기에 있습니다.",
		back: "뒤로",
		center: "법률 센터",
		lastUpdated: "마지막 업데이트",
		disclaimer: "참고: 이 약관은 영어로만 제공됩니다. 영어 버전만이 법적 구속력이 있습니다."
	})
};
