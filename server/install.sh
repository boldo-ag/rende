#!/bin/bash
# Installs Rende, a render farm, on this Linux server.
#
#   wget -qO- https://github.com/{{REPO}}/releases/latest/download/install.sh | sudo bash
#
# It checks the server, asks a few questions, writes /opt/rende/.env (only root reads it) and turns Rende on.
# Running it again never breaks what is here: it offers the update. To install without questions, set the
# answers as variables (RENDE_DOMAIN, RENDE_STORAGE=local|s3, S3_*...) and add: bash -s -- --yes
#
# Tudo dentro de main(), chamada na última linha: o bash lê o script do cano aos poucos, e um comando que lê a entrada
# comeria o resto dele (o mesmo cuidado do install/linux). {{REPO}} e {{VERSION}} entram na montagem da versão.
main() {
set -E -o pipefail
umask 077
export DEBIAN_FRONTEND=noninteractive

VERSION="{{VERSION}}"
DOWNLOAD=${RENDE_DOWNLOAD:-https://github.com/{{REPO}}/releases}
DIR=${RENDE_HOME:-/opt/rende}
ASSUME_YES=0
CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --yes) ASSUME_YES=1 ;;
    --check) CHECK_ONLY=1 ;;
    *) echo "I do not know $arg. Options: --yes, --check"; exit 64 ;;
  esac
done

step() { printf '\n\033[36m== %s\033[0m\n' "$*"; }
say() { printf '  %s\n' "$*"; }
fail() { trap - ERR; printf '\n\033[31m  %s\033[0m\n' "$*"; exit 1; }
trap 'fail "The install stopped at line $LINENO. Run it again: it keeps your answers."' ERR

# As respostas vêm do teclado (/dev/tty): o script chega pelo cano.
ask() { # <variável> <pergunta> <padrão>
  local answer given
  eval "given=\${$1:-}"
  if [ "$ASSUME_YES" = 1 ]; then answer=${given:-$3}
  else read -r -p "  $2$([ -n "$3" ] && printf ' [%s]' "$3"): " answer </dev/tty || fail "This needs a keyboard. Without one, use --yes."; answer=${answer:-$3}
  fi
  answer=$(printf '%s' "$answer" | tr -d '\r' | sed 's/^ *//; s/ *$//')
  eval "$1=\$answer"
}
ask_secret() { # <variável> <pergunta>
  local answer
  [ "$ASSUME_YES" = 1 ] && return 0
  read -r -s -p "  $2: " answer </dev/tty || fail "This needs a keyboard. Without one, use --yes."
  echo
  answer=$(printf '%s' "$answer" | tr -d ' \r\n')
  eval "$1=\$answer"
}
yes_to() { # <pergunta> <padrão y|n>
  local answer
  [ "$ASSUME_YES" = 1 ] && { [ "$2" = y ]; return; }
  read -r -p "  $1 $([ "$2" = y ] && echo '(Y/n)' || echo '(y/N)') " answer </dev/tty || return 1
  case "${answer:-$2}" in y|Y|yes|Yes) return 0 ;; *) return 1 ;; esac
}
random() { head -c "$1" /dev/urandom | od -An -v -tx1 | tr -d ' \n'; }
fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -m 600 "$1" -o "$2"; else wget -q -T 60 -t 3 "$1" -O "$2"; fi
}

[ "$(id -u)" = 0 ] || fail "Run it with sudo."

# ── Já está instalado? ──────────────────────────────────────────────────────
if [ -f "$DIR/.installed" ] && [ "$CHECK_ONLY" = 0 ]; then
  step "Rende $(cat "$DIR/VERSION") is already in $DIR"
  if yes_to "Look for a new version now?" y; then exec "$DIR/rende" update; fi
  say "Nothing changed. To see how it is: rende status"
  exit 0
fi

# ── 1. O servidor ───────────────────────────────────────────────────────────
step "This server"
PROBLEMS=0
problem() { PROBLEMS=$((PROBLEMS + 1)); printf '\033[31m  - %s\033[0m\n' "$*"; }
if [ "$(uname -s)" != Linux ] || [ "$(uname -m)" != x86_64 ]; then
  [ "${RENDE_ANY_CPU:-}" = 1 ] || problem "Rende needs Linux on an Intel or AMD processor (x64). This is $(uname -s) $(uname -m)."
