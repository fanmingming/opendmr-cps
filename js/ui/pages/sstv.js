// The SSTV page (OpenDMR #662): the image the radio sends, made from a picture and written to the radio on its own (not
// with the codeplug), and the radio's images read back: the received ones and the one to send

import * as SSTV from '../../codeplug/sstv.js';
import {t} from '../../i18n.js';
import {icon} from '../../icons.js';
import {AREA_FLASH} from '../../radio/link.js';
import {button, download, el, field, pageHead, pickFiles, progress, select, status, timeStamp, toast} from '../dom.js';
import {app, beginTransfer, endTransfer, fileStem, online, render} from '../state.js';

const PREVIEW_W = 400; // CSS pixels at most

let picture = null;       // the picture opened: {bitmap, name}
let modeIndex = 0;        // SSTV.MODES
let whole = false;        // the whole picture with black bars, else cut to the mode's shape
let prepared = null;      // {key, mode, rgba}: the picture at the mode's size
let busy = false;
let sent = null;          // the image to send read back: {head, rgba}, {head: null} (none there)
let received = null;      // the received ones, the newest first: [{base, end, head, rgba (once read)}]

const duration = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

async function openPicture(file) {
    try {
        picture = {bitmap: await createImageBitmap(file), name: file.name};
        prepared = null;
    } catch (e) {
        toast(`${t('error')}: ${t('sstvBadPicture')}`, 6000);
    }
    render();
}

// The picture on the mode's cols x lines (M2, S2: 160 columns seen 320 wide): cut to its shape, or whole in black bars
function prepare() {
    const m = SSTV.MODES[modeIndex];
    const key = `${modeIndex} ${whole}`;
    if (!picture || ((prepared?.key === key) && (prepared.bitmap === picture.bitmap))) {
        return prepared;
    }
    const c = new OffscreenCanvas(m.cols, m.lines);
    const g = c.getContext('2d');
    const {width: w, height: h} = picture.bitmap;
    const shape = m.aspect / m.lines;
    g.fillStyle = '#000';
    g.fillRect(0, 0, m.cols, m.lines);
    g.imageSmoothingQuality = 'high';
    if (whole) { // fitted inside, in the mode's seen columns
        const s = Math.min(m.aspect / w, m.lines / h);
        const dw = w * s * (m.cols / m.aspect);
        const dh = h * s;
        g.drawImage(picture.bitmap, (m.cols - dw) / 2, (m.lines - dh) / 2, dw, dh);
    } else if (w / h > shape) { // wider: the sides cut
        const sw = h * shape;
        g.drawImage(picture.bitmap, (w - sw) / 2, 0, sw, h, 0, 0, m.cols, m.lines);
    } else {
        const sh = w / shape;
        g.drawImage(picture.bitmap, 0, (h - sh) / 2, w, sh, 0, 0, m.cols, m.lines);
    }
    prepared = {key, bitmap: picture.bitmap, mode: m, rgba: g.getImageData(0, 0, m.cols, m.lines).data};
    return prepared;
}

// A canvas of an image at the mode's size, shown at its seen shape
function imageCanvas(m, rgba) {
    const c = el('canvas', {width: m.cols, height: m.lines, class: 'sstv-image'});
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), m.cols, m.lines), 0, 0);
    c.style.width = `${Math.min(PREVIEW_W, m.aspect)}px`;
    c.style.aspectRatio = `${m.aspect} / ${m.lines}`;
    return c;
}

function savePng(m, rgba, which) {
    const c = document.createElement('canvas');
    c.width = m.aspect;
    c.height = m.lines;
    const src = new OffscreenCanvas(m.cols, m.lines);
    src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), m.cols, m.lines), 0, 0);
    c.getContext('2d').drawImage(src, 0, 0, m.aspect, m.lines);
    c.toBlob((blob) => download(`${fileStem('radio')}-sstv-${which}-${timeStamp()}.png`, [blob], 'image/png'));
}

async function transfer(work) {
    if (!online() || busy || !beginTransfer()) {
        return;
    }
    busy = true;
    render();
    try {
        await work();
    } catch (e) {
        toast(`${t('error')}: ${e.message}`, 6000);
        status(t('error'));
    } finally {
        progress(0, 0);
        try {
            await app.link.speedDown();
            await app.link.closeScreen();
        } catch (e) {
            // the port went away
        }
        busy = false;
        endTransfer();
        render();
    }
}

