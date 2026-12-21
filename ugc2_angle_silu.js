(function () {
  'use strict';

  const CLASS = 'CameraFollow';
  const TARGETS = { UGC2AngleMax: 90.0, UGC2AngleMin: -90.0 };
  const RELOCK_MS = 500;

  let offs = null, inst = 0n;

  function lock() {
    if (!offs) {
      const k = I.findClass(CLASS);
      if (!k) return;
      const r = {};
      for (const f of I.fields(k)) {
        if (TARGETS.hasOwnProperty(f.name)) r[f.name] = f.offset;
      }
      if (!Object.keys(r).length) return;
      offs = r;
    }
    if (inst <= 0x1000n) {
      const k = I.findClass(CLASS);
      const p = k ? I.findObjectOfType(k) : 0;
      if (p) inst = typeof p === 'bigint' ? p : BigInt(p);
      if (inst <= 0x1000n) return;
    }
    for (const name in TARGETS) {
      if (offs[name] === undefined) continue;
      const addr = inst + BigInt(offs[name]);
      if (I.readF32(addr) !== TARGETS[name]) I.writeF32(addr, TARGETS[name]);
    }
  }

  if (typeof I.onTick === 'function') {
    let last = 0;
    I.onTick(() => {
      const now = Date.now();
      if (now - last < RELOCK_MS) return;
      last = now;
      try { lock(); } catch (e) {}
    });
  } else {
    lock();
  }
})();
