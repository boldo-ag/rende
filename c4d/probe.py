# SPDX-License-Identifier: MIT
# MIT License: see the LICENSE file in this folder of the Rende repository.
#
# Rende — lê uma cena .c4d e devolve as configurações de render em JSON. (v3)
#
# v3 (13/10/2026, marco 4): cada textura faltando diz o tipo do material dono (`tipoMaterial`:
# "padrao", "redshift", "outro", ou null quando o dono não é material) e se ela BLOQUEIA o envio
# (`bloqueia`: faltando + em uso + material padrão do C4D — o caso em que o Commandline aborta o
# render inteiro com "Asset missing"). `assets.bloqueiam` conta todas, e a lista vem com as que
# bloqueiam primeiro (ela é cortada em 30).
# v2.1 (13/10/2026): o take sem render setting próprio usa o ativo da cena (antes, perdia os frames).
#
# Roda dentro do Cinema 4D, pelo c4dpy (o Python do C4D). Só lê: nunca salva a cena.
#
#   c4dpy probe.py <cena.c4d> [--out resultado.json] [--thumb preview.jpg]
#
# Imprime uma linha "RENDE_PROBE {json}" no stdout (ASCII puro, para o console do Windows)
# e, com --out, grava o mesmo JSON em UTF-8. Cada leitura tem try próprio: uma parte que
# falha vira um campo "erro" e não derruba as outras.

import json
import os
import sys
import time

import c4d

T0 = time.time()
REDSHIFT_ID = 1036219
# O material do Redshift antigo (sem nós). O de nós é um Mmaterial com o espaço do Redshift.
RS_MATERIAL_LEGADO = 1036224

FORMATOS = {}
for _nome in ('PNG', 'EXR', 'TIF', 'JPG', 'PSD', 'PSB', 'TGA', 'BMP', 'HDR', 'DPX', 'B3D', 'IFF', 'RLA', 'RPF', 'AVI', 'MOVIE'):
    _id = getattr(c4d, 'FILTER_' + _nome, None)
    if _id is not None:
        FORMATOS[_id] = _nome


def arg_depois(flag):
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return None


def tenta(fn, *args):
    try:
        return fn(*args)
    except Exception as e:  # noqa: BLE001 — o probe nunca pode cair por um campo
        return {'erro': '%s: %s' % (type(e).__name__, e)}


def faixa_de_frames(doc, rd):
    fps = doc.GetFps()
    seq = rd[c4d.RDATA_FRAMESEQUENCE]
    if seq == c4d.RDATA_FRAMESEQUENCE_ALLFRAMES:
        ini, fim, modo = doc.GetMinTime(), doc.GetMaxTime(), 'all'
    elif seq == c4d.RDATA_FRAMESEQUENCE_PREVIEWRANGE:
        ini, fim, modo = doc.GetLoopMinTime(), doc.GetLoopMaxTime(), 'preview'
    elif seq == c4d.RDATA_FRAMESEQUENCE_CURRENTFRAME:
        ini = fim = doc.GetTime()
        modo = 'current'
    else:
        ini, fim, modo = rd[c4d.RDATA_FRAMEFROM], rd[c4d.RDATA_FRAMETO], 'manual'
    return {'modo': modo, 'inicio': ini.GetFrame(fps), 'fim': fim.GetFrame(fps), 'passo': rd[c4d.RDATA_FRAMESTEP]}


def config_de_render(doc, rd):
    motor = rd[c4d.RDATA_RENDERENGINE]
    return {
        'nome': rd.GetName(),
        'motor': motor,
        'redshift': motor == REDSHIFT_ID,
        'largura': int(rd[c4d.RDATA_XRES]),
        'altura': int(rd[c4d.RDATA_YRES]),
        'fpsCena': doc.GetFps(),
        'fpsRender': rd[c4d.RDATA_FRAMERATE],
        'frames': tenta(faixa_de_frames, doc, rd),
        'salvaImagem': bool(rd[c4d.RDATA_SAVEIMAGE]),
        'caminho': rd[c4d.RDATA_PATH],
        'formato': FORMATOS.get(rd[c4d.RDATA_FORMAT], rd[c4d.RDATA_FORMAT]),
        'multipass': bool(rd[c4d.RDATA_MULTIPASS_ENABLE]),
        'multipassSalva': bool(rd[c4d.RDATA_MULTIPASS_SAVEIMAGE]),
        'multipassCaminho': rd[c4d.RDATA_MULTIPASS_FILENAME],
        'multipassFormato': FORMATOS.get(rd[c4d.RDATA_MULTIPASS_SAVEFORMAT], rd[c4d.RDATA_MULTIPASS_SAVEFORMAT]),
    }