// The slot to send: its header blanked first and written last, so the radio never takes half an image
function writeImage() {
    const p = prepare();
    if (!p) {
        return;
    }
    return transfer(async () => {
        const data = SSTV.buildSlot(p.mode, SSTV.encode(p.mode, p.rgba), Math.floor(Date.now() / 1000));
        const first = SSTV.SLOT_TX / SSTV.SECTOR;
        const count = data.length / SSTV.SECTOR;
        const lost = SSTV.inTheWay(await findReceived(), p.mode);
        if (lost.length) {
            await app.link.speedDown(); // it falls back by itself while the question waits
            if (!window.confirm(t('sstvWriteAsk').replace('{n}', lost.length))) {
                status('');
                return;
            }
        }
        status(t('idSpeed'));
        await app.link.speedUp(SSTV.SLOT_TX);
        received = received?.filter((x) => !lost.some((l) => l.base === x.base)) ?? null;
        const put = async (k, bytes, n) => {
            await app.link.writeVerifiedSector(first + k, bytes, (baud) => {
                status(t('idRetrySlower').replace('{baud}', baud));
            });
            progress(n, count + 1);
            status(`${t('sstvWriting')} ${Math.floor(100 * n / (count + 1))}% (${app.link.baud} baud)`);
        };
        await put(0, new Uint8Array(SSTV.SECTOR).fill(0xFF), 1);
        for (let k = 1; k < count; k++) {
            await put(k, data.subarray(k * SSTV.SECTOR, (k + 1) * SSTV.SECTOR), k + 1);
        }
        await put(0, data.subarray(0, SSTV.SECTOR), count + 1);
        sent = {head: SSTV.parseHead(data.subarray(0, SSTV.SECTOR)), rgba: SSTV.decode(p.mode,
            data.subarray(SSTV.dataAt(0)), new Array(SSTV.frames(p.mode)).fill(true))};
        status(t('sstvWritten'));
        toast(t('sstvWritten'));
    });
}

// The received images' headers, the newest first (in a transfer)
async function findReceived() {
    const checks = {};
    status(t('sstvLooking'));
    await app.link.speedUp(SSTV.SLOT_TX, true); // reads: a speed the CH340 reads at too (link.js)
    const peek = async (at) => {
        for (let attempt = 0; ; attempt++) {
            try {
                return await app.link.read(AREA_FLASH, at, 4);
            } catch (e) {
                if (attempt >= 2) {
                    throw e;
                }
            }
        }
    };
    return SSTV.findReceived(peek, (at) => app.link.readCheckedSector(checks, at), progress);
}

// The image at base, its header read before (in a transfer): its colours; what: before the progress
async function readImage(base, head, what = '') {
    const m = head.mode;
    const sectors = Math.ceil((head.frames * SSTV.recordBytes(m)) / SSTV.SECTOR);
    const wanted = Math.ceil(((head.have.lastIndexOf(true) + 1) * SSTV.recordBytes(m)) / SSTV.SECTOR);
    const data = new Uint8Array(sectors * SSTV.SECTOR);
    const checks = {};
    await app.link.speedUp(SSTV.dataAt(base), true);
    for (let k = 0; k < wanted; k++) { // behind the last frame there may be another image
        data.set(await app.link.readCheckedSector(checks, SSTV.dataAt(base) + (k * SSTV.SECTOR)), k * SSTV.SECTOR);
        progress(k + 1, wanted);
        status(`${t('sstvReading')} ${what}${Math.floor(100 * (k + 1) / wanted)}% (${app.link.baud} baud)`);
    }
    return SSTV.decode(m, data, head.have);
}

const linesText = (h) => `${h.written * SSTV.linesFrame(h.mode)} / ${h.mode.lines}`;

function readSent() {
    return transfer(async () => {
        status(t('sstvReading'));
        const head = SSTV.parseHead(await app.link.readCheckedSector({}, SSTV.SLOT_TX));
        sent = {head, rgba: head ? await readImage(SSTV.SLOT_TX, head) : null};
        status(head ? `${head.mode.name} ${linesText(head)}` : t('sstvSlotEmpty'));
    });
}

function readReceived() {
    return transfer(async () => {
        const before = received ?? [];
        received = await findReceived();
        for (const x of received) { // read before: kept (the same image, no more of it now)
            const old = before.find((b) => (b.base === x.base) && (b.head.number === x.head.number) &&
                (b.head.time === x.head.time) && (b.head.written === x.head.written));
            x.rgba = old?.rgba;
        }
        status(received.length ? t('sstvFound').replace('{n}', received.length) : t('sstvSlotEmpty'));
    });
}

// Images of the list read, in its order; the header first again: the radio may have received another there since
function readImages(list) {
    return transfer(async () => {
        for (const [i, x] of list.entries()) {
            const head = SSTV.parseHead(await app.link.readCheckedSector({}, x.base));
            if (!head || (head.number !== x.head.number) || (head.time !== x.head.time)) {
                received = null;
                throw new Error(t('sstvChanged'));
            }
            x.rgba = await readImage(x.base, x.head, (list.length > 1) ? `${i + 1}/${list.length} ` : '');
        }
        const h = list[list.length - 1].head;
        status((list.length > 1) ? t('sstvFound').replace('{n}', received.length) : `${h.mode.name} ${linesText(h)}`);
    });
}

