import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnv } from '../src/env.js';

loadEnv();

const required = ['DATABASE_URL', 'INTERNAL_API_TOKEN'];
const recommended = ['DASHBOARD_REFRESH_COOLDOWN_SECONDS', 'ALLOWED_ORIGINS'];

function mask(value) {
  if (!value) return 'missing';
  if (value.length <= 8) return 'set';
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function readExampleKeys() {
  const path = resolve(process.cwd(), '.env.example');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => line.split('=')[0]);
}

let failed = false;
for (const key of required) {
  const value = process.env[key];
  console.log(`${key}: ${mask(value)}`);
  if (!value) failed = true;
}

for (const key of recommended) {
  console.log(`${key}: ${mask(process.env[key])}`);
}

const exampleKeys = readExampleKeys();
for (const key of exampleKeys) {
  if (!required.includes(key) && !recommended.includes(key)) {
    console.log(`${key}: ${mask(process.env[key])}`);
  }
}

if (failed) {
  console.error('\nMissing required env vars. Add them in Vercel Project Settings or with `vercel env add`.');
  process.exit(1);
}

console.log('\nRequired environment variables are present.');
