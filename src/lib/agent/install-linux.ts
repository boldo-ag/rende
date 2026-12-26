/**
 * O SCRIPT DE INSTALAÇÃO DA TORRE LINUX (17/11/2026) — o que `GET /install/linux` entrega. No terminal da torre
 * (Ubuntu 22.04, com o driver da NVIDIA já instalado):
 *
 *   wget -qO- https://render.example.com/install/linux | sudo bash
 *
 * `wget` e não `curl`: o Ubuntu Desktop 22.04 vem sem o `curl` (a TOWER-02, 20/11/2026); o script instala o
 * `curl` que ele mesmo usa. O `curl -fsSL … | sudo bash` de antes continua valendo onde há `curl`.
 *
 * O script inteiro mora numa função (`main`) chamada na última linha: o bash lê o script do cano aos poucos, e
 * um comando que lê a entrada (o `script` do login da Maxon) comia o resto dele — o instalador parava depois de
 * "license taken", sem erro e sem agente (a TOWER-02, 20/11/2026). Com a função, o bash lê tudo antes.
 *
 * O irmão do `install/windows` (marco 6) com os passos do script das VMs (`src/lib/cloud/setup-script.ts`,
 * testado nas VMs da Massed e da Shadeform): o C4D 2026.4, o Redshift das torres no lugar do que vem com o C4D,
 * o Maxon App, a licença e o agente como serviço do systemd, que liga no boot sem ninguém logado. Instala e
 * atualiza com o MESMO comando: o que já está no lugar fica, e o agente é trocado quando a versão muda.
 *
 * O que ele pergunta (do teclado, `/dev/tty`: o script chega pelo cano do `curl`):
 *   - o token da máquina (o "Add machine" mostra), na primeira vez ou quando o guardado é recusado;
 *   - se a pessoa aceita os termos da Maxon, só quando vai instalar o Cinema 4D (23/12/2026, etapa 9b: antes, o
 *     `--accept` aceitava por ela, em silêncio);
 *   - o email e a senha da conta Maxon da farm, só quando a máquina ainda não tem a licença do C4D.
 * Nada disso aparece na tela nem fica no script; a senha vai direto para o `mx1` e some.
 *
 * OS RENDERIZADORES (22/12/2026, etapa 8c): o Cinema 4D só entra se for escolhido. Com o token, o script pergunta ao
 * Rende quais renderizadores ligados na farm sabem se instalar (`/api/agent/renderers`): com um só, instala esse; com
 * mais, a pessoa escolhe pelo número. Numa atualização, fica o que já está na máquina, sem perguntar; para acrescentar
 * outro, `… | sudo bash -s -- choose`. Sem o Cinema 4D, nem os pacotes dele nem a conta da Maxon entram.
 *
 * O agente roda como quem chamou o `sudo` (`SUDO_USER`): o C4D e o Maxon App guardam as preferências e o login
 * na pasta dele. O agente, o token e a configuração ficam em `~/rende-agent*`, como nas VMs; o "Update agent"
 * troca o executável na mesma pasta e o systemd o religa.
 *
 * O texto do bash não tem `${` nem crase (ele mora num template do JavaScript; o teste confere).
 */

import { MAXON_LICENSE, REDSHIFT_BUILD, REDSHIFT_VERSION, shellQuote } from '@/lib/cloud/setup-script';

import { isInstallServerUrl } from './install-windows';

export function installLinuxScript(serverUrl: string): string {
  if (!isInstallServerUrl(serverUrl)) throw new Error(`"${serverUrl}" is not a plain server address (https://host).`);
  const fill: Readonly<Record<string, string>> = {
    SERVER: shellQuote(serverUrl),
    LICENSE: shellQuote(MAXON_LICENSE),
    RS_VERSION: shellQuote(REDSHIFT_VERSION),
    RS_RUN: shellQuote(`redshift_${REDSHIFT_VERSION}_${REDSHIFT_BUILD}_linux_x64.run`),
    SERVER_PLAIN: serverUrl,
  };
  return SCRIPT.replace(/\{\{([A-Z_]+)\}\}/gu, (whole, key: string) => fill[key] ?? whole);
}

