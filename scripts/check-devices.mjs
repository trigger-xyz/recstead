import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { _android as android } from '@playwright/test';
import { serveSite } from './lib/site.mjs';

// Open the site's own browser test where Playwright's engines are not: in Safari, in Safari on a simulated iPhone, and in
// Chrome on an emulated Android phone. GitHub's machines have all of them. A slow machine there can fail for reasons of its
// own, so no merge and no release waits for this.
// Usage, after a build of the site: npm run check:devices -- safari|iphone|android|chrome=<path to chromedriver>
//   Safari has to allow it first: sudo safaridriver --enable
const [target = '', driver = 'safaridriver'] = (process.argv[2] ?? '').split('=');
/** What the page says of a browser without faults. @type {Record<string, boolean | null>} */
const GOOD = { page: true, formats: null, native: true, 'native-player': true, recording: true, level: true, released: true, player: true, wav: true };
/** Chrome does not write the length into a recording that it gives away in pieces. @type {Record<string, typeof GOOD>} */
const EXPECTED = { safari: GOOD, iphone: GOOD, android: { ...GOOD, 'native-player': false }, chrome: { ...GOOD, 'native-player': false } };
const expected = EXPECTED[target];
assert(expected, 'Usage: check-devices.mjs safari|iphone|android|chrome=<path to chromedriver>');
/** @typedef {{ id: string; title: string; ok: boolean | null; detail: string }} Finding */
/** @typedef {{ agent: string; step: string; findings: Finding[] }} Answer */
/** @typedef {(script: string) => Promise<any>} Run In the browser. The script can return a value. */

/** Found only when this runs: a fresh checkout has no dist yet when the types are checked. @type {typeof import('../src/webm.js')} */
const { fixWebmDuration } = await import(new URL('../dist/webm.js', import.meta.url).href);
const site = await serveSite();
const address = `http://localhost:${site.port}/recstead/problems/browser-test`;
const { agent, step, findings } = await (target === 'android' ? onAndroid() : withWebDriver()).finally(() => { site.close(); });

