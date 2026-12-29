// @ts-check
/// <reference lib="dom" />
import { expect, test } from '@playwright/test';

import assert from 'assert';
import { installSync, removeSync } from 'install-optional';

removeSync('esbuild', '@esbuild/');
installSync('esbuild', `${process.platform}-${process.arch}`);

import esbuild, { type BuildContext } from 'esbuild';

import devServer from 'esbuild-plugin-dev-server';
import fs from 'fs-extra';
import { createHttpTerminator, type HttpTerminator } from 'http-terminator';
import path from 'path';
import { rimraf } from 'rimraf';

import url from 'url';

const __dirname = path.dirname(typeof __filename !== 'undefined' ? __filename : url.fileURLToPath(import.meta.url));

const PORT = 5001;

let tmp: string;
let context: BuildContext;
let terminator: HttpTerminator;
let client: string;
const clientReplace = (string: string) => client.replace('<div id="text">0</div>', `<div id="text">${string}</div>`);
test.beforeEach(async () => {
  tmp = path.join(process.cwd(), '.tmp');
  await fs.copy(path.join(__dirname, '..', 'data'), tmp);
  client = await fs.readFile(path.join(tmp, 'client.tsx'), 'utf8');
  context = await esbuild.context({
    absWorkingDir: tmp,
    entryPoints: ['client.tsx'],
    bundle: true,
    outfile: 'public/js/bundle.js',
    plugins: [
      devServer({
        public: path.join(tmp, 'public'),
        port: PORT,
        beforeListen: (server) => {
          terminator = createHttpTerminator({ server });
        },
      }),
    ],
  });
  await context.watch();
});
test.afterEach(async () => {
  await terminator.terminate();
  await context.dispose();
  await rimraf(tmp);
});

test('plugin', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${PORT}`);

  // start at 0
  await page.waitForSelector('div#root');
  const html = await page.$eval('div#text', (e) => e.innerHTML);
  assert.equal(html, '0');

  // replace with 1
  await fs.writeFile(path.join(tmp, 'client.tsx'), clientReplace('1'), 'utf8');
  await expect(page.locator('div#text')).toHaveText('1'); // page reloaded

  // replace with error
  await expect(page.locator('iframe')).toHaveCount(0); // frame not found
  await fs.writeFile(path.join(tmp, 'client.tsx'), clientReplace('{'), 'utf8');
  await expect(page.locator('iframe')).toBeVisible(); // frame found
  await expect(page.locator('div#text')).toHaveText('1'); // page not reloaded
});

test('plugin starts the client once when the page loads two bundles', async ({ page }) => {
  await context.dispose();
  await terminator.terminate();
  await fs.copy(path.join(tmp, 'client.tsx'), path.join(tmp, 'second.tsx'));
  context = await esbuild.context({
    absWorkingDir: tmp,
    entryPoints: { bundle: 'client.tsx', second: 'second.tsx' },
    bundle: true,
    outdir: 'public/js',
    plugins: [
      devServer({
        public: path.join(tmp, 'public'),
        port: PORT,
        beforeListen: (server) => {
          terminator = createHttpTerminator({ server });
        },
      }),
    ],
  });
  await context.rebuild();
  await context.watch();
  const index = path.join(tmp, 'public', 'index.html');
  const html = await fs.readFile(index, 'utf8');
  await fs.writeFile(index, html.replace('</body>', '<script type="module" src="/js/second.js"></script></body>'), 'utf8');

  // count in the page, per document: network requests also come from reloads that a rebuild triggers
  // (context.watch() runs an initial build after it resolves), which are not extra starts
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__sockjsStarts = 0;
    w.__libraryLoads = 0;
    let sockjs: unknown;
    Object.defineProperty(window, 'SockJS', {
      configurable: true,
      get: () => sockjs,
      set: (value: new (...args: unknown[]) => unknown) => {
        sockjs = new Proxy(value, {
          construct(target, args, newTarget) {
            (w.__sockjsStarts as number)++;
            return Reflect.construct(target, args, newTarget);
          },
        });
      },
    });
    // each bundle loads both libraries; the start decision runs in the last load handler
    document.addEventListener(
      'load',
      (e) => {
        const src = (e.target as HTMLScriptElement).src || '';
        if (src.includes('cdn.jsdelivr.net')) (w.__libraryLoads as number)++;
      },
      true
    );
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}`);
  await page.waitForFunction(() => (window as unknown as Record<string, number>).__libraryLoads === 4);
  // load events dispatch capture listeners before the script's own handler; this runs after the dispatch
  assert.equal(await page.evaluate(() => (window as unknown as Record<string, number>).__sockjsStarts), 1);
  assert.deepEqual(errors, []);
});