fi
MEMORY_MB=$(awk '/^MemTotal:/ {print int($2 / 1024)}' "${RENDE_MEMINFO:-/proc/meminfo}")
[ "$MEMORY_MB" -ge 3500 ] || problem "It has ${MEMORY_MB} MB of memory, and Rende needs 4 GB. Get a bigger server."
mkdir -p "$DIR"
FREE_GB=$(df -Pk "$DIR" | awk 'NR==2 {print int($4 / 1048576)}')
[ "$FREE_GB" -ge 15 ] || problem "It has ${FREE_GB} GB free, and Rende needs at least 15 GB. Free some disk."
# Rodando de novo depois de uma instalação que parou no meio, quem usa as portas é o próprio Rende.
OURS=$(docker ps -q --filter label=com.docker.compose.project=rende --filter label=com.docker.compose.service=caddy 2>/dev/null || true)
for port in 80 443; do
  [ -z "$OURS" ] || break
  LISTENING=$(ss -H -ltnp "sport = :$port" 2>/dev/null)
  if [ -n "$LISTENING" ]; then
    # O nome do programa, que o `ss` conta ao root: `users:(("nginx",pid=1,fd=6))`.
    WHO=$(sed -n 's/.*users:(("\([^"]*\)".*/\1/p' <<< "$LISTENING" | sort -u | paste -sd ' ' -)
    problem "${WHO:-Something here} already uses the port $port. Stop it, or use a server only for Rende."
  fi
done
[ "$PROBLEMS" = 0 ] || fail "Fix the lines in red and run this again. Nothing was installed."
say "$((MEMORY_MB / 1024)) GB of memory, $FREE_GB GB of free disk, ports 80 and 443 are fine"
[ "$CHECK_ONLY" = 0 ] || exit 0

if ! docker compose version >/dev/null 2>&1; then
  say "Rende runs on Docker, and it is not here (or it is too old)."
  yes_to "Install Docker now, with the script from docker.com?" y || fail "Install Docker (https://docs.docker.com/engine/install/) and run this again."
  WORK=$(mktemp -d)
  fetch https://get.docker.com "$WORK/docker.sh" || fail "Could not download Docker. Check the internet of this server."
  sh "$WORK/docker.sh" >"$WORK/docker.log" 2>&1 </dev/null || { tail -20 "$WORK/docker.log"; fail "Docker did not install. The reason is above."; }
  rm -rf "$WORK"
fi
docker info >/dev/null 2>&1 || fail "Docker is here, but it does not answer. Start it (systemctl start docker) and run this again."
COMPOSE=$(docker compose version --short | tr -d v)
[ "$(printf '2.24.0\n%s\n' "$COMPOSE" | sort -V | head -1)" = 2.24.0 ] || fail "Docker Compose $COMPOSE is too old. Rende needs 2.24 or newer: update Docker and run this again."
say "Docker is ready"

# ── 2. As perguntas ─────────────────────────────────────────────────────────
cd "$DIR" || exit 1
setting() { [ -f .env ] || return 0; sed -n "s/^$1=//p" .env | tail -1 | sed "s/^'\(.*\)'\$/\1/"; }
if [ ! -f .env ] && docker volume inspect rende_pgdata >/dev/null 2>&1; then
  fail "There is a database of Rende here (the Docker volume rende_pgdata), but $DIR/.env, with its password, is gone. Put the .env back. To start from zero and LOSE that farm: docker volume rm rende_pgdata"
fi
KEEP=0
if [ -f .env ]; then
  step "An install from before did not finish"
  if yes_to "Use the answers from last time?" y; then KEEP=1; fi
fi

