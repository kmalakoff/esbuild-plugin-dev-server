import fs from 'fs';
import path from 'path';
import url from 'url';
import { EDITOR_ENDPOINT } from '../constants.ts';

// `node -e`, `node -p` and stdin scripts define require and __filename as globals, so a typeof check alone
// sends the ESM build down the CJS branch there; only the CJS build has module-scoped bindings that differ from the globals.
const __dirname = path.dirname(typeof __filename !== 'undefined' && __filename !== global.__filename ? __filename : url.fileURLToPath(import.meta.url));

let string: string | null = null;
export default function client(): string {
  if (string) return string;
  string = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'client.cjs'), 'utf8');
  string = string.replace(`'__EDITOR_ENDPOINT__'`, `'${EDITOR_ENDPOINT}'`);
  return string;
}
