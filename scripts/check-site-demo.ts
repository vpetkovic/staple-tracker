/// <reference lib="dom" />
// Browser smoke test against ONLY the generated static site. No demo/API server.
import {strict as assert} from 'node:assert';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, readdirSync, renameSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {chromium} from 'playwright-core';

const root = resolve(process.env.SITE_DEMO_BUILD_DIR ?? 'site/build');
const evidence = process.env.DEMO_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, {recursive: true});
const prefix = `/${(process.env.BASE_URL ?? '').replace(/^\/+|\/+$/g, '')}/`.replace('//', '/');
// Use the actual production-preview server, including clean-URL redirects.
const reservation = createServer(); reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('No static test port');
await new Promise<void>(resolve => reservation.close(() => resolve()));
const base = `http://127.0.0.1:${address.port}${prefix}`;
const browser = await chromium.launch({headless: true});
const server = spawn(process.execPath, ['site/node_modules/@docusaurus/core/bin/docusaurus.mjs', 'serve', 'site', '--dir', root, '--host', '127.0.0.1', '--port', String(address.port), '--no-open'], {stdio: ['ignore', 'pipe', 'pipe']});
let output = '';
server.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-8000); });
server.stderr.on('data', chunk => { output = (output + String(chunk)).slice(-8000); });
try {
  for (let attempt = 0; ; attempt++) {
    if (await fetch(base).then(response => response.ok).catch(() => false)) break;
    if (server.exitCode !== null || attempt >= 100) throw new Error(`Docusaurus did not start: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  // Exercise real click handlers in debug mode. No PostHog account or traffic.
  const analyticsContext = await browser.newContext();
  const analyticsPage = await analyticsContext.newPage();
  const events: Array<Promise<unknown[]>> = [];
  const analyticsRequests: string[] = [];
  analyticsPage.on('console', message => {
    if (message.text().startsWith('[demo analytics]')) events.push(Promise.all(message.args().slice(1).map(arg => arg.jsonValue())));
  });
  analyticsPage.on('request', request => {
    if (/posthog/i.test(request.url())) analyticsRequests.push(request.url());
  });
  await analyticsPage.goto(base + 'demo?demo-analytics=debug');
  const analyticsShell = analyticsPage.frameLocator('iframe[title="Try Staple guided walkthrough"]');
  await analyticsShell.locator('#demo-replies button').first().waitFor();
  await analyticsShell.locator('#demo-inspect').click();
  await analyticsShell.locator('#demo-toggle').click();
  const analyticsFrame = analyticsPage.frames().find(frame => frame.url().includes('/demo-assets/shell.htm'))!;
  const welcome = await analyticsFrame.evaluate(() => window.stapleDemo!.request('/demo/state'));
  await analyticsShell.getByRole('button', {name: welcome.replies.find(reply => reply.id === 'markdown')!.text, exact: true}).click();
  await analyticsShell.locator('#demo-status').filter({hasText: 'Agent is updating'}).waitFor({state: 'hidden'});
  await analyticsShell.locator('#demo-inspect').click();
  const captured = await Promise.all(events);
  assert.deepEqual(captured.map(event => event[0]), ['demo_opened', 'demo_inspect_clicked', 'demo_reply_clicked', 'demo_inspect_clicked']);
  assert.deepEqual(captured[2], ['demo_reply_clicked', {demo_version: 'poc-1', demo_stage: 'welcome', demo_path: 'undecided', demo_step: welcome.stepNumber, reply_id: 'markdown'}]);
  assert.equal((captured[1]![1] as {surface: string}).surface, 'workspace');
  assert.equal((captured[3]![1] as {surface: string}).surface, 'plan');
  assert.deepEqual(analyticsRequests, [], 'Debug must not load the SDK or contact PostHog');
  console.log('Demo analytics sample:', JSON.stringify(captured));
  await analyticsContext.close();

  // Load the shipped SDK adapter against a stub ingestion endpoint, never a
  // real project. This catches import/init failures a mocked unit test cannot.
  // PostHog filters automated browsers. Simulate a human browser only for this
  // transport check, leaving production bot filtering enabled.
  const sdkContext = await browser.newContext({userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'});
  // Keep this literal: tsx's function-name helpers cannot run in page context.
  await sdkContext.addInitScript("Object.defineProperty(navigator, 'webdriver', {get: () => false}); Object.defineProperty(navigator, 'userAgentData', {get: () => undefined});");
  const sdkPage = await sdkContext.newPage();
  sdkPage.on('console', message => { if (message.type() === 'error') console.error('PostHog SDK check:', message.text()); });
  await sdkContext.route('https://posthog-poc.invalid/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    headers: {'access-control-allow-origin': '*', 'access-control-allow-headers': '*'}, body: '{"status":1}',
  }));
  await sdkPage.goto(base + '?token=analytics-must-not-leak');
  const sdkChunk = readdirSync(join(root, 'demo-assets')).find(name => /^posthog-.*\.js$/.test(name));
  assert.ok(sdkChunk, 'SDK must be a separate lazy-loaded chunk');
  const sent = sdkPage.waitForRequest(request => request.url().startsWith('https://posthog-poc.invalid/') && request.method() === 'POST');
  await sdkPage.evaluate(async moduleUrl => {
    const {initializePostHog} = await import(moduleUrl);
    const send = initializePostHog({key: 'phc_poc_validation', host: 'https://posthog-poc.invalid', debug: false});
    send('demo_opened', {demo_version: 'poc-1', demo_stage: 'welcome', demo_path: 'undecided', demo_step: 1});
  }, base + 'demo-assets/' + sdkChunk);
  const ingestion = await sent;
  const body = ingestion.postDataBuffer();
  assert.ok(body?.length, 'SDK must send an ingestion payload');
  const compression = new URL(ingestion.url()).searchParams.get('compression');
  const json = body[0] === 0x1f ? gunzipSync(body).toString() : compression === 'base64'
    ? Buffer.from(new URLSearchParams(body.toString()).get('data') ?? body.toString(), 'base64').toString()
    : body.toString();
  assert.ok(!json.includes('analytics-must-not-leak'), 'SDK metadata must not leak URL query strings');
  const payload = JSON.parse(json);
  const submitted = Array.isArray(payload) ? payload : payload.batch ?? [payload];
  const opened = submitted.find((event: {event: string; properties: Record<string, unknown>}) => event.event === 'demo_opened');
  assert.equal(opened?.properties.demo_stage, 'welcome');
  assert.equal(opened?.properties.demo_version, 'poc-1');
  assert.equal((await sdkContext.cookies()).filter(cookie => cookie.name.startsWith('ph_')).length, 0);
  console.log('Demo analytics SDK sent to stub ingestion; no PostHog cookie persisted.');
  await sdkContext.close();

  for (const path of ['ideas', 'markdown']) {
    const context = await browser.newContext({viewport: path === 'ideas' ? {width: 1440, height: 900} : {width: 390, height: 844}, ...(evidence ? {recordVideo: {dir: evidence, size: {width: 1280, height: 720}}} : {})});
    // CI may have a configured project. Smoke runs must never pollute its data.
    const ingestionHost = new URL(process.env.DEMO_POSTHOG_HOST || 'https://us.i.posthog.com').origin;
    await context.route(ingestionHost + '/**', route => route.fulfill({status: 200, contentType: 'application/json', body: '{"status":1}'}));
    const page = await context.newPage();
    const apiRequests: string[] = [];
    const failures: string[] = [];
    page.on('response', response => { if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
    page.on('pageerror', error => failures.push(error.message));
    // Direct entry/reload must work as well as client-side landing navigation.
    await page.goto(base + 'demo');
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').locator('#demo-replies button').first().waitFor();
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').frameLocator('#demo-app').getByText('Ideas', {exact: true}).first().waitFor();
    await page.reload();
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').locator('#demo-replies button').first().waitFor();
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').frameLocator('#demo-app').getByText('Ideas', {exact: true}).first().waitFor();
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
    await page.goto(base);
    const button = page.getByRole('link', {name: 'Try Staple', exact: true}).first();
    assert.equal(new URL(await button.getAttribute('href') ?? '', base).href, base + 'demo');
    if (evidence) await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-landing.png`)});
    await button.click(); await page.waitForURL(base + 'demo');
    const shell = page.frameLocator('iframe[title="Try Staple guided walkthrough"]');
    await shell.locator('#demo-replies button').first().waitFor();
    await shell.frameLocator('#demo-app').getByText('Ideas', {exact: true}).first().waitFor();
    if (evidence) await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-welcome.png`)});
    const suffix = ['shape', 'scaffold', 'github', 'link', 'estimate', 'queue', 'continue', 'inbox', 'approve-inbox', 'milestone', 'autopilot', 'finish-run', 'close', 'analytics', 'history', 'analytics-return'];
    const flow = path === 'markdown' ? ['markdown', 'brainstorm', 'everyone', 'day', 'resume', 'source', 'skill', 'import', ...suffix] : ['ideas', 'brainstorm', 'owners', 'week', 'skill', ...suffix];
    for (const action of flow) {
      const frame = page.frames().find(frame => /\/demo-assets\/shell\.htm$/.test(frame.url()))!;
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
        if (evidence) await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-github.png`)});
      }
      if (action === 'history') {
        await shell.frameLocator('#demo-app').getByText(/^70 tickets closed,/).first().waitFor().catch(async error => {
          throw new Error(`${String(error)}\nWorkspace: ${await shell.frameLocator('#demo-app').locator('body').innerText()}`);
        });
        if (evidence) await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-overview.png`)});
      }
    }
    const frame = page.frames().find(frame => /\/demo-assets\/shell\.htm$/.test(frame.url()))!;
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
    if (evidence) {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({colorScheme});
        const themeState = colorScheme === 'dark' ? 'attached' : 'detached';
        await shell.locator('html.dark').waitFor({state: themeState});
        await shell.frameLocator('#demo-app').locator('html.dark').waitFor({state: themeState});
        await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-return-${colorScheme}.png`)});
        await shell.getByRole('button', {name: 'Minimize agent conversation', exact: true}).click();
        await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-tray-${colorScheme}.png`)});
        await shell.getByRole('button', {name: 'Expand agent conversation', exact: true}).click();
      }
    }
    await shell.getByRole('button', {name: 'Minimize agent conversation', exact: true}).click();
    const app = shell.frameLocator('#demo-app');
    if (path === 'markdown') await app.locator('[data-view-tab="more"]').click();
    await app.getByRole('button', {name: 'Settings', exact: true}).click();
    await app.getByRole('button', {name: 'Close settings', exact: true}).waitFor();
    await shell.locator('.demo-terminal').waitFor();
    assert.equal(page.url(), base + 'demo', 'Settings must not leave the walkthrough');
    if (evidence) await page.screenshot({animations: 'disabled', path: join(evidence, `${path}-settings.png`)});
    // Restoring/opening the workspace outside its parent must retain the final
    // snapshot and Settings, rather than crash on parent.stapleDemo.read.
    const workspace = page.frames().find(frame => frame.url().includes('/app/workspace.htm'))!;
    const detached = await context.newPage();
    detached.on('pageerror', error => failures.push(error.message));
    detached.on('response', response => { if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
    await detached.goto(workspace.url());
    const recovered = detached.frameLocator('iframe[title="Try Staple guided walkthrough"]');
    const recoveredApp = recovered.frameLocator('#demo-app');
    await recovered.locator('.demo-terminal').waitFor();
    await recovered.getByRole('link', {name: 'Exit demo', exact: true}).waitFor();
    await recoveredApp.getByRole('button', {name: 'Close settings', exact: true}).waitFor();
    await recoveredApp.getByRole('navigation', {name: 'Settings categories'}).getByRole('button', {name: 'Integrations', exact: true}).click();
    await recoveredApp.getByText('launchpad-demo · through GitHub CLI', {exact: true}).first().waitFor();
    if (evidence) await detached.screenshot({animations: 'disabled', path: join(evidence, `${path}-standalone-settings.png`)});
    await recoveredApp.getByRole('button', {name: 'Close settings', exact: true}).click();
    await recoveredApp.getByText('Return on total cost', {exact: false}).first().waitFor();
    await detached.reload();
    await recoveredApp.getByRole('button', {name: 'Close settings', exact: true}).waitFor();
    await recovered.locator('.demo-terminal').waitFor();
    const recoveredFrame = detached.frames().find(frame => frame.url().includes('/demo-assets/shell.htm'))!;
    const retained = await recoveredFrame.evaluate(async () => ({
      done: (await (await window.stapleDemo!.read('/api/analytics')).json()).headline.done,
      denied: (await window.stapleDemo!.read('/api/action', {method: 'POST', body: '{}'})).status,
    }));
    assert.equal(retained.done, 70, 'Restored walkthrough must retain completed history');
    assert.equal(retained.denied, 409, 'Restored workspace must remain read-only');
    await recovered.getByRole('button', {name: '← Back', exact: true}).click();
    await recovered.getByRole('button', {name: 'Expand agent conversation', exact: true}).click();
    await recovered.getByRole('button', {name: 'Show how the Return table explains the value and costs.', exact: true}).waitFor();
    await recovered.getByRole('link', {name: 'Exit demo', exact: true}).click();
    await detached.waitForURL(base);
    await detached.getByRole('link', {name: 'Try Staple', exact: true}).first().waitFor();
    await detached.close();
    await app.getByRole('button', {name: 'Close settings', exact: true}).click();
    await app.getByRole('button', {name: 'Close settings', exact: true}).waitFor({state: 'hidden'});
    if (path === 'markdown') await app.locator('[data-view-tab="more"]').click();
    await app.getByRole('button', {name: 'Settings', exact: true}).click();
    await app.getByRole('button', {name: 'Close settings', exact: true}).click();
    await app.getByRole('button', {name: 'Close settings', exact: true}).waitFor({state: 'hidden'});
    await shell.getByRole('button', {name: 'Expand agent conversation', exact: true}).click();
    await shell.getByRole('button', {name: '← Back', exact: true}).click();
    await shell.getByRole('button', {name: 'Show how the Return table explains the value and costs.', exact: true}).waitFor();
    await shell.getByRole('button', {name: 'Start over', exact: true}).click();
    await shell.getByRole('button', {name: 'I already plan with my agent in Markdown.', exact: true}).waitFor();
    assert.equal(apiRequests.length, 0, 'Static demo must not require an API server');
    assert.deepEqual(failures, [], 'No missing assets or page errors on the actual server');
    assert.equal((await context.cookies()).length, 0);
    const video = page.video();
    await context.close();
    if (evidence && video) renameSync(await video.path(), join(evidence, `${path}-walkthrough.webm`));
    console.log(`PASS: landing → /demo, ${path}, GitHub mapping, 70 done tickets, Return, Settings, standalone reload, Back, reset, no API or cookies`);
  }
} finally { await browser.close(); server.kill('SIGTERM'); }
