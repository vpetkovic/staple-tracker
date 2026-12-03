import {posthog} from 'posthog-js/dist/module.slim.no-external.js';
import type {DemoAnalyticsConfig, DemoCapture} from './analytics.js';

export function initializePostHog(config: DemoAnalyticsConfig): DemoCapture {
  posthog.init(config.key, {
    api_host: config.host,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    capture_heatmaps: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    person_profiles: 'never',
    persistence: 'memory',
    save_referrer: false,
    save_campaign_params: false,
    property_blacklist: ['$current_url', '$referrer', '$initial_current_url', '$initial_referrer', '$session_entry_url', '$session_entry_referrer'],
  });
  return (event, properties) => { posthog.capture(event, properties); };
}
