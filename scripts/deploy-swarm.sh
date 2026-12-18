#!/usr/bin/env bash
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/opt/bloomshock}"
STACK_NAME="${STACK_NAME:-bloomshock}"
OVERLAY_NET="${OVERLAY_NET:-bloomshock-net}"
CADDY_CONTAINER="${CADDY_CONTAINER:-rig-caddy-1}"
CADDYFILE="${CADDYFILE:-/opt/rig/caddy/Caddyfile}"
CADDY_LOCK="${CADDY_LOCK:-/var/lock/caddy-deploy.lock}"
DOMAIN="${DOMAIN:-bloomshock.the9grounds.com}"
CADDY_TLS_CERT="${CADDY_TLS_CERT:-/config/certs/the9grounds.pem}"
CADDY_TLS_KEY="${CADDY_TLS_KEY:-/config/certs/the9grounds.key}"
WEB_DOMAIN="${WEB_DOMAIN:-bloomshock.app}"
WEB_TLS_CERT="${WEB_TLS_CERT:-/config/certs/bloomshock.app.pem}"
WEB_TLS_KEY="${WEB_TLS_KEY:-/config/certs/bloomshock.app.key}"
ENV_FILE="${DEPLOY_DIR}/.env"

cd "${DEPLOY_DIR}"

