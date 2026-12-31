// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The picoflash extension's UI in Airfrog's full user interface in headless
// Chrome, against airfrog-site's fake Airfrog with airfrog-fake-flash.mjs's RP2040
// and RP2350 boot ROMs. The test packages the extension with its UI at a local
// address. The local server serves the package's image, an empty extensions
// manifest and this repository, with an import map in the extension's
// index.html that sends Airfrog's modules to airfrog-site's files, and an
// Airfrog manifest in place of the published one.
//
// Checks the programming of a UF2 and a BIN file to an RP2350 and an RP2040,
// each option, and each failure with its text. Full-page screenshots go to SHOTS.
//
// Usage: node tests/airfrog-extension.chrome.mjs, after airfrog-site's
// ci/build-setup.sh and ci/test-deps.sh
//   AIRFROG_SITE  airfrog-site (default: ac8/airfrog-site beside this repository)
//   AIRFROG_EXT   airfrog-ext (default: airfrog-ext on the PATH)
//   CHROME        Chrome's path (default: macOS's)
//   SHOTS         the screenshot directory (default: a new directory in the system's temporary directory)

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fill, uf2, withFamily } from './uf2-file.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPOSITORY = path.resolve(HERE, '..');
const ROOT = process.env.AIRFROG_SITE ?? path.resolve(REPOSITORY, '../ac8/airfrog-site');
const AIRFROG_SITE = pathToFileURL(`${ROOT}/`);
const { Cdp, startChrome } = await import(new URL('tests/js/chrome/harness.mjs', AIRFROG_SITE));
const { CLIENT_LIBRARIES, SETUP_MODULE } = await import(new URL('js/urls.js', AIRFROG_SITE));
const { MODELS } = await import(new URL('js/schema.js', AIRFROG_SITE));
const AIRFROG_EXT = process.env.AIRFROG_EXT ?? 'airfrog-ext';
try {
    execFileSync(AIRFROG_EXT, ['--version'], { stdio: 'ignore' });
} catch (e) {
    process.stdout.write(`FAIL ${AIRFROG_EXT} doesn't run. Set AIRFROG_EXT to airfrog-ext's path.\n`);
    process.exit(1);
}
const SHOTS = process.env.SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'picoflash-shots-'));
const PAGE_PORT = 18783;
const UI_PORT = 18216;
// localhost, as the page, so the frame runs in the page's process.
const UI_ORIGIN = `http://localhost:${UI_PORT}`;
const UI = `${UI_ORIGIN}/airfrog/`;
const PAGE_ORIGIN = `http://localhost:${PAGE_PORT}`;
const PAGE = `${PAGE_ORIGIN}/tests/ui/browser/`;
const IMAGE = `${UI_ORIGIN}/model-0.bin`;
// An empty extensions manifest on a local address, so the Airfrog UI loads a local UI.
const EXTENSIONS = `http://127.0.0.1:${UI_PORT}/extensions/manifest.json`;
const EMPTY = JSON.stringify({ type: 'extensions', version: 1, extensions: {} });
const AIRFROG_MANIFEST_PATH = '/__airfrog/manifest.json';

