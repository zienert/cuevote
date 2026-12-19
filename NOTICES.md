# Third-Party Notices

CueVote (the "Software") is licensed under the PolyForm Noncommercial License 1.0.0 — see [LICENSE](LICENSE).

The Software bundles or links to the open-source components listed below, each governed by its own license. Where a license requires preservation of its copyright notice and permission text (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0), this file satisfies that requirement. The per-package "source" link points to the upstream repository where the original `LICENSE` file with the individual copyright line can be found.

This file is generated from `npx license-checker --production` by [`scripts/build-notices.mjs`](scripts/build-notices.mjs). Do not edit by hand — re-run the script after dependency changes.

_Last generated: 2026-12-13_

---

## Frontend (`cuevote-client`)

### Direct dependencies (9)

| Package | Version | License | Copyright | Source |
| --- | --- | --- | --- | --- |
| @react-oauth/google | 0.12.2 | MIT | Mo'men Sherif | [source](https://github.com/MomenSherif/react-oauth) |
| dompurify | 3.4.12 | (MPL-2.0 OR Apache-2.0) | Dr.-Ing. Mario Heiderich, Cure53 | [source](https://github.com/cure53/DOMPurify) |
| jwt-decode | 4.0.0 | MIT | Jose F. Romaniello | [source](https://github.com/auth0/jwt-decode) |
| lucide-react | 0.545.0 | ISC | Eric Fennis | [source](https://github.com/lucide-icons/lucide) |
| prop-types | 15.8.1 | MIT | — | [source](https://github.com/facebook/prop-types) |
| qrcode.react | 4.2.0 | ISC | Paul O’Shannessy | [source](https://github.com/zpao/qrcode.react) |
| react | 19.2.0 | MIT | — | [source](https://github.com/facebook/react) |
| react-dom | 19.2.0 | MIT | — | [source](https://github.com/facebook/react) |
| react-router-dom | 7.18.2 | MIT | Remix Software | [source](https://github.com/remix-run/react-router) |

### Transitive dependencies (9)

<details><summary>Show transitive packages</summary>

| Package | Version | License | Copyright | Source |
| --- | --- | --- | --- | --- |
| @types/trusted-types | 2.0.7 | MIT | — | [source](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| cookie | 1.1.1 | MIT | Roman Shtylman | [source](https://github.com/jshttp/cookie) |
| js-tokens | 4.0.0 | MIT | Simon Lydell | [source](https://github.com/lydell/js-tokens) |
| loose-envify | 1.4.0 | MIT | Andres Suarez | [source](https://github.com/zertosh/loose-envify) |
| object-assign | 4.1.1 | MIT | Sindre Sorhus | [source](https://github.com/sindresorhus/object-assign) |
| react-is | 16.13.1 | MIT | — | [source](https://github.com/facebook/react) |
| react-router | 7.18.2 | MIT | Remix Software | [source](https://github.com/remix-run/react-router) |
| scheduler | 0.27.0 | MIT | — | [source](https://github.com/facebook/react) |
| set-cookie-parser | 2.7.2 | MIT | Nathan Friedly | [source](https://github.com/nfriedly/set-cookie-parser) |

</details>

---

## Backend (`cuevote-server`)

### Direct dependencies (8)

| Package | Version | License | Copyright | Source |
| --- | --- | --- | --- | --- |
| bcryptjs | 3.0.3 | BSD-3-Clause | Daniel Wirtz | [source](https://github.com/dcodeIO/bcrypt.js) |
| better-sqlite3 | 12.6.2 | MIT | Joshua Wise | [source](https://github.com/WiseLibs/better-sqlite3) |
| dotenv | 17.2.3 | BSD-2-Clause | — | [source](https://github.com/motdotla/dotenv) |
| jose | 6.3.1 | MIT | Filip Skokan | [source](https://github.com/panva/jose) |
| pino | 10.3.1 | MIT | Matteo Collina | [source](https://github.com/pinojs/pino) |
| transliteration | 2.6.1 | MIT | — | [source](https://github.com/yf-hk/transliteration) |
| ws | 8.21.0 | MIT | Einar Otto Stangvik | [source](https://github.com/websockets/ws) |
| zod | 4.3.6 | MIT | Colin McDonnell | [source](https://github.com/colinhacks/zod) |

### Transitive dependencies (49)

<details><summary>Show transitive packages</summary>

| Package | Version | License | Copyright | Source |
| --- | --- | --- | --- | --- |
| @pinojs/redact | 0.4.0 | MIT | Matteo Collina | [source](https://github.com/pinojs/redact) |
| atomic-sleep | 1.0.0 | MIT | David Mark Clements | [source](https://github.com/davidmarkclements/atomic-sleep) |
| base64-js | 1.5.1 | MIT | T. Jameson Little | [source](https://github.com/beatgammit/base64-js) |
| bindings | 1.5.0 | MIT | Nathan Rajlich | [source](https://github.com/TooTallNate/node-bindings) |
| bl | 4.1.0 | MIT | — | [source](https://github.com/rvagg/bl) |
| buffer | 5.7.1 | MIT | Feross Aboukhadijeh | [source](https://github.com/feross/buffer) |
| chownr | 1.1.4 | ISC | Isaac Z. Schlueter | [source](https://github.com/isaacs/chownr) |
| decompress-response | 6.0.0 | MIT | Sindre Sorhus | [source](https://github.com/sindresorhus/decompress-response) |
| deep-extend | 0.6.0 | MIT | Viacheslav Lotsmanov | [source](https://github.com/unclechu/node-deep-extend) |
| detect-libc | 2.1.2 | Apache-2.0 | Lovell Fuller | [source](https://github.com/lovell/detect-libc) |
| end-of-stream | 1.4.5 | MIT | Mathias Buus | [source](https://github.com/mafintosh/end-of-stream) |
| expand-template | 2.0.3 | MIT | LM | [source](https://github.com/ralphtheninja/expand-template) |
| file-uri-to-path | 1.0.0 | MIT | Nathan Rajlich | [source](https://github.com/TooTallNate/file-uri-to-path) |
| fs-constants | 1.0.0 | MIT | Mathias Buus | [source](https://github.com/mafintosh/fs-constants) |
| github-from-package | 0.0.0 | MIT | James Halliday | [source](https://github.com/substack/github-from-package) |
| ieee754 | 1.2.1 | BSD-3-Clause | Feross Aboukhadijeh | [source](https://github.com/feross/ieee754) |
| inherits | 2.0.4 | ISC | — | [source](https://github.com/isaacs/inherits) |
| ini | 1.3.8 | ISC | Isaac Z. Schlueter | [source](https://github.com/isaacs/ini) |
| mimic-response | 3.1.0 | MIT | Sindre Sorhus | [source](https://github.com/sindresorhus/mimic-response) |
| minimist | 1.2.8 | MIT | James Halliday | [source](https://github.com/minimistjs/minimist) |
| mkdirp-classic | 0.5.3 | MIT | Mathias Buus | [source](https://github.com/mafintosh/mkdirp-classic) |
| napi-build-utils | 2.0.0 | MIT | Jim Schlight | [source](https://github.com/inspiredware/napi-build-utils) |
| node-abi | 3.85.0 | MIT | Lukas Geiger | [source](https://github.com/electron/node-abi) |
| on-exit-leak-free | 2.1.2 | MIT | Matteo Collina | [source](https://github.com/mcollina/on-exit-or-gc) |
| once | 1.4.0 | ISC | Isaac Z. Schlueter | [source](https://github.com/isaacs/once) |
| pino-abstract-transport | 3.0.0 | MIT | Matteo Collina | [source](https://github.com/pinojs/pino-abstract-transport) |
| pino-std-serializers | 7.1.0 | MIT | James Sumners | [source](https://github.com/pinojs/pino-std-serializers) |
| prebuild-install | 7.1.3 | MIT | Mathias Buus | [source](https://github.com/prebuild/prebuild-install) |
| process-warning | 5.0.0 | MIT | Tomas Della Vedova | [source](https://github.com/fastify/process-warning) |
| pump | 3.0.3 | MIT | Mathias Buus Madsen | [source](https://github.com/mafintosh/pump) |
| quick-format-unescaped | 4.0.4 | MIT | David Mark Clements | [source](https://github.com/davidmarkclements/quick-format) |
| rc | 1.2.8 | MIT | Dominic Tarr | [source](https://github.com/dominictarr/rc) |
| readable-stream | 3.6.2 | MIT | — | [source](https://github.com/nodejs/readable-stream) |
| real-require | 0.2.0 | MIT | Paolo Insogna | [source](https://github.com/pinojs/real-require) |
| safe-buffer | 5.2.1 | MIT | Feross Aboukhadijeh | [source](https://github.com/feross/safe-buffer) |
| safe-stable-stringify | 2.5.0 | MIT | Ruben Bridgewater | [source](https://github.com/BridgeAR/safe-stable-stringify) |
| semver | 7.7.3 | ISC | GitHub Inc. | [source](https://github.com/npm/node-semver) |
| simple-concat | 1.0.1 | MIT | Feross Aboukhadijeh | [source](https://github.com/feross/simple-concat) |
| simple-get | 4.0.1 | MIT | Feross Aboukhadijeh | [source](https://github.com/feross/simple-get) |
| sonic-boom | 4.2.1 | MIT | Matteo Collina | [source](https://github.com/pinojs/sonic-boom) |
| split2 | 4.2.0 | ISC | Matteo Collina | [source](https://github.com/mcollina/split2) |
| string_decoder | 1.3.0 | MIT | — | [source](https://github.com/nodejs/string_decoder) |
| strip-json-comments | 2.0.1 | MIT | Sindre Sorhus | [source](https://github.com/sindresorhus/strip-json-comments) |
| tar-fs | 2.1.4 | MIT | Mathias Buus | [source](https://github.com/mafintosh/tar-fs) |
| tar-stream | 2.2.0 | MIT | Mathias Buus | [source](https://github.com/mafintosh/tar-stream) |
| thread-stream | 4.0.0 | MIT | Matteo Collina | [source](https://github.com/mcollina/thread-stream) |
| tunnel-agent | 0.6.0 | Apache-2.0 | Mikeal Rogers | [source](https://github.com/mikeal/tunnel-agent) |
| util-deprecate | 1.0.2 | MIT | Nathan Rajlich | [source](https://github.com/TooTallNate/util-deprecate) |
| wrappy | 1.0.2 | ISC | Isaac Z. Schlueter | [source](https://github.com/npm/wrappy) |

</details>

## Notes on Dual-Licensed Packages

The following packages offer a choice of licenses. CueVote elects the indicated license:

- `expand-template@2.0.3` — offered as `(MIT OR WTFPL)`, used under **MIT**
- `rc@1.2.8` — offered as `(BSD-2-Clause OR MIT OR Apache-2.0)`, used under **MIT**

---
## License Texts

The following license texts apply to the components listed above. Each component remains under its own copyright; see the per-package source link for the original `LICENSE` file.

### (MPL-2.0 OR Apache-2.0)

_(license text not bundled — see the source link of the affected packages above)_

### Apache-2.0

Licensed under the Apache License, Version 2.0 (the "License"); you may not use these files except in compliance with the License. You may obtain a copy of the License at

    https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

### BSD-2-Clause

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### BSD-3-Clause

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### ISC

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

### MIT

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