# 1. Ensure production .env exists with secure random secrets
if [[ ! -f "${ENV_FILE}" ]]; then
  echo "[bloomshock] Generating ${ENV_FILE} with secure random secrets..."
  (
    umask 077
    TMP_ENV="$(mktemp "${ENV_FILE}.XXXXXX")"
    trap 'rm -f "${TMP_ENV}"' EXIT

    JWT_SECRET="$(openssl rand -hex 32)"
    SERVER_SECRET="$(openssl rand -hex 32)"
    POSTGRES_PASSWORD="$(openssl rand -hex 24)"
    REVENUECAT_WEBHOOK_AUTH="$(openssl rand -hex 32)"
    MODERATION_OPERATOR_SECRET="$(openssl rand -hex 32)"
    ADMIN_API_KEY="$(openssl rand -hex 32)"
    cat > "${TMP_ENV}" <<EOF
NODE_ENV=production
HOST=0.0.0.0
PORT=4000
CORS_ORIGIN=https://${DOMAIN}
PUBLIC_BASE_URL=https://${DOMAIN}
TRUST_PROXY=1
POSTGRES_USER=bloomshock
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
POSTGRES_DB=bloomshock
REDIS_URL=redis://redis:6379
JWT_SECRET=${JWT_SECRET}
# Preserve SERVER_SECRET across deployments. It determines weather history.
SERVER_SECRET=${SERVER_SECRET}
REVENUECAT_WEBHOOK_AUTH=${REVENUECAT_WEBHOOK_AUTH}
REVENUECAT_ALLOW_SANDBOX=false
MODERATION_OPERATOR_SECRET=${MODERATION_OPERATOR_SECRET}
ADMIN_API_KEY=${ADMIN_API_KEY}
ADMOB_SSV_VERIFY_SIGNATURE=true
ADMOB_SSV_SECRET=
# Configure production AdMob App IDs and a JSON map of rewarded ad units before deploying.
# EXPO_PUBLIC_ADMOB_ANDROID_APP_ID=
# EXPO_PUBLIC_ADMOB_IOS_APP_ID=
# ADMOB_AD_UNIT_MAP=
DAILY_STORM_ATTESTATION_SECRET=
DAILY_STORM_REQUIRE_ATTESTATION=false
OAUTH_GOOGLE_CLIENT_IDS=
OAUTH_APPLE_CLIENT_IDS=
POSTHOG_API_KEY=
POSTHOG_HOST=https://us.i.posthog.com
SEASON_ONE_START_MS=
ASN_DB_PATH=
GACHA_ALLOWED_REGIONS=
GACHA_DAILY_PURCHASED_LIMIT=
FCM_SERVICE_ACCOUNT_JSON=
BODY_LIMIT_BYTES=65536
REQUESTS_PER_MINUTE=120
SESSION_TTL_MS=2592000000
CONFIG_VERSION=m3-v1
EOF

    if PUSH_SIGNING_KEY="$(openssl genpkey -algorithm Ed25519 -outform DER | openssl base64 -A)" \
      && [[ "${PUSH_SIGNING_KEY}" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]; then
      printf 'PUSH_SIGNING_KEY=%s\n' "${PUSH_SIGNING_KEY}" >> "${TMP_ENV}"
    fi

    chmod 600 "${TMP_ENV}"
    # Publish the complete file without replacing secrets created by another run.
    if ! ln "${TMP_ENV}" "${ENV_FILE}"; then
      [[ -f "${ENV_FILE}" ]]
    fi
  )
fi

# Backfill settings added after the original environment was generated.
(
  umask 077
  flock -x 200
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  if [[ -z "${PUBLIC_BASE_URL:-}" ]]; then
    printf '\nPUBLIC_BASE_URL=https://%s\n' "${DOMAIN}" >> "${ENV_FILE}"
  fi
  if [[ -z "${MODERATION_OPERATOR_SECRET:-}" ]]; then
    printf '\nMODERATION_OPERATOR_SECRET=%s\n' "$(openssl rand -hex 32)" >> "${ENV_FILE}"
  fi
  if [[ -z "${ADMIN_API_KEY:-}" ]]; then
    printf '\nADMIN_API_KEY=%s\n' "$(openssl rand -hex 32)" >> "${ENV_FILE}"
  fi
) 200>"${ENV_FILE}.lock"

set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

if ! command -v python3 >/dev/null 2>&1; then
  echo "[bloomshock] ERROR: python3 is required to validate production AdMob configuration." >&2
  exit 1
fi
python3 - <<'PY'
import json
import os
import re

test_publisher = "3940256099942544"
app_id_pattern = re.compile(r"ca-app-pub-([0-9]{16})~[0-9]{10}")
unit_id_pattern = re.compile(r"ca-app-pub-([0-9]{16})/[0-9]{10}")
placements = {
    "harvest_bonus", "incubator_boost", "contract_fragment", "post_raid_shield",
    "restock_peek", "shatter_seed",
}


def invalid(setting):
    raise SystemExit(f"[bloomshock] ERROR: {setting} requires production AdMob IDs.")


def valid_id(value, pattern):
    match = pattern.fullmatch(value) if isinstance(value, str) else None
    return bool(match and match.group(1) not in {test_publisher, "0000000000000000"}
                and not value.endswith(("~0000000000", "/0000000000")))


for app_id_settings in (
    ("ADMOB_ANDROID_APP_ID", "EXPO_PUBLIC_ADMOB_ANDROID_APP_ID"),
    ("ADMOB_IOS_APP_ID", "EXPO_PUBLIC_ADMOB_IOS_APP_ID"),
):
    configured = [(name, os.environ[name]) for name in app_id_settings if os.environ.get(name)]
    if not configured:
        invalid(" or ".join(app_id_settings))
    for name, value in configured:
        if not valid_id(value, app_id_pattern):
            invalid(name)

try:
    ad_unit_map = json.loads(os.environ.get("ADMOB_AD_UNIT_MAP", ""))
except ValueError:
    invalid("ADMOB_AD_UNIT_MAP")
if not isinstance(ad_unit_map, dict) or ad_unit_map.keys() != placements:
    invalid("ADMOB_AD_UNIT_MAP")
for placement, value in ad_unit_map.items():
    units = value if isinstance(value, list) else [value]
    if not units or not all(valid_id(unit, unit_id_pattern) for unit in units):
        invalid(f"ADMOB_AD_UNIT_MAP[{placement}]")

for name, value in os.environ.items():
    if re.fullmatch(r"EXPO_PUBLIC_ADMOB_(ANDROID|IOS)_.+_AD_UNIT_ID", name):
        if not valid_id(value, unit_id_pattern):
            invalid(name)
PY

# 2. Ensure attachable Swarm overlay network exists and Caddy is attached
export OVERLAY_NET
if ! docker network inspect "${OVERLAY_NET}" >/dev/null 2>&1; then
  echo "[bloomshock] Creating attachable overlay network ${OVERLAY_NET}..."
  docker network create --driver overlay --attachable "${OVERLAY_NET}"
fi

if ! docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "${CADDY_CONTAINER}" | grep -qw "${OVERLAY_NET}"; then
  echo "[bloomshock] Connecting ${CADDY_CONTAINER} to ${OVERLAY_NET}..."
  docker network connect "${OVERLAY_NET}" "${CADDY_CONTAINER}"
fi

# 3. Build immutable release-tagged images so Swarm triggers real rolling updates
if [[ -z "${IMAGE_TAG:-}" ]]; then
  SHORT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo 'rel')"
  IMAGE_TAG="${SHORT_SHA}-$(date -u +%Y%m%d%H%M%S)"
fi
export IMAGE_TAG

echo "[bloomshock] Building bloomshock-api:${IMAGE_TAG}..."
docker build -f Dockerfile.api -t "bloomshock-api:${IMAGE_TAG}" -t "bloomshock-api:latest" .