const lines = findings.map(({ title, ok, detail }) => `| ${title} | ${ok === null ? '' : ok ? 'Yes' : 'No'} | ${detail === 'Yes' ? '' : detail} |`);
const report = [`### ${target}`, '', agent, '', '| | | |', '| --- | --- | --- |', ...lines, ''].join('\n');
console.log(report);
await mkdir('.artifacts/devices', { recursive: true });
await writeFile(`.artifacts/devices/${target}.json`, JSON.stringify({ target, agent, findings }, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
assert.equal(step, 'done', 'The page did not finish its test. The last row is where it stopped.');
const played = Object.fromEntries(findings.filter(({ id }) => id.startsWith('webm-')).map(({ id, ok }) => [id, ok]));
assert.deepEqual(Object.fromEntries(findings.filter(({ id }) => !(id in played)).map(({ id, ok }) => [id, ok])), expected, 'Not what was expected from this browser.');
assert(played['webm-repaired'] || !played['webm-recorded'], 'This browser plays a recording from Chromium, but not after the repair.');

/** Press the button that needs no microphone, and wait for the end of the test. If it does not come, this tells how far it got. @param {() => Promise<unknown>} press @param {Run} run @returns {Promise<Answer>} */
async function answers(press, run) {
  await press();
  for (const end = Date.now() + 180_000; ;) {
    const answer = /** @type {Answer} */ (await run(`
      const { step, findings } = document.querySelector('.browser-test').dataset;
      return { agent: navigator.userAgent, step, findings: JSON.parse(findings) };`));
    if (answer.step === 'done') return { ...answer, findings: [...answer.findings, ...await playing(run)] };
    if (Date.now() > end) return answer;
    await new Promise(done => { setTimeout(done, 500); });
  }
}

/**
 * Whether the browser plays a video as Chromium has recorded it, then as the package fix-webm-duration leaves it, which no WebKit
 * of Playwright plays, and then as our function repairs that. What Safari does with the second is only reported.
 * @param {Run} run
 * @returns {Promise<Finding[]>}
 */
async function playing(run) {
  const [recorded, broken] = await Promise.all(['chromium-video.webm', 'chromium-video.fix-webm-duration.webm'].map(name => readFile(`tests/fixtures/recordings/${name}`)));
  assert(recorded && broken);
  const files = { recorded, package: broken, repaired: Buffer.from(await (await fixWebmDuration(new Blob([new Uint8Array(broken)]))).arrayBuffer()) };
  await run(`window.played = null;
    const files = ${JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])))};
    Promise.all(Object.keys(files).map(async name => {
      const recording = new Blob([Uint8Array.from(atob(files[name]), letter => letter.charCodeAt(0))], { type: 'video/webm' });
      const player = Object.assign(document.createElement('video'), { muted: true, playsInline: true, src: URL.createObjectURL(recording) });
      document.body.prepend(player);
      const ended = await new Promise(done => { player.onended = () => done(true); player.onerror = () => done(false); setTimeout(done, 12000, false); player.play().catch(() => {}); });
      return { name, ended, reached: player.currentTime, length: String(player.duration), error: player.error?.message ?? '' };
    })).then(results => { window.played = results; });`);
  /** @type {{ name: 'recorded' | 'package' | 'repaired'; ended: boolean; reached: number; length: string; error: string }[]} */
  const results = await until(() => run('return window.played'), 'The recordings gave no answer.', 60_000);
  const titles = { recorded: 'Plays a video as Chromium recorded it', package: 'Plays it after fix-webm-duration', repaired: 'Plays it after our repair' };
  return results.map(({ name, ended, reached, length, error }) => ({ id: `webm-${name}`, title: titles[name], ok: ended, detail: `${reached.toFixed(1)} of ${Number(length).toFixed(1)} s${error && `, ${error}`}` }));
}

/** Safari, and Chrome to try this script. @returns {Promise<Answer>} */
async function withWebDriver() {
  const port = await freePort();
  const process = spawn(driver, target === 'chrome' ? [`--port=${port}`] : ['-p', String(port)], { stdio: 'inherit' });
  /** @param {string} method @param {string} path @param {unknown} [body] */
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, ...body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } });
    /** @type {{ value: any }} */
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${value?.error}. ${value?.message}`);
    return value;
  };
  let session = '';
  try {
    await until(async () => (await call('GET', '/status').catch(() => null)) !== null, 'The driver does not answer.', 30_000);
    const wanted = target === 'chrome' ? { browserName: 'chrome', 'goog:chromeOptions': { args: ['--headless=new'] } }
      : target === 'iphone' ? { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': startIphone() }
        : { browserName: 'safari', platformName: 'macOS' };
    // The first try can come before a simulated iPhone is ready for it.
    for (let tries = 1; !session; tries++) {
      try { ({ sessionId: session } = await call('POST', '/session', { capabilities: { alwaysMatch: wanted } })); }
      catch (error) {
        console.log(`Try ${tries}: ${error instanceof Error ? error.message : error}`);
        if (tries === 5) throw error;
        await new Promise(done => { setTimeout(done, 10_000); });
      }
    }
    const at = `/session/${session}`;
    await call('POST', `${at}/url`, { url: address });
    /** @type {Run} */
    const run = script => call('POST', `${at}/execute/sync`, { script, args: [] });
    /** @type {Record<string, string>} */
    const button = await until(async () => call('POST', `${at}/element`, { using: 'css selector', value: '.browser-test button:not(.main)' }).catch(() => null), 'The page has no test.', 60_000);
    // The page has its button before it can react to it.
    await until(async () => run("return Boolean(document.querySelector('#app')?.__vue_app__)"), 'The page did not start.', 60_000);
    return await answers(() => call('POST', `${at}/element/${Object.values(button)[0]}/click`, {}), run);
  } finally {
    if (session) await call('DELETE', `/session/${session}`).catch(() => {});
    process.kill();
  }
}

/** Start a simulated iPhone with the newest iOS on this machine. @returns {string} what identifies it */
function startIphone() {
  /** @type {{ devices: Record<string, { udid: string; name: string }[]> }} */
  const { devices } = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8' }));
  const version = (/** @type {string} */ runtime) => Number(/iOS-(\d+)-(\d+)/.exec(runtime)?.slice(1).map(part => part.padStart(3, '0')).join('.') ?? 0);
  // A new iOS can be there before a phone for it is.
  const [phone] = Object.entries(devices).sort(([a], [b]) => version(b) - version(a)).flatMap(([runtime, all]) => all.filter(({ name }) => name.startsWith('iPhone')).map(found => ({ ...found, runtime })));
  assert(phone, 'This machine has no simulated iPhone.');
  console.log(`Starting ${phone.name} with ${phone.runtime}`);
  execFileSync('xcrun', ['simctl', 'bootstatus', phone.udid, '-b'], { stdio: 'inherit', timeout: 600_000 });
  return phone.udid;
}

/** Chrome on the Android phone that adb knows. @returns {Promise<Answer>} */
async function onAndroid() {
  const [device] = await android.devices();
  assert(device, 'adb knows no Android phone.');
  const tell = async (/** @type {string} */ command) => (await device.shell(command)).toString().trim();
  try {
    assert(await tell('pm path com.android.chrome'), 'This phone has no Chrome.');
    console.log(`${device.model()}, Android ${await tell('getprop ro.build.version.release')} (${await tell('getprop ro.build.type')}), ${await tell('dumpsys package com.android.chrome | grep versionName')}`);
    // The phone reaches this computer's server as its own localhost, which counts as a secure address.
    execFileSync('adb', ['reverse', `tcp:${site.port}`, `tcp:${site.port}`]);
    // Chrome obeys Playwright's settings only as the app that is being debugged, or on a development version of Android.
    await tell('am set-debug-app --persistent com.android.chrome');
    const context = await Promise.race([
      device.launchBrowser({ args: ['--no-first-run'] }),
      new Promise((_, reject) => { setTimeout(() => { reject(new Error('Chrome did not open its door for Playwright.')); }, 120_000).unref(); }).then(() => assert.fail()),
    ]);
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(120_000);
    await page.goto(address);
    await page.waitForFunction(() => '__vue_app__' in (document.querySelector('#app') ?? {}));
    return await answers(() => page.locator('.browser-test button:not(.main)').click(), script => page.evaluate(script => new Function(script)(), script));
  } catch (error) {
    // Nobody can look at this phone, so it has to tell what went wrong.
    for (const command of ['dumpsys window | grep mCurrentFocus', 'grep devtools /proc/net/unix', "logcat -d | grep -E 'chromium|AndroidRuntime' | tail -n 40"])
      console.log(`$ ${command}\n${await tell(command).catch(String)}`);
    throw error;
  } finally { await device.close(); }
}

/** @template Value @param {() => Promise<Value | null | false>} ask @param {string} problem @param {number} ms @returns {Promise<Value>} */
async function until(ask, problem, ms) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const value = await ask();
    if (value !== null && value !== false) return value;
    await new Promise(done => { setTimeout(done, 500); });
  }
  throw new Error(problem);
}

async function freePort() {
  const probe = createServer();
  await new Promise(done => { probe.listen(0, '127.0.0.1', () => done(undefined)); });
  const address = probe.address();
  assert(address && typeof address === 'object');
  await new Promise(done => { probe.close(done); });
  return address.port;
}
