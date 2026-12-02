#!/usr/bin/env node
// Build: copies the static front end (public/) into dist/public so it can be served or packaged.
// There is no bundler step: the browser code is plain scripts.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'dist', 'public');
const REQUIRED = ['index.html', 'app.js', 'styles.css', 'sw.js', 'manifest.webmanifest',
  'shared/kit.js', 'admin/index.html', 'admin/app.js', 'store/index.html', 'store/app.js',
  'rider/index.html', 'rider/app.js', 'icons/icon.svg'];

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) count += copyDir(from, to);
    else if (entry.isFile()) {
      fs.copyFileSync(from, to);
      count += 1;
    }
  }
  return count;
}

function main() {
  const missing = REQUIRED.filter((f) => !fs.existsSync(path.join(SRC, f)));
  if (missing.length) {
    console.error(`build failed: missing files: ${missing.join(', ')}`);
    process.exit(1);
  }
  fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
  const count = copyDir(SRC, OUT);
  console.log(`build ok: ${count} file(s) copied to dist/public`);
}

main();
