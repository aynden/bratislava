#!/usr/bin/env bash
# Interactive one-shot installer for Living Bratislava on a fresh Ubuntu / Debian VM.
# Installs Docker, Node.js 22, uv, configures firewall & .env, bakes the 3D city tiles
# (167k+ buildings, DPB transit shapes, 14 historic maps, 3 tours, 8 overlays, records),
# and launches the app via Docker Compose.
#
# Usage (from the cloned repo):
#   bash cities/bratislava/install-vm.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
  RUN_USER="${SUDO_USER:-root}"
else
  command -v sudo >/dev/null 2>&1 || { echo "Error: please run as root or install sudo."; exit 1; }
  SUDO="sudo"
  RUN_USER="$(id -un)"
fi

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

command -v apt-get >/dev/null 2>&1 || die "This installer supports Ubuntu / Debian (apt-get not found)."

# Detect public IP (best effort, for display only)
PUBLIC_IP="$(curl -fsS --max-time 3 https://api.ipify.org 2>/dev/null || curl -fsS --max-time 3 https://ifconfig.me 2>/dev/null || echo "<YOUR_VM_IP>")"

printf '\n\033[1mLiving Bratislava — VM Installer\033[0m\n'
printf 'Repository : %s\n' "$REPO_DIR"
printf 'Detected IP: %s\n\n' "$PUBLIC_IP"

echo "How would you like to expose Living Bratislava?"
echo "  1) Domain name with automatic HTTPS via Caddy (ports 80 & 443) [recommended]"
echo "  2) Public IP over HTTP (no domain required; choose port, default 80)"
echo "  3) Cloudflare Tunnel (zero open ports; requires a Cloudflare Tunnel token)"
echo "  4) Localhost only (127.0.0.1:8787 — behind your own reverse proxy)"
printf 'Choose [1-4] (default 2): '
read -r MODE
MODE="${MODE:-2}"

SITE=""
PUBLIC_URL=""
TRUST_PROXY="none"
EXPOSED_PORT="80"
TUNNEL_TOKEN=""
COMPOSE_PROFILE=""

case "$MODE" in
  1)
    while [ -z "$SITE" ]; do
      printf 'Enter your domain name (e.g. bratislava.example.com): '
      read -r SITE
      SITE="${SITE#https://}"; SITE="${SITE#http://}"; SITE="${SITE%/}"
    done
    PUBLIC_URL="https://${SITE}"
    TRUST_PROXY="proxy"
    COMPOSE_PROFILE="caddy"
    echo "Note: make sure DNS A record for ${SITE} points to ${PUBLIC_IP}."
    ;;
  2)
    printf 'Public HTTP port to listen on (default 80, or e.g. 8787): '
    read -r EXPOSED_PORT
    EXPOSED_PORT="${EXPOSED_PORT:-80}"
    case "$EXPOSED_PORT" in
      ''|*[!0-9]*) die "Invalid port: $EXPOSED_PORT" ;;
    esac
    if [ "$EXPOSED_PORT" -eq 80 ]; then
      PUBLIC_URL="http://${PUBLIC_IP}"
    else
      PUBLIC_URL="http://${PUBLIC_IP}:${EXPOSED_PORT}"
    fi
    TRUST_PROXY="none"
    ;;
  3)
    while [ -z "$PUBLIC_URL" ]; do
      printf 'Enter your Cloudflare public URL (e.g. https://bratislava.example.com): '
      read -r PUBLIC_URL
      PUBLIC_URL="${PUBLIC_URL%/}"
    done
    while [ -z "$TUNNEL_TOKEN" ]; do
      printf 'Paste your Cloudflare Tunnel token (input hidden): '
      read -rsp "" TUNNEL_TOKEN
      echo ""
    done
    TRUST_PROXY="cloudflare"
    COMPOSE_PROFILE="tunnel"
    ;;
  4)
    PUBLIC_URL="http://127.0.0.1:8787"
    TRUST_PROXY="proxy"
    ;;
  *)
    die "Invalid choice: $MODE (expected 1, 2, 3, or 4)"
    ;;
esac

printf 'Configure UFW firewall (always keeps SSH open)? [Y/n]: '
read -r SETUP_UFW
SETUP_UFW="${SETUP_UFW:-Y}"

SKIP_BAKE="no"
if [ -f "$REPO_DIR/web/public/city/meta.json" ] && grep -q '"city":"bratislava"' "$REPO_DIR/web/public/city/meta.json"; then
  printf 'Existing Bratislava 3D tiles found in web/public/city/. Reuse them? [Y/n]: '
  read -r REUSE_TILES
  REUSE_TILES="${REUSE_TILES:-Y}"
  case "$REUSE_TILES" in
    [Yy]*) SKIP_BAKE="yes" ;;
  esac
fi

say "1/6 Installing system dependencies (Docker, Node.js 22, uv)"
export DEBIAN_FRONTEND=noninteractive
$SUDO apt-get update -qq
$SUDO apt-get install -yq ca-certificates curl gnupg git build-essential python3 ufw