def camera_ativa(doc):
    bd = doc.GetActiveBaseDraw()
    cam = bd.GetSceneCamera(doc) if bd else None
    return cam.GetName() if cam else None


def takes(doc):
    td = doc.GetTakeData()
    if td is None:
        return []
    atual = td.GetCurrentTake()
    lista = []

    def anda(take, nivel):
        while take:
            item = {'nome': take.GetName(), 'nivel': nivel, 'principal': take.IsMain(), 'atual': take == atual,
                    'marcado': bool(take.IsChecked())}
            efetivo = tenta(lambda: take.GetEffectiveRenderData(td))
            if isinstance(efetivo, dict):
                item['render'] = efetivo  # a leitura falhou: o erro fica no campo
            else:
                # `None` (ou `(None, …)`): o take não tem render setting próprio — o take principal
                # de uma cena sem takes, por exemplo — e usa o ativo da cena. Achado ao rodar o
                # probe na cena de teste (13/10/2026): sem isso, o take perdia os frames.
                rd = efetivo[0] if isinstance(efetivo, tuple) and efetivo else efetivo
                if not isinstance(rd, c4d.documents.RenderData):
                    rd = doc.GetActiveRenderData()
                item['render'] = rd.GetName()
                item['frames'] = tenta(faixa_de_frames, doc, rd)
                item['largura'], item['altura'] = int(rd[c4d.RDATA_XRES]), int(rd[c4d.RDATA_YRES])
            cam = tenta(lambda: take.GetEffectiveCamera(td)[0])
            if isinstance(cam, c4d.BaseObject):
                item['camera'] = cam.GetName()
            lista.append(item)
            anda(take.GetDown(), nivel + 1)
            take = take.GetNext()

    anda(td.GetMainTake(), 0)
    return lista


def materiais_em_uso(doc):
    """Os materiais que algum objeto usa por tag de textura. Comparação por ==, sem hash."""
    usados = []

    def anda(obj):
        while obj:
            for tag in obj.GetTags():
                if tag.GetType() == c4d.Ttexture:
                    mat = tag[c4d.TEXTURETAG_MATERIAL]
                    if mat is not None and mat not in usados:
                        usados.append(mat)
            anda(obj.GetDown())
            obj = obj.GetNext()

    anda(doc.GetFirstObject())
    return usados


def tipo_do_material(mat, asset):
    """O tipo do material que usa a textura: "padrao", "redshift" ou "outro".

    "padrao" é o material clássico do C4D (canais e shader Bitmap, sem nós): é nele que a textura
    faltando derruba o Commandline ("Asset missing", achado do marco 3). O material de nós do Redshift
    é um Mmaterial com o espaço do Redshift, e a textura dele vem com o `nodeSpace` do Redshift; o
    Redshift antigo tem tipo próprio. Shader clássico que sobrou dentro de um material de nós, nós de
    outro espaço (o padrão do C4D, o OpenPBR) e materiais de outros motores são "outro": não
    bloqueiam, porque não dá para saber daqui se o render cai.
    """
    espaco = str(asset.get('nodeSpace') or '')
    if 'redshift' in espaco.lower() or mat.GetType() == RS_MATERIAL_LEGADO:
        return 'redshift'
    if espaco:
        return 'outro'
    if mat.GetType() != c4d.Mmaterial:
        return 'outro'
    de_nos = getattr(mat, 'IsNodeBased', None)
    if callable(de_nos) and de_nos():
        return 'outro'
    return 'padrao'


def dono_do_asset(asset, usados):
    """Quem usa o arquivo (material ou objeto), se ele entra no render e o tipo do material.

    Material sem tag em nenhum objeto: `usado` False (o "1.png" do teste na torre). Objeto (uma
    luz com gobo, por exemplo): True, e `tipoMaterial` null. O resto: None, porque não dá para
    saber daqui.
    """
    dono = asset.get('owner')
    if dono is None:
        return None, None, None
    alvo = dono
    if isinstance(dono, c4d.BaseShader) and dono.GetMain() is not None:
        alvo = dono.GetMain()
    if isinstance(alvo, c4d.BaseMaterial):
        return alvo.GetName(), alvo in usados, tenta(tipo_do_material, alvo, asset)
    if isinstance(alvo, c4d.BaseObject):
        return alvo.GetName(), True, None
    return dono.GetName(), None, None


