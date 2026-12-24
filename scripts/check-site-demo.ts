/// <reference lib="dom" />
// Browser smoke test against ONLY the generated static site. No demo/API server.
import {strict as assert} from 'node:assert';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, renameSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {chromium, type Page} from 'playwright-core';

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
  for (const path of ['ideas', 'markdown']) {
    const context = await browser.newContext({viewport: path === 'ideas' ? {width: 1440, height: 900} : {width: 390, height: 844}, ...(evidence ? {recordVideo: {dir: evidence, size: {width: 1280, height: 720}}} : {})});
    const page = await context.newPage();
    const apiRequests: string[] = [];
    const failures: string[] = [];
    page.on('response', response => { if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
    page.on('pageerror', error => failures.push(error.message));
    // The static reader answers a read it has no export for itself, with no network response.
    page.on('console', message => { if (message.text().startsWith('demo read not exported')) failures.push(message.text()); });
    context.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
    // Direct entry/reload must work as well as client-side landing navigation.
    await page.goto(base + 'demo');
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').locator('#demo-replies button').first().waitFor();
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').frameLocator('#demo-app').getByText('Ideas', {exact: true}).first().waitFor();
    await page.reload();
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').locator('#demo-replies button').first().waitFor();
    await page.frameLocator('iframe[title="Try Staple guided walkthrough"]').frameLocator('#demo-app').getByText('Ideas', {exact: true}).first().waitFor();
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
    detached.on('console', message => { if (message.text().startsWith('demo read not exported')) failures.push(message.text()); });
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
  // The tour: an idea, a feature's page, Tasks in List and Graph, and a milestone, on the
  // seeded sample workspace with the unified workflow on. Each mission's page must show.
  const missions: Array<[string, (app: ReturnType<Page['frameLocator']>, shell: ReturnType<Page['frameLocator']>) => Promise<unknown>]> = [
    ['tour', app => app.getByRole('heading', {name: 'Weekly team digest', exact: true}).first().waitFor()],
    // A Roadmap row opens its feature's drawer from the exported reads (ideas are read by number).
    ['tour-roadmap', async (app, shell) => {
      // On a phone the conversation covers the page: a visitor minimizes it to inspect.
      await shell.getByRole('button', {name: 'Minimize agent conversation', exact: true}).click();
      await app.getByText('Audit log', {exact: true}).first().click();
      await app.getByRole('heading', {name: 'Audit log', exact: true}).first().waitFor();
      await shell.getByRole('button', {name: 'Expand agent conversation', exact: true}).click();
    }],
    ['tour-feature', app => app.getByRole('tab', {name: /^Overview/}).first().waitFor()],
    ['tour-work', app => app.getByText('Sales tax on invoices', {exact: true}).first().waitFor()],
    ['tour-tasks', app => app.getByText('Generate the monthly invoice', {exact: true}).first().waitFor()],
    ['tour-graph', app => app.locator('.react-flow').first().waitFor()],
    ['tour-milestones', app => app.getByText('Spring release', {exact: true}).first().waitFor()],
    ['tour-review', app => app.getByText('Billing schema', {exact: false}).first().waitFor()],
    ['tour-answers', app => app.getByText('Billing schema', {exact: false}).first().waitFor()],
    ['tour-milestone', app => app.getByText('Teams are billed for their usage.', {exact: true}).first().waitFor()],
    ['tour-milestone-map', app => app.locator('.react-flow').first().waitFor()],
  ];
  for (const viewport of [{width: 1440, height: 900}, {width: 390, height: 844}]) {
    const context = await browser.newContext({viewport, ...(viewport.width < 600 ? {hasTouch: true, isMobile: true} : {})});
    const page = await context.newPage();
    const apiRequests: string[] = [];
    const failures: string[] = [];
    page.on('response', response => { if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
    page.on('pageerror', error => failures.push(error.message));
    page.on('console', message => { if (message.text().startsWith('demo read not exported')) failures.push(message.text()); });
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
    await page.goto(base + 'demo');
    const shell = page.frameLocator('iframe[title="Try Staple guided walkthrough"]');
    const app = shell.frameLocator('#demo-app');
    await shell.locator('#demo-replies button').first().waitFor();
    const frame = page.frames().find(frame => /\/demo-assets\/shell\.htm$/.test(frame.url()))!;
    for (const [action, shows] of missions) {
      const state = await frame.evaluate(() => window.stapleDemo!.request('/demo/state'));
      const reply = state.replies.find(reply => reply.id === action);
      assert.ok(reply, `The tour offers ${action} after ${state.stage}`);
      await shell.getByRole('button', {name: reply.text, exact: true}).click();
      await shell.locator('#demo-status').filter({hasText: 'Agent is updating'}).waitFor({state: 'hidden'});
      await shows(app, shell).catch(async error => { throw new Error(`${String(error)}\nTour ${action}: ${await app.locator('body').innerText()}`); });
      if (['tour-review', 'tour-answers', 'tour-milestone'].includes(action)) {
        const {refs, change, expanded, release, gates, ticket, brief, queue, overlaps} = await frame.evaluate(async () => {
          const demo = window.stapleDemo!;
          const step = await demo.request('/demo/state');
          const refs = step.coordination!;
          const milestone = new URL(step.location, location.href).searchParams.get('issue');
          const path = `/api/sources/change?source=launchpad:${refs.source}&for=launchpad:${refs.invoice}&to=r3`;
          const [change, expanded, release, gates, ticket, brief, queue, overlaps] = await Promise.all([
            path, path + '&all=1', `/api/milestone?ref=${milestone}`, `/api/flow-gates/check?ref=${milestone}`,
            `/api/issue?ref=${refs.page}`, `/api/agent-context?ref=${refs.invoice}`, '/api/queue', '/api/overlaps',
          ].map(async url => (await demo.read(url)).json()));
          return {refs, change, expanded, release, gates, ticket, brief, queue, overlaps};
        });
        const consumer = (ref: string) => change.consumers.find((item: {identifier: string}) => item.identifier === ref);
        const result = {
          from: change.fromLabel, to: change.toLabel, matched: change.matchedCount, total: change.totalFiles,
          expanded: expanded.files.every((file: {hunks: unknown}) => Array.isArray(file.hunks)),
          invoice: consumer(refs.invoice), meter: consumer(refs.meter), email: consumer(refs.email), page: consumer(refs.page),
          followUp: refs.followUp, status: ticket.issue.status, guidance: brief.coordination.guidanceLines.join(' '),
          reviews: queue.effective.filter((row: {originKind: string}) => row.originKind === 'source_review'),
          criterion: release.coordination.criteria[0], gates: gates.results,
        };
        assert.equal(result.status, 'done', 'The original billing page stays done');
        assert.equal(result.to, 'r3');
        assert.equal(result.meter.spared, true);
        assert.equal(result.meter.state, 'current');
        if (action === 'tour-review') {
          assert.deepEqual([result.from, result.matched, result.total, result.expanded], ['r1', 1, 2, true]);
          assert.equal(result.invoice.state, 'behind');
          assert.equal(result.reviews.length, 2);
          assert.deepEqual(overlaps.overlaps[0].files, ['src/billing.ts']);
          assert.match(result.guidance, /r1 → r3.*source_change.*answer_source/);
          assert.equal(result.gates[0].passed, false);
          assert.equal(result.gates[2].blocking[0].state, 'To re-verify');
          await shell.getByRole('button', {name: 'Minimize agent conversation', exact: true}).click();
          await app.locator(`[data-see-what-changed="${refs.source}"]`).click();
          const review = app.locator('[data-source-review][role="dialog"]');
          await review.locator('[data-review-source-name]').filter({hasText: 'Billing schema'}).waitFor();
          await review.locator('header').getByText('r1 → r3', {exact: true}).waitFor();
          if (viewport.width === 1440) {
            await review.locator(`[data-review-consumer="${refs.invoice}"] button`).click();
          } else {
            await review.locator('[data-review-chooser-select]').selectOption(`launchpad:${refs.invoice}`);
          }
          await review.locator('[data-review-scope-words]').filter({hasText: '1 of 2 changed files match'}).waitFor();
          await review.locator('[data-review-file="schema/invoice.json"][data-in-scope]').waitFor();
          const outside = review.locator('[data-review-outside]');
          await outside.waitFor({state: 'hidden'});
          await review.locator('[data-review-show-all]').click();
          await outside.filter({hasText: 'Outside what it watches · 1 file'}).waitFor();
          if (viewport.width === 1440) {
            await review.locator('[data-review-close]').click();
          } else {
            await review.getByRole('button', {name: 'Back', exact: true}).click();
          }
          await review.waitFor({state: 'hidden'});
          await shell.getByRole('button', {name: 'Expand agent conversation', exact: true}).click();
        } else {
          assert.equal(result.invoice.decidedLabel, 'Verified at r3');
          assert.equal(result.email.decidedLabel, 'Not affected');
          assert.ok(result.followUp);
          assert.equal(result.page.decidedLabel, action === 'tour-answers' ? `Follow-up ${result.followUp}` : `Verified (r3) via ${result.followUp}`);
        }
        assert.equal(result.criterion.revisions[0].number, action === 'tour-milestone' ? 3 : 1);
        if (action === 'tour-milestone') assert.equal(result.gates[0].passed, true);
        else assert.equal(result.criterion.toReverify, true);
      }
      if (evidence) await page.screenshot({animations: 'disabled', path: join(evidence, `tour-${viewport.width}-${action}.png`)});
    }
    const final = await frame.evaluate(async () => ({
      state: await window.stapleDemo!.request('/demo/state'),
      labs: (await (await window.stapleDemo!.read('/api/bootstrap')).json()).labs,
    }));
    assert.equal(final.state.stage, 'tour-milestone-map');
    assert.deepEqual(final.state.replies, []);
    assert.equal(final.labs.computer.unifiedWorkflow, true, 'The demo shows the unified workflow');
    await shell.locator('#demo-status').filter({hasText: 'Tour complete'}).waitFor();
    // Back returns to the milestone's Overview, and Start over to the three paths.
    await shell.getByRole('button', {name: '← Back', exact: true}).click();
    await app.getByText('Teams are billed for their usage.', {exact: true}).first().waitFor();
    await shell.getByRole('button', {name: 'Start over', exact: true}).click();
    await shell.getByRole('button', {name: 'Tour Tasks, Features and Milestones in a sample workspace.', exact: true}).waitFor();
    assert.equal(apiRequests.length, 0, 'Static tour must not require an API server');
    assert.deepEqual(failures, [], 'No missing reads, assets or page errors in the tour');
    assert.equal((await context.cookies()).length, 0);
    await context.close();
    console.log(`PASS: tour at ${viewport.width}px, ${missions.length} missions with the unified workflow on, Back, reset, no API or cookies`);
  }
} finally { await browser.close(); server.kill('SIGTERM'); }
