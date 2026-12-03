import {describe, expect, it, vi} from 'vitest';
import {createDemoTracker} from '../scripts/demo/analytics.js';
import type {DemoSnapshot} from '../scripts/demo/protocol.js';
import {initializePostHog} from '../scripts/demo/posthog.js';

const sdk = vi.hoisted(() => ({init: vi.fn(), capture: vi.fn()}));
vi.mock('posthog-js/dist/module.slim.no-external.js', () => ({posthog: sdk}));

const snapshot = {
  stage: 'welcome', path: null, stepNumber: 1,
  messages: [{role: 'you', text: 'must never be captured'}],
  location: '/?token=must-not-leak',
} as DemoSnapshot;
const config = {key: 'phc_test', host: 'https://eu.i.posthog.com', debug: false};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('demo analytics POC', () => {
  it('configures explicit anonymous events without automatic collection or persistent identity', () => {
    const send = initializePostHog(config);
    expect(sdk.init).toHaveBeenCalledWith(config.key, expect.objectContaining({
      api_host: config.host, autocapture: false, capture_pageview: false,
      capture_pageleave: false, disable_session_recording: true,
      disable_external_dependency_loading: true, advanced_disable_flags: true,
      person_profiles: 'never', persistence: 'memory',
      property_blacklist: expect.arrayContaining(['$current_url', '$referrer']),
    }));
    send('demo_opened', {demo_step: 1});
    expect(sdk.capture).toHaveBeenCalledWith('demo_opened', {demo_step: 1});
  });

  it('does not load the SDK when unconfigured', async () => {
    const load = vi.fn(); const log = vi.fn();
    createDemoTracker({...config, key: ''}, load, log)({event: 'demo_opened'}, snapshot);
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('prints the real event shape in debug mode without loading or sending', async () => {
    const load = vi.fn(); const log = vi.fn();
    const track = createDemoTracker({...config, debug: true}, load, log);
    track({event: 'demo_reply_clicked', reply_id: 'markdown'}, snapshot);
    track({event: 'demo_inspect_clicked', surface: 'plan'}, {...snapshot, stage: 'md-brief', path: 'markdown', stepNumber: 2});
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([
      ['demo_reply_clicked', {demo_version: 'poc-1', demo_stage: 'welcome', demo_path: 'undecided', demo_step: 1, reply_id: 'markdown'}],
      ['demo_inspect_clicked', {demo_version: 'poc-1', demo_stage: 'md-brief', demo_path: 'markdown', demo_step: 2, surface: 'plan'}],
    ]);
  });

  it('retains click-time context while the SDK loads and initializes only once', async () => {
    const send = vi.fn(); let ready!: (capture: typeof send) => void;
    const load = vi.fn(() => new Promise<typeof send>(resolve => { ready = resolve; }));
    const track = createDemoTracker(config, load);
    const current = {...snapshot};
    track({event: 'demo_opened'}, current);
    current.stepNumber = 2;
    track({event: 'demo_inspect_clicked', surface: 'workspace'}, current);
    ready(send); await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([
      ['demo_opened', {demo_version: 'poc-1', demo_stage: 'welcome', demo_path: 'undecided', demo_step: 1}],
      ['demo_inspect_clicked', {demo_version: 'poc-1', demo_stage: 'welcome', demo_path: 'undecided', demo_step: 2, surface: 'workspace'}],
    ]);
  });

  it('tolerates rejected SDK loading and thrown captures', async () => {
    const failedLoad = createDemoTracker(config, async () => { throw new Error('blocked'); });
    const failedSend = createDemoTracker(config, async () => () => { throw new Error('offline'); });
    expect(() => failedLoad({event: 'demo_opened'}, snapshot)).not.toThrow();
    expect(() => failedSend({event: 'demo_opened'}, snapshot)).not.toThrow();
    await settle();
  });
});