let failures = 0;
const check = (ok, what) => {
    if (!ok) failures++;
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}\n`);
};

const model = Object.values(MODELS).find(v => v.key).key;
// The client library version airfrog/deps.js imports
const libraryVersion = fs.readFileSync(path.join(REPOSITORY, 'airfrog/deps.js'), 'utf8').match(/new URL\('(v[\d.]+)\/'/)[1];
const LOCAL = [
    [`${CLIENT_LIBRARIES}${libraryVersion}/`, new URL('js/', AIRFROG_SITE)],
    [SETUP_MODULE.replace('{model}', model).replace('{release}', '0.2.0'), new URL('build/setup/setup.js', AIRFROG_SITE)],
];
const importMap = JSON.stringify({ imports: Object.fromEntries(LOCAL.map(([url], i) =>
    [url, `${UI_ORIGIN}/__local/${i}${url.endsWith('/') ? '/' : ''}`])) });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json' };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picoflash-test-'));

// The package, with the UI at UI.
const meta = JSON.parse(fs.readFileSync(path.join(REPOSITORY, 'airfrog/extension-meta.json'), 'utf8'));
fs.mkdirSync(path.join(tmp, 'ext'));
fs.writeFileSync(path.join(tmp, 'ext/extension-meta.json'), JSON.stringify({ ...meta, ui: UI }, null, 2));
execFileSync(AIRFROG_EXT, ['package'], { cwd: path.join(tmp, 'ext'), stdio: ['ignore', 'ignore', 'inherit'] });
const afx = path.join(tmp, 'ext', `${meta.name}-${meta.version}.afx`);
const entry = execFileSync('unzip', ['-Z1', afx]).toString().split('\n').find(n => /^images\/model-0-/.test(n));
const image = execFileSync('unzip', ['-p', afx, entry], { maxBuffer: 1 << 24 });

const uiServer = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, UI_ORIGIN).pathname);
    // The package's image and the extensions manifest. serve.mjs signs the manifest with the test key.
    const served = p === '/model-0.bin' ? image : p === '/extensions/manifest.json' ? EMPTY
        : p === '/extensions/manifest.json.minisig'
            ? Buffer.from(await (await fetch(`${PAGE_ORIGIN}/sign`, { method: 'POST', body: EMPTY })).arrayBuffer())
            : null;
    if (served) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' })
            .end(served);
        return;
    }
    if (p === AIRFROG_MANIFEST_PATH) {
        res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' })
            .end(JSON.stringify({ js_library: CLIENT_LIBRARIES }));
        return;
    }
    let file;
    const local = p.match(/^\/__local\/(\d+)(\/.*)?$/);
    if (local) {
        const base = LOCAL[Number(local[1])][1];
        file = fileURLToPath(local[2] ? new URL(local[2].slice(1), base) : base);
    } else {
        file = path.join(REPOSITORY, p.endsWith('/') ? `${p}index.html` : p);
    }
    if (p.includes('..') || !fs.existsSync(file)) {
        res.writeHead(404).end();
        return;
    }
    let body = fs.readFileSync(file);
    if (file === path.join(REPOSITORY, 'airfrog/index.html')) {
        body = body.toString().replace('<script', `<script type="importmap">${importMap}</script>\n<script`);
    } else if (file === path.join(REPOSITORY, 'airfrog/deps.js')) {
        body = body.toString().replace(/^(export const AIRFROG_MANIFEST_URL = )'[^']*'/m,
            `$1'${UI_ORIGIN}${AIRFROG_MANIFEST_PATH}'`);
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store' }).end(body);
});
await new Promise(r => uiServer.listen(UI_PORT, '127.0.0.1', r));

const server = spawn(process.execPath, [path.join(ROOT, 'tests/ui/browser/serve.mjs'), String(PAGE_PORT)],
    { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
    if (await fetch(PAGE).then(r => r.ok, () => false)) break;
    await new Promise(r => setTimeout(r, 100));
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'picoflash-chrome-'));
let chrome, port;
try {
    ({ chrome, port } = await startChrome(profile, ['--headless=new', `--user-data-dir=${profile}`,
        '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank']));
} catch (e) {
    process.stdout.write(`FAIL ${e.message}\n`);
    server.kill();
    uiServer.close();
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
}
const cdp = await Cdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
fs.mkdirSync(SHOTS, { recursive: true });

const flashFake = fs.readFileSync(path.join(HERE, 'airfrog-fake-flash.mjs'), 'utf8');
const click = (label) => `(() => { const b = [...document.querySelectorAll('button')]
    .find(b => b.textContent === ${JSON.stringify(label)} && b.offsetParent && !b.disabled); b.click(); return true; })()`;
const log = `[...document.querySelectorAll('pre.log span')].map(s => s.textContent.trim())`;
/** The log's last line */
const status = `(${log}.at(-1) ?? '')`;
const target = `document.querySelector('dl.kv dd').textContent`;
const T = (name) => `window.T.${name}`;

/** Saves a full-page screenshot. */
async function shot(page, name) {
    await new Promise(r => setTimeout(r, 300));
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Evaluates expression in the picoflash frame. */
async function inFrame(page, expression) {
    const { frameTree } = await page.call('Page.getFrameTree');
    const find = (t) => (t.frame.url.startsWith(UI) ? t.frame : (t.childFrames ?? []).map(find).find(Boolean));
    const frame = find(frameTree);
    if (!frame) {
        return null;
    }
    const { executionContextId } = await page.call('Page.createIsolatedWorld', { frameId: frame.id });
    const r = await page.call('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true,
        awaitPromise: true });
    return r.result.value;
}

async function frameUntil(page, expression, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await inFrame(page, expression).catch(() => null);
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting in the frame for ${expression}`);
        await new Promise(r => setTimeout(r, 100));
    }
}