function details(h, tone) {
    const end = (h.end === SSTV.END_COMPLETE) ? t('sstvComplete')
        : (h.end === SSTV.END_EARLY) ? t('sstvEndedEarly') : t('sstvIncomplete');
    return el('dl', {class: 'info'},
        el('dt', {}, t('sstvMode')), el('dd', {}, h.mode.name),
        el('dt', {}, t('sstvLines')), el('dd', {}, `${linesText(h)} · ${end}`),
        h.time ? [el('dt', {}, t('sstvTime')), el('dd', {}, new Date(h.time * 1000).toLocaleString())] : null,
        h.freq ? [el('dt', {}, t('sstvFrequency')), el('dd', {}, `${(h.freq / 1e6).toFixed(5)} MHz`)] : null,
        tone ? [el('dt', {}, t('sstvOffset')), el('dd', {}, `${h.offset} Hz`)] : null);
}

const readButton = (label, onclick) => el('button', {disabled: !online() || busy, onclick}, icon('download'), label);

function sentView() {
    return el('div', {class: 'sstv-slot'}, readButton(t('sstvReadTx'), readSent),
        !sent ? null : !sent.head ? el('p', {class: 'muted'}, t('sstvSlotEmpty')) : [
            imageCanvas(sent.head.mode, sent.rgba), details(sent.head, false),
            button(t('sstvSavePng'), 'save', () => savePng(sent.head.mode, sent.rgba, 'tx'))]);
}

function receivedView() {
    const unread = (received ?? []).filter((x) => !x.rgba);
    return el('div', {class: 'sstv-slot'},
        el('div', {class: 'id-sources'}, readButton(t('sstvReadRx'), readReceived),
            (unread.length > 1) ? readButton(t('sstvReadAll'), () => readImages(unread)) : null),
        (received && !received.length) ? el('p', {class: 'muted'}, t('sstvSlotEmpty')) : null,
        (received ?? []).map((x, i) => el('div', {class: 'sstv-slot'},
            el('h5', {}, `${i + 1} / ${received.length}`),
            x.rgba ? imageCanvas(x.head.mode, x.rgba) : null,
            details(x.head, true),
            x.rgba ? button(t('sstvSavePng'), 'save', () => savePng(x.head.mode, x.rgba, `rx${i + 1}`))
                : readButton(t('sstvRead'), () => readImages([x])))));
}

export function viewSstv(main) {
    const p = prepare();
    const m = SSTV.MODES[modeIndex];
    main.append(pageHead(t('sstv')),
        el('div', {class: 'general-cards'},
            el('div', {class: 'card form-card'},
                el('h3', {class: 'card-title'}, t('sstvSendTitle')),
                el('p', {class: 'muted'}, t('sstvSendIntro')),
                el('div', {class: 'id-sources'},
                    button(t('sstvOpenPicture'), 'open',
                        () => pickFiles({accept: 'image/*'}, ([file]) => openPicture(file)), 'primary')),
                el('p', {class: 'id-loaded'}, picture ? picture.name : t('sstvNoPicture')),
                el('div', {class: 'fields'},
                    field(t('sstvMode'), select(SSTV.MODES.map((x, i) => [i, `${x.name} · ${duration(SSTV.seconds(x))}`]),
                        modeIndex, (v) => {
                            modeIndex = Number(v);
                            render();
                        })),
                    field(t('sstvShape'), select([[0, t('sstvCut')], [1, t('sstvWhole')]], whole ? 1 : 0, (v) => {
                        whole = v === '1';
                        render();
                    }))),
                p ? imageCanvas(p.mode, p.rgba) : null,
                el('dl', {class: 'info'},
                    el('dt', {}, t('sstvSize')), el('dd', {}, `${m.aspect} × ${m.lines}`),
                    el('dt', {}, t('sstvDuration')), el('dd', {}, duration(SSTV.seconds(m)))),
                el('div', {class: 'id-write'},
                    el('button', {class: 'primary', disabled: !online() || busy || !p, onclick: writeImage},
                        icon('upload'), t('sstvWrite')),
                    online() ? null : el('span', {class: 'muted'}, t('idConnectFirst')))),
            el('div', {class: 'card form-card'},
                el('h3', {class: 'card-title'}, t('sstvRadioTitle')),
                el('p', {class: 'muted'}, t('sstvRadioIntro')),
                el('h4', {}, t('sstvReceived')), receivedView(),
                el('h4', {}, t('sstvToSend')), sentView())));
}
