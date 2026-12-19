var __res = (function () {
    var ALPHA = 0.35;
    var out = [];
    function istr(sp) {
        try {
            if (!sp || sp < 0x1000n) return '';
            var len = I.readI32(sp + 0x10n);
            if (!(len >= 0 && len < 300)) return '';
            var b = I.readBytes(sp + 0x14n, len * 2), s = '';
            for (var i = 0; i < len; i++) {
                var c = b[i * 2] | (b[i * 2 + 1] << 8);
                if (c === 0) break;
                s += String.fromCharCode(c);
            }
            return s;
        } catch (e) { return ''; }
    }
    var kRes = I.findClass('UnityEngine.Resources'), miAll = I.method(kRes, 'FindObjectsOfTypeAll', 1);
    var kCG = I.findClass('UnityEngine.CanvasGroup');
    var kComp = I.findClass('UnityEngine.Component'), kGO = I.findClass('UnityEngine.GameObject');
    var gtGo = I.method(kComp, 'get_gameObject', 0), gName = I.method(kGO, 'get_name', 0);
    var getA = I.method(kCG, 'get_alpha', 0), setA = I.method(kCG, 'set_alpha', 1);
    var arr = I.call(miAll, 0, [I.typeOf(kCG)]);
    var n = arr ? I.readI32(arr + 0x18n) : 0, hit = 0;
    for (var i = 0; i < n; i++) {
        var cg = I.readPtr(arr + 0x20n + 8n * BigInt(i));
        if (!cg) continue;
        var nm = istr(I.call(gName, I.call(gtGo, cg, [])));
        if (nm.indexOf('ElectromagneticRange_') !== 0) continue;
        var old = I.call(getA, cg, []);
        I.call(setA, cg, [ALPHA]);
        var now = I.call(getA, cg, []);
        out.push(nm + ': ' + old + ' -> ' + now);
        hit++;
    }
    out.push('matched=' + hit);
    return out.join('\n');
})();
I.log(__res);
