/**
 * O SCRIPT QUE MONTA A VM DA NUVEM (marco 11) — o que `GET /install/cloud/<código>` entrega, uma vez,
 * para a VM que o "Add machine › Cloud" criou. É o passo a passo que fizemos à mão em 15/10/2026 nas
 * VMs de Comet (script interno e o serviço `rende-agent`), avisando o painel a cada passo
 * (`POST /api/agent/cloud/step`, com o token da máquina):
 *
 *   installing   o C4D 2026.4 (Commandline), o Redshift das torres (`REDSHIFT_VERSION`, baixado junto com o
 *                C4D) e o Maxon App, ~5 min
 *   licensing    entra na conta da Maxon da farm, pega uma licença e confere ("No free Maxon license")
 *   starting     baixa o agente, guarda o token e liga o serviço (uma pista por placa)
 *
 * OS RENDERIZADORES (22/12/2026, etapa 6 de notas internas): a VM instala só os que o admin
 * escolheu. O Cinema 4D (com o Redshift) é o bloco 1 daqui, e o passo da licença só existe com ele; os outros
 * são o `install.linux` da receita, que roda como root, cada um com até `INSTALL_MINUTES`, e tem que deixar o
 * programa num dos caminhos do `detect.executable.linux`. Sem o Cinema 4D, o login da Maxon nem entra no script.
 *
 * O `hello` do agente marca a máquina pronta. Deu errado em qualquer passo: devolve a licença (se pegou),
 * avisa `failed` com a frase, e o worker apaga a VM.
 *
 * O SEGREDO: o script traz o token da máquina e o login da Maxon, e por isso não fica em lugar nenhum. A
 * nuvem só guarda o comando de início (`cloudBootCommand`), que tem o endereço e um código que vale uma
 * vez; o script baixa para a memória (`/dev/shm`), e a primeira coisa que ele faz é se apagar.
 *
 * O texto do bash não tem `${` nem crase (ele mora num template do JavaScript; o teste confere). Os
 * valores entram já entre aspas simples do bash (`shellQuote`), numa passada só.
 */

/**
 * O REDSHIFT DA VM (13/11/2026): o MESMO das torres. O C4D 2026.4 de Linux traz o Redshift 2026.7 dentro, e o
 * Maxon App das torres já está no 2026.9: o metal da Lagoon SH013 (#390) piscava entre os frames da VM e os
 * das torres. A VM instala o Redshift de Linux da Maxon (`installer.maxon.net/installer/rs/`, o nome com a
 * versão e o build que o log do Redshift mostra: "Version: 2026.9.0, Sep 1 2026 [f10f71a8] [2810739899]") e
 * troca o plugin que veio com o C4D pelo dele. Atualizou o Redshift das torres: troque os dois aqui.
 */
export const REDSHIFT_VERSION = '2026.9.0';
export const REDSHIFT_BUILD = '2810739899';

/** A licença que a VM pega e devolve (a mesma das torres e das VMs de 15/10). */
export const MAXON_LICENSE = 'net.maxon.license.app.bundle_cinema4d_rs-release~commercial';

/** O valor entre aspas simples do bash: `it's` vira `'it'\''s'`. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Quanto o `install.linux` de uma receita pode levar (o worker desiste da subida parada há 15 min). */
export const INSTALL_MINUTES = 12;

/** O que instalar de um renderizador que não é o Cinema 4D. */
export interface RendererInstall {
  readonly name: string;
  /** O `install.linux` da receita. */
  readonly script: string;
  /** Os caminhos (ou nomes no PATH) do `detect.executable.linux`: um tem que existir no fim. */
  readonly programs: readonly string[];
}

export interface CloudSetupValues {
  /** `https://render.example.com`. */
  readonly server: string;
  /** O token da máquina, cunhado na hora em que a VM busca o script. */
  readonly token: string;
  /** O login da conta da farm: instala o Cinema 4D com o Redshift e pega uma licença. `null`: sem Cinema 4D. */
  readonly maxon: { readonly email: string; readonly password: string } | null;
  /** Os outros renderizadores. */
  readonly installs: readonly RendererInstall[];
}