matches() { grep -Eq "$2" <<< "$1"; }
is_host() { matches "$1" '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$' && [ "${#1}" -le 240 ]; }
MY_IP=
my_ip() {
  local file
  [ -n "$MY_IP" ] && return 0
  file=$(mktemp)
  if fetch https://1.1.1.1/cdn-cgi/trace "$file" 2>/dev/null; then MY_IP=$(sed -n 's/^ip=//p' "$file"); fi
  rm -f "$file"
  [ -n "$MY_IP" ] || MY_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
}
# O endereço chega aqui? Sem isto, o certificado não sai, e o erro só apareceria muito depois.
points_here() {
  local found
  [ "${RENDE_SKIP_DNS:-}" = 1 ] && return 0
  my_ip
  found=$(getent ahosts "$1" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')
  case " $found" in *" $MY_IP "*) return 0 ;; esac
  if [ -z "$found" ]; then say "$1 does not exist yet. In your DNS, create an A record: $1 -> $MY_IP"
  else say "$1 goes to $found, and this server is $MY_IP. Fix the A record in your DNS (on Cloudflare, turn the orange cloud off)."; fi
  return 1
}
check_dns() {
  while ! points_here "$1"; do
    [ "$ASSUME_YES" = 1 ] && fail "The address does not come to this server."
    yes_to "Done? Check again (n goes on without it)" y || { say "Going on. The HTTPS only works once the address comes here."; return 0; }
  done
}
check_bucket_answers() { # <prefixo>
  local endpoint bucket id secret
  eval "endpoint=\${$1S3_ENDPOINT:-}; bucket=\${$1S3_BUCKET:-}; id=\${$1S3_ACCESS_KEY_ID:-}; secret=\${$1S3_SECRET_ACCESS_KEY:-}"
  case "$endpoint" in https://*) ;; *) say "The address of the bucket starts with https://"; return 1 ;; esac
  [ -n "$bucket" ] && [ -n "$id" ] && [ -n "$secret" ] || { say "The name of the bucket and the two keys are needed."; return 1; }
  # O .env guarda cada valor entre aspas simples, numa linha só.
  case "$endpoint$bucket$id$secret" in *"'"*|*' '*) say "Those answers have a space or a quote in them."; return 1 ;; esac
}
ask_bucket() { # <prefixo>
  say "Use an EMPTY bucket, only for Rende: it deletes everything there older than 30 days."
  say "The address is like https://<account>.r2.cloudflarestorage.com or https://s3.us-east-1.amazonaws.com"
  while true; do
    ask "$1S3_ENDPOINT" "Address of the S3" ""
    ask "$1S3_REGION" "Region (auto on Cloudflare R2)" auto
    ask "$1S3_BUCKET" "Name of the bucket" ""
    ask "$1S3_ACCESS_KEY_ID" "Access key ID" ""
    ask_secret "$1S3_SECRET_ACCESS_KEY" "Secret access key (it will not show)"
    check_bucket_answers "$1" && break
    [ "$ASSUME_YES" = 1 ] && fail "The answers of the bucket are not right."
  done
}

