#!/usr/bin/env bash
# INSTALA O RENDE DE VERDADE, como na casa de quem baixa (etapa 9b): o `install.sh` inteiro, o `rende update` para uma
# versão nova, uma versão quebrada DE PROPÓSITO (tem que voltar sozinho), o backup e o restore.
#
#   sudo scripts/smoke-install.sh <imagem do painel> <imagem do worker>
#
# Só numa máquina que se joga fora (o GitHub, um contêiner): ele usa /opt/rende e as portas 80 e 443. O que é de mentira:
# o endereço (render.smoke.test), o certificado (uma autoridade feita aqui) e o "GitHub" (um registro e um site locais).
set -euo pipefail

app_image="${1:?usage: smoke-install.sh <app image> <worker image>}"
worker_image="${2:?usage: smoke-install.sh <app image> <worker image>}"
[ "$(id -u)" = 0 ] || { echo "smoke-install: run it as root" >&2; exit 64; }
[ ! -e /opt/rende ] || { echo "smoke-install: there is a Rende in /opt/rende; I will not touch it" >&2; exit 64; }

cd "$(dirname "$0")/.."
work="$(mktemp -d)"
host=render.smoke.test
registry=127.0.0.1:5055
site=http://127.0.0.1:8099

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ] && [ -f /opt/rende/compose.yml ]; then
    (cd /opt/rende && docker compose -f compose.yml -f compose.local.yml logs --tail 60) >&2 || true
  fi
  if [ -f /opt/rende/compose.yml ]; then (cd /opt/rende && docker compose -f compose.yml -f compose.local.yml down -v --remove-orphans >/dev/null 2>&1) || true; fi
  docker rm -f rende-smoke-registry >/dev/null 2>&1 || true
  if [ -n "${web:-}" ]; then kill "$web" 2>/dev/null || true; fi
  rm -rf "$work" /opt/rende /usr/local/bin/rende
  exit "$status"
}
trap cleanup EXIT
ok() { printf 'smoke-install: %s\n' "$*"; }
die() { printf 'smoke-install: FAILED: %s\n' "$*" >&2; exit 1; }
sql() { docker exec rende-postgres-1 psql -U rende -d rende -qAtc "$1"; }
here() { rende version; }
answers() { curl -s -o /dev/null -w '%{http_code}' --cacert "$work/ca.crt" --resolve "$1:443:127.0.0.1" "${@:2}"; }

# ── O "GitHub": três versões ────────────────────────────────────────────────
version="$(docker run --rm --entrypoint node "$app_image" -p "require('/app/package.json').version")"
docker run -d --name rende-smoke-registry -p "$registry:5000" registry:2 >/dev/null
for _ in $(seq 1 30); do curl -fs "http://$registry/v2/" >/dev/null && break; sleep 1; done

publish() { # <versão> <imagem do painel>
  docker tag "$2" "$registry/rende:$1"
  docker tag "$worker_image" "$registry/rende-worker:$1"
  docker push -q "$registry/rende:$1" >/dev/null
  docker push -q "$registry/rende-worker:$1" >/dev/null
  docker rmi "$registry/rende:$1" "$registry/rende-worker:$1" >/dev/null
  scripts/build-server-bundle.sh "$1" smoke/rende "$registry/rende" "$work/www/download/v$1"
  (cd "$work/www/download/v$1" && sha256sum install.sh rende-server.tar.gz VERSION > SHA256SUMS)
}
latest() { rm -rf "$work/www/latest"; mkdir -p "$work/www/latest"; cp -R "$work/www/download/v$1" "$work/www/latest/download"; }
derive() { printf 'FROM %s\nUSER root\nRUN sed -i "s/\\"version\\": \\"[^\\"]*\\"/\\"version\\": \\"%s\\"/" /app/package.json\n%s\nUSER node\n' "$app_image" "$1" "$2" | docker build -q -t "rende-smoke:$1" - >/dev/null; }
derive 99.0.1 ''
# A quebrada: uma migration que cria uma tabela e falha na linha seguinte.
derive 99.0.2 'RUN mkdir /app/prisma/migrations/99990101000000_broken && printf "CREATE TABLE smoke_half (id int);\nSELECT nope;\n" > /app/prisma/migrations/99990101000000_broken/migration.sql'
publish "$version" "$app_image"
publish 99.0.1 rende-smoke:99.0.1
publish 99.0.2 rende-smoke:99.0.2
latest "$version"
(cd "$work/www" && exec python3 -m http.server 8099 --bind 127.0.0.1 >/dev/null 2>&1) &
web=$!
sleep 1

# ── O certificado de mentira, pelo `compose.local.yml` (o arquivo de quem instala) ─────────────
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj '/CN=Rende smoke' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$work/ca.key" -out "$work/ca.crt" 2>/dev/null
chmod 755 "$work"; chmod 644 "$work/ca.crt" "$work/ca.key"
mkdir -p /opt/rende
cat > /opt/rende/compose.local.yml <<YAML
services:
  app: { environment: { NODE_EXTRA_CA_CERTS: /ca.crt }, volumes: ["$work/ca.crt:/ca.crt:ro"] }
  worker: { environment: { NODE_EXTRA_CA_CERTS: /ca.crt }, volumes: ["$work/ca.crt:/ca.crt:ro"] }
  caddy:
    environment: { RENDE_CADDY_GLOBAL: "local_certs\npki {\n ca local {\n root {\n cert /ca.crt\n key /ca.key\n }\n }\n }" }
    volumes: ["$work/ca.crt:/ca.crt:ro", "$work/ca.key:/ca.key:ro"]
