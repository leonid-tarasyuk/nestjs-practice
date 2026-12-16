#!/bin/sh
set -e
echo "Running database migrations..."
npx typeorm -d dist/database/data-source.js migration:run
echo "Seeding administrator..."
node dist/database/seeds/run-seed.js
echo "Starting application..."
exec node dist/main.js
