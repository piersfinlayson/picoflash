// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The Airfrog client library and release 0.2.0's Airfrog internal JS setup
// module, for the Airfrog UI's styles and page helpers.

import { downloadJson, importModule } from './download.js';

export const AIRFROG_MANIFEST_URL = 'https://meta.piers.rocks/airfrog/manifest.json';

const airfrogManifest = await downloadJson(AIRFROG_MANIFEST_URL);
const library = new URL('v0.1.0/', airfrogManifest.js_library);
const [{ SETUP_MODULE }, { MODELS }] = await Promise.all([
    importModule(new URL('urls.js', library)),
    importModule(new URL('schema.js', library)),
]);
// Every model of a release serves the same setup module.
const model = Object.values(MODELS).find(v => v.key).key;
const [client, state, setup] = await Promise.all([
    importModule(new URL('airfrog.js', library)),
    importModule(new URL('target-state.js', library)),
    importModule(SETUP_MODULE.replace('{model}', model).replace('{release}', '0.2.0')),
]);

export { client };
export const { Airfrog, Operation, Service } = client;
export const { mcuName, targetState } = state;
export const { addStyle, dom } = setup;