YAML

# Quem está nas portas, no log: a máquina do GitHub apareceu com a 443 ocupada numa vez, e na outra não (23/12/2026).
# Se for coisa passageira, espera; se não, o instalador recusa e diz o nome.
for try in $(seq 1 24); do
  busy="$(ss -Hltnp '( sport = :80 or sport = :443 )')"
  [ -n "$busy" ] || break
  ok "a port is taken (try $try): $busy"
  sleep 5
done

# ── Instala ─────────────────────────────────────────────────────────────────
export RENDE_DOWNLOAD="$site" RENDE_SKIP_DNS=1
install() { curl -fsS "$site/latest/download/install.sh" | RENDE_DOMAIN="$host" RENDE_TIMEZONE=America/Sao_Paulo RENDE_STORAGE=local bash -s -- --yes; }
install | tee "$work/install.log"
link="$(grep -o "https://$host/setup[^ ]*" "$work/install.log")" || die "the install did not print the link of the first account"
[ "$(answers "$host" "$link")" = 200 ] || die "the link of the first account does not open"
[ "$(stat -c %a /opt/rende/.env)" = 600 ] || die "others can read the .env"
[ "$(answers "files.$host" "https://files.$host/rende/")" = 403 ] || die "the files are open to anyone"
[ "$(answers "files.$host" -X OPTIONS -H "Origin: https://$host" -H 'Access-Control-Request-Method: PUT' "https://files.$host/rende/cenas/x")" = 200 ] || die "the browser cannot send a scene"
rende status
ok "installed $version"

secret="$(sha256sum /opt/rende/.env)"
install > "$work/again.log"
grep -q 'Nothing to do' "$work/again.log" || die "a second install did more than look for an update"
[ "$secret" = "$(sha256sum /opt/rende/.env)" ] || die "a second install changed the .env"
ok "a second install changed nothing"

# Uma instalação que parou no fim (o certificado que não veio): rodar de novo segue de onde estava, com o Rende ligado.
rm /opt/rende/.installed
install > "$work/resume.log" || { cat "$work/resume.log"; die "an install that stopped does not go on"; }
grep -q "https://$host/setup" "$work/resume.log" && [ "$secret" = "$(sha256sum /opt/rende/.env)" ] || die "an install that stopped lost its answers"
ok "an install that stopped goes on"

# ── Atualiza ────────────────────────────────────────────────────────────────
docker exec rende-worker-1 npx tsx worker/cli/machine-token.ts --name SMOKE --kind TOWER >/dev/null 2>&1
latest 99.0.1
rende update
[ "$(here)" = 99.0.1 ] && [ "$(answers "$host" "https://$host/signin")" != 000 ] || die "the update did not work"
[ "$(sql 'select count(*) from "Machine"')" = 1 ] || die "the update lost the machine"
ok "updated to 99.0.1"

latest 99.0.2
if rende update > "$work/broken.log" 2>&1; then die "the broken version passed as good"; fi
grep -q 'nothing was lost' "$work/broken.log" || { cat "$work/broken.log"; die "it did not go back on its own"; }
[ "$(here)" = 99.0.1 ] || die "the command stayed on the broken version"
[ "$(answers "$host" "https://$host/api/health/live")" = 200 ] || die "the panel did not come back"
[ -z "$(sql "select to_regclass('smoke_half')")" ] || die "the broken version left something in the database"
rende restart
ok "a broken version goes back on its own"

# ── Backup e restore ────────────────────────────────────────────────────────
docker exec rende-worker-1 npx tsx worker/index.ts --backup-now >/dev/null 2>&1 || die "the backup to the bucket did not work"
rende backup "$work/mine.dump"
lose() { sql 'delete from "MachineRecipe"; delete from "Machine"' ; [ "$(sql 'select count(*) from "Machine"')" = 0 ]; }
back() { [ "$(sql 'select count(*) from "Machine"')" = 1 ]; }
lose
rende restore --yes "$work/mine.dump"
back || die "the restore from a file did not bring the machine back"
lose
rende restore --yes latest
back || die "the restore from the bucket did not bring the machine back"
head -c 20000 "$work/mine.dump" > "$work/cut.dump"
if rende restore --yes "$work/cut.dump" > /dev/null 2>&1; then die "a broken backup was restored"; fi
back && [ "$(answers "$host" "https://$host/api/health/live")" = 200 ] || die "a broken backup hurt the farm"
[ -z "$(find /opt/rende -maxdepth 1 \( -name ".update.*" -o -name ".restore.*" \))" ] || die "a temporary folder was left behind"
ok "backup and restore work"