/** O nome na frase do passo, que vai num JSON escrito à mão no bash: só o que não quebra as aspas. */
export function plainName(name: string): string {
  return name.replace(/[^A-Za-z0-9.+()_-]+/gu, ' ').trim() || 'the renderer';
}

/** Uma linha do bash por renderizador: o nome, o script (entre aspas) e onde o programa tem que estar. */
function installLines(installs: readonly RendererInstall[]): string {
  return installs.map((item) => ['install_renderer', plainName(item.name), item.script, ...item.programs].map((part, index) => (index === 0 ? part : shellQuote(part))).join(' ')).join('\n');
}

/** O script inteiro, com os valores. */
export function cloudSetupScript(values: CloudSetupValues): string {
  const fill: Readonly<Record<string, string>> = {
    SERVER: shellQuote(values.server),
    TOKEN: shellQuote(values.token),
    WITH_C4D: values.maxon === null ? '0' : '1',
    MAXON_EMAIL: shellQuote(values.maxon?.email ?? ''),
    MAXON_PASSWORD: shellQuote(values.maxon?.password ?? ''),
    INSTALLS: installLines(values.installs),
    INSTALL_MINUTES: String(INSTALL_MINUTES),
    LICENSE: shellQuote(MAXON_LICENSE),
    RS_VERSION: shellQuote(REDSHIFT_VERSION),
    RS_RUN: shellQuote(`redshift_${REDSHIFT_VERSION}_${REDSHIFT_BUILD}_linux_x64.run`),
  };
  return SCRIPT.replace(/\{\{([A-Z0-9_]+)\}\}/gu, (whole, key: string) => fill[key] ?? whole);
}

/**
 * O comando de início que vai para a nuvem: tenta baixar o script por até ~20 min (a rede da VM pode
 * demorar a subir; os erros em `/tmp/rende-boot.log`) e roda solto, em segundo plano, com o log em
 * `/tmp/rende-setup.log`. Não se sabe se
 * a nuvem roda como root ou como outro usuário (a Shadeform: root): o script usa `sudo` nos dois casos.
 *
 * SOLTO DE VERDADE (29/10/2026): a Shadeform roda o comando num serviço do systemd (`init-script`), que
 * mata tudo o que sobrou quando o comando termina; a primeira VM baixou o script e ele morreu antes do
 * primeiro passo. O `systemd-run` põe o script num serviço só dele; sem systemd, o `setsid` de antes.
 */
export function cloudBootCommand(server: string, code: string): string {
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/u.test(server)) throw new Error(`"${server}" is not a plain server address (https://host).`);
  if (!/^[A-Za-z0-9_-]{20,100}$/u.test(code)) throw new Error('The setup code has an unexpected shape.');
  const url = `${server}/install/cloud/${code}`;
  const own = 'sudo systemd-run --unit=rende-setup --collect -p StandardOutput=append:/tmp/rende-setup.log -p StandardError=append:/tmp/rende-setup.log /bin/bash /dev/shm/rende-setup.sh';
  const loose = '(setsid bash /dev/shm/rende-setup.sh >>/tmp/rende-setup.log 2>&1 </dev/null &)';
  // Até ~20 min tentando (a 2ª VM da Shadeform, 29/10/2026, nunca buscou o script), com os erros no log.
  return `bash -c 'for i in $(seq 1 240); do curl -fsSL -m 30 ${url} -o /dev/shm/rende-setup.sh 2>>/tmp/rende-boot.log && break; sleep 5; done; [ -s /dev/shm/rende-setup.sh ] && { ${own} || ${loose}; }'`;
}

