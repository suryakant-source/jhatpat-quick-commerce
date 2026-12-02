#!/usr/bin/env node
// Lint: syntax-check every JavaScript file, and parse every JSON file the app ships.
// Uses only Node's own parser (node --check), so no extra dev dependencies are needed.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const JS_DIRS = ['server', 'scripts', 'tests', 'public'];
const JSON_FILES = ['package.json', 'public/manifest.webmanifest'];
const SKIP = new Set(['node_modules', 'data', 'dist']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function main() {
  const problems = [];
  let checked = 0;

  for (const dir of JS_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const file of walk(abs)) {
      checked += 1;
      const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (res.status !== 0) {
        problems.push(`syntax: ${path.relative(ROOT, file)}\n${(res.stderr || '').trim()}`);
      }
    }
  }

  for (const rel of JSON_FILES) {
    checked += 1;
    try {
      JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    } catch (err) {
      problems.push(`json: ${rel}: ${err.message}`);
    }
  }

  if (problems.length) {
    console.error(problems.join('\n\n'));
    console.error(`\nlint failed: ${problems.length} problem(s) in ${checked} file(s)`);
    process.exit(1);
  }
  console.log(`lint ok: ${checked} file(s) checked`);
}

main();
