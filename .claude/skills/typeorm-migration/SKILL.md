---
name: typeorm-migration
description: Use when a TypeORM entity in this project changes, or when the database schema needs to be created, migrated or rolled back - covers generating, reviewing, running and reverting migrations.
---

# TypeORM migrations

The schema is managed **only** by migrations in `src/database/migrations`, and `synchronize` stays `false`. The CLI uses `src/database/data-source.ts`, which reads `.env`.

## Steps

1. Start the database: `docker compose up -d postgres`.
2. Bring the database to the current state: `npm run migration:run`.
3. Change the entity or entities.
4. Generate the migration:
   `npm run migration:generate -- src/database/migrations/<PascalCaseName>`
   If it reports "No changes in database schema were found", the entity change did not affect the schema.
5. **Review the generated file** before running it:
   - Look for an unexpected `DROP COLUMN` or `DROP TABLE`. A rename is generated as drop + add, which loses data; rewrite it as `ALTER TABLE ... RENAME COLUMN`.
   - A new `NOT NULL` column on a table that already has rows needs a `DEFAULT` or a backfill.
   - Check that `down()` really reverses `up()`.
6. Apply it with `npm run migration:run` and check the app with `npm run start:dev`.
7. If something is wrong, roll back the last migration with `npm run migration:revert`.

In Docker, `docker/entrypoint.sh` runs `migration:run` against `dist/` automatically on every start.