async function scheme(page, value) {
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
}

/** Opens the full user interface on the picoflash tab, once picoflash shows the target. */
async function open({ start = 'rp2350Boot', rp = {}, width = 900 } = {}) {
    const params = new URLSearchParams({ extensions: EXTENSIONS, installed: IMAGE });
    // The Extensions tab first: the Airfrog UI accepts a local UI address of
    // an installed extension only once it has loaded the extension list.
    const page = await cdp.open(`${PAGE}?${params}#extensions`);
    await page.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await scheme(page, 'light');
    await page.until(`(c => c && !c.hidden && !c.inert)(document.querySelector('.content'))
        && [...document.querySelectorAll('nav button')].some(b => b.textContent === 'picoflash')`, 15000);
    await page.eval(`(async () => {
        const m = await import(URL.createObjectURL(new Blob([${JSON.stringify(flashFake)}], { type: 'text/javascript' })));
        window.T = m.TARGETS;
        m.install(window.fake);
        Object.assign(window.fake.rp, { boot: m.TARGETS.rp2350Boot, running: m.TARGETS.rp2350Running },
            ${JSON.stringify(rp)});
        window.fake.setTarget(m.TARGETS.${start});
        return true;
    })()`);
    await page.eval(click('picoflash'));
    await frameUntil(page, `document.querySelector('.card') && ${target} !== '-' && ${target} !== 'Identifying…'`, 15000);
    return page;
}

/** Whether expression becomes true in page within a few seconds. */
async function eventually(page, expression) {
    for (let i = 0; i < 30; i++) {
        if (await page.eval(expression)) return true;
        await new Promise(r => setTimeout(r, 100));
    }
    return false;
}

/** Selects Program once the target is identified and a file is loaded. */
async function program(page) {
    await frameUntil(page, `document.querySelector('.actions button').disabled === false`);
    await inFrame(page, click('Program'));
}

/** Drops a file on the drop zone. */
const drop = (page, name, bytes) => inFrame(page, `(() => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(${JSON.stringify([...bytes])})], ${JSON.stringify(name)}));
    document.querySelector('.drop').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return true;
})()`);

const done = (page, timeoutMs = 20000) => frameUntil(page,
    `!document.querySelector('progress').offsetParent && ${log}.length > 0`, timeoutMs);
const flash = (page, from, to) => page.eval(`(() => { const f = window.fake.flash; let s = ''; for (let a = ${from}; a < ${to}; a++)
    s += (f.get(a) ?? 0xff).toString(16).padStart(2, '0'); return s; })()`);
const RP2040 = 0xE48BFF56, ARM_S = 0xE48BFF59, ABSOLUTE = 0xE48BFF57;
const ok = (page) => frameUntil(page, `${status} === 'Programming complete'`);
const released = (page) => eventually(page, 'window.fake.claimHolder === null');

