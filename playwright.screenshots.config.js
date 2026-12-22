// Store screenshots (task M2): the app in a stand-in native shell, at the sizes App Store Connect
// and Play Console ask for, against the same local servers as the browser tests. Run with
// `npm run screenshots`; the images go to _screenshots/ (not committed).
import base from './playwright.config.js';
import { MINUTE_MS } from './packages/core/src/durations.js';

export default { ...base, testDir: 'mobile/screenshots', workers: 1, timeout: 2 * MINUTE_MS };
