#!/bin/sh
# Starts the system. Also use it after an update.
set -eu
cd "$(dirname "$0")"
docker info >/dev/null 2>&1 || { echo "Please start Docker first."; exit 1; }
if [ ! -f .env ]; then
  (umask 077; sed "s/^DB_PASSWORD=.*/DB_PASSWORD=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')/" .env.example > .env)
fi
docker compose up -d --build --wait
if [ "$(docker compose exec -T db psql -U rent -tAc 'SELECT count(*) FROM users WHERE is_staff' </dev/null 2>/dev/null || echo 0)" = 0 ]; then
  printf 'Your name: '; read -r name
  printf 'Your email (for the staff account): '; read -r mail
  docker compose exec -T app node src/cli.ts "$name" "$mail" </dev/null
fi
echo "Ready: $(sed -n 's/^PUBLIC_URL=//p' .env)"
