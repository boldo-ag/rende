#!/bin/sh
# COPIA AS LICENÇAS DO RENDE para junto do que publicamos. Elas só existem na cópia pública: sem o `LICENSE` na raiz, não
# faz nada. Com ele, as três têm que existir.
#
#   scripts/copy-licenses.sh <o código> <a pasta de saída> [flat]
#
# `flat`: tudo na mesma pasta (LICENSE, LICENSE-c4d, LICENSE-blender), porque os arquivos de uma release não têm pasta.
set -eu
[ -f "$1/LICENSE" ] || exit 0
cp "$1/LICENSE" "$2/LICENSE"
for part in c4d blender; do
  if [ "${3:-}" = flat ]; then
    cp "$1/$part/LICENSE" "$2/LICENSE-$part"
  else
    mkdir -p "$2/$part"
    cp "$1/$part/LICENSE" "$2/$part/LICENSE"
  fi
done
