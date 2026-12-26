#!/usr/bin/env bash
# MONTA O INSTALADOR DO SERVIDOR de uma versão (etapa 9b): o `install.sh`, o `rende-server.tar.gz` (o compose, o Caddyfile,
# o init.sql e o comando `rende`) e o `VERSION`, que diz ao `rende update` qual é a mais nova.
#
#   scripts/build-server-bundle.sh <versão> <usuário/repositório> <imagem do painel, sem a tag> <pasta de saída>
#
# O número e o endereço das imagens vão escritos nos arquivos: um `docker compose` à mão, na pasta, funciona igual.
set -euo pipefail

version="${1:?version}"
repo="${2:?user/repository}"
image="${3:?image, without the tag}"
out="${4:?output folder}"
case "$version$repo$image" in *[!A-Za-z0-9._:/-]*) echo "build-server-bundle: strange characters in the arguments" >&2; exit 64 ;; esac

cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fill() { sed -e "s#{{VERSION}}#$version#g" -e "s#{{REPO}}#$repo#g" -e "s#{{IMAGE}}#$image#g" "$1" > "$2"; }

printf '%s\n' "$version" > "$work/VERSION"
fill server/compose.yml "$work/compose.yml"
fill server/rende "$work/rende"
cp server/Caddyfile "$work/Caddyfile"
cp docker/postgres/init.sql "$work/init.sql"
# A licença do Rende, quando existe (só na cópia pública).
sh scripts/copy-licenses.sh . "$work" flat
chmod 644 "$work"/*
chmod 755 "$work/rende"

mkdir -p "$out"
tar -czf "$out/rende-server.tar.gz" -C "$work" VERSION compose.yml Caddyfile init.sql rende $(cd "$work" && ls | grep '^LICENSE' || true)
fill server/install.sh "$out/install.sh"
cp "$work/VERSION" "$out/VERSION"
if grep -l '{{[A-Z]*}}' "$out/install.sh" "$work/rende" "$work/compose.yml"; then echo "build-server-bundle: a placeholder was left behind" >&2; exit 1; fi
