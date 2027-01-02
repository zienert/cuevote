#!/usr/bin/env node
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Generate NOTICES.md in the repo root from `license-checker` output for
// cuevote-client, cuevote-server and cuevote-mcp, and from the libraries named
// in the Android app's build.gradle. Runs license-checker via npx so no
// pre-installation is required.
//
// Re-run with: node scripts/build-notices.mjs

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const PROJECTS = [
	{
		heading: 'Frontend (`cuevote-client`)',
		dir: join(ROOT, 'cuevote-client'),
		selfPackages: ['cuevote-client'],
	},
	{
		heading: 'Backend (`cuevote-server`)',
		dir: join(ROOT, 'cuevote-server'),
		selfPackages: ['cuevote-server'],
	},
	{
		heading: 'AI connection (`cuevote-mcp`)',
		dir: join(ROOT, 'cuevote-mcp'),
		selfPackages: ['cuevote-mcp'],
	},
];

// The Android app. Gradle keeps no list of licenses, so they stand here, by
// what the libraries' own project files name; a library without one stops the
// script.
const ANDROID_GRADLE = join(ROOT, 'android-app/app/build.gradle');
const ANDROID_LICENSES = [
	{ of: /^androidx\.(\w+)/, license: 'Apache-2.0', publisher: 'The Android Open Source Project', repository: 'https://developer.android.com/jetpack/androidx/releases/$1' },
	{ of: /^com\.google\.android\.material:/, license: 'Apache-2.0', publisher: 'Google LLC', repository: 'https://github.com/material-components/material-components-android' },
	{ of: /^com\.google\.zxing:/, license: 'Apache-2.0', publisher: 'ZXing authors', repository: 'https://github.com/zxing/zxing' },
	{ of: /^com\.journeyapps:zxing-android-embedded:/, license: 'Apache-2.0', publisher: 'ZXing authors, Journey Mobile', repository: 'https://github.com/journeyapps/zxing-android-embedded' },
	{ of: /^com\.google\.android\.(gms|libraries\.identity\.googleid):/, license: '[Android Software Development Kit License](https://developer.android.com/studio/terms.html)', publisher: 'Google LLC' },
];

// For a package that names the MIT license but ships no license file.
const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

// In a license file: who holds the copyright. The rest is the license text,
// which many packages share. The form that the Apache License offers others to
// fill in names nobody.
const COPYRIGHT_LINE = /^\W*(copyright\b(?!\s+(holders?|notice|owner|license|statement|law|and)\b)|\(c\)\s*\d{4}|©)/i;
const EMPTY_FORM = /[[{](yyyy|name of copyright owner)[\]}]/i;

const DUAL_LICENSE_CHOICES = {
	'(BSD-2-Clause OR MIT OR Apache-2.0)': 'MIT',
	'(MIT OR WTFPL)': 'MIT',
	'(MPL-2.0 OR Apache-2.0)': 'Apache-2.0',
};

