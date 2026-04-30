import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { db, closeDb } from '../src/db.js';

const sql = db();
const migrationsDir = resolve(process.cwd(), 'migrations');

async function main() {
  await sql`
    CREATE TABLE IF NOT EXISTS insights_api_migrations (
      id varchar(255) PRIMARY KEY,
      applied_at timestamp NOT NULL DEFAULT now()
    )
  `;

  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const applied = await sql`SELECT id FROM insights_api_migrations WHERE id = ${file} LIMIT 1`;
    if (applied[0]) {
      console.log(`skip ${file}`);
      continue;
    }

    const body = readFileSync(resolve(migrationsDir, file), 'utf8');
    console.log(`apply ${file}`);
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`INSERT INTO insights_api_migrations (id) VALUES (${file})`;
    });
  }
}

main()
  .then(async () => {
    await closeDb();
    console.log('migrations complete');
  })
  .catch(async (error) => {
    console.error(error);
    await closeDb();
    process.exit(1);
  });
