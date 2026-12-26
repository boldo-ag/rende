# Boldo Rende

A render farm you run yourself. Artists upload a scene in the browser, your machines render the frames, and the
frames show up on the page as each one finishes.

Made by [Boldo](#our-story), an advertising agency in São Paulo, Brazil.

- **Renderers:** Cinema 4D with Redshift and Blender with Cycles come ready. You can add others with a small text
  file, a [recipe](docs/renderers.md).
- **Machines:** your own computers (Linux or Windows, with NVIDIA GPUs) and, if you want, cloud machines that Rende
  turns on, sets up and shuts down (Massed Compute and Shadeform).
- **One server:** the panel, the queue and the database run on a small Linux server, with HTTPS.
- **Works with Claude:** Rende has an MCP server. Claude can follow jobs, pause them, and help you build a renderer.

## Install

You need a Linux server (x86-64, 4 GB of memory, 15 GB of free disk) and an address, such as `render.example.com`,
that points to it. On the server, run:

```bash
wget -qO install.sh https://github.com/boldo-ag/rende/releases/latest/download/install.sh && sudo bash install.sh
```

It asks a few questions, installs what is missing and gives you a link to create the first account. The whole path is
in [docs/install.md](docs/install.md).

Next: [add a machine](docs/machines.md).

## What Rende does not bring

Cinema 4D, Redshift and the Maxon App belong to Maxon. Rende downloads them from Maxon, and you need your own licenses
and must accept [their terms](https://www.maxon.net/en/legal/eula). Rende is not made or endorsed by Maxon, the Blender
Foundation, NVIDIA, Amazon Web Services, Massed Compute, Shadeform or Anthropic.

**Upscale is off by default.** It uses the [Remacri](https://openmodeldb.info/models/4x-Remacri) model, by foolhardy,
whose license ([CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)) does not allow commercial use.
Rende does not include the model and gives you no permission to use it: read its license before you set
`RENDE_UPSCALE=on` in `/opt/rende/.env`.

## Development

You need Node 24, Docker, and [Bun](https://bun.sh) to build the agent.

```bash
cp .env.example .env
docker compose -f docker/compose.dev.yml --env-file .env up -d
npm ci
npm run db:generate
npm run db:deploy
npm run dev:bucket
npm run dev
```

The panel opens at http://localhost:3005. `npm run dev:session` gives you a signed-in session, and `npm run fake-agent`
is a machine that renders nothing, to try the queue. Run `npm run check` and `npm run test:db` before you commit a change.
Ideas and bug reports are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

The screens are in English. The comments in the code are in Portuguese, the language of the people who wrote it.

| Folder | What is in it |
| --- | --- |
| `src/` | The panel and the API (Next.js); the rules are in `src/lib` |
| `worker/` | Deliveries, backups, alerts and cloud machines |
| `agent/` | The program that runs on each render machine |
| `recipes/` | The renderers that come with Rende |
| `server/` | The installer and the `rende` command |

## Our story

*[Leia em português](docs/historia.md)*

[Boldo](https://www.boldo.ag) is an advertising agency in São Paulo, Brazil. We work with strategy, creative and
technology, and some of our projects are in 3D. All of those go through a render farm. For four years we have been working
to make that farm simple, and to make it run on more than one operating system.

It started small, as a skin for Maxon's own Team Render Server. What we learned from it led to the next project, a
web-based system for AWS Thinkbox Deadline. After building both, we knew enough to make our own.

Boldo Rende is the best of those four years: our own render farm, simple and easy to install. It is also Boldo's first
contribution to the community.

It owes a lot to the designers who have worked at Boldo, and to the ones who are still here. They always told us what was
good and what could be better. Thank you all.

### Dedication

To my wife, Nathália Cantalejo.

I have lost count of the times she had barely woken up and I was already burying her in an avalanche of information:
every technical detail, every tiny decision, enough jargon to bore anyone. Even so, she has always supported me and
encouraged me to keep going.

And that is only the lightest example of what she has been through by my side to get Boldo to where it is today.

Without her, Boldo Rende would not exist, and Boldo would no longer be here.

Bruno Cavenaghi

## License

Copyright (c) 2026 Gipsy Lab Design e Comunicação Ltda (Boldo)

Rende is free software under the [GNU Affero General Public License, version 3 only](LICENSE) (AGPL-3.0-only). It comes
with no warranty. If you change Rende and let people use it over a network, you must offer those people the complete
source code of your version (`RENDE_SOURCE_URL` puts its address on the screens). If you give copies to others, you must
give them the source too.

The scripts that run inside Cinema 4D and Blender (`c4d/` and `blender/`) are under the MIT license. The Inter and Barlow
fonts are under the SIL Open Font License 1.1, and the icons come from [Lucide](https://lucide.dev/license) (ISC). The
licenses of everything else that comes inside a release are in its `THIRD-PARTY-NOTICES.txt`.

### The name and the icon

As sections 7(c) and 7(e) of the license allow, it gives no right to the trademarks.
"Boldo", "Boldo Rende", "Rende" and the "Re" icon belong to Boldo.

- You can say that your farm runs Rende.
- You can copy the icon files, unchanged, with an unchanged Rende, or with a version you changed only for your own use.
- If you publish a changed version, give it another name and another icon on the screens. Technical names, such as the
  `rende` command and the `RENDE_` settings, can stay.

The icon files are `public/brand/`, `src/app/icon.png`, `src/app/apple-icon.png` and `docs/design/rende.png`.

Found a security problem? See [SECURITY.md](SECURITY.md).
