// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Tests never reach the network (helpers/no-network.js).

require('./helpers/no-network');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

describe('tests and the network', () => {
  it('fetch fails as it does without a network, except for this computer', async () => {
    await assert.rejects(fetch('https://www.googleapis.com/youtube/v3/videos?id=x'), TypeError);
    await assert.rejects(fetch(new URL('http://127.0.0.1.example.com/')), TypeError);
    const server = http.createServer((req, res) => res.end('here')).listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text(), 'here');
    } finally {
      server.close();
    }
  });

  // A file that loads it later may already have kept the real fetch.
  it('every file that runs rooms loads it first', () => {
    for (const file of fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js'))) {
      const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
      if (source.includes("require('../Room')")) assert.match(source, /^(\/\/.*\n|\n)*require\('\.\/helpers\/no-network'\);\n/, file);
    }
  });
});