const SCRIPT = String.raw`#!/bin/bash
# Rende: installs or updates the render agent on this Linux machine (Ubuntu 22.04), and makes it start
# with the machine, even when nobody is logged in.
#
#   wget -qO- {{SERVER_PLAIN}}/install/linux | sudo bash
#
# First time: asks the machine token (Machines > Add machine in Rende shows it), which renderers to install and,
# only for Cinema 4D, the Maxon account of the farm. Next times: updates what changed and keeps the rest.
# To add a renderer later: wget -qO- {{SERVER_PLAIN}}/install/linux | sudo bash -s -- choose
#
# Everything runs inside main(), called on the last line: bash reads the whole script before it starts, so
# nothing that reads its input can eat the rest of the script.
main() {
set -E -o pipefail
export DEBIAN_FRONTEND=noninteractive

SERVER={{SERVER}}
LICENSE={{LICENSE}}
RS_VERSION={{RS_VERSION}}
RS_RUN={{RS_RUN}}
RS_DIR=/usr/redshift
C4D_DIR=/opt/maxon/cinema4dr2026.400
MX1_DIR=/opt/maxon/maxon_app/bin
WORK=/var/tmp/rende-install

step() { printf '\n\033[36m== %s\033[0m\n' "$*"; }
say() { printf '  %s\n' "$*"; }
fail() { trap - ERR; printf '\n\033[31m  FAILED: %s\033[0m\n  Send this screen to whoever takes care of Rende.\n' "$1"; exit 1; }
trap 'fail "the install stopped at line $LINENO"' ERR

[ "$(id -u)" = 0 ] || fail "run it with sudo: wget -qO- {{SERVER_PLAIN}}/install/linux | sudo bash"
AGENT_USER=$SUDO_USER
[ -n "$AGENT_USER" ] && [ "$AGENT_USER" != root ] || fail "run it with sudo from your own user, not as root"
AGENT_HOME=$(getent passwd "$AGENT_USER" | cut -d: -f6)
[ -d "$AGENT_HOME" ] || fail "there is no home folder for $AGENT_USER"
EXE=$AGENT_HOME/rende-agent
TOKEN_FILE=$AGENT_HOME/rende-agent.token
as_agent() { sudo -u "$AGENT_USER" -H "$@"; }
mx1() { (cd "$MX1_DIR" && as_agent ./mx1 "$@"); }
ask() { local answer; read -r "$@" answer </dev/tty; printf '%s' "$answer"; }

# ── 0. The machine ─────────────────────────────────────────────────────────
step "This machine"
VERSION_ID=$(. /etc/os-release && echo "$VERSION_ID")
say "Ubuntu $VERSION_ID, the agent runs as $AGENT_USER"
case "$VERSION_ID" in 22.04|24.04) ;; *) fail "Rende needs Ubuntu 22.04 (or 24.04); this is $VERSION_ID" ;; esac
GPUS=$(nvidia-smi -L 2>/dev/null | grep -c '^GPU' || true)
[ "$GPUS" -ge 1 ] 2>/dev/null || fail "no NVIDIA GPU answers. Install the driver first: sudo ubuntu-drivers install, then reboot and run this again"
nvidia-smi -L | sed 's/^/  /'
mkdir -p "$WORK"
# Um Ubuntu recém-instalado se atualiza sozinho logo depois do boot e segura o apt (a VM de teste,
# 18/11/2026). O "apt-get update" não espera a trava das listas: espera aqui, até 20 min. O padrão do pgrep
# casa só a atualização de verdade (/usr/bin/unattended-upgrade), não o unattended-upgrade-shutdown que o
# Ubuntu Desktop deixa ligado o tempo todo (a TOWER-02 esperou os 20 min à toa, 20/11/2026).
apt_busy() {
  systemctl is-active --quiet apt-daily.service || systemctl is-active --quiet apt-daily-upgrade.service \
    || systemctl is-active --quiet unattended-upgrades-run.service \
    || pgrep -x apt >/dev/null || pgrep -x apt-get >/dev/null || pgrep -x dpkg >/dev/null \
    || pgrep -f '^/usr/bin/python3 /usr/bin/unattended-upgrade( |$)' >/dev/null
}
for i in $(seq 1 240); do
  apt_busy || break
  [ "$i" = 1 ] && say "Ubuntu is updating itself; waiting for it to finish (up to 20 min)"
  sleep 5
done
for try in 1 2 3 4 5 6; do
  apt-get -o DPkg::Lock::Timeout=600 update -qq && break
  [ "$try" = 6 ] && fail "apt is still busy after 20 min (another update is running)"
  say "apt is busy; trying again in 30 s"
  sleep 30
done
# Ubuntu Desktop comes without curl; the token step needs it.
command -v curl >/dev/null || apt-get -o DPkg::Lock::Timeout=600 install -y -qq curl >/dev/null
# O driver da placa e o kernel não se atualizam sozinhos (04/12/2026): o Ubuntu trocou o driver da NVIDIA
# das duas torres sem reiniciar, o CUDA parou ("Driver/library version mismatch") e o Redshift renderizou na
# CPU, ~37 min por frame. Os pacotes ficam presos (apt-mark hold) e fora do unattended-upgrades; o resto do
# Ubuntu segue se atualizando. Para trocar o driver: a máquina parada no painel, unhold, atualiza, reinicia.
NV_PKGS=$(dpkg-query -W | awk '{print $1}' | cut -d: -f1 | sort -u \
  | grep -E '^(nvidia-|libnvidia-|xserver-xorg-video-nvidia|linux-modules-nvidia|linux-objects-nvidia|linux-signatures-nvidia|linux-generic-hwe|linux-image-generic-hwe|linux-headers-generic-hwe)' || true)
[ -n "$NV_PKGS" ] && apt-mark hold $NV_PKGS >/dev/null
cat > /etc/apt/apt.conf.d/51rende-sem-driver <<'EOF'
// Rende: render farm não troca driver de placa nem kernel sozinha (04/12/2026).
Unattended-Upgrade::Package-Blacklist {
    "nvidia-";
    "libnvidia-";
    "xserver-xorg-video-nvidia";
    "linux-";
};
EOF
say "GPU driver and kernel: no automatic updates"

# ── 1. The token ───────────────────────────────────────────────────────────
step "Machine token"
TOKEN=
[ -s "$TOKEN_FILE" ] && TOKEN=$(tr -d ' \r\n' < "$TOKEN_FILE")
download_agent() {
  curl -fsS -m 600 -H "Authorization: Bearer $1" "$SERVER/api/agent/download/linux" -o "$WORK/rende-agent" -w '%{http_code}' 2>/dev/null || true
}
for try in 1 2 3; do
  if [ -z "$TOKEN" ]; then
    say "In Rende: Machines > Add machine (or New token). Copy the token and paste it here. It will not show."
    TOKEN=$(ask -s -p '  Token: '); echo
    TOKEN=$(printf '%s' "$TOKEN" | tr -d ' \r\n')
    case "$TOKEN" in rende_m_*) ;; *) say "That is not a Rende machine token (rende_m_...)."; TOKEN=; continue ;; esac
  else
    say "Keeping $TOKEN_FILE"
  fi
  CODE=$(download_agent "$TOKEN")
  [ "$CODE" = 200 ] && break
  [ "$CODE" = 401 ] || fail "could not download the agent from $SERVER (HTTP $CODE)"
  say "Rende refused this token (a new one was made, or the machine was removed)."
  TOKEN=
done
[ "$CODE" = 200 ] || fail "no valid token"
printf '%s' "$TOKEN" > "$TOKEN_FILE"
chown "$AGENT_USER" "$TOKEN_FILE"
chmod 600 "$TOKEN_FILE"

# ── 2. The renderers ───────────────────────────────────────────────────────
step "Renderers"
RENDERERS=$(curl -fsS -m 60 -H "Authorization: Bearer $TOKEN" "$SERVER/api/agent/renderers") || fail "could not read the renderers from $SERVER"
[ -n "$RENDERERS" ] || fail "no renderer is turned on. In Rende, turn one on in Settings > Renderers, and run this again"
# One line per renderer: id|name|needs Cinema 4D|has its own install|program;program
has_program() {
  local program found=1
  while IFS= read -r program; do
    [ -n "$program" ] || continue
    if [ -x "$program" ] || command -v "$program" >/dev/null 2>&1; then found=0; fi
  done <<< "$(printf '%s' "$1" | tr ';' '\n')"
  return $found
}
WITH_C4D=0
CHOSEN=
COUNT=0
HERE=
while IFS='|' read -r r_id r_name r_c4d r_own r_programs; do
  COUNT=$((COUNT + 1))
  r_here=1
  if [ "$r_c4d" = 1 ] && [ ! -x "$C4D_DIR/bin/Commandline" ]; then r_here=0; fi
  if [ "$r_own" = 1 ] && ! has_program "$r_programs"; then r_here=0; fi
  if [ "$r_here" = 1 ]; then HERE="$HERE $COUNT"; fi
done <<< "$RENDERERS"
# A machine with Cinema 4D keeps it, even when Redshift is turned off on the farm.
[ -x "$C4D_DIR/bin/Commandline" ] && WITH_C4D=1
if [ "$COUNT" = 1 ]; then
  PICK=1
elif [ "$1" != choose ] && { [ -n "$HERE" ] || [ "$WITH_C4D" = 1 ]; }; then
  PICK=$HERE
  say "keeping what this machine has (to add another, run this with: sudo bash -s -- choose)"
else
  N=0
  while IFS='|' read -r r_id r_name r_c4d r_own r_programs; do
    N=$((N + 1))
    NOTE=
    [ "$r_c4d" = 1 ] && NOTE=" (takes a Maxon license)"
    case " $HERE " in *" $N "*) NOTE=" (already here)" ;; esac
    say "$N. $r_name$NOTE"
  done <<< "$RENDERERS"
  for try in 1 2 3; do
    PICK=$(ask -p '  Which ones? The numbers, with a space between them: ' | tr ',' ' ')
    GOOD=1
    [ -n "$(printf '%s' "$PICK" | tr -d ' ')" ] || GOOD=0
    for n in $PICK; do
      case "$n" in *[!0-9]*) GOOD=0 ;; *) { [ "$n" -ge 1 ] && [ "$n" -le "$COUNT" ]; } || GOOD=0 ;; esac
    done
    [ "$GOOD" = 1 ] && break
    say "Type numbers from 1 to $COUNT."
  done
  [ "$GOOD" = 1 ] || fail "no renderer was chosen"
fi
N=0
while IFS='|' read -r r_id r_name r_c4d r_own r_programs; do
  N=$((N + 1))
  case " $PICK " in *" $N "*) ;; *) continue ;; esac
  say "$r_name"
  if [ "$r_c4d" = 1 ]; then WITH_C4D=1; fi
  if [ "$r_own" = 1 ]; then CHOSEN="$CHOSEN $r_id"; fi
done <<< "$RENDERERS"
echo 'DPkg::Lock::Timeout "600";' > /etc/apt/apt.conf.d/99rende-lock

if [ "$WITH_C4D" = 1 ]; then
# ── 2a. Cinema 4D, Redshift and the Maxon App ──────────────────────────────
step "Cinema 4D 2026.4 and Redshift $RS_VERSION"
apt-get -o DPkg::Lock::Timeout=600 install -y -qq wget libgl1 libglu1-mesa libxi6 libxrender1 libxrandr2 libxcursor1 libxinerama1 \
  libfontconfig1 libfreetype6 libsm6 libice6 libxext6 libx11-6 libxtst6 libxkbcommon0 libegl1 libnss3 \
  locales libnotify4 ethtool libvulkan1 vulkan-tools libgomp1 libtbb12 >/dev/null
# Cinema 4D needs WebKit 4.0; Ubuntu 24.04 has only 4.1, so it borrows 4.0 from 22.04 (only what is missing).
case "$VERSION_ID" in
  24.04)
    printf '%s\n' 'deb http://archive.ubuntu.com/ubuntu jammy main universe' 'deb http://archive.ubuntu.com/ubuntu jammy-updates main universe' \
      'deb http://security.ubuntu.com/ubuntu jammy-security main universe' > /etc/apt/sources.list.d/rende-jammy.list
    printf '%s\n' 'Package: *' 'Pin: release n=jammy' 'Pin-Priority: 100' > /etc/apt/preferences.d/rende-jammy
    apt-get -o DPkg::Lock::Timeout=600 update -qq
    RELEASE_LIBS="libsoup-2.4-1 libwebkit2gtk-4.0-37" ;;
  *) RELEASE_LIBS="libsoup2.4-1 libwebkit2gtk-4.0-37" ;;
esac
apt-get -o DPkg::Lock::Timeout=600 install -y -qq $RELEASE_LIBS >/dev/null
# The ctypes of c4dpy (\`import maxon\`) needs libffi.so.6, which Ubuntu dropped after 20.04
# (the test VM, 18/11/2026): the 20.04 package, checked by its SHA-256.
if [ ! -e /usr/lib/x86_64-linux-gnu/libffi.so.6 ]; then
  wget -q http://archive.ubuntu.com/ubuntu/pool/main/libf/libffi/libffi6_3.2.1-8_amd64.deb -O "$WORK/libffi6.deb"
  echo "fa26945b0aadfc72ec623c68be9cc59235a7fe42e2388f7015fd131f4fb06dc9  $WORK/libffi6.deb" | sha256sum -c --quiet >/dev/null || fail "libffi6 did not download right"
  apt-get -o DPkg::Lock::Timeout=600 install -y -qq "$WORK/libffi6.deb" >/dev/null
fi
locale-gen en_US.UTF-8 >/dev/null

# Cinema 4D, Redshift and the Maxon App are Maxon's, not Rende's: whoever installs them accepts the terms.
RS_MARK=$RS_DIR/.rende-version
if [ ! -x "$C4D_DIR/bin/Commandline" ] || [ ! -x "$MX1_DIR/mx1" ] || [ "$(cat "$RS_MARK" 2>/dev/null)" != "$RS_VERSION" ]; then
  say "Cinema 4D, Redshift and the Maxon App are made by Maxon. Their license agreement:"
  say "https://www.maxon.net/en/legal/eula"
  ACCEPTED=$(ask -p '  Do you accept it? (y/N) ')
  case "$ACCEPTED" in y|Y|yes|Yes) ;; *) fail "without the terms of Maxon, Cinema 4D and Redshift cannot be installed. Nothing new of them was installed" ;; esac
fi

RS_PID=
if [ "$(cat "$RS_MARK" 2>/dev/null)" != "$RS_VERSION" ]; then
  say "downloading Redshift $RS_VERSION (1.6 GB) while Cinema 4D installs"
  wget -q "https://installer.maxon.net/installer/rs/$RS_RUN" -O "$WORK/redshift.run" &
  RS_PID=$!
fi
if [ -x "$C4D_DIR/bin/Commandline" ]; then
  say "Cinema 4D 2026.4 is already here"
else
  say "installing Cinema 4D 2026.4"
  (cd "$WORK" && wget -q https://mx-app-blob-prod.maxon.net/mx-package-production/installer/linux/maxon/cinema4d/releases/2026.4.0/Cinema4D_2026_2026.4_Linux.sh \
    && sh Cinema4D_2026_2026.4_Linux.sh --accept --noprogress --nox11 | tail -2 && rm -f Cinema4D_2026_2026.4_Linux.sh)
  [ -x "$C4D_DIR/bin/Commandline" ] || fail "Cinema 4D did not install"
fi
if [ -n "$RS_PID" ]; then
  say "installing Redshift $RS_VERSION (Cinema 4D brings an older one)"
  wait "$RS_PID" || fail "could not download Redshift $RS_VERSION"
  sh "$WORK/redshift.run" --accept --noprogress --nox11 -- --installpath "$RS_DIR" >/dev/null 2>&1 || true
  rm -f "$WORK/redshift.run"
  [ -f "$RS_DIR/redshift4c4d/R2026/Redshift/redshift4c4d.xso64" ] && [ -f "$RS_DIR/bin/libredshift-core.so" ] || fail "Redshift $RS_VERSION did not install"
  rm -rf "$C4D_DIR/bin/plugins/Redshift"
  cp -R "$RS_DIR/redshift4c4d/R2026/Redshift" "$C4D_DIR/bin/plugins/Redshift"
  printf '%s' "$RS_VERSION" > "$RS_MARK"
else
  say "Redshift $RS_VERSION is already here"
fi
if [ -x "$MX1_DIR/mx1" ]; then
  say "the Maxon App is already here"
else
  say "installing the Maxon App"
  (cd "$WORK" && wget -q https://mx-app-blob-prod.maxon.net/mx-package-production/website/linux/maxon/maxonapp/releases/2026.5.1/Maxon_App_2026.5.1_Linux.sh \
    && sh Maxon_App_2026.5.1_Linux.sh --accept --noprogress --nox11 2>&1 | tail -2 && rm -f Maxon_App_2026.5.1_Linux.sh)
fi
# A Cinema 4D missing a library fails every frame in seconds: check before it takes jobs.
MISSING=$(for f in "$C4D_DIR/bin/Commandline" "$C4D_DIR/bin/corelibs/image.module.xso64" "$C4D_DIR/bin/corelibs/c4d_base.xso64" "$RS_DIR/bin/libredshift-core.so"; do
  LD_LIBRARY_PATH="$C4D_DIR/bin:$C4D_DIR/bin/corelibs:$RS_DIR/bin" ldd "$f" 2>/dev/null; done | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ' || true)
[ -z "$MISSING" ] || fail "Cinema 4D is missing libraries: $MISSING"
for i in $(seq 1 30); do systemctl is-active --quiet maxon_app.service && break; sleep 2; done
systemctl is-active --quiet maxon_app.service || fail "the Maxon App service did not start"

# ── 3. The Maxon license ───────────────────────────────────────────────────
step "Maxon license"
licensed() { mx1 license list 2>/dev/null | grep 'Cinema 4D Commercial' | grep -q ' licensed'; }
if licensed; then
  say "this machine already has the Cinema 4D license"
else
  say "Sign in with the Maxon account of the farm (it takes one Cinema 4D license). Nothing shows or is kept."
  SIGNED=0
  for try in 1 2 3; do
    MAXON_EMAIL=$(ask -p '  Maxon email: ')
    MAXON_PASSWORD=$(ask -s -p '  Maxon password: '); echo
    LOGIN="./mx1 user login -u $(printf '%q' "$MAXON_EMAIL") -p $(printf '%q' "$MAXON_PASSWORD")"
    if (cd "$MX1_DIR" && as_agent env SHELL=/bin/bash script -qec "$LOGIN" /dev/null </dev/null >/dev/null 2>&1); then SIGNED=1; fi
    unset LOGIN MAXON_PASSWORD
    [ "$SIGNED" = 1 ] && break
    say "Maxon did not accept it. Try again."
  done
  [ "$SIGNED" = 1 ] || fail "could not sign in to Maxon"
  mx1 license assign "$LICENSE" >/dev/null 2>&1 || true
  licensed || fail "No free Maxon license: release one (Maxon App on another machine, or my.maxon.net) and run this again"
  say "license taken"
fi
fi

# ── 3b. The renderers of the recipes ───────────────────────────────────────
for id in $CHOSEN; do
  LINE=$(printf '%s\n' "$RENDERERS" | grep "^$id|")
  NAME=$(printf '%s' "$LINE" | cut -d'|' -f2)
  PROGRAMS=$(printf '%s' "$LINE" | cut -d'|' -f5)
  step "$NAME"
  if has_program "$PROGRAMS"; then say "already here"; continue; fi
  say "installing (it can take some minutes)"
  curl -fsS -m 60 -H "Authorization: Bearer $TOKEN" "$SERVER/api/agent/renderers/$id" -o "$WORK/renderer.sh" || fail "could not read the install of $NAME"
  bash "$WORK/renderer.sh" </dev/null >"$WORK/renderer.log" 2>&1 || { tail -5 "$WORK/renderer.log" | sed 's/^/  /'; fail "the install of $NAME failed"; }
  rm -f "$WORK/renderer.sh"
  has_program "$PROGRAMS" || fail "$NAME did not install: its program is not in any of the places of the recipe"
  say "installed"
done

# ── 4. The agent ───────────────────────────────────────────────────────────
step "The agent"
NEW_VERSION=$(chmod +x "$WORK/rende-agent" && "$WORK/rende-agent" --version 2>/dev/null || true)
OLD_VERSION=$([ -x "$EXE" ] && "$EXE" --version 2>/dev/null || true)
say "$NEW_VERSION"
if [ "$1" != choose ] && [ "$NEW_VERSION" = "$OLD_VERSION" ] && systemctl is-active --quiet rende-agent.service; then
  say "already up to date and running"
  rm -f "$WORK/rende-agent"
  exit 0
fi
systemctl stop rende-agent.service 2>/dev/null || true
install -m 755 -o "$AGENT_USER" "$WORK/rende-agent" "$EXE"
rm -f "$WORK/rende-agent"
LANES=$GPUS
[ "$LANES" -le 8 ] || LANES=8
# The CPU power for the machine page (RAPL, 20/11/2026): since 2020 only root reads the energy counter.
# A udev rule gives it to the agent's group, at every boot; the loop does it now.
AGENT_GROUP=$(id -gn "$AGENT_USER")
cat > /etc/udev/rules.d/90-rende-rapl.rules <<RULES
SUBSYSTEM=="powercap", KERNEL=="intel-rapl:*", RUN+="/bin/sh -c 'chgrp $AGENT_GROUP /sys%p/energy_uj; chmod g+r /sys%p/energy_uj'"
RULES
udevadm control --reload 2>/dev/null || true
for f in /sys/class/powercap/intel-rapl:*/energy_uj; do [ -e "$f" ] && { chgrp "$AGENT_GROUP" "$f"; chmod g+r "$f"; } || true; done
# "Restart machine" (04/12/2026): the agent runs "sudo -n systemctl reboot"; its user may run only that.
cat > /etc/sudoers.d/rende-agent <<SUDO
$AGENT_USER ALL=(root) NOPASSWD: /usr/bin/systemctl reboot
SUDO
chmod 440 /etc/sudoers.d/rende-agent
visudo -cqf /etc/sudoers.d/rende-agent || { rm -f /etc/sudoers.d/rende-agent; say "could not allow the panel restart (sudoers)"; }
# Without Cinema 4D, the agent has no Redshift to talk about.
RS_UNIT=
RS_ENV=
if [ "$WITH_C4D" = 1 ]; then
  RS_ENV="RENDE_REDSHIFT_VERSION=$RS_VERSION REDSHIFT_COREDATAPATH=$RS_DIR"
  RS_UNIT="Environment=$RS_ENV"
fi
cat > /etc/systemd/system/rende-agent.service <<UNIT
[Unit]
Description=Rende agent
After=network-online.target maxon_app.service
Wants=network-online.target

[Service]
User=$AGENT_USER
Environment=RENDE_SERVER_URL=$SERVER
Environment=RENDE_TOKEN_FILE=$TOKEN_FILE
Environment=RENDE_RENDER_LANES=$LANES
$RS_UNIT
ExecStart=$EXE
Restart=always
RestartSec=10
# 76: the agent gave the Maxon license back, so it stays off.
RestartPreventExitStatus=76

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload

step "Check (settings, renderers and GPUs)"
as_agent env RENDE_SERVER_URL="$SERVER" RENDE_TOKEN_FILE="$TOKEN_FILE" RENDE_RENDER_LANES="$LANES" $RS_ENV "$EXE" --check \
  || fail "the check failed: the agent is not running"

systemctl enable --now rende-agent.service >/dev/null 2>&1
sleep 5
systemctl is-active --quiet rende-agent.service || { journalctl -u rende-agent.service -n 15 --no-pager | sed 's/^/  /'; fail "the agent did not start"; }
trap - ERR

step "Running"
say "The agent renders with $LANES lane(s), one render per GPU, and starts with the machine."
journalctl -u rende-agent.service -n 3 --no-pager -o cat | sed 's/^/  /'
echo
say "Update later: run the same command again (or Update agent in Rende)."
say "Stop it taking work: switch off Takes jobs in Machines (it keeps running, idle)."
say "Stop it for good: sudo systemctl disable --now rende-agent"
}
main "$@"
`;
