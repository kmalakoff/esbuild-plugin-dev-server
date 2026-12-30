import assert from 'assert';
import { execFile } from 'child_process';
import * as api from 'esbuild-plugin-dev-server';
import fs from 'fs';
import os from 'os';
import path from 'path';
import url from 'url';
import { promisify } from 'util';

const run = promisify(execFile);
const root = process.cwd();

// `node -e` defines require and __filename as globals, which a dual build must not mistake for its own CJS module scope
async function evalScript(script: string, cwd: string): Promise<void> {
  const expected = String(api.client());
  const { stdout } = await run(process.execPath, ['-e', script], { cwd, encoding: 'utf8' });
  assert.equal(stdout.trim(), expected);
}

describe('node -e', () => {
  it('cjs build by name', async () => {
    await evalScript("var m = require('esbuild-plugin-dev-server'); console.log(m.client());", root);
  });

  it('esm build by name', async () => {
    await evalScript("import('esbuild-plugin-dev-server').then(function (m) { console.log(m.client()); })", root);
  });

  it('esm build from a directory with no node_modules above it', async () => {
    // the eval's global require resolves from the cwd, so the cwd must be outside this repository
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'node-eval-'));
    try {
      const specifier = url.pathToFileURL(path.join(root, 'dist', 'esm', 'index.js')).href;
      await evalScript(`import(${JSON.stringify(specifier)}).then(function (m) { console.log(m.client()); })`, cwd);
    } finally {
      fs.rmdirSync(cwd);
    }
  });
});
