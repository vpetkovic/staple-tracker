/// <reference lib="dom" />
// Browser smoke test against ONLY the generated static site. No demo/API server.
import {strict as assert} from 'node:assert';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync, existsSync, mkdirSync, renameSync} from 'node:fs';
import {resolve, extname, join} from 'node:path';
import {chromium} from 'playwright-core';

const root = resolve(process.env.SITE_DEMO_BUILD_DIR ?? 'site/build');
const evidence = process.env.DEMO_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, {recursive: true});
const prefix = `/${(process.env.BASE_URL ?? '').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/');
const types: Record<string, string> = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2'};
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith(prefix)) { res.writeHead(404); res.end(); return; }
  let path = resolve(root, `.${'/' + url.pathname.slice(prefix.length)}`);
  if (path !== root && !path.startsWith(root + '/')) { res.writeHead(404); res.end(); return; }
  if (url.pathname.endsWith('/')) path = join(path, 'index.html');
  else if (!extname(path)) path += '.html';
  if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {'content-type': types[extname(path)] ?? 'application/octet-stream'}); res.end(readFileSync(path));
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const address = server.address(); if (!address || typeof address === 'string') throw new Error('No static test port');
const base = `http://127.0.0.1:${address.port}${prefix}`;
const browser = await chromium.launch({headless: true});
try {
  for (const path of ['ideas', 'markdown']) {
    const context = await browser.newContext({viewport: path === 'ideas' ? {width: 1440, height: 900} : {width: 390, height: 844}, ...(evidence ? {recordVideo: {dir: evidence, size: {width: 1280, height: 720}}} : {})});
    const page = await context.newPage();
    const apiRequests: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
    await page.goto(base);
    const button = page.getByRole('link', {name: 'Try Staple', exact: true}).first();
    assert.equal(new URL(await button.getAttribute('href') ?? '', base).href, base + 'demo');
    if (evidence) await page.screenshot({path: join(evidence, `${path}-landing.png`)});
    await button.click(); await page.waitForURL(base + 'demo');
    const shell = page.frameLocator('iframe[title="Try Staple guided walkthrough"]');
    await shell.locator('#demo-replies button').first().waitFor();
    const suffix = ['shape', 'scaffold', 'github', 'link', 'estimate', 'queue', 'continue', 'inbox', 'approve-inbox', 'milestone', 'autopilot', 'finish-run', 'close', 'analytics', 'history', 'analytics-return'];
    const flow = path === 'markdown' ? ['markdown', 'brainstorm', 'everyone', 'day', 'resume', 'source', 'skill', 'import', ...suffix] : ['ideas', 'brainstorm', 'owners', 'week', 'skill', ...suffix];
    for (const action of flow) {
      const frame = page.frames().find(frame => frame.url().endsWith('/demo-assets/index.html'))!;
      const state = await frame.evaluate(() => window.stapleDemo!.request('/demo/state'));
      const reply = state.replies.find(reply => reply.id === action)!;
      await shell.getByRole('button', {name: reply.text, exact: true}).click();
      await shell.locator('#demo-status').filter({hasText: 'Agent is updating'}).waitFor({state: 'hidden'});
      const advanced = await frame.evaluate(() => window.stapleDemo!.request('/demo/state'));
      assert.equal(advanced.revision, state.revision + 1, `Failed ${path}/${action}`);
      if (action === 'github') {
        const app = shell.frameLocator('#demo-app');
        await app.getByText('launchpad-demo · through GitHub CLI', {exact: true}).first().waitFor();
        await app.getByText('demo-launchpad/app', {exact: true}).first().waitFor();
        if (evidence) await page.screenshot({path: join(evidence, `${path}-github.png`)});
      }
    }
    const frame = page.frames().find(frame => frame.url().endsWith('/demo-assets/index.html'))!;
    const result = await frame.evaluate(async () => {
      const demo = window.stapleDemo!;
      const state = await demo.request('/demo/state');
      return {
        state,
        analytics: await (await demo.read('/api/analytics')).json(),
        roi: await (await demo.read('/api/analytics/roi')).json(),
        activity: await (await demo.read(`/api/events?issue=${state.task}`)).json(),
        task: await (await demo.read(`/api/issue?ref=${state.task}`)).json(),
        denied: (await demo.read('/api/action', {method: 'POST', body: '{}'})).status,
      };
    });
    assert.equal(result.state.stage, 'analytics-return');
    assert.equal(result.analytics.headline.done, 70);
    assert.ok(result.roi.measured.returnOnTotalCost > 0);
    assert.ok(Array.isArray(result.activity) && result.activity.length > 0);
    assert.equal(result.task.issue.status, 'done');
    assert.equal(result.denied, 409);
    await shell.frameLocator('#demo-app').getByText('Return on total cost', {exact: false}).first().waitFor();
    if (evidence) await page.screenshot({path: join(evidence, `${path}-return.png`)});
    await shell.getByRole('button', {name: '← Back', exact: true}).click();
    await shell.getByRole('button', {name: 'Show how the Return table explains the value and costs.', exact: true}).waitFor();
    await shell.getByRole('button', {name: 'Start over', exact: true}).click();
    await shell.getByRole('button', {name: 'I already plan with my agent in Markdown.', exact: true}).waitFor();
    assert.equal(apiRequests.length, 0, 'Static demo must not require an API server');
    assert.equal((await context.cookies()).length, 0);
    const video = page.video();
    await context.close();
    if (evidence && video) renameSync(await video.path(), join(evidence, `${path}-walkthrough.webm`));
    console.log(`PASS: landing → /demo, ${path}, GitHub mapping, 70 done tickets, Return, Back, reset, no API or cookies`);
  }
} finally { await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
