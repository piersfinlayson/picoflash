// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// Downloads that fail when nothing is received for DOWNLOAD_TIMEOUT_MS, for a
// server that doesn't answer or stops part way.

export const DOWNLOAD_TIMEOUT_MS = 15000;

/** A download that received nothing in time. */
export class TimedOutError extends Error {
    constructor(url) {
        super(`${url} download failed (timed out).`);
    }
}

/** Downloads url. */
async function download(url) {
    const abort = new AbortController();
    let expired = false;
    let timer = null;
    const received = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            expired = true;
            abort.abort();
        }, DOWNLOAD_TIMEOUT_MS);
    };
    try {
        received();
        const response = await fetch(url, { signal: abort.signal });
        const reader = response.body.getReader();
        const chunks = [];
        for (;;) {
            received();
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            chunks.push(value);
        }
        return new Blob(chunks);
    } catch (e) {
        throw expired ? new TimedOutError(url) : e;
    } finally {
        clearTimeout(timer);
    }
}

/** Downloads and parses the JSON at url. */
export async function downloadJson(url) {
    return JSON.parse(await (await download(url)).text());
}

/**
 * Imports the module at url. A browser doesn't report how much of a module it
 * has received, so the module is downloaded first and the import reads it from
 * the browser's cache. The import fails when none of the files in the module's
 * directory finishes loading in time.
 */
export async function importModule(url) {
    const address = import.meta.resolve(url);
    await download(address);
    return new Promise((resolve, reject) => {
        const directory = new URL('./', address).href;
        let timer = null;
        const received = () => {
            clearTimeout(timer);
            timer = setTimeout(() => reject(new TimedOutError(url)), DOWNLOAD_TIMEOUT_MS);
        };
        const observer = new PerformanceObserver((list) => {
            if (list.getEntries().some(entry => entry.name.startsWith(directory))) {
                received();
            }
        });
        observer.observe({ type: 'resource' });
        received();
        import(url).then(resolve, reject).finally(() => {
            clearTimeout(timer);
            observer.disconnect();
        });
    });
}
