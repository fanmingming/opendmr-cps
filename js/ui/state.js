// What the page parts share: the codeplug, the link, the radio, the tab shown; render() and counts()
// (app.js gives them); the connection state

import {Codeplug} from '../codeplug/codeplug.js';
import {t} from '../i18n.js';
import {$, el, fitTopbar, status, toast} from './dom.js';

export const app = {
    codeplug: new Codeplug(),
    link: null,
    radioImage: null, // the image as last read from the radio (or written to it): sectors with its CRC need no read
    tab: 'channels',
    selectedChannel: null, // the channel being edited
    selectedVfo: 0,
    radio: null, // what the connected radio reports (link.js radioInfo)
    radioLangs: null, // what the radio has: {slots: [header or null] x 8, fonts: [directory entries]}; null: not read
    rxLog: null, // the last status
    tleCatalog: null,
    busy: false, // a codeplug read or write is running (beginTransfer())
};

// The start of a file name: the codeplug's callsign, else the given word
export function fileStem(fallback) {
    return app.codeplug.general.callsign || fallback;
}

// render() and counts() are app.js's: the pages call them from here
const hooks = {render: () => {}, counts: () => {}};

export function setHooks(given) {
    Object.assign(hooks, given);
}

export function render() {
    hooks.render();
}

export function counts() {
    hooks.counts();
}

// Firmware commits of the OpenDMR releases (github.com/va3bpf/OpenDMR/releases): the radio reports only its commit
const RELEASES = {df876250: '0.2.0', '0e23d9f5': '0.1.0'};

export function firmwareRelease(git) {
    const hit = Object.keys(RELEASES).find((c) => git.startsWith(c) || c.startsWith(git));
    return hit ? 'v' + RELEASES[hit] : '';
}

export function buildTime(build) { // "yyyymmddhhmmss"
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(build);
    return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : build;
}

export function showRadio() {
    const box = $('radioInfo');
    box.replaceChildren();
    if (!app.radio) {
        return;
    }
    const release = firmwareRelease(app.radio.git);
    box.append(el('span', {class: 'chip'},
        el('b', {}, 'DM-32'),
        el('span', {}, `${t('firmware')} ${release || app.radio.git}`),
        el('span', {class: 'dim'}, buildTime(app.radio.build))));
}

// The radio answering over the connected port (OpenDMR running): what the codeplug, DMR ID, language and debug
// transfers need. The port can be connected without it (a stock radio, a radio off for the flasher's bootloader).
export function online() {
    return !!(app.link?.connected && !app.link.suspended && app.radio);
}

// One codeplug transfer at a time: two would take each other's replies, and a write sends app.codeplug as it is when
// it reads it, so New, Open and Import CSV wait too; the other transfers check it (linkFree()).
export function linkFree() { // false: a codeplug transfer runs (the user is told)
    if (app.busy) {
        toast(t('flBusy'));
        return false;
    }
    return true;
}

export function beginTransfer() {
    if (!linkFree()) {
        return false;
    }
    app.busy = true;
    transferButtons();
    return true;
}

export function endTransfer() {
    app.busy = false;
    transferButtons();
    if ((app.tab === 'languages' && !app.radioLangs) || (app.tab === 'debug' && !app.rxLog)) {
        render(); // the read the page makes when shown, skipped while the transfer ran
    }
}

function transferButtons() {
    $('btnRead').disabled = !online() || app.busy;
    $('btnWrite').disabled = !online() || app.busy;
    for (const id of ['btnNew', 'btnOpen', 'btnCsvImport']) {
        $(id).disabled = app.busy;
    }
}

export function setConnected(on) {
    const b = $('btnConnect');
    b.querySelector('span').dataset.i18n = on ? 'disconnect' : 'connect';
    b.querySelector('span').textContent = t(on ? 'disconnect' : 'connect');
    transferButtons();
    $('linkDot').classList.toggle('on', on);
    fitTopbar(); // Disconnect is longer than Connect
    if (!on) {
        app.radio = null;
        app.rxLog = null;
        app.radioLangs = null;
        showRadio();
        status(t('notConnected'));
    }
    if (app.tab === 'dmrIds' || app.tab === 'debug' || app.tab === 'languages' || app.tab === 'flasher') { // their buttons and "not connected" follow the link (debug: its status)
        render();
    }
}