echo "[bloomshock] Building bloomshock-web:${IMAGE_TAG}..."
docker build -f Dockerfile.web \
  --build-arg VITE_REPLAY_MEDIA_BASE_URL="${REPLAY_R2_PUBLIC_BASE_URL:-}" \
  --build-arg VITE_ONELINK_URL --build-arg VITE_PLAY_STORE_URL --build-arg VITE_APP_STORE_URL \
  -t "bloomshock-web:${IMAGE_TAG}" -t "bloomshock-web:latest" .

# 4. Deploy Swarm stack
echo "[bloomshock] Deploying Docker Swarm stack '${STACK_NAME}' (IMAGE_TAG=${IMAGE_TAG})..."
docker stack deploy -c docker-stack.yml --resolve-image=changed --detach=false "${STACK_NAME}"

# 5. Upsert fenced Caddy block under flock and validate/reload safely
echo "[bloomshock] Updating ${CADDYFILE} for ${DOMAIN} under ${CADDY_LOCK}..."
(
  flock -x 200
  TMP_CADDY="$(mktemp)"
  trap 'rm -f "${TMP_CADDY}"' EXIT

  CADDY_BLOCK="$(cat <<EOF
# BEGIN BLOOMSHOCK
${DOMAIN} {
    tls ${CADDY_TLS_CERT} ${CADDY_TLS_KEY}
    @api {
        path /v1/* /media/replays/* /ws /health
    }
    handle @api {
        reverse_proxy ${STACK_NAME}_api:${PORT:-4000} {
            lb_try_duration 5s
            lb_try_interval 250ms
            fail_duration 10s
        }
    }
    handle {
        redir https://${WEB_DOMAIN}{uri} 301
    }
}

${WEB_DOMAIN} {
    tls ${WEB_TLS_CERT} ${WEB_TLS_KEY}
    @api {
        path /v1/* /media/replays/* /ws /health
    }
    handle @api {
        reverse_proxy ${STACK_NAME}_api:${PORT:-4000} {
            lb_try_duration 5s
            lb_try_interval 250ms
            fail_duration 10s
        }
    }
    handle {
        reverse_proxy ${STACK_NAME}_web:8080
    }
}

www.${WEB_DOMAIN} {
    tls ${WEB_TLS_CERT} ${WEB_TLS_KEY}
    redir https://${WEB_DOMAIN}{uri} 301
}
# END BLOOMSHOCK
EOF
)"

  # Replace an existing block in place. Keep the original bytes of all other lines.
  CADDY_BLOCK="${CADDY_BLOCK}" LC_ALL=C awk -v BINMODE=3 -v final_lf="$(tail -c 1 "${CADDYFILE}" | wc -l)" '
    {
      if (pending_lf) {
        printf "\n"
        pending_lf = 0
      }
      marker = $0
      sub(/\r$/, "", marker)
    }
    marker == "# BEGIN BLOOMSHOCK" {
      if (replaced) exit 1
      printf "%s\n", ENVIRON["CADDY_BLOCK"]
      replaced = skip = 1
      next
    }
    marker == "# END BLOOMSHOCK" {
      if (!skip) exit 1
      skip = 0
      next
    }
    !skip {
      printf "%s", $0
      pending_lf = 1
    }
    END {
      if (skip) exit 1
      if (pending_lf && (final_lf || !replaced)) printf "\n"
      if (!replaced) printf "%s\n", ENVIRON["CADDY_BLOCK"]
    }
  ' "${CADDYFILE}" > "${TMP_CADDY}"

  cp "${CADDYFILE}" "${CADDYFILE}.bak.bloomshock"
  cp "${TMP_CADDY}" "${CADDYFILE}"

  if ! docker exec "${CADDY_CONTAINER}" caddy validate --config /etc/caddy/Caddyfile; then
    echo "[bloomshock] Caddy validation failed; restoring backup!" >&2
    cp "${CADDYFILE}.bak.bloomshock" "${CADDYFILE}"
    exit 1
  fi

  if ! docker exec "${CADDY_CONTAINER}" caddy reload --config /etc/caddy/Caddyfile; then
    echo "[bloomshock] Caddy reload failed; restoring backup!" >&2
    cp "${CADDYFILE}.bak.bloomshock" "${CADDYFILE}"
    exit 1
  fi

  rm -f "${CADDYFILE}.bak.bloomshock"
) 200>"${CADDY_LOCK}"

echo "[bloomshock] Stack services:"
docker stack services "${STACK_NAME}"
