// Real plugin, real esbuild build, real HTTP requests. Runs on every supported Node version.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const esbuild = require('esbuild');
const { createHttpTerminator } = require('http-terminator');
const { safeRmSync } = require('fs-remove-compat');
const selfsigned = require('selfsigned');
const WebSocket = require('ws');
const { default: plugin, client } = require('esbuild-plugin-dev-server');

const ENDPOINT = '/__open-stack-frame-in-editor';
const PORT = 5002;
const HTTPS_PORT = 5003;
const ROOT = path.join(__dirname, '..', '..', '.tmp', `dev-server-${process.pid}`);
const STUB = path.join(__dirname, '..', 'lib', 'editor-stub.cjs');

// Repeats `check` until it returns a value. `undefined` means "not yet"; a throw fails at once.
// No time limit: the run's kill timer bounds a stuck wait, and the printed `what` names it.
async function waitFor(what, check) {
  let announced = false;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (!announced) {
      announced = true;
      console.log(`    waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function request(method, urlPath, onResponse) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    if (onResponse) onResponse(req);
    req.end();
  });
}

describe('dev server', () => {
  let context;
  let terminator;
  let listening;
  const saved = {};

  beforeEach(async () => {
    fs.mkdirSync(path.join(ROOT, 'public'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'public', 'index.html'), '<div id="root">index</div>');
    fs.writeFileSync(path.join(ROOT, 'public', 'file.txt'), 'static file');
    fs.writeFileSync(path.join(ROOT, 'entry.js'), 'console.log("ok");');
    for (const key of ['REACT_EDITOR', 'LAUNCH_EDITOR', 'EDITOR_STUB_MARKER']) saved[key] = process.env[key];
    context = await esbuild.context({
      absWorkingDir: ROOT,
      entryPoints: ['entry.js'],
      bundle: true,
      outfile: 'public/bundle.js',
      logLevel: 'silent',
      plugins: [
        plugin({
          public: path.join(ROOT, 'public'),
          port: PORT,
          beforeListen: (server) => {
            terminator = createHttpTerminator({ server });
            listening = new Promise((resolve) => server.once('listening', resolve));
          },
        }),
      ],
    });
    await listening;
  });

  afterEach(async () => {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await terminator.terminate();
    await context.dispose();
    safeRmSync(ROOT, { recursive: true, force: true });
  });

  it('serves static files and rewrites other paths to index.html', async () => {
    assert.deepEqual(await request('GET', '/file.txt'), { status: 200, body: 'static file' });
    assert.deepEqual(await request('GET', '/anything/else'), { status: 200, body: '<div id="root">index</div>' });
  });

  it('injects the client with the editor endpoint into the bundle', async () => {
    await context.rebuild();
    const bundle = fs.readFileSync(path.join(ROOT, 'public', 'bundle.js'), 'utf8');
    assert.ok(bundle.includes(`'${ENDPOINT}'`) || bundle.includes(`"${ENDPOINT}"`));
    assert.ok(client().includes(`'${ENDPOINT}'`));
    assert.ok(!client().includes('__EDITOR_ENDPOINT__'));
  });

  describe('build results over websocket', () => {
    async function openSocket() {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}/esbuild`);
      const message = new Promise((resolve, reject) => {
        socket.on('message', (data) => resolve(JSON.parse(data.toString())));
        socket.on('error', reject);
      });
      await new Promise((resolve, reject) => {
        socket.on('open', resolve);
        socket.on('error', reject);
      });
      return { socket, message };
    }

    it('pushes a successful build', async () => {
      const { socket, message } = await openSocket();
      await context.rebuild();
      assert.deepEqual((await message).errors, []);
      socket.close();
    });

    it('pushes a failed build with its errors', async () => {
      const { socket, message } = await openSocket();
      fs.writeFileSync(path.join(ROOT, 'entry.js'), 'const = ;');
      await context.rebuild().then(
        () => assert.fail('expected build failure'),
        () => {}
      );
      assert.equal((await message).errors.length, 1);
      socket.close();
    });
  });

  describe('open in editor', () => {
    it('launches the configured editor with the requested file', async () => {
      const marker = path.join(ROOT, 'launched.json');
      process.env.EDITOR_STUB_MARKER = marker;
      process.env.REACT_EDITOR = 'node';
      const res = await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(STUB)}&lineNumber=3&colNumber=2`);
      assert.equal(res.status, 200);
      await waitFor('editor stub to run', () => (fs.existsSync(marker) ? true : undefined));
    });

    it('passes the line and column to the editor', async () => {
      const marker = path.join(ROOT, 'launched.json');
      process.env.EDITOR_STUB_MARKER = marker;
      process.env.LAUNCH_EDITOR = 'node';
      const res = await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(STUB)}&lineNumber=3&colNumber=2`);
      assert.equal(res.status, 200);
      await waitFor('editor stub to run', () => (fs.existsSync(marker) ? true : undefined));
      assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), ['3', '2']);
    });

    it('defaults the line and column to 1 when they are missing', async () => {
      const marker = path.join(ROOT, 'launched-defaults.json');
      process.env.EDITOR_STUB_MARKER = marker;
      delete process.env.REACT_EDITOR;
      process.env.LAUNCH_EDITOR = 'node';
      const res = await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(STUB)}`);
      assert.equal(res.status, 200);
      await waitFor('editor stub to run', () => (fs.existsSync(marker) ? true : undefined));
      assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), ['1', '1']);
    });

    it('opens the file at column 1 when the column is not positive', async () => {
      const marker = path.join(ROOT, 'launched-column.json');
      process.env.EDITOR_STUB_MARKER = marker;
      delete process.env.REACT_EDITOR;
      process.env.LAUNCH_EDITOR = 'node';
      const res = await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(STUB)}&lineNumber=3&colNumber=-7`);
      assert.equal(res.status, 200);
      await waitFor('editor stub to run', () => (fs.existsSync(marker) ? true : undefined));
      assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), ['3', '1']);
    });

    it('launches nothing when REACT_EDITOR is none, even if a program has that name', async () => {
      // a real program called "none" on the PATH: it runs only if the off switch is ignored
      const bin = path.join(ROOT, 'bin');
      const marker = path.join(ROOT, 'launched-none.json');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'none'), `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
      fs.writeFileSync(path.join(bin, 'none.cmd'), `@"${process.execPath}" "${STUB}" %*\r\n`);
      const PATH_KEY = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') || 'PATH';
      const before = process.env[PATH_KEY];
      process.env[PATH_KEY] = bin + path.delimiter + before;
      process.env.EDITOR_STUB_MARKER = marker;
      process.env.REACT_EDITOR = 'none';
      try {
        const res = await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(STUB)}&lineNumber=3&colNumber=2`);
        assert.equal(res.status, 200);
        // The launch decision runs before the response, so a launching request sent after it proves the first had its chance.
        const control = path.join(ROOT, 'launched-control.json');
        process.env.EDITOR_STUB_MARKER = control;
        process.env.REACT_EDITOR = 'node';
        assert.equal((await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(STUB)}&lineNumber=3&colNumber=2`)).status, 200);
        await waitFor('editor stub to run', () => (fs.existsSync(control) ? true : undefined));
        assert.ok(!fs.existsSync(marker));
      } finally {
        process.env[PATH_KEY] = before;
      }
    });

    it('answers without launching when fileName is missing', async () => {
      const marker = path.join(ROOT, 'launched.json');
      process.env.EDITOR_STUB_MARKER = marker;
      process.env.REACT_EDITOR = 'node';
      const res = await request('GET', `${ENDPOINT}?lineNumber=3`);
      assert.equal(res.status, 200);
      assert.ok(!fs.existsSync(marker));
    });

    it('does not launch for a missing file', async () => {
      const marker = path.join(ROOT, 'launched.json');
      process.env.EDITOR_STUB_MARKER = marker;
      process.env.REACT_EDITOR = 'node';
      const res = await request('GET', `${ENDPOINT}?fileName=${encodeURIComponent(path.join(ROOT, 'missing.js'))}&lineNumber=1`);
      assert.equal(res.status, 200);
      assert.ok(!fs.existsSync(marker));
    });
  });
});

describe('dev server over https', () => {
  let cert;
  let key;
  let context;
  let terminator;
  let listening;
  const saved = {};

  function httpsRequest(urlPath) {
    return new Promise((resolve, reject) => {
      const req = https.request({ host: '127.0.0.1', port: HTTPS_PORT, path: urlPath, method: 'GET', ca: cert }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  function build(httpsOptions) {
    return esbuild.context({
      absWorkingDir: ROOT,
      entryPoints: ['entry.js'],
      bundle: true,
      outfile: 'public/bundle.js',
      logLevel: 'silent',
      plugins: [
        plugin({
          public: path.join(ROOT, 'public'),
          port: HTTPS_PORT,
          https: httpsOptions,
          beforeListen: (server) => {
            terminator = createHttpTerminator({ server });
            listening = new Promise((resolve) => server.once('listening', resolve));
          },
        }),
      ],
    });
  }

  before(async () => {
    const pems = await selfsigned.generate([{ name: 'commonName', value: '127.0.0.1' }], {
      keySize: 2048,
      algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }],
    });
    cert = pems.cert;
    key = pems.private;
  });

  beforeEach(() => {
    fs.mkdirSync(path.join(ROOT, 'public'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'public', 'index.html'), '<div id="root">index</div>');
    fs.writeFileSync(path.join(ROOT, 'public', 'file.txt'), 'static file');
    fs.writeFileSync(path.join(ROOT, 'entry.js'), 'console.log("ok");');
    for (const name of ['REACT_EDITOR', 'LAUNCH_EDITOR', 'EDITOR_STUB_MARKER']) saved[name] = process.env[name];
  });

  afterEach(async () => {
    for (const name of Object.keys(saved)) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    if (terminator) await terminator.terminate();
    if (context) await context.dispose();
    terminator = undefined;
    context = undefined;
    safeRmSync(ROOT, { recursive: true, force: true });
  });

  describe('with key and cert', () => {
    beforeEach(async () => {
      context = await build({ key, cert });
      await listening;
    });

    it('serves the index and static files', async () => {
      assert.deepEqual(await httpsRequest('/'), { status: 200, body: '<div id="root">index</div>' });
      assert.deepEqual(await httpsRequest('/file.txt'), { status: 200, body: 'static file' });
    });

    it('does not answer plain HTTP', async () => {
      await assert.rejects(
        new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port: HTTPS_PORT, path: '/file.txt' }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end();
        })
      );
    });

    it('pushes a successful build over wss', async () => {
      const socket = new WebSocket(`wss://127.0.0.1:${HTTPS_PORT}/esbuild`, { ca: cert });
      const message = new Promise((resolve, reject) => {
        socket.on('message', (data) => resolve(JSON.parse(data.toString())));
        socket.on('error', reject);
      });
      await new Promise((resolve, reject) => {
        socket.on('open', resolve);
        socket.on('error', reject);
      });
      await context.rebuild();
      assert.deepEqual((await message).errors, []);
      socket.close();
    });

    it('launches the editor through the editor endpoint', async () => {
      const marker = path.join(ROOT, 'launched-https.json');
      process.env.EDITOR_STUB_MARKER = marker;
      process.env.REACT_EDITOR = 'node';
      const res = await httpsRequest(`${ENDPOINT}?fileName=${encodeURIComponent(STUB)}&lineNumber=3&colNumber=2`);
      assert.equal(res.status, 200);
      await waitFor('editor stub to run', () => (fs.existsSync(marker) ? true : undefined));
    });
  });

  it('rejects setup for invalid https options instead of serving plain HTTP', async () => {
    await assert.rejects(build({ key: 'nope', cert: 'nope' }));
    await assert.rejects(
      new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: HTTPS_PORT, path: '/' }, resolve);
        req.on('error', reject);
        req.end();
      })
    );
  });
});
