// Home Screen apps on iPad get no speech recognition from Apple, so PagePal
// sends Talk to the keyboard's microphone there.
import test from 'node:test';
import assert from 'node:assert/strict';

const IPAD_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
function setUp({ ua = IPAD_SAFARI, platform = 'MacIntel', touch = 5, standalone = false, displayStandalone = false } = {}) {
  globalThis.window = { isSecureContext: true, webkitSpeechRecognition: function () {},
    matchMedia: q => ({ matches: q === '(display-mode: standalone)' && displayStandalone }) };
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua, platform, maxTouchPoints: touch, standalone }, configurable: true });
}
const fresh = () => import('../js/dictation.js?' + Math.random());

test('iPad in Safari: normal Talk', async () => {
  setUp();
  assert.equal((await fresh()).dictationStatus(), 'ok');
});

test('iPad Home Screen app: use the keyboard microphone', async () => {
  setUp({ standalone: true });
  assert.equal((await fresh()).dictationStatus(), 'home-screen');
  setUp({ displayStandalone: true });
  assert.equal((await fresh()).dictationStatus(), 'home-screen');
});

test('a Mac or an Android Home Screen app is not affected', async () => {
  setUp({ touch: 0, displayStandalone: true }); // Mac with no touch screen
  assert.equal((await fresh()).dictationStatus(), 'ok');
  setUp({ ua: 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile', platform: 'Linux armv8l', displayStandalone: true });
  assert.equal((await fresh()).dictationStatus(), 'ok');
});
