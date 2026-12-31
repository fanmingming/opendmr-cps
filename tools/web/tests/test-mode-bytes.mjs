// The bytes the modes of a channel share (42, 44: colour code, NAC, RAN, CAN, DG-ID, D-STAR repeater; 50: P25 trunk,
// NXDN96, YSF VW): a VFO keeps the other modes' there when its mode changes, so a write leaves them as they are unless
// the value of its own mode was changed.
import assert from 'node:assert/strict';
import {Codeplug} from '../../../js/codeplug/codeplug.js';
import * as L from '../../../js/codeplug/layout.js';

const MODES = ['DMR', 'FM', 'AM', 'USB', 'P25', 'NXDN', 'M17', 'YSF', 'D-STAR', 'TETRA'];
const shared = (img) => [42, 44, 50].map((i) => img[L.VFO_A + i]);

// VFO A in a mode with these bytes
function vfoA(mode, b42, b44, b50) {
    const cp = new Codeplug();
    Object.assign(cp.vfos[0], {mode, rx: 433500000, tx: 433500000});
    cp.store();
    [cp.img[L.VFO_A + 42], cp.img[L.VFO_A + 44], cp.img[L.VFO_A + 50]] = [b42, b44, b50];
    const back = new Codeplug(cp.img);
    assert.equal(back.vfos[0].mode, mode);
    return back;
}

// read and written: the same bytes, in every mode
for (const mode of MODES) {
    for (const b42 of [0x00, 0xA2, 0xAF, 0xB0, 0xC0, 0xFF]) {
        for (const b44 of [0x00, 0x01, 0x0F, 0x3F, 0x93, 0xFF]) {
            for (const b50 of [0x00, 0x01, 0x02, 0x04, 0x07, 0xFF]) {
                const cp = vfoA(mode, b42, b44, b50);
                cp.store();
                assert.deepEqual(shared(cp.img), [b42, b44, b50], `${mode} ${[b42, b44, b50].map((v) => v.toString(16))}`);
            }
        }
    }
}

// a DMR VFO used in P25 before: NAC 293 still there after a write, back in P25
let cp = vfoA('DMR', 0xA2, 0x93, 0x02);
cp.vfos[0].rx = 434000000;
cp.store();
cp = new Codeplug(cp.img);
assert.deepEqual([cp.vfos[0].colourCode, cp.vfos[0].nac, cp.vfos[0].nxdn96], [3, 0x293, true]);

// a value changed is written, with its tag
const changed = (mode, set, want) => {
    const c = vfoA(mode, 0xA2, 0x93, 0x07);
    Object.assign(c.vfos[0], set);
    c.store();
    const v = new Codeplug(c.img).vfos[0];
    for (const [k, value] of Object.entries(set)) {
        assert.equal(v[k], value, `${mode} ${k}`);
    }
    assert.deepEqual(shared(c.img).slice(0, 2), want, mode);
};
changed('DMR', {colourCode: 7}, [0xA2, 0x07]);
changed('P25', {nac: 0x456}, [0xA4, 0x56]);
changed('NXDN', {ran: 12}, [0xA2, 12]);
changed('M17', {can: 5}, [0xA2, 5]);
changed('YSF', {dgid: 33}, [0xB0, 33]);
changed('YSF', {ysfVw: false}, [0xA2, 0x93]);

console.log('mode bytes: ok');