def assets(doc):
    lista = []
    flags = getattr(c4d, 'ASSETDATA_FLAG_NODOCUMENT', 0)
    resultado = c4d.documents.GetAllAssetsNew(doc, False, '', flags, lista)
    usados = tenta(materiais_em_uso, doc)
    usados = usados if isinstance(usados, list) else []
    faltando = []
    for a in lista:
        if a.get('exists'):
            continue
        dono = tenta(dono_do_asset, a, usados)
        nome, usado, tipo = dono if isinstance(dono, tuple) else (None, None, None)
        tipo = tipo if isinstance(tipo, str) else None
        faltando.append({
            'arquivo': a.get('filename'),
            'dono': nome,
            'usado': usado,
            'tipoMaterial': tipo,
            'bloqueia': usado is True and tipo == 'padrao',
        })
    # As que bloqueiam primeiro, depois as em uso: a lista é cortada em 30, e o painel precisa delas.
    faltando.sort(key=lambda f: (not f['bloqueia'], f['usado'] is False))
    return {
        'total': len(lista),
        'faltando': len(faltando),
        'faltandoEmUso': sum(1 for f in faltando if f['usado'] is not False),
        'bloqueiam': sum(1 for f in faltando if f['bloqueia']),
        'lista': faltando[:30],
        'resultado': int(resultado),
    }


def aovs_do_redshift(rd):
    import redshift  # só existe com o Redshift instalado

    vp = rd.GetFirstVideoPost()
    while vp and vp.GetType() != REDSHIFT_ID:
        vp = vp.GetNext()
    if not vp:
        return None

    def campo(aov, nome):
        cid = getattr(c4d, nome, None)
        return tenta(aov.GetParameter, cid) if cid is not None else None

    # O tipo vem em número (41, 42…); o nome sai das constantes REDSHIFT_AOV_TYPE_* do próprio C4D.
    prefixo = 'REDSHIFT_AOV_TYPE_'
    tipos = {getattr(c4d, n): n[len(prefixo):] for n in dir(c4d) if n.startswith(prefixo) and isinstance(getattr(c4d, n), int)}

    lista = []
    for aov in redshift.RendererGetAOVs(vp):
        tipo = campo(aov, 'REDSHIFT_AOV_TYPE')
        lista.append({
            'nome': campo(aov, 'REDSHIFT_AOV_NAME'),
            'tipo': tipo,
            'tipoNome': tipos.get(tipo) if isinstance(tipo, int) else None,
            'ligado': campo(aov, 'REDSHIFT_AOV_ENABLED'),
            'multipass': campo(aov, 'REDSHIFT_AOV_MULTIPASS_ENABLED'),
            'arquivoProprio': campo(aov, 'REDSHIFT_AOV_FILE_ENABLED'),
            'caminho': campo(aov, 'REDSHIFT_AOV_FILE_PATH'),
        })
    modo = getattr(c4d, 'REDSHIFT_RENDERER_AOV_GLOBAL_MODE', None)
    return {'modoGlobal': vp[modo] if modo is not None else None, 'lista': lista}


def salva_preview(doc, caminho):
    bmp = doc.GetDocPreviewBitmap()
    if bmp is None:
        return None
    largura, altura = bmp.GetSize()
    ok = bmp.Save(caminho, c4d.FILTER_JPG) == c4d.IMAGERESULT_OK
    return {'largura': largura, 'altura': altura, 'salvo': ok}


def main():
    cena = next((a for a in sys.argv[1:] if a.lower().endswith('.c4d')), None)
    saida, thumb = arg_depois('--out'), arg_depois('--thumb')
    r = {'ok': False, 'versaoProbe': 3, 'cena': cena, 'versaoC4D': c4d.GetC4DVersion()}
    try:
        if not cena or not os.path.isfile(cena):
            raise RuntimeError('cena não encontrada: %s' % cena)
        t = time.time()
        doc = c4d.documents.LoadDocument(cena, c4d.SCENEFILTER_OBJECTS | c4d.SCENEFILTER_MATERIALS, None)
        if doc is None:
            raise RuntimeError('o C4D não conseguiu abrir a cena')
        r['segundosAbrindo'] = round(time.time() - t, 2)
        rd = doc.GetActiveRenderData()
        r['render'] = tenta(config_de_render, doc, rd)
        r['camera'] = tenta(camera_ativa, doc)
        r['takes'] = tenta(takes, doc)
        r['assets'] = tenta(assets, doc)
        r['aovs'] = tenta(aovs_do_redshift, rd)
        if thumb:
            r['preview'] = tenta(salva_preview, doc, thumb)
        c4d.documents.KillDocument(doc)
        r['ok'] = True
    except Exception as e:  # noqa: BLE001
        r['erro'] = '%s: %s' % (type(e).__name__, e)
    r['segundosTotal'] = round(time.time() - T0, 2)
    if saida:
        with open(saida, 'w', encoding='utf-8') as f:
            json.dump(r, f, ensure_ascii=False, indent=2, default=str)
    print('RENDE_PROBE ' + json.dumps(r, ensure_ascii=True, default=str))


if __name__ == '__main__':
    main()
