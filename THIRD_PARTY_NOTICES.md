# Third-Party Notices

`xhs-publish-browser` is licensed under the [MIT License](LICENSE). Runtime packages are installed from npm according to `package-lock.json`; their source is not vendored in this repository.

## Direct runtime dependency

| Package | Version in 1.3.1 | License |
|---|---|---|
| `puppeteer-core` | 26.2.0 | Apache-2.0 |

`puppeteer-core` provides the Chrome DevTools Protocol client used to connect to the user's independent Chrome/Chromium instance.

## Transitive runtime packages

The lockfile resolves transitive packages under compatible permissive licenses, including Apache-2.0, MIT, ISC and BSD-3-Clause. At the 1.3.1 dependency audit, the resolved set included:

- Apache-2.0: `@puppeteer/browsers`, `chromium-bidi`, `puppeteer-core`, `webdriver-bidi-protocol`
- BSD-3-Clause: `devtools-protocol`
- ISC: `cliui`, `get-caller-file`, `y18n`, `yargs-parser`
- MIT: `ansi-regex`, `ansi-styles`, `emoji-regex`, `escalade`, `get-east-asian-width`, `mitt`, `modern-tar`, `string-width`, `strip-ansi`, `typed-query-selector`, `wrap-ansi`, `ws`, `yargs`, `zod`

Exact versions and integrity hashes are recorded in [package-lock.json](package-lock.json). Each installed package retains its own license file under `node_modules`; consult those files and the upstream repositories for the complete license text and notices.

This file is a summary for project users and is not a substitute for the dependency licenses themselves. Automated dependency updates should preserve license compatibility and be checked during release review.
