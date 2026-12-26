# SPDX-License-Identifier: MIT
# MIT License: see the LICENSE file in this folder of the Rende repository.
#
# Rende — cria as cenas de teste do agente: tests/fixtures/rende-teste.c4d e, com --bloqueio,
# tests/fixtures/rende-teste-bloqueio.c4d.
#
# Roda dentro do Cinema 4D, pelo c4dpy (o Python do C4D):
#
#   c4dpy /caminho/absoluto/c4d/make-test-scene.py [--out /caminho/absoluto/rende-teste.c4d]
#   c4dpy /caminho/absoluto/c4d/make-test-scene.py --bloqueio
#
# Passe o caminho ABSOLUTO do script: com caminho relativo, o c4dpy procura o arquivo numa pasta
# dele, e não na pasta de onde foi chamado. Sem --out, a cena vai para tests/fixtures/, ao lado
# deste repositório.
#
# A cena é a menor que ainda exercita tudo o que o agente faz num render de verdade:
#   - Redshift, 320 x 180, 12 frames animados (1 a 12, 30 fps), uma câmera e uma luz (dome);
#   - amostragem baixa e sem GI, para cada frame sair em segundos;
#   - saída em $prj (PNG) e multipass em $prj_AOV (EXR), com um AOV no multipass;
#   - um AOV com arquivo próprio (Cryptomatte), que ignora o nome do -omultipass do Commandline
#     (o que o teste na torre achou) e toma o nome do multipass da cena;
#   - um material do Redshift, em uso no cubo, com uma textura que não existe: o probe tem que
#     achá-la, e o render não pode cair por causa dela (ver `cria_material`);
#   - o PREVIEW da cena (marco 4): o JPEG que o C4D guarda no começo do .c4d (byte 45) e que o painel
#     mostra na hora do envio. O C4D só o grava quando salva pela tela; aqui o frame 1 é renderizado
#     no bitmap do preview antes de salvar (`poe_preview`).
#
# Com --bloqueio, a cena ganha um material PADRÃO do C4D (shader Bitmap) com uma textura que não
# existe, em uso no chão: é o caso que derruba o Commandline ("Asset missing") e que o painel
# bloqueia. Essa cena não é para renderizar; é para o probe (v3) dizer `bloqueia: true`.
#
# Imprime uma linha "RENDE_SCENE {json}" no stdout com o que foi gravado.

import json
import os
import sys

import c4d
import redshift

FPS = 30
PRIMEIRO, ULTIMO = 1, 12
LARGURA, ALTURA = 320, 180
TEXTURA_FALTANDO = 'tex/rende-textura-que-nao-existe.png'
TEXTURA_FALTANDO_PADRAO = 'tex/rende-chao-que-nao-existe.jpg'


def arg_depois(flag):
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return None


def saida_padrao(bloqueio):
    aqui = os.path.dirname(os.path.abspath(__file__))
    nome = 'rende-teste-bloqueio.c4d' if bloqueio else 'rende-teste.c4d'
    return os.path.normpath(os.path.join(aqui, '..', 'tests', 'fixtures', nome))


def poe(alvo, nome, valor, avisos):
    """Põe um parâmetro pelo nome da constante. O que não existe nesta versão vira aviso."""
    cid = getattr(c4d, nome, None)
    if cid is None:
        avisos.append('sem a constante %s' % nome)
        return
    try:
        alvo[cid] = valor
    except Exception as e:  # noqa: BLE001 — a cena sai mesmo sem um ajuste fino
        avisos.append('%s: %s' % (nome, e))


def anima_rotacao(obj, graus):
    """Gira o objeto em H de 0 a `graus`, linear, do primeiro ao último frame."""
    desc = c4d.DescID(
        c4d.DescLevel(c4d.ID_BASEOBJECT_REL_ROTATION, c4d.DTYPE_VECTOR, 0),
        c4d.DescLevel(c4d.VECTOR_X, c4d.DTYPE_REAL, 0),
    )
    trilha = c4d.CTrack(obj, desc)
    obj.InsertTrackSorted(trilha)
    curva = trilha.GetCurve()
    for frame, valor in ((PRIMEIRO, 0.0), (ULTIMO, c4d.utils.DegToRad(graus))):
        chave = curva.AddKey(c4d.BaseTime(frame, FPS))['key']
        chave.SetValue(curva, valor)
        chave.SetInterpolation(curva, c4d.CINTERPOLATION_LINEAR)