# Ensure enough memory/swap for the one-time 3D city bake (~4 GB total)
TOTAL_MEM_MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
TOTAL_SWAP_MB="$(awk '/SwapTotal/ {print int($2/1024)}' /proc/meminfo)"
if [ "$SKIP_BAKE" = "no" ] && [ $((TOTAL_MEM_MB + TOTAL_SWAP_MB)) -lt 3600 ] && [ ! -f /swapfile ]; then
  say "Adding 2 GB swapfile so the one-time tile bake has plenty of headroom"
  $SUDO fallocate -l 2G /swapfile
  $SUDO chmod 600 /swapfile
  $SUDO mkswap -q /swapfile
  $SUDO swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | $SUDO tee -a /etc/fstab >/dev/null
fi

# Docker + Compose plugin
if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | $SUDO sh
fi
$SUDO systemctl enable --now docker
if [ "$RUN_USER" != "root" ]; then
  $SUDO usermod -aG docker "$RUN_USER" || true
fi

# Node.js 22 LTS (required >= 20.19)
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJ="$(node -v | sed 's/^v//' | cut -d. -f1)"
  NODE_MIN="$(node -v | sed 's/^v//' | cut -d. -f2)"
  if [ "$NODE_MAJ" -gt 20 ] || { [ "$NODE_MAJ" -eq 20 ] && [ "$NODE_MIN" -ge 19 ]; }; then
    NEED_NODE=0
  fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  say "Installing Node.js 22 LTS"
  if [ -n "$SUDO" ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash -
  else
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  fi
  $SUDO apt-get install -yq nodejs
fi

# uv (for the Python 3.12 bake environment)
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  say "Installing uv"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
fi

say "2/6 Writing .env configuration"
{
  echo "CITY=bratislava"
  echo "COMPOSE_PROJECT_NAME=living-bratislava"
  echo "TRUST_PROXY=${TRUST_PROXY}"
  [ -n "$PUBLIC_URL" ] && echo "PUBLIC_URL=${PUBLIC_URL}"
  [ -n "$SITE" ] && echo "SITE=${SITE}"
} > "$REPO_DIR/.env"

if [ "$MODE" = "3" ]; then
  umask 077
  printf 'TUNNEL_TOKEN=%s\n' "$TUNNEL_TOKEN" > "$REPO_DIR/.env.tunnel"
  umask 022
fi

# For mode 2 (public IP HTTP), write a clean compose.override.yml so compose.yaml stays untouched
if [ "$MODE" = "2" ]; then
  cat > "$REPO_DIR/compose.override.yml" <<EOF
services:
  app:
    ports: !override
      - "0.0.0.0:${EXPOSED_PORT}:8787"
EOF
else
  rm -f "$REPO_DIR/compose.override.yml"
fi

if [ "$SKIP_BAKE" = "no" ]; then
  say "3/6 Installing Node dependencies and baking Bratislava 3D tiles (takes ~10–15 min once)"
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
  CITY=bratislava npm run bake
else
  say "3/6 Skipping bake (reusing existing Bratislava tiles in web/public/city/)"
fi

say "4/6 Configuring firewall"
case "$SETUP_UFW" in
  [Yy]*)
    $SUDO ufw allow OpenSSH >/dev/null
    case "$MODE" in
      1)
        $SUDO ufw allow 80/tcp >/dev/null
        $SUDO ufw allow 443/tcp >/dev/null
        ;;
      2)
        $SUDO ufw allow "${EXPOSED_PORT}/tcp" >/dev/null
        ;;
    esac
    $SUDO ufw --force enable >/dev/null
    ;;
  *)
    warn "Skipping UFW setup (remember to allow your web port in your VM / cloud security group)."
    ;;
esac

say "5/6 Building and starting Docker containers"
if docker info >/dev/null 2>&1; then
  DC="docker compose"
else
  DC="$SUDO docker compose"
fi

if [ -n "$COMPOSE_PROFILE" ]; then
  $DC --profile "$COMPOSE_PROFILE" up -d --build
else
  $DC up -d --build
fi

say "6/6 Waiting for Living Bratislava to become healthy"
HEALTH_PORT=8787
[ "$MODE" = "2" ] && HEALTH_PORT="$EXPOSED_PORT"
OK=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${HEALTH_PORT}/api/health" >/dev/null 2>&1; then
    OK=1
    break
  fi
  sleep 2
done

printf '\n\033[1;32mLiving Bratislava is up!\033[0m\n'
printf '  URL    : %s\n' "$PUBLIC_URL"
if [ "$OK" -eq 1 ]; then
  printf '  Health : OK (http://127.0.0.1:%s/api/health)\n' "$HEALTH_PORT"
else
  warn "Health check is still warming up — check logs with: $DC logs -f app"
fi
PROFILE_FLAG=""
[ -n "$COMPOSE_PROFILE" ] && PROFILE_FLAG=" --profile ${COMPOSE_PROFILE}"
printf '\nUseful commands:\n'
printf '  Logs    : %s%s logs -f app\n' "$DC" "$PROFILE_FLAG"
printf '  Restart : %s%s restart app\n' "$DC" "$PROFILE_FLAG"
printf '  Update  : git pull && %s%s up -d --build\n' "$DC" "$PROFILE_FLAG"
if [ "$RUN_USER" != "root" ]; then
  printf '\nNote: log out and back in once so "%s" can run docker without sudo.\n' "$RUN_USER"
fi
