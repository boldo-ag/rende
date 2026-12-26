#!/usr/bin/env bash
# LIGA AS IMAGENS DE VERDADE antes de publicar (etapa 9a): um banco vazio, o painel e o worker, como na casa de
# quem instala. Falha se o painel não responde, se um agente falta na imagem, se o worker morre ou se uma máquina
# nova não consegue baixar o agente.
#
#   scripts/smoke-images.sh <imagem do painel> <imagem do worker>
#
# Tudo tem um nome só deste teste e some no fim. Não abre porta nenhuma nesta máquina.
set -euo pipefail

app_image="${1:?usage: smoke-images.sh <app image> <worker image>}"
worker_image="${2:?usage: smoke-images.sh <app image> <worker image>}"
name="rende-smoke-$$"

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    for part in app worker; do
      echo "--- $part" >&2
      docker logs --tail 40 "$name-$part" >&2 2>&1 || true
    done
  fi
  docker rm -f "$name-app" "$name-worker" "$name-db" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

wait_for() {
  local what="$1"
  shift
  for _ in $(seq 1 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "smoke: $what did not get ready in 2 minutes" >&2
  return 1
}

docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" -e POSTGRES_USER=rende -e POSTGRES_PASSWORD=smoke -e POSTGRES_DB=rende postgres:17-alpine >/dev/null
wait_for "the database" docker exec "$name-db" pg_isready -h 127.0.0.1 -U rende -d rende

database="postgresql://rende:smoke@$name-db:5432/rende?schema=public"
docker run -d --name "$name-app" --network "$name" -e DATABASE_URL="$database" -e AUTH_URL=http://localhost:3000 "$app_image" >/dev/null
wait_for "the panel" docker exec "$name-app" node -e "fetch('http://127.0.0.1:3000/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
docker exec "$name-app" node -e "fetch('http://127.0.0.1:3000/signin').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
echo "smoke: the panel is up"

docker exec "$name-app" sh -c 'cd /app/agent-dist && sha256sum -c SHA256SUMS && test "$(ls rende-agent-* | wc -l)" -eq 3'
echo "smoke: the three agents are in the image"

# As licenças: o arquivo nas duas imagens e ao lado dos agentes, e a página dele sem login. Na cópia pública (a que tem o
# LICENSE na raiz), a licença do Rende também.
root="$(cd "$(dirname "$0")/.." && pwd)"
files="THIRD-PARTY-NOTICES.txt"
if [ -f "$root/LICENSE" ]; then files="$files LICENSE c4d/LICENSE blender/LICENSE"; fi
for image in "$app_image" "$worker_image"; do
  docker run --rm --entrypoint sh "$image" -c "cd /app && for file in $files; do test -s \$file || { echo \"smoke: \$file is missing in $image\" >&2; exit 1; }; done && grep -q '^Alpine Linux packages: ' THIRD-PARTY-NOTICES.txt"
done
docker exec "$name-app" test -s agent-dist/THIRD-PARTY-NOTICES.txt
docker exec "$name-app" node -e "
  (async () => {
    const response = await fetch('http://127.0.0.1:3000/third-party-notices.txt', { redirect: 'manual' });
    if (response.status !== 200) throw new Error('/third-party-notices.txt: ' + response.status);
    const text = await response.text();
    for (const part of ['sharp-libvips', 'Bun statically links JavaScriptCore']) if (!text.includes(part)) throw new Error('/third-party-notices.txt does not have: ' + part);
  })().catch((error) => { console.error(error.message); process.exit(1); });
"
echo "smoke: the licenses are in the two images and in the panel"

docker run -d --name "$name-worker" --network "$name" -e DATABASE_URL="$database" -e AUTH_URL=http://localhost:3000 "$worker_image" >/dev/null
sleep 20
test "$(docker inspect -f '{{.State.Running}}' "$name-worker")" = true
recipes="$(docker exec "$name-db" psql -U rende -d rende -Atc 'select count(*) from "Recipe"')"
test "$recipes" -gt 0
echo "smoke: the worker is up and saved $recipes recipes"

# O caminho inteiro de uma máquina nova: o token sai do worker, e o painel entrega o agente a quem tem o token.
token="$(docker exec "$name-worker" npx tsx worker/cli/machine-token.ts --name SMOKE --kind TOWER 2>/dev/null)"
docker exec -e TOKEN="$token" "$name-app" node -e "
  const { createHash } = require('node:crypto');
  const { readFileSync } = require('node:fs');
  const url = 'http://127.0.0.1:3000/api/agent/download/linux';
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  (async () => {
    const refused = await fetch(url);
    if (refused.status !== 401) throw new Error('without a token: ' + refused.status);
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + process.env.TOKEN } });
    if (!response.ok) throw new Error('with a token: ' + response.status);
    const got = sha(Buffer.from(await response.arrayBuffer()));
    if (got !== sha(readFileSync('/app/agent-dist/rende-agent-linux-x64'))) throw new Error('the download is not the agent of the image');
  })().catch((error) => { console.error(error.message); process.exit(1); });
"
echo "smoke: a new machine downloads the agent, and only with its token"