if [ "$KEEP" = 0 ]; then
  step "Your farm"
  say "The address people will open, like render.yourcompany.com. It must already point to this server."
  while true; do
    ask RENDE_DOMAIN "Address" ""
    RENDE_DOMAIN=$(printf '%s' "$RENDE_DOMAIN" | tr 'A-Z' 'a-z' | sed 's#^https\{0,1\}://##; s#/.*$##')
    is_host "$RENDE_DOMAIN" && break
    say "That is not an address like render.yourcompany.com."
    [ "$ASSUME_YES" = 1 ] && fail "RENDE_DOMAIN is not right."
  done
  check_dns "$RENDE_DOMAIN"
  while true; do
    ask RENDE_ACME_EMAIL "Email for problems with the HTTPS certificate (can be empty)" ""
    matches "$RENDE_ACME_EMAIL" '^([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+)?$' && break
    say "That is not an email."
    [ "$ASSUME_YES" = 1 ] && fail "RENDE_ACME_EMAIL is not right."
  done
  HERE=$(cat /etc/timezone 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed 's#.*/zoneinfo/##' || true)
  while true; do
    ask RENDE_TIMEZONE "Time zone, like America/Sao_Paulo or Europe/Lisbon" "${HERE:-Etc/UTC}"
    if matches "$RENDE_TIMEZONE" '^[A-Za-z0-9_+/-]+$' && { [ ! -d /usr/share/zoneinfo ] || [ -f "/usr/share/zoneinfo/$RENDE_TIMEZONE" ]; }; then break; fi
    say "I do not know that time zone."
    [ "$ASSUME_YES" = 1 ] && fail "RENDE_TIMEZONE is not right."
  done

  step "Where to keep the scenes and the frames"
  say "1) On this server ($FREE_GB GB free). They stay for 30 days."
  say "2) On an S3 bucket of yours (Cloudflare R2, AWS, Backblaze...)"
  if [ "$ASSUME_YES" = 1 ]; then PLACE=$([ "${RENDE_STORAGE:-local}" = s3 ] && echo 2 || echo 1); else
    while true; do ask PLACE "1 or 2" 1; case "$PLACE" in 1|2) break ;; esac; done
  fi
  RENDE_FILES_DOMAIN=
  PROFILES=
  if [ "$PLACE" = 1 ]; then
    PROFILES=files
    RENDE_FILES_DOMAIN="files.$RENDE_DOMAIN"
    say "The files get their own address: $RENDE_FILES_DOMAIN. It needs an A record too."
    check_dns "$RENDE_FILES_DOMAIN"
    [ "$FREE_GB" -ge 100 ] || say "Careful: $FREE_GB GB is little for frames. One heavy job can take 10 GB or more."
    S3_ENDPOINT="https://$RENDE_FILES_DOMAIN"; S3_REGION=auto; S3_BUCKET=rende; S3_ACCESS_KEY_ID=rende
    S3_SECRET_ACCESS_KEY=$(setting LOCAL_FILES_SECRET); [ -n "$S3_SECRET_ACCESS_KEY" ] || S3_SECRET_ACCESS_KEY=$(random 32)
    LOCAL_FILES_SECRET=$S3_SECRET_ACCESS_KEY
    step "The backup of the database"
    say "Every hour Rende keeps a backup of the database. Here, it would be on this same disk: if the disk dies, both die."
    if [ "$ASSUME_YES" = 1 ]; then [ -z "${BACKUP_S3_BUCKET:-}" ] || ask_bucket BACKUP_
    elif yes_to "Keep the backups on an S3 bucket outside this server?" n; then ask_bucket BACKUP_; else BACKUP_S3_BUCKET=; fi
  else
    ask_bucket ""
    BACKUP_S3_BUCKET=
    LOCAL_FILES_SECRET=$(setting LOCAL_FILES_SECRET)
  fi

  # A senha do banco nunca muda: ela nasce com o volume dele, na primeira vez.
  POSTGRES_PASSWORD=$(setting POSTGRES_PASSWORD); [ -n "$POSTGRES_PASSWORD" ] || POSTGRES_PASSWORD=$(random 24)
  {
    echo "# Rende. Written by install.sh; only root reads it. After a change: rende restart"
    echo "# Do not change POSTGRES_PASSWORD: it belongs to the database that is already here."
    for name in RENDE_DOMAIN RENDE_FILES_DOMAIN RENDE_ACME_EMAIL RENDE_TIMEZONE POSTGRES_PASSWORD S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY LOCAL_FILES_SECRET; do
      eval "printf \"%s='%s'\n\" $name \"\${$name:-}\""
    done
    echo "S3_FORCE_PATH_STYLE='true'"
    if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
      for name in BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do eval "printf \"%s='%s'\n\" $name \"\${$name:-}\""; done
      echo "BACKUP_S3_FORCE_PATH_STYLE='true'"
    fi
    echo "COMPOSE_PROFILES='$PROFILES'"
    echo "AUTH_URL='https://$RENDE_DOMAIN'"
    echo "RENDE_ENV='prod'"
    [ -z "${RENDE_DOWNLOAD:-}" ] || echo "RENDE_DOWNLOAD='$RENDE_DOWNLOAD'"
    echo "# The emails (invites, new passwords, alerts). Empty: Rende shows the links for you to send."
    echo "SMTP_URL=''"
    echo "EMAIL_FROM=''"
    echo "ALERT_EMAILS=''"
  } > .env.new
  mv .env.new .env
fi
chmod 600 .env
RENDE_DOMAIN=$(setting RENDE_DOMAIN)

