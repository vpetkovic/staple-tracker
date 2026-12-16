import {updateConfig} from '../../src/config/file.js';
import {UNIFIED_WORKFLOW} from '../../src/core/unified-workflow.js';

/**
 * The demo shows Tasks, Features and Milestones: it switches the unified workflow on in the
 * demo's own scratch home, as a person would in Settings → Labs. Refused without an explicit
 * STAPLE_HOME, so it never writes this computer's real config.
 */
export function enableDemoLabs(home = process.env.STAPLE_HOME): void {
  if (!home) throw new Error('Set STAPLE_HOME to the demo’s scratch home before turning its Labs flags on.');
  updateConfig(home, {labs: {[UNIFIED_WORKFLOW]: true}});
}
