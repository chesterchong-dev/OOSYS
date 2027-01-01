#!/bin/sh
# Saves everything (people, cases, payments, files, receipts) in one file in the folder backups.
set -eu
cd "$(dirname "$0")"
umask 077; mkdir -p backups
file="backups/rent-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U rent -Fc rent > "$file.part" && mv "$file.part" "$file"
echo "Saved: $file. Keep a copy on another computer."