/** Another client claims the target as soon as it's free once a reboot has started. */
const contend = (page) => page.eval(`(() => {
    const fake = window.fake;
    let holder = fake.claimHolder, rebooted = false;
    const setTarget = fake.setTarget.bind(fake);
    fake.setTarget = (t) => { rebooted ||= t === window.T.identifying; setTarget(t); };
    Object.defineProperty(fake, 'claimHolder', { get: () => holder, set: (s) => {
        holder = s;
        if (s === null && rebooted) {
            holder = 'other';
            fake.config.busyHolder = '';
        }
    } });
    return true;
})()`);

try {
    // An RP2350 running firmware: UF2 with an absolute-family block
    const ui = await open({ start: 'rp2350Running' });
    check(await ui.eval(`[...document.querySelectorAll('nav button')].filter(b => !b.hidden).map(b => b.textContent).join()`)
        .then(t => t.split(',').includes('picoflash')), 'the picoflash tab');
    const initial = await inFrame(ui, `[document.querySelector('.card h2').textContent, ${target},
        document.querySelector('.drop').innerText.replace(/\\s+/g, ' ').trim(),
        [...document.querySelectorAll('label.check')].map(l => l.textContent + ':' + l.querySelector('input').checked).join(),
        document.querySelector('.actions button').textContent + ':' + document.querySelector('.actions button').disabled,
        document.querySelector('pre.log').offsetParent === null, getComputedStyle(document.querySelector('.actions')).marginTop]`);
    check(initial.join('|') === 'picoflash|RP2350|Drop a UF2 or BIN file here Select file|Verify after programming:true,'
        + 'Reboot into the new firmware:true,Reboot into the bootloader:false|Program:true|true|24px', `the page before a file: the log isn't displayed, 24 px above Program (${initial.join('|')})`);
    await shot(ui, 'initial');

    await drop(ui, 'notes.uf2', new TextEncoder().encode('not a uf2'));
    await frameUntil(ui, `${status} !== ''`);
    check(await inFrame(ui, `${status} + '|' + ${log}.join() + '|' + document.querySelector('.actions button').disabled`)
        === 'Invalid UF2 file: notes.uf2|Invalid UF2 file: notes.uf2|true', 'a file that is not a UF2: the failure in the status line and log');
    await shot(ui, 'invalid-uf2');
    check(await inFrame(ui, `[...document.querySelectorAll('.card h3')].map(h => h.textContent).join('|')`) === 'Firmware|Options|Log',
        'the sections are Firmware, Options and Log');
    for (let i = 0; i < 60; i++) await drop(ui, `notes${i}.uf2`, new TextEncoder().encode('not a uf2'));
    await frameUntil(ui, `${log}.length >= 61`);
    const scrolled = await inFrame(ui, `(l => [getComputedStyle(l).maxHeight, l.clientHeight, l.scrollHeight > l.clientHeight,
        Math.abs(l.scrollTop + l.clientHeight - l.scrollHeight) < 2, getComputedStyle(l).overflowY].join('|'))(document.querySelector('pre.log'))`);
    check(/^320px\|\d+\|true\|true\|auto$/.test(scrolled) && Number(scrolled.split('|')[1]) <= 320, `the log grows to 320 px, scrolls and shows the newest line (${scrolled})`);
    await shot(ui, 'log-scrolled');

    const code = Uint8Array.from({ length: 6000 }, (_, i) => (i * 7 + 1) & 0xff);
    const e10 = uf2([
        withFamily(0x10000000, code.subarray(0, 256), ARM_S), withFamily(0x10000100, code.subarray(256, 512), ARM_S),
        withFamily(0x10002000, code.subarray(2048, 2304), ARM_S), withFamily(0x10FFFF00, fill(256, 0xEF), ABSOLUTE)]);
    await drop(ui, 'blink.uf2', e10);
    await frameUntil(ui, `document.querySelector('dl.kv dd:nth-of-type(2)')?.offsetParent`);
    const loaded = await inFrame(ui, `[...document.querySelectorAll('dl.kv dd')].map(d => d.textContent).join('|')
        + '|' + document.querySelector('.actions button').disabled`);
    check(loaded === 'RP2350|blink.uf2|2 KB|768 bytes|0x10000000 to 0x100020ff|false',
        `the file's name, file size, binary size and address range, Program enabled (${loaded})`);
    check(await inFrame(ui, `[...document.querySelectorAll('dl.kv dt')].map(d => d.textContent).join('|')`)
        === 'Target|File|File size|Binary size|Flash region', 'the row labels');
    await shot(ui, 'loaded');

    await ui.eval('window.fake.rp.delayMs = 150, true');
    await program(ui);
    await frameUntil(ui, `${log}.length >= 2`);
    const during = await inFrame(ui, `[${log}.join('|'), document.querySelector('progress').offsetParent !== null,
        document.querySelector('.note').offsetParent !== null,
        [...document.querySelectorAll('.card button, .card input')].filter(e => e.offsetParent || e.hidden).every(e => e.disabled || e.hidden)]`);
    check(during[1] && during[2] && during[3], `during programming: the progress bar, the warning, everything disabled (${during})`);
    check(await inFrame(ui, `document.querySelector('.note').textContent`) === 'Programming - do not interrupt', 'the warning during programming');
    await shot(ui, 'programming');
    await ui.eval('window.fake.rp.delayMs = 0, true');
    await ok(ui);
    check((await inFrame(ui, log)).join('|') === 'Entering the bootloader…|Writing…|Verifying…|Rebooting into the new firmware…|Programming complete',
        'the log has a line for each stage and Programming complete');
    const colours = await inFrame(ui, `(() => { const probe = document.body.appendChild(document.createElement('i'));
        probe.style.color = 'var(--accent)'; const ok = getComputedStyle(probe).color; probe.remove();
        return [ok, getComputedStyle(document.querySelector('pre.log span:last-child')).color].join('|'); })()`);
    check(colours.split('|').every(c => c === colours.split('|')[0]), `Programming complete uses the Airfrog UI's success colour, the accent (${colours})`);
    await shot(ui, 'complete');
    const wrote = await flash(ui, 0x10000000, 0x10000200);
    check(wrote === Array.from(code.subarray(0, 512), b => b.toString(16).padStart(2, '0')).join('') && await ui.eval('window.fake.flash.has(0x10002000)')
        && !(await ui.eval('window.fake.flash.has(0x10FFFF00)')), 'the data was written and the absolute block was not');
    const commands = await ui.eval('window.fake.commands.filter(c => c.id === 3 || c.id === 5).map(c => c.id + ":" + c.address.toString(16) + ":" + c.size).join()');
    check(/^3:10000000:4096,5:10000000:4096,3:10002000:4096,5:10002000:4096$/.test(commands),
        `only the sectors that contain data were erased and written (${commands})`);
    check(await eventually(ui, 'window.fake.target === window.fake.rp.running'), 'the target was rebooted into the new firmware');
    check(await ui.eval('window.fake.claimHolder === null'), 'the claim was released');

    // The target is in its bootloader: no Entering line. Options: no verify, reboot into the bootloader.
    const boot = await open({ start: 'rp2350Boot' });
    await drop(boot, 'blink.uf2', e10);
    await frameUntil(boot, `document.querySelector('.actions button').disabled === false`);
    await inFrame(boot, `document.querySelector('input[name=verify]').click(), document.querySelector('input[name=bootloader]').click(), true`);
    check(await inFrame(boot, `[...document.querySelectorAll('label.check input')].map(i => i.checked).join()`) === 'false,false,true',
        'ticking Reboot into the bootloader unticks Reboot into the new firmware');
    await inFrame(boot, `document.querySelector('input[name=reboot]').click(), true`);
    check(await inFrame(boot, `[...document.querySelectorAll('label.check input')].map(i => i.checked).join()`) === 'false,true,false',
        'ticking Reboot into the new firmware unticks Reboot into the bootloader');
    await inFrame(boot, `document.querySelector('input[name=bootloader]').click(), true`);
    await program(boot);
    await ok(boot);
    const bootLog = (await inFrame(boot, log)).join('|');
    check(bootLog === 'Writing…|Rebooting into the bootloader…|Programming complete',
        `in the bootloader, unverified, rebooting into the bootloader (${bootLog})`);
    check(await eventually(boot, 'window.fake.target === window.fake.rp.boot') && !(await boot.eval('window.fake.commands.some(c => c.id === 0x84)')),
        'the target is in its bootloader and nothing was read back');

    // No reboot
    await inFrame(boot, `document.querySelector('input[name=verify]').click(), document.querySelector('input[name=bootloader]').click(), true`);
    await program(boot);
    await ok(boot);
    const noRebootLog = (await inFrame(boot, log)).join('|');
    check(noRebootLog === 'Writing…|Verifying…|Programming complete', `with neither reboot option ticked the target isn't rebooted (${noRebootLog})`);

    // A BIN file is written at 0x10000000
    const bin = await open({ start: 'rp2350Boot' });
    await drop(bin, 'firmware.bin', code);
    await frameUntil(bin, `document.querySelector('.actions button').disabled === false`);
    check(await inFrame(bin, `[...document.querySelectorAll('dl.kv dd')].map(d => d.textContent).slice(1).join('|')`)
        === 'firmware.bin|6 KB|6 KB|0x10000000 to 0x1000176f', 'a BIN file\'s name, file size, binary size and address range');
    await program(bin);
    await ok(bin);
    check(await flash(bin, 0x10000000, 0x10000010) === Array.from(code.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join(''), 'a BIN file is written at 0x10000000');

    // Failures
    const wrong = await open({ start: 'rp2350Running' });
    await drop(wrong, 'pico.uf2', uf2([withFamily(0x10000000, fill(256, 1), RP2040)]));
    await frameUntil(wrong, `document.querySelector('.actions button').disabled === false`);
    await program(wrong);
    await frameUntil(wrong, `${status} !== ''`);
    check(await inFrame(wrong, `${status} + '|' + ${log}.join()`) === 'UF2 is for an RP2040. Target is an RP2350|UF2 is for an RP2040. Target is an RP2350'
        && await wrong.eval('window.fake.commands.length === 0 && window.fake.flash.size === 0 && window.fake.target === window.T.rp2350Running'),
    'a UF2 for the other chip: the failure, and nothing written or reset');
    // 0x20 is CLAIM
    check(await wrong.eval('window.fake.received.every(m => m.type !== 0x20)'), 'a UF2 for the other chip: no claim');
    await shot(wrong, 'wrong-chip');

    const outside = await open({ start: 'rp2350Running' });
    await drop(outside, 'ram.uf2', uf2([withFamily(0x10000000, fill(256, 1), ARM_S), withFamily(0x20000000, fill(256, 2), ARM_S)]));
    await program(outside);
    await frameUntil(outside, `${status} !== ''`);
    check(await inFrame(outside, status) === "UF2 address 0x20000000 is outside the RP2350's flash region"
        && await outside.eval('window.fake.commands.length === 0 && window.fake.flash.size === 0'),
    'a UF2 with data outside the flash: the failure, and nothing written');
    check(await outside.eval('window.fake.received.every(m => m.type !== 0x20)'), 'a UF2 with data outside the flash: no claim');

    const bad = await open({ start: 'rp2350Boot' });
    await drop(bad, 'blink.uf2', uf2([withFamily(0x10000000, code.subarray(0, 256), ARM_S), withFamily(0x10000100, code.subarray(256, 512), ARM_S)]));
    await frameUntil(bad, `document.querySelector('.actions button').disabled === false`);
    await bad.eval('window.fake.rp.corruptAt = 0x10000123, true');
    await program(bad);
    await frameUntil(bad, `${log}.join().includes('Verification failed')`);
    const expected = code[0x123];
    const hex2 = (b) => `0x${b.toString(16).padStart(2, '0')}`;
    check(await inFrame(bad, `${log}.slice(-2).join('|')`) === `Verification failed at offset 0x00000123|Expected ${hex2(expected)} received ${hex2(~expected & 0xff)}`
        && await eventually(bad, 'window.fake.target === window.T.rp2350Boot'), 'verification failure: the offset, the values, and the target not rebooted');
    check(await released(bad), 'verification failure: the claim was released');
    await shot(bad, 'verify-failed');

    const busy = await open({ start: 'rp2350Running' });
    await drop(busy, 'blink.uf2', e10);
    await frameUntil(busy, `document.querySelector('.actions button').disabled === false`);
    await busy.eval(`window.fake.config.busyHolder = '', true`);
    await program(busy);
    await frameUntil(busy, `${status} !== ''`);
    check(await inFrame(busy, status) === 'Target in use. Try again later', 'another client holds the target');
    await shot(busy, 'in-use');

    const viaPicoboot = await open({ start: 'rp2350Firmware' });
    await drop(viaPicoboot, 'blink.uf2', e10);
    await program(viaPicoboot);
    await ok(viaPicoboot);
    check((await inFrame(viaPicoboot, log)).join('|').startsWith('Entering the bootloader…|Writing…')
        && await viaPicoboot.eval('window.fake.commands[0].id === 0x0a && window.fake.commands.some(c => c.id === 5)'),
    'firmware with PICOBOOT and no reset into the bootloader: REBOOT2 into the bootloader, then programmed');

    const stuck = await open({ start: 'rp2350Running', rp: { stuck: true } });
    await drop(stuck, 'blink.uf2', e10);
    await frameUntil(stuck, `document.querySelector('.actions button').disabled === false`);
    await program(stuck);
    await frameUntil(stuck, `/enter bootloader/.test(${status})`, 25000).catch(async (e) => {
        throw new Error(`${e.message}: ${await inFrame(stuck, `[${status}, ${log}.join(), document.querySelector('.actions button').disabled,
            ${target}, document.querySelector('progress').hidden].join('|')`)} ${stuck.console.slice(-8).join(' // ')}`);
    });
    check(await inFrame(stuck, `${log}.join('|')`) === "Entering the bootloader…|Target didn't enter bootloader", 'the bootloader isn\'t reached after the reset');
    check(await released(stuck), 'the bootloader isn\'t reached: the claim was released');
    await shot(stuck, 'no-bootloader');

    const lost = await open({ start: 'rp2350Boot', rp: { dropAfter: 2 } });
    await drop(lost, 'blink.uf2', e10);
    await frameUntil(lost, `document.querySelector('.actions button').disabled === false`);
    await program(lost);
    await frameUntil(lost, `${log}.join().includes('Connection lost')`, 20000);
    check(await inFrame(lost, `${log}.join('|')`) === 'Writing…|Connection lost during programming|The firmware on the target is incomplete',
        'the connection drops during programming');
    await shot(lost, 'connection-lost');

    for (const [start, reboot] of [['rp2350Running', 'a reset'], ['rp2350Firmware', 'REBOOT2']]) {
        const contended = await open({ start });
        await drop(contended, 'blink.uf2', e10);
        await frameUntil(contended, `document.querySelector('.actions button').disabled === false`);
        await contend(contended);
        await program(contended);
        await done(contended);
        const contendedLog = (await inFrame(contended, log)).join('|');
        check(contendedLog.endsWith('|Programming complete'),
            `another client wants the target during ${reboot} into the bootloader: programmed (${contendedLog})`);
        check(await eventually(contended, `window.fake.claimHolder === 'other'`), `after ${reboot}: the other client gets the target afterwards`);
        const errors = contended.console.filter(l => l.startsWith('EXCEPTION'));
        check(errors.length === 0, `no exceptions (${errors.join(' | ')})`);
    }

    // Targets
    const other = await open({ start: 'stm32' });
    await frameUntil(other, `${log}.length > 0`);
    const notRp = await inFrame(other, `[${log}.join(), document.querySelector('pre.log').offsetParent !== null,
        document.querySelector('.actions button').disabled]`);
    check(notRp.join('|') === "Target isn't an RP2040 or RP2350. Program is disabled|true|true", `another MCU: Program is disabled (${notRp})`);
    await shot(other, 'not-rp');

    const pico = await open({ start: 'rp2040Running', rp: {} });
    await pico.eval(`Object.assign(window.fake.rp, { boot: window.T.rp2040Boot, running: window.T.rp2040Running }), true`);
    check(await inFrame(pico, target) === 'RP2040', 'an RP2040 target');
    await drop(pico, 'pico.uf2', uf2([withFamily(0x10000000, code.subarray(0, 256), RP2040)]));
    await frameUntil(pico, `document.querySelector('.actions button').disabled === false`);
    await program(pico);
    await ok(pico);
    check((await inFrame(pico, log)).join('|') === 'Entering the bootloader…|Writing…|Verifying…|Rebooting into the new firmware…|Programming complete'
        && await eventually(pico, 'window.fake.target === window.T.rp2040Running'), 'an RP2040 UF2 programs an RP2040');
    await drop(pico, 'rp2350.uf2', uf2([withFamily(0x10000000, fill(256, 1), ARM_S)]));
    await frameUntil(pico, `document.querySelector('.actions button').disabled === false`);
    await program(pico);
    await frameUntil(pico, `/^UF2 is for/.test(${status})`);
    check(await inFrame(pico, status) === 'UF2 is for an RP2350. Target is an RP2040', 'an RP2350 UF2 isn\'t written to an RP2040');
    await inFrame(pico, `document.querySelector('input[name=bootloader]').click(), true`);
    await drop(pico, 'pico.uf2', uf2([withFamily(0x10000000, code.subarray(0, 256), RP2040)]));
    await frameUntil(pico, `document.querySelector('.actions button').disabled === false`);
    await program(pico);
    await ok(pico);
    check(await eventually(pico, 'window.fake.target === window.T.rp2040Boot'), 'an RP2040 reboots into its bootloader with a reset');

    // Dark mode and a narrow window
    const dark = await open({ start: 'rp2350Boot', width: 420 });
    await drop(dark, 'blink.uf2', e10);
    await frameUntil(dark, `document.querySelector('.actions button').disabled === false`);
    await program(dark);
    await ok(dark);
    await shot(dark, 'complete-light-narrow');
    await scheme(dark, 'dark');
    await shot(dark, 'complete-dark-narrow');
    const wideDark = await open({ start: 'rp2350Boot' });
    await scheme(wideDark, 'dark');
    await shot(wideDark, 'initial-dark');
    await drop(wideDark, 'blink.uf2', e10);
    await program(wideDark);
    await ok(wideDark);
    await shot(wideDark, 'complete-dark');

    // Outside the Airfrog UI
    const alone = await cdp.open(UI);
    await alone.until(`/Open this extension from its tab in the Airfrog UI/.test(document.body.innerText)`, 15000);
    await alone.call('Emulation.setDeviceMetricsOverride', { width: 720, height: 500, deviceScaleFactor: 1, mobile: false });
    check(await alone.eval(`document.querySelector('.actions button').disabled`), 'outside the Airfrog UI the page has a message and Program is disabled');
    await shot(alone, 'outside-airfrog-ui');

    for (const p of [ui, boot, bin, wrong, viaPicoboot, outside, bad, busy, stuck, lost, other, pico, dark, wideDark, alone]) {
        const errors = p.console.filter(l => l.startsWith('EXCEPTION'));
        check(errors.length === 0, `no exceptions (${errors.join(' | ')})`);
    }
} catch (e) {
    failures++;
    process.stdout.write(`FAIL ${e.message}\n`);
} finally {
    cdp.close();
    chrome.kill();
    server.kill();
    uiServer.close();
    uiServer.closeAllConnections?.();
    await new Promise(r => setTimeout(r, 500));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
process.stdout.write(`Screenshots in ${SHOTS}\n${failures ? `${failures} FAILED` : 'all passed'}\n`);
process.exit(failures ? 1 : 0);
