# Licenses of other people's software

Rende comes with software made by other people. When we build an image or an agent, `scripts/third-party-notices.ts` looks
at what is really inside and writes `THIRD-PARTY-NOTICES.txt`, with the text of each license. If one text is missing, the
build stops and shows the names.

Most packages bring their own license file. `extra/` has the texts of the ones that do not.

- `extra/sources.json` says, for each file: the address it came from, which packages it is for, and its SHA-256.
- Never edit these texts. The build checks the SHA-256.
- A file that nothing uses is not an error.

## Where they came from

| Files | From |
| --- | --- |
| `node.txt` | The `LICENSE` of Node.js, tag `v24.20.0` |
| `sharp-libvips.txt` | The source of each library inside sharp-libvips 1.3.5, at the version it uses |
| `npm/` | The repository of the project at the tag of the version, or its npm package. When there is no tag, the commit is in the address |
| `alpine/` | The repository of each program, at the version in Alpine 3.24 |
| `spdx/` | [spdx/license-list-data](https://github.com/spdx/license-list-data), tag `v3.28.0` |
| `bun-1.4.2/` | Tag `bun-v1.4.2` of Bun, and the source of each library, Rust crate and npm package inside it. The address is above each text. We wrote only `ABOUT.txt` |

A few packages say their license in `package.json` but never published its text: `@npmcli/agent`, `@prisma/dev`,
`@humanfs/types`, `language-subtag-registry`, `spdx-exceptions`, `spdx-license-ids`, `stable-hash`, `stackback`, `string-hash`
and `unistore`. For them we use the standard text from SPDX.

## When the build stops

1. Find the original license file in the repository of the package, at the tag of the version.
2. Save it in `extra/`, with no changes, and add a line to `extra/sources.json` (`shasum -a 256 <file>`).

Bun is different: its licenses belong to one version. When you change the version of Bun, read its `LICENSE.md` again, get the
texts again and make a new folder, `extra/bun-<version>`. Check the commits of WebKit and TinyCC in `scripts/build/deps/`.
