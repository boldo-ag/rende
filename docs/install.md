# Install the server

The server is the panel, the queue and the database. It does not render, so it needs no GPU.

## 1. Before you start

- **A Linux server.** Ubuntu 22.04 or 24.04 is a good choice. It needs x86-64, 4 GB of memory and 15 GB of free disk.
  To keep the scenes and frames on the server itself, get 100 GB or more.
- **An address**, such as `render.example.com`. In your DNS, create an **A record** that points to the IP of the server.
- **Ports 80 and 443 open** in the firewall of your cloud. They must be free: Rende brings its own web server.

If the files will stay on this server, create a second A record for the same IP: `files.render.example.com`.

## 2. Run the installer

```bash
wget -qO install.sh https://github.com/boldo-ag/rende/releases/latest/download/install.sh && sudo bash install.sh
```

It asks for:

| Question | What to answer |
| --- | --- |
| Install Docker now? | Yes, if the server does not have it |
| Address | `render.example.com` |
| Email for problems with the certificate | Your email, or nothing |
| Time zone | For the dates and reports, such as `Europe/Lisbon` |
| Where to keep the files | On this server, or on an S3 bucket (Cloudflare R2, AWS, Backblaze and others) |
| Keep the backups outside? | Yes, if you have a bucket. If the disk of the server dies, that is what saves you |

If it stops halfway, fix what it says and run it again. It remembers your answers.

## 3. Create the first account

The installer ends with a link. Open it and choose the name of your company, your email and a password. This is the
first admin. The link works once, for 7 days. For a new one:

```bash
sudo rende link
```

The panel then shows **Getting started**: the renderers, the first machine, the people and the first job. It stays on top of
**Jobs** until the four are done, and in the menu of your account.

## Take care of it

| Command | What it does |
| --- | --- |
| `sudo rende status` | Shows what is on, the version and the disk |
| `sudo rende update` | Installs the newest version. If it does not start, the old one comes back |
| `sudo rende backup` | Makes a copy of the database now |
| `sudo rende restore <file>` | Puts a copy back |
| `sudo rende logs app` | Shows what the panel is saying |

Rende also backs up the database every hour. A backup has the jobs, the people and the machines. It does **not** have
the scenes and frames, nor `/opt/rende/.env`. Keep a copy of that file in a safe place: it has your keys.

### Move to a new server

You need two files from the old server: a backup, from `sudo rende backup`, and `/opt/rende/.env`.

1. Point the address (and the `files.` one, if you have it) to the new server.
2. On the new server, put the old file at `/opt/rende/.env`. Then run the installer, and answer yes to use the answers
   from last time.
3. Do not create a new account. Run `sudo rende restore <the backup>`.

The people, the jobs and the machines come back, with the same passwords and tokens. If the files were on the old server,
the scenes and frames of the old jobs do not come: download what you need first.

## Extras

Add these lines to `/opt/rende/.env`, then run `sudo rende restart`:

- **Email** (invites, forgotten passwords, alerts): `SMTP_URL`, `EMAIL_FROM` and `ALERT_EMAILS`.
- **Cloud machines:** `MASSED_API_KEY` or `SHADEFORM_API_KEY`. For Cinema 4D on them, `MAXON_EMAIL` and
  `MAXON_PASSWORD` too.
- **Upscale:** `RENDE_UPSCALE=on`. Read the license note in the [README](../README.md) first.

[.env.example](../.env.example) explains each one.

## What leaves your server

Rende sends no usage data to us. It talks to the services you turn on, and to GitHub, Docker and the makers of the
renderers to download programs. Two details:

- The installer asks Cloudflare (`1.1.1.1`) for the public IP of the server, to check your address.
- The agent is built with Bun. If Bun itself crashes, on Windows or macOS, it may send a crash report to its makers.

Next: [add a machine](machines.md).
