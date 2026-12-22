# Sourced by scripts that need a throwaway PostgreSQL on a random local port.
# With POSTGRES_KEEPS it survives a crash, until the script ends.
if [ -n "${POSTGRES_KEEPS:-}" ]; then storage=; else storage="--rm --tmpfs /var/lib/postgresql"; fi
password=$(openssl rand -hex 16)
# shellcheck disable=SC2086 # Several options in one variable.
container=$(docker run -d $storage \
  -e POSTGRES_USER=rasadix -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=rasadix \
  -p 127.0.0.1:${POSTGRES_PORT:-}:5432 postgres:18.7-alpine)
trap 'docker rm -fv "$container" >/dev/null' EXIT

tries=0
until docker exec "$container" pg_isready -q -h 127.0.0.1 -U rasadix; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { echo "PostgreSQL did not start" >&2; exit 1; }
  sleep 0.5
done

address=$(docker port "$container" 5432/tcp | head -n 1)
export DATABASE_URL="postgresql://rasadix:$password@$address/rasadix"
node_modules/.bin/prisma migrate deploy