function runLicenseChecker(dir) {
	const out = execFileSync(
		'npx',
		['--yes', 'license-checker', '--production', '--excludePrivatePackages', '--json'],
		{ cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
	);
	return JSON.parse(out);
}

function getDirectDeps(dir) {
	const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	return new Set(Object.keys(pkg.dependencies || {}));
}

function parsePackageKey(key) {
	const at = key.lastIndexOf('@');
	return { name: key.slice(0, at), version: key.slice(at + 1) };
}

function effectiveLicense(raw) {
	if (raw in DUAL_LICENSE_CHOICES) return DUAL_LICENSE_CHOICES[raw];
	if (Array.isArray(raw)) return raw[0];
	return raw;
}

/** The copyright lines and the license text of a package, from the file it ships. */
function readLicense({ name, version, license, publisher, path, licenseFile }) {
	const files = readdirSync(path).filter((file) => /^(licen[cs]e|copying)/i.test(file));
	// Of several, the one of the license we use it under.
	const own = files.find((file) => file.toLowerCase().includes(license.toLowerCase().split('-')[0])) ?? files[0];
	const file = files.length > 1 || !licenseFile ? own && join(path, own) : licenseFile;
	if (!file || !/licen[cs]e|copying/i.test(file.slice(path.length))) {
		if (license !== 'MIT' || !publisher) throw new Error(`${name}@${version} (${license}) ships no license file`);
		return { copyright: [`Copyright (c) ${publisher}`], text: MIT_TEXT };
	}
	const lines = readFileSync(file, 'utf8').replace(/\r/g, '').split('\n');
	const isCopyright = (line) => COPYRIGHT_LINE.test(line) && !EMPTY_FORM.test(line);
	return {
		copyright: lines.filter(isCopyright).map((line) => line.trim()),
		text: lines.filter((line) => !isCopyright(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim(),
	};
}

function escapeCell(s) {
	return String(s ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function row(pkg) {
	const repo = pkg.repository ? `[source](${pkg.repository})` : '—';
	return `| ${escapeCell(pkg.name)} | ${escapeCell(pkg.version)} | ${escapeCell(pkg.license)} | ${escapeCell(pkg.publisher)} | ${repo} |`;
}

function buildProjectSection(project) {
	const direct = getDirectDeps(project.dir);
	const raw = runLicenseChecker(project.dir);
	const entries = [];
	for (const [key, info] of Object.entries(raw)) {
		const { name, version } = parsePackageKey(key);
		if (project.selfPackages.includes(name)) continue;
		entries.push({
			name,
			version,
			license: effectiveLicense(info.licenses),
			rawLicense: info.licenses,
			publisher: info.publisher,
			repository: info.repository,
			path: info.path,
			licenseFile: info.licenseFile,
			isDirect: direct.has(name),
		});
	}
	entries.sort((a, b) => a.name.localeCompare(b.name));

	const directEntries = entries.filter((e) => e.isDirect);
	const transitiveEntries = entries.filter((e) => !e.isDirect);

	const header = `| Package | Version | License | Author | Source |
| --- | --- | --- | --- | --- |`;

	const sections = [`## ${project.heading}`, ''];

	sections.push(`### Direct dependencies (${directEntries.length})`, '');
	sections.push(header);
	for (const e of directEntries) sections.push(row(e));
	sections.push('');

	if (transitiveEntries.length > 0) {
		sections.push(
			`### Transitive dependencies (${transitiveEntries.length})`,
			'',
			'<details><summary>Show transitive packages</summary>',
			'',
			header,
		);
		for (const e of transitiveEntries) sections.push(row(e));
		sections.push('', '</details>', '');
	}

	return { markdown: sections.join('\n'), entries };
}

function buildAndroidSection() {
	const libraries = [...readFileSync(ANDROID_GRADLE, 'utf8').matchAll(/^\s*implementation\s*\(?['"]([^'"]+)['"]/gm)]
		.map(([, coordinates]) => coordinates)
		.sort((a, b) => a.localeCompare(b));
	const rows = libraries.map((coordinates) => {
		const known = ANDROID_LICENSES.find(({ of }) => of.test(coordinates));
		if (!known) throw new Error(`${coordinates}: name its license in ANDROID_LICENSES`);
		const at = coordinates.lastIndexOf(':');
		const repository = known.repository?.replace('$1', known.of.exec(coordinates)[1]);
		return row({ ...known, repository, name: coordinates.slice(0, at), version: coordinates.slice(at + 1) });
	});
	return [
		'## Android app (`android-app`)',
		'',
		`### Direct dependencies (${rows.length})`,
		'',
		'These come on top of the web app, which the Android app shows. The text of the Apache License 2.0 stands below, with the packages that ship it.',
		'',
		'| Library | Version | License | Author | Source |\n| --- | --- | --- | --- | --- |',
		...rows,
		'',
	].join('\n');
}

// Each text once, with the packages that share it.
function buildLicenseTextsSection(allEntries) {
	const shared = new Map();
	for (const entry of new Map(allEntries.map((e) => [`${e.name}@${e.version}`, e])).values()) {
		const { copyright, text } = readLicense(entry);
		const key = text.replace(/\s+/g, ' ').toLowerCase();
		if (!shared.has(key)) shared.set(key, { license: entry.license, text, packages: [] });
		const who = copyright.join(' / ') || (/copyright \(c\)\s*(\d{4}|:)/i.test(text) ? 'the copyright lines stand in the license text' : `no copyright line of its own${entry.publisher ? `, by ${entry.publisher}` : ''}`);
		shared.get(key).packages.push(`${entry.name} ${entry.version}: ${who}`);
	}
	const groups = [...shared.values()].sort((a, b) => a.license.localeCompare(b.license) || b.packages.length - a.packages.length);
	const out = [
		'## Copyright Lines and License Texts',
		'',
		'From the license file that each package ships: its copyright lines, and once for all packages that share it, the text.',
		'',
	];
	for (const { license, text, packages } of groups) {
		const [first] = packages[0].split(': ');
		out.push(`### ${license}: ${first}${packages.length > 1 ? ` and ${packages.length - 1} more` : ''}`, '');
		out.push('~~~text', ...packages, '~~~', '', '<details><summary>License text</summary>', '', '~~~text', text, '~~~', '', '</details>', '');
	}
	return out.join('\n');
}

function buildDualLicenseNote(allEntries) {
	const duals = allEntries.filter((e) => e.rawLicense in DUAL_LICENSE_CHOICES);
	if (duals.length === 0) return '';
	const lines = ['## Notes on Dual-Licensed Packages', ''];
	lines.push(
		'The following packages offer a choice of licenses. CueVote elects the indicated license:',
		'',
	);
	// Once each, also when two of the projects use it.
	lines.push(...new Set(duals.map((e) => `- \`${e.name}@${e.version}\` — offered as \`${e.rawLicense}\`, used under **${e.license}**`)));
	lines.push('');
	return lines.join('\n');
}

// What is shown by permission of its owner instead of a license. No tool finds
// these, so they stand here.
const BRANDING = `## Third-Party Branding

The frontend shows YouTube's "Developed with YouTube" logo next to content from YouTube. The logo is not open source and is not covered by this project's license.

| File | Source | Fetched | Terms |
| --- | --- | --- | --- |
| \`cuevote-client/public/developed-with-youtube-sentence-case-light.png\` | <https://developers.google.com/static/youtube/images/developed-with-youtube-sentence-case-light.png> | 2027-01-01 | YouTube branding, used under the YouTube API Services Branding Guidelines, not covered by this project's license |

The file is YouTube's own, unchanged (SHA-256 \`b0a3ef7015b44b4ecb579248409a6435692d0e01848b8da35e1b6e0462548794\`).
`;

function main() {
	const today = new Date().toISOString().slice(0, 10);
	const all = [];
	const sections = [];
	for (const project of PROJECTS) {
		const { markdown, entries } = buildProjectSection(project);
		sections.push(markdown);
		all.push(...entries);
	}
	sections.push(buildAndroidSection());

	const head = `# Third-Party Notices

CueVote (the "Software") is licensed under the PolyForm Noncommercial License 1.0.0 — see [LICENSE](LICENSE).

The Software bundles or links to the open-source components listed below, each governed by its own license. Below the lists stand the copyright lines and the license texts that these licenses ask to keep, as each package ships them.

This file is generated from \`npx license-checker --production\`, the installed packages and the Android app's \`build.gradle\` by [\`scripts/build-notices.mjs\`](scripts/build-notices.mjs). Do not edit by hand — re-run the script after dependency changes.

_Last generated: ${today}_

---
`;

	const dualNote = buildDualLicenseNote(all);
	const licenseTexts = buildLicenseTextsSection(all);

	const md = [head, sections.join('\n---\n\n'), dualNote, BRANDING, '---\n', licenseTexts].filter(Boolean).join('\n');
	const outPath = join(ROOT, 'NOTICES.md');
	writeFileSync(outPath, md);
	console.log(`Wrote ${outPath} (${all.length} packages across ${PROJECTS.length} projects).`);
}

main();