def cria_objetos(doc):
    chao = c4d.BaseObject(c4d.Oplane)
    chao.SetName('Chao')
    chao[c4d.PRIM_PLANE_WIDTH] = 2000.0
    chao[c4d.PRIM_PLANE_HEIGHT] = 2000.0
    chao.SetAbsPos(c4d.Vector(0, -50, 0))
    doc.InsertObject(chao)

    cubo = c4d.BaseObject(c4d.Ocube)
    cubo.SetName('Cubo')
    cubo[c4d.PRIM_CUBE_FILLET] = True
    cubo[c4d.PRIM_CUBE_FRAD] = 8.0
    doc.InsertObject(cubo)
    anima_rotacao(cubo, 90.0)

    luz = c4d.BaseObject(c4d.Orslight)
    luz.SetName('Luz')
    luz[c4d.REDSHIFT_LIGHT_TYPE] = c4d.REDSHIFT_LIGHT_TYPE_DOME
    doc.InsertObject(luz)

    camera = c4d.BaseObject(c4d.Orscamera)
    camera.SetName('RS Camera')
    camera.SetAbsPos(c4d.Vector(0, 120, -420))
    camera.SetAbsRot(c4d.Vector(0, c4d.utils.DegToRad(-16), 0))
    doc.InsertObject(camera)
    return cubo, camera, chao


def cria_material(doc, cubo, avisos):
    """Material do Redshift (nós) com a cor numa textura que não existe, aplicado no cubo.

    Tem que ser material do REDSHIFT: com a textura num material padrão do C4D (shader Bitmap) em
    uso, o Commandline 2026.4 aborta o render inteiro ("Asset Error" e "Rendering failed: Asset
    missing", código 2). Achado ao montar esta cena, em 13/10/2026. No material do Redshift (e nos
    gobos das luzes, o caso da torre), o Redshift só avisa ("Texture … Not Found") e renderiza.

    Se a API de nós falhar, o material padrão entra SEM uso (nenhum objeto o aplica): o probe ainda
    o acha, e o render não cai.
    """
    mat = c4d.BaseMaterial(c4d.Mmaterial)
    mat.SetName('Textura faltando')
    doc.InsertMaterial(mat)
    try:
        import maxon

        grafo = maxon.GraphDescription.GetGraph(mat, nodeSpaceId=maxon.NodeSpaceIdentifiers.RedshiftMaterial)
        maxon.GraphDescription.ApplyDescription(grafo, {
            '$type': 'Output',
            'Surface': {
                '$type': 'Standard Material',
                'Base/Color': {'$type': 'Texture', 'Image/Filename/Path': maxon.Url(TEXTURA_FALTANDO)},
            },
        })
    except Exception as e:  # noqa: BLE001
        avisos.append('material do Redshift: %s: %s (ficou o material padrão, sem uso)' % (type(e).__name__, e))
        shader = c4d.BaseShader(c4d.Xbitmap)
        shader[c4d.BITMAPSHADER_FILENAME] = TEXTURA_FALTANDO
        mat.InsertShader(shader)
        mat[c4d.MATERIAL_COLOR_SHADER] = shader
        return mat
    tag = cubo.MakeTag(c4d.Ttexture)
    tag[c4d.TEXTURETAG_MATERIAL] = mat
    return mat


def cria_material_padrao(doc, chao):
    """O caso que bloqueia (--bloqueio): material PADRÃO do C4D, com a cor num shader Bitmap de
    uma textura que não existe, em uso no chão. O Commandline aborta o render ("Asset missing")."""
    mat = c4d.BaseMaterial(c4d.Mmaterial)
    mat.SetName('Chao padrao')
    shader = c4d.BaseShader(c4d.Xbitmap)
    shader[c4d.BITMAPSHADER_FILENAME] = TEXTURA_FALTANDO_PADRAO
    mat.InsertShader(shader)
    mat[c4d.MATERIAL_COLOR_SHADER] = shader
    doc.InsertMaterial(mat)
    tag = chao.MakeTag(c4d.Ttexture)
    tag[c4d.TEXTURETAG_MATERIAL] = mat
    return mat