const SCRIPT = String.raw`#!/bin/bash
# Rende: sets up this cloud VM as a render machine (marco 11). Made by the Rende server for this VM only.
# It carries the machine token and the Maxon login, so it deletes itself first.
rm -f "$0"
set -E -o pipefail
export DEBIAN_FRONTEND=noninteractive

SERVER={{SERVER}}
TOKEN={{TOKEN}}
# 1: Cinema 4D with Redshift was chosen, so this VM installs it and takes a Maxon license.
WITH_C4D={{WITH_C4D}}
MAXON_EMAIL={{MAXON_EMAIL}}
MAXON_PASSWORD={{MAXON_PASSWORD}}
LICENSE={{LICENSE}}
RS_VERSION={{RS_VERSION}}
RS_RUN={{RS_RUN}}
RS_DIR=/usr/redshift
# The agent runs as the VM's own login user (Ubuntu on Massed); on a VM without one, as a new user rende.
AGENT_USER=
for u in Ubuntu ubuntu shadeform; do
  if id "$u" >/dev/null 2>&1; then AGENT_USER=$u; break; fi
done
if [ -z "$AGENT_USER" ] && sudo useradd -m -s /bin/bash rende; then AGENT_USER=rende; fi
MX1_DIR=/opt/maxon/maxon_app/bin
C4D_DIR=/opt/maxon/cinema4dr2026.400
LICENSED=0

say() { printf '%s rende-setup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# Tells the Rende server how far it got. The messages are ours: no quotes in them.
step() {
  curl -fsS -m 20 --retry 5 --retry-delay 3 -X POST \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d "{\"step\":\"$1\",\"message\":\"$2\"}" "$SERVER/api/agent/cloud/step" >/dev/null || say "could not tell the server: $1"
}

as_agent() { sudo -u "$AGENT_USER" -H "$@"; }
mx1() { (cd "$MX1_DIR" && as_agent ./mx1 "$@"); }

fail() {
  trap - ERR
  say "FAILED: $1"
  if [ "$LICENSED" = 1 ]; then mx1 license release "$LICENSE" || true; fi
  if [ "$WITH_C4D" = 1 ]; then mx1 user logout >/dev/null 2>&1 || true; fi
  step failed "$1"
  exit 1
}
trap 'fail "the setup stopped at line $LINENO"' ERR

AGENT_HOME=$(getent passwd "$AGENT_USER" | cut -d: -f6 || true)
[ -n "$AGENT_USER" ] && [ -n "$AGENT_HOME" ] || fail "there is no user for the agent on this VM"

# Runs the install.linux of a recipe as root: its name, the script, and the places its program can be in.
install_renderer() {
  local name="$1" script="$2" program
  shift 2
  say "installing $name"
  step installing "$name"
  printf '%s\n' "$script" >/tmp/rende-install.sh
  sudo -E timeout {{INSTALL_MINUTES}}m bash /tmp/rende-install.sh </dev/null || fail "the install of $name failed"
  rm -f /tmp/rende-install.sh
  for program in "$@"; do
    if [ -x "$program" ] || command -v "$program" >/dev/null 2>&1; then say "$name is at $program"; return 0; fi
  done
  fail "$name did not install: its program is not in any of the places of the recipe"
}

# ── 1. The renderers ─────────────────────────────────────────────────────────
step installing ""
say "waiting for the first boot updates"
sudo cloud-init status --wait >/dev/null 2>&1 || true
for i in $(seq 1 120); do
  systemctl is-active --quiet apt-daily.service || systemctl is-active --quiet apt-daily-upgrade.service || pgrep -x apt >/dev/null || pgrep -x apt-get >/dev/null || pgrep -x dpkg >/dev/null || break
  sleep 5
done
APT="-o DPkg::Lock::Timeout=600"
# The installs of the recipes wait for apt too.
echo 'DPkg::Lock::Timeout "600";' | sudo tee /etc/apt/apt.conf.d/99rende-lock >/dev/null
sudo -E apt-get $APT update -qq
sudo -E apt-get $APT install -y -qq wget curl ca-certificates xz-utils >/dev/null
sudo mkdir -p /workspace && sudo chown "$AGENT_USER" /workspace
cd /workspace

if [ "$WITH_C4D" = 1 ]; then
sudo -E apt-get $APT install -y -qq libgl1 libglu1-mesa libxi6 libxrender1 libxrandr2 libxcursor1 libxinerama1 \
  libfontconfig1 libfreetype6 libsm6 libice6 libxext6 libx11-6 libxtst6 libxkbcommon0 libegl1 libnss3 \
  locales libnotify4 ethtool libvulkan1 vulkan-tools libgomp1 libtbb12 >/dev/null
# Cinema 4D needs WebKit 4.0 in most of its modules. Ubuntu 24.04 (the RTX 5090 VMs) has only 4.1, so it borrows
# 4.0 from Ubuntu 22.04: the jammy packages at a low priority, so only what noble lacks comes from there (7 packages).
VERSION_ID=$(. /etc/os-release && echo "$VERSION_ID")
case "$VERSION_ID" in
  24.04)
    printf '%s\n' 'deb http://archive.ubuntu.com/ubuntu jammy main universe' 'deb http://archive.ubuntu.com/ubuntu jammy-updates main universe' \
      'deb http://security.ubuntu.com/ubuntu jammy-security main universe' | sudo tee /etc/apt/sources.list.d/rende-jammy.list >/dev/null
    printf '%s\n' 'Package: *' 'Pin: release n=jammy' 'Pin-Priority: 100' | sudo tee /etc/apt/preferences.d/rende-jammy >/dev/null
    sudo -E apt-get $APT update -qq
    RELEASE_LIBS="libsoup-2.4-1 libwebkit2gtk-4.0-37" ;;
  *) RELEASE_LIBS="libsoup2.4-1 libwebkit2gtk-4.0-37" ;;
esac
sudo -E apt-get $APT install -y -qq $RELEASE_LIBS >/dev/null
# The ctypes of c4dpy (\`import maxon\`) needs libffi.so.6, which Ubuntu dropped after 20.04
# (the test VM, 18/11/2026): the 20.04 package, checked by its SHA-256.
if [ ! -e /usr/lib/x86_64-linux-gnu/libffi.so.6 ]; then
  wget -q http://archive.ubuntu.com/ubuntu/pool/main/libf/libffi/libffi6_3.2.1-8_amd64.deb -O /tmp/libffi6.deb
  echo "fa26945b0aadfc72ec623c68be9cc59235a7fe42e2388f7015fd131f4fb06dc9  /tmp/libffi6.deb" | sha256sum -c --quiet >/dev/null || fail "libffi6 did not download right"
  sudo -E apt-get $APT install -y -qq /tmp/libffi6.deb >/dev/null
fi
sudo locale-gen en_US.UTF-8 >/dev/null
# Redshift (the towers' version) downloads while Cinema 4D installs: 1.6 GB, about a minute.
say "downloading Redshift $RS_VERSION"
wget -q "https://installer.maxon.net/installer/rs/$RS_RUN" -O /workspace/redshift.run &
RS_PID=$!
say "installing Cinema 4D 2026.4"
wget -q https://mx-app-blob-prod.maxon.net/mx-package-production/installer/linux/maxon/cinema4d/releases/2026.4.0/Cinema4D_2026_2026.4_Linux.sh
chmod +x Cinema4D_2026_2026.4_Linux.sh
sudo ./Cinema4D_2026_2026.4_Linux.sh --accept --noprogress --nox11 | tail -2
rm -f Cinema4D_2026_2026.4_Linux.sh
say "installing the Maxon App"
wget -q https://mx-app-blob-prod.maxon.net/mx-package-production/website/linux/maxon/maxonapp/releases/2026.5.1/Maxon_App_2026.5.1_Linux.sh
sudo sh Maxon_App_2026.5.1_Linux.sh --accept --noprogress --nox11 2>&1 | tail -4
rm -f Maxon_App_2026.5.1_Linux.sh
[ -x "$C4D_DIR/bin/Commandline" ] || fail "Cinema 4D did not install"
# Cinema 4D 2026.4 brings Redshift 2026.7 inside: its plugin gives way to the one of the towers' version.
say "installing Redshift $RS_VERSION"
wait "$RS_PID" || fail "could not download Redshift $RS_VERSION"
sudo sh /workspace/redshift.run --accept --noprogress --nox11 -- --installpath "$RS_DIR" >/dev/null 2>&1 || true
rm -f /workspace/redshift.run
[ -f "$RS_DIR/redshift4c4d/R2026/Redshift/redshift4c4d.xso64" ] && [ -f "$RS_DIR/bin/libredshift-core.so" ] || fail "Redshift $RS_VERSION did not install"
sudo rm -rf "$C4D_DIR/bin/plugins/Redshift"
sudo cp -R "$RS_DIR/redshift4c4d/R2026/Redshift" "$C4D_DIR/bin/plugins/Redshift"
# A Cinema 4D missing a library fails every frame in seconds: check its libraries before it takes jobs. The
# Commandline, Redshift's core and two modules that load in every render (the one that saves the image, and
# the base); on Ubuntu 24.04 the modules miss WebKit 4.0, and no frame comes out. libcuda comes with the driver.
MISSING=$(for f in "$C4D_DIR/bin/Commandline" "$C4D_DIR/bin/corelibs/image.module.xso64" "$C4D_DIR/bin/corelibs/c4d_base.xso64" \
  $(find "$C4D_DIR" "$RS_DIR/bin" -name 'libredshift-core*.so' 2>/dev/null); do LD_LIBRARY_PATH="$C4D_DIR/bin:$C4D_DIR/bin/corelibs:$RS_DIR/bin" ldd "$f" 2>/dev/null; done \
  | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ' || true)
[ -z "$MISSING" ] || fail "Cinema 4D is missing libraries on Ubuntu $VERSION_ID: $MISSING"
for i in $(seq 1 30); do systemctl is-active --quiet maxon_app.service && break; sleep 2; done
systemctl is-active --quiet maxon_app.service || fail "the Maxon App service did not start"
fi

# The other renderers: the install.linux of each recipe.
{{INSTALLS}}

# ── 2. The Maxon license ─────────────────────────────────────────────────────
if [ "$WITH_C4D" = 1 ]; then
step licensing ""
say "signing in to Maxon"
LOGIN="./mx1 user login -u $(printf '%q' "$MAXON_EMAIL") -p $(printf '%q' "$MAXON_PASSWORD")"
SIGNED=0
for i in 1 2 3; do
  if (cd "$MX1_DIR" && as_agent env SHELL=/bin/bash script -qec "$LOGIN" /dev/null >/dev/null 2>&1); then SIGNED=1; break; fi
  sleep 10
done
unset LOGIN MAXON_PASSWORD
[ "$SIGNED" = 1 ] || fail "could not sign in to Maxon"
say "taking a Cinema 4D license"
mx1 license assign "$LICENSE" >/dev/null 2>&1 || true
if mx1 license list 2>/dev/null | grep 'Cinema 4D Commercial' | grep -q ' licensed'; then
  LICENSED=1
else
  fail "No free Maxon license"
fi
fi

# ── 3. The agent ─────────────────────────────────────────────────────────────
step starting ""
say "downloading the agent"
curl -fsSL -m 600 -H "Authorization: Bearer $TOKEN" "$SERVER/api/agent/download/linux" -o /tmp/rende-agent
sudo install -m 755 -o "$AGENT_USER" /tmp/rende-agent "$AGENT_HOME/rende-agent"
rm -f /tmp/rende-agent
printf '%s' "$TOKEN" | sudo tee "$AGENT_HOME/rende-agent.token" >/dev/null
sudo chown "$AGENT_USER" "$AGENT_HOME/rende-agent.token"
sudo chmod 600 "$AGENT_HOME/rende-agent.token"
LANES=$(nvidia-smi -L 2>/dev/null | grep -c '^GPU' || true)
[ "$LANES" -ge 1 ] 2>/dev/null || LANES=1
[ "$LANES" -le 8 ] || LANES=8
# The Redshift this VM installed; without Cinema 4D, the agent has none.
RS_ENV=
if [ "$WITH_C4D" = 1 ]; then RS_ENV="Environment=RENDE_REDSHIFT_VERSION=$RS_VERSION REDSHIFT_COREDATAPATH=$RS_DIR"; fi
sudo tee /etc/systemd/system/rende-agent.service >/dev/null <<UNIT
[Unit]
Description=Rende agent
After=network-online.target maxon_app.service
Wants=network-online.target

[Service]
User=$AGENT_USER
Environment=RENDE_SERVER_URL=$SERVER
Environment=RENDE_TOKEN_FILE=$AGENT_HOME/rende-agent.token
Environment=RENDE_RENDER_LANES=$LANES
$RS_ENV
ExecStart=$AGENT_HOME/rende-agent
Restart=always
RestartSec=10
# 76: the agent gave the Maxon license back (Shut down in Rende), so it stays off.
RestartPreventExitStatus=76

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now rende-agent.service
trap - ERR
say "done: the agent starts with $LANES render lanes"
`;