# ── 3. Os arquivos e as imagens ─────────────────────────────────────────────
step "Downloading Rende $VERSION"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
fetch "$DOWNLOAD/download/v$VERSION/rende-server.tar.gz" "$WORK/rende-server.tar.gz" && fetch "$DOWNLOAD/download/v$VERSION/SHA256SUMS" "$WORK/SHA256SUMS" \
  || fail "Could not download Rende from $DOWNLOAD. Check the internet of this server and run this again."
(cd "$WORK" && grep ' rende-server.tar.gz$' SHA256SUMS | sha256sum -c --quiet) || fail "The download is broken. Run this again."
tar -xzf "$WORK/rende-server.tar.gz" -C "$DIR" --no-same-owner
chmod 755 "$DIR" rende
# O Postgres e o Caddy leem estes dois de dentro do contêiner, com outro usuário.
chmod 644 init.sql Caddyfile compose.yml VERSION
mkdir -p drive backups
chown root:1000 drive && chmod 750 drive
ln -sfn "$DIR/rende" /usr/local/bin/rende
dc() { if [ -f compose.local.yml ]; then docker compose --progress quiet -f compose.yml -f compose.local.yml "$@"; else docker compose --progress quiet -f compose.yml "$@"; fi; }
dc pull -q </dev/null || fail "Could not download the images of Rende. Run this again."

bucket() { dc run --rm -T --no-deps --entrypoint "npx tsx worker/cli/bucket.ts" worker "$@" </dev/null; }
# O bucket de fora se confere antes de ligar: uma chave errada aparece aqui, com a pessoa ainda no teclado.
if [ -n "$(setting BACKUP_S3_BUCKET)" ]; then
  step "The bucket of the backups"
  bucket --backups || fail "Rende could not use this bucket. Run this again and answer n to the answers from last time."
fi
if [ "$(setting COMPOSE_PROFILES)" != files ]; then
  step "The bucket"
  bucket || fail "Rende could not use this bucket. Run this again and answer n to the answers from last time."
fi

# ── 4. Liga ─────────────────────────────────────────────────────────────────
step "Turning it on (1 to 3 minutes)"
dc up -d --remove-orphans --wait --wait-timeout 420 </dev/null || { dc logs --tail 30 app; fail "Rende did not start. The reason is above."; }

# De dentro do contêiner, pelo nome público: confere o certificado de verdade, como um navegador.
https_ok() { dc exec -T app node -e "fetch(process.argv[1]).then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" "$1" </dev/null 2>/dev/null; }
wait_https() {
  local tries=0
  while [ "$tries" -lt 36 ]; do https_ok "$1" && return 0; tries=$((tries + 1)); sleep 5; done
  dc logs --tail 200 caddy 2>&1 | grep -iE 'error|challenge' | tail -5 | cut -c1-400
  fail "The HTTPS certificate of $1 did not come in 3 minutes. Usually a firewall is closing the ports 80 and 443 (look in the panel of your cloud), or the address does not point here. Fix it and run this again: it keeps your answers."
}
step "The HTTPS certificate"
wait_https "https://$RENDE_DOMAIN/api/health/live"
say "https://$RENDE_DOMAIN"
if [ "$(setting COMPOSE_PROFILES)" = files ]; then
  wait_https "https://$(setting RENDE_FILES_DOMAIN)/health"
  say "https://$(setting RENDE_FILES_DOMAIN)"
  bucket || fail "Rende could not make the place of the files. Run this again."
fi

LINK=$(dc exec -T worker npx tsx worker/cli/access-link.ts </dev/null 2>/dev/null) || fail "Rende is on, but the link of the first account did not come. Try: rende link"
touch .installed
trap - ERR
printf '\n\033[32m  Your farm is on. Create the first account here:\033[0m\n\n  %s\n\n' "$LINK"
say "The link works once, for 7 days. For a new one: rende link"
say "To see how it is, update and back up: rende help"
if [ "$(setting COMPOSE_PROFILES)" = files ] && [ -z "$(setting BACKUP_S3_BUCKET)" ]; then
  say "The backups are on this same disk. From time to time, keep a copy outside: rende backup"
fi
say "Keep a copy of $DIR/.env in a safe place too."
}

main "$@"