def poe_preview(doc, rd, avisos):
    """O preview da cena: o frame atual renderizado no bitmap que o C4D grava no começo do .c4d.

    O `GetDocPreviewBitmap` devolve o bitmap do próprio documento (não uma cópia): o que se desenha
    nele vai para o arquivo no `SaveDocument`. Se o render falhar, entra um degradê — o painel só
    precisa de um JPEG ali.
    """
    preview = doc.GetDocPreviewBitmap()
    if preview is None:
        avisos.append('sem bitmap de preview no documento')
        return False
    imagem = c4d.bitmaps.BaseBitmap()
    imagem.Init(LARGURA, ALTURA, 24)
    dados = rd.GetDataInstance().GetClone(c4d.COPYFLAGS_NONE)
    dados[c4d.RDATA_SAVEIMAGE] = False
    dados[c4d.RDATA_MULTIPASS_SAVEIMAGE] = False
    resultado = c4d.documents.RenderDocument(doc, dados, imagem, c4d.RENDERFLAGS_EXTERNAL)
    preview.Init(LARGURA, ALTURA, 24)
    if resultado == c4d.RENDERRESULT_OK:
        for y in range(ALTURA):
            for x in range(LARGURA):
                r, g, b = imagem.GetPixel(x, y)
                preview.SetPixel(x, y, r, g, b)
        return True
    avisos.append('o render do preview falhou (%s): entrou um degradê' % resultado)
    for y in range(ALTURA):
        for x in range(LARGURA):
            preview.SetPixel(x, y, (x * 255) // LARGURA, 60, (y * 255) // ALTURA)
    return False


def poe_preview_degrade(doc, avisos):
    """O preview sem render: um degradê (a cena com bloqueio não renderiza)."""
    preview = doc.GetDocPreviewBitmap()
    if preview is None:
        avisos.append('sem bitmap de preview no documento')
        return False
    preview.Init(LARGURA, ALTURA, 24)
    for y in range(ALTURA):
        for x in range(LARGURA):
            preview.SetPixel(x, y, 200, (x * 255) // LARGURA, (y * 255) // ALTURA)
    return False


def aov(tipo, nome, multipass, arquivo_proprio):
    item = redshift.RSAOV()
    item.SetParameter(c4d.REDSHIFT_AOV_TYPE, tipo)
    item.SetParameter(c4d.REDSHIFT_AOV_NAME, nome)
    item.SetParameter(c4d.REDSHIFT_AOV_ENABLED, True)
    item.SetParameter(c4d.REDSHIFT_AOV_MULTIPASS_ENABLED, multipass)
    item.SetParameter(c4d.REDSHIFT_AOV_FILE_ENABLED, arquivo_proprio)
    if arquivo_proprio:
        item.SetParameter(c4d.REDSHIFT_AOV_FILE_PATH, '$filepath$filename_$pass')
    return item


def configura_render(doc, avisos):
    rd = doc.GetActiveRenderData()
    rd.SetName('Rende teste')
    rd[c4d.RDATA_RENDERENGINE] = redshift.VPrsrenderer
    vp = redshift.FindAddVideoPost(rd, redshift.VPrsrenderer)

    rd[c4d.RDATA_XRES] = float(LARGURA)
    rd[c4d.RDATA_YRES] = float(ALTURA)
    rd[c4d.RDATA_FILMASPECT] = float(LARGURA) / float(ALTURA)
    rd[c4d.RDATA_FRAMERATE] = float(FPS)
    rd[c4d.RDATA_FRAMESEQUENCE] = c4d.RDATA_FRAMESEQUENCE_ALLFRAMES
    rd[c4d.RDATA_FRAMESTEP] = 1

    rd[c4d.RDATA_SAVEIMAGE] = True
    rd[c4d.RDATA_PATH] = '$prj'
    rd[c4d.RDATA_FORMAT] = c4d.FILTER_PNG
    rd[c4d.RDATA_NAMEFORMAT] = c4d.RDATA_NAMEFORMAT_0

    rd[c4d.RDATA_MULTIPASS_ENABLE] = True
    rd[c4d.RDATA_MULTIPASS_SAVEIMAGE] = True
    rd[c4d.RDATA_MULTIPASS_FILENAME] = '$prj_AOV'
    rd[c4d.RDATA_MULTIPASS_SAVEFORMAT] = c4d.FILTER_EXR
    rd[c4d.RDATA_MULTIPASS_SAVEONEFILE] = False

    # Amostragem baixa, GI com poucos raios, sem denoise e sem motion blur: cada frame sai em
    # segundos. (O GI do Redshift 2026 não tem "nenhum" na lista: só o número de raios baixa.)
    poe(vp, 'REDSHIFT_RENDERER_ENABLE_AUTOMATIC_SAMPLING', False, avisos)
    poe(vp, 'REDSHIFT_RENDERER_UNIFIED_MIN_SAMPLES', 1, avisos)
    poe(vp, 'REDSHIFT_RENDERER_UNIFIED_MAX_SAMPLES', 4, avisos)
    poe(vp, 'REDSHIFT_RENDERER_UNIFIED_ADAPTIVE_ERROR_THRESHOLD', 0.1, avisos)
    poe(vp, 'REDSHIFT_RENDERER_BRUTE_FORCE_GI_NUM_RAYS', 16, avisos)
    poe(vp, 'REDSHIFT_RENDERER_DENOISE_ENABLED', False, avisos)
    poe(vp, 'REDSHIFT_RENDERER_MOTION_BLUR_ENABLED', False, avisos)
    poe(vp, 'REDSHIFT_RENDERER_AOV_GLOBAL_MODE', c4d.REDSHIFT_RENDERER_AOV_GLOBAL_MODE_ENABLE, avisos)

    redshift.RendererSetAOVs(vp, [
        aov(c4d.REDSHIFT_AOV_TYPE_DIFFUSE_FILTER, 'Diffuse Filter', True, False),
        aov(c4d.REDSHIFT_AOV_TYPE_CRYPTOMATTE, 'Cryptomatte', False, True),
    ])
    return rd


def main():
    bloqueio = '--bloqueio' in sys.argv
    saida = os.path.abspath(arg_depois('--out') or saida_padrao(bloqueio))
    avisos = []
    doc = c4d.documents.BaseDocument()
    doc.SetDocumentName(os.path.basename(saida))
    doc.SetDocumentPath(os.path.dirname(saida))
    doc.SetFps(FPS)
    doc.SetMinTime(c4d.BaseTime(PRIMEIRO, FPS))
    doc.SetMaxTime(c4d.BaseTime(ULTIMO, FPS))
    doc.SetLoopMinTime(c4d.BaseTime(PRIMEIRO, FPS))
    doc.SetLoopMaxTime(c4d.BaseTime(ULTIMO, FPS))
    doc.SetTime(c4d.BaseTime(PRIMEIRO, FPS))

    cubo, camera, chao = cria_objetos(doc)
    cria_material(doc, cubo, avisos)
    if bloqueio:
        cria_material_padrao(doc, chao)
    rd = configura_render(doc, avisos)

    # A câmera da cena: a do take principal (vale sem tela) e a da vista, quando existe.
    takes = doc.GetTakeData()
    if takes is not None:
        takes.GetMainTake().SetCamera(takes, camera)
    vista = doc.GetActiveBaseDraw()
    if vista is not None:
        vista.SetSceneCamera(camera)

    # O preview sai do render do frame 1. Na cena com bloqueio o render cairia pela textura (é o
    # ponto dela): o preview vira o degradê.
    renderizou = poe_preview(doc, rd, avisos) if not bloqueio else poe_preview_degrade(doc, avisos)

    os.makedirs(os.path.dirname(saida), exist_ok=True)
    ok = c4d.documents.SaveDocument(doc, saida, c4d.SAVEDOCUMENTFLAGS_DONTADDTORECENTLIST, c4d.FORMAT_C4DEXPORT)
    resultado = {'ok': bool(ok), 'cena': saida, 'bytes': os.path.getsize(saida) if ok else None, 'preview': renderizou, 'avisos': avisos}
    print('RENDE_SCENE ' + json.dumps(resultado, ensure_ascii=True))
    if not ok:
        sys.exit(1)


if __name__ == '__main__':
    main()
