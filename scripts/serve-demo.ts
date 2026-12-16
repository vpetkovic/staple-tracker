// Run `bun run demo`. Never point a checkout runtime at a live workspace.
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root = mkdtempSync(join(tmpdir(), 'staple-guided-demo-'));
// Establish isolation BEFORE importing anything that resolves Staple's home.
for (const key of Object.keys(process.env)) if (key.startsWith('STAPLE_')) delete process.env[key];
process.env.STAPLE_HOME = join(root, 'home');
const here = dirname(fileURLToPath(import.meta.url));
await build({entryPoints: [join(here, 'demo/client.ts')], outdir: join(root, 'assets'), bundle: true, format: 'esm', target: 'es2022'});
(await import('./demo/labs.js')).enableDemoLabs();
const {startDemoGateway} = await import('./demo/gateway.js');
const port = Number(process.env.PREVIEW_PORT ?? '4600');
const host = process.env.PREVIEW_HOST ?? '127.0.0.1';
const gateway = startDemoGateway({root, assets: join(root, 'assets'), host, port});
gateway.server.on('listening', () => console.log(`Guided demo: http://${host}:${port}/demo · disposable workspaces · simulated agent`));
function stop() { gateway.close(); rmSync(root, {recursive: true, force: true}); process.exit(0); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
