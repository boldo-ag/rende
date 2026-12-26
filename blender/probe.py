# SPDX-License-Identifier: MIT
# MIT License: see the LICENSE file in this folder of the Rende repository.
#
# Rende — lê uma cena .blend e devolve as configurações de render em JSON. (v1)
#
# v1 (21/12/2026, etapa 5 de notas internas): o `c4d/probe.py` do Blender. O mesmo formato (os
# nomes em português), para o servidor ler os dois do mesmo jeito:
#   ok, versaoBlender, motor, render {largura, altura, frames}, takes (as cenas do .blend) e assets (as
#   imagens e as bibliotecas que faltam).
# No Blender, o "take" é a cena dentro do .blend: a receita manda `--scene {take}`.
#
# Roda dentro do Blender, sem janela. Só lê: nunca salva a cena.
#
#   blender -b <cena.blend> --python probe.py -- [--out resultado.json]
#
# Imprime uma linha "RENDE_PROBE {json}" no stdout (ASCII puro) e, com --out, grava o mesmo JSON em UTF-8.
# Cada leitura tem try próprio: uma parte que falha vira um campo "erro" e não derruba as outras.

import json
import os
import sys

import bpy


def tenta(ler):
    try:
        return ler()
    except Exception as erro:  # noqa: BLE001 — uma parte que falha não derruba as outras
        return {"erro": str(erro)[:300]}


def resolucao(cena):
    render = cena.render
    escala = render.resolution_percentage / 100.0
    return int(round(render.resolution_x * escala)), int(round(render.resolution_y * escala))


def faixa(cena):
    return {"modo": "faixa", "inicio": int(cena.frame_start), "fim": int(cena.frame_end), "passo": max(1, int(cena.frame_step))}


def take(cena, atual):
    largura, altura = resolucao(cena)
    return {"nome": cena.name, "atual": atual, "frames": tenta(lambda: faixa(cena)), "largura": largura, "altura": altura, "motor": cena.render.engine}


def existe(caminho):
    return caminho != "" and os.path.exists(caminho)


def arquivos():
    """As imagens de fora do .blend (não empacotadas) e as bibliotecas ligadas que não estão na pasta."""
    lista = []
    total = 0
    for imagem in bpy.data.images:
        if imagem.source not in {"FILE", "SEQUENCE", "MOVIE", "TILED"} or imagem.packed_file is not None:
            continue
        total += 1
        caminho = bpy.path.abspath(imagem.filepath, library=imagem.library)
        # A sequência e o UDIM têm o número no nome: vale a pasta.
        ok = existe(caminho) if imagem.source in {"FILE", "MOVIE"} else os.path.isdir(os.path.dirname(caminho))
        if not ok:
            lista.append({"arquivo": imagem.filepath, "dono": imagem.name, "usado": imagem.users > 0, "tipoMaterial": None, "bloqueia": False})
    for biblioteca in bpy.data.libraries:
        total += 1
        if not existe(bpy.path.abspath(biblioteca.filepath)):
            lista.append({"arquivo": biblioteca.filepath, "dono": biblioteca.name, "usado": True, "tipoMaterial": None, "bloqueia": False})
    return {
        "total": total,
        "faltando": len(lista),
        "faltandoEmUso": sum(1 for item in lista if item["usado"]),
        "bloqueiam": 0,
        "lista": lista[:30],
    }


def ler():
    atual = bpy.context.scene
    largura, altura = resolucao(atual)
    return {
        "ok": True,
        "versaoBlender": bpy.app.version_string,
        "motor": atual.render.engine,
        "render": tenta(lambda: {"largura": largura, "altura": altura, "frames": faixa(atual)}),
        "takes": tenta(lambda: [take(cena, cena == atual) for cena in bpy.data.scenes]),
        "assets": tenta(arquivos),
    }


def main():
    argumentos = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    saida = argumentos[argumentos.index("--out") + 1] if "--out" in argumentos and argumentos.index("--out") + 1 < len(argumentos) else None
    try:
        resultado = ler()
    except Exception as erro:  # noqa: BLE001
        resultado = {"ok": False, "erro": str(erro)[:500]}
    if saida is not None:
        with open(saida, "w", encoding="utf-8") as arquivo:
            json.dump(resultado, arquivo, ensure_ascii=False)
    print("RENDE_PROBE " + json.dumps(resultado, ensure_ascii=True), flush=True)


main()
