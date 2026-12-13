'use strict';

(function () {

    var CFG = {
        LINE_R: 255, LINE_G: 40, LINE_B: 40, LINE_A: 235,   // 主线：红
        DOT_R: 255, DOT_G: 220, DOT_B: 60, DOT_A: 255,      // 节点：黄
        WIDTH: 3.0,          // 线宽
        DOT_R_PX: 4,         // 节点半径
        Y_OFF: 0.25,         // 抬高
        MAX_PTS: 400,        // 最多画多少点
        SHOW_IDX: true       // 显示序号
    };

    var lastPath = [];
    var lastSeq = -1;
    var gotCount = 0;

    // varint / zigzag
    function rv(b, p) {
        var v = 0, sh = 0, c;
        do { c = b[p++]; v += (c & 0x7f) * Math.pow(2, sh); sh += 7; } while (c & 0x80);
        return [v, p];
    }
    function unzig(u) { return (u >>> 1) ^ (-(u & 1)); }

    // 路径点解码
    function decodeVec(b, p, end) {
        var v = [0, 0, 0];
        while (p < end) {
            var tag = b[p++];
            var f = tag >> 3;
            var r = rv(b, p);
            p = r[1];
            var val = unzig(r[0]) / 100;
            if (f === 1) v[0] = val;
            else if (f === 2) v[1] = val;
            else if (f === 3) v[2] = val;
        }
        return v;
    }

    function parseResp(b, off) {
        var pts = [], seq = -1;
        var p = off;
        while (p < b.length) {
            var tag = b[p++], f = tag >> 3, w = tag & 7;
            if (w === 2) {
                var r = rv(b, p); var len = r[0]; p = r[1];
                var end = p + len;
                if (f === 1) pts.push(decodeVec(b, p, end));
                p = end;
            } else if (w === 0) {
                var r2 = rv(b, p); p = r2[1];
                if (f === 3) seq = r2[0];
            } else break;
        }
        return { points: pts, seq: seq };
    }
    
    I.net.onDown(function (bytes) {
        if (bytes.length < 6) return;
        var module = ((bytes[0] & 255) << 8) | (bytes[1] & 255);
        var cmd = ((bytes[2] & 255) << 8) | (bytes[3] & 255);
        if (module !== 3 || cmd !== 43) return;

        var r = parseResp(bytes, 4);
        if (r.points.length < 2) return;

        lastPath = r.points;
        lastSeq = r.seq;
        gotCount++;

        if (gotCount <= 3 || gotCount % 20 === 0) {
            var tot = 0;
            for (var i = 1; i < r.points.length; i++) {
                var a = r.points[i - 1], b2 = r.points[i];
                var dx = b2[0] - a[0], dy = b2[1] - a[1], dz = b2[2] - a[2];
                tot += Math.sqrt(dx * dx + dy * dy + dz * dz);
            }
            I.log('[navdraw] 回包#' + gotCount + ' seq=' + r.seq +
                  ' 点数=' + r.points.length + ' 总长=' + tot.toFixed(2) + 'm');
        }
    });

    // 帧绘画
    I.onTick(function () {
        var pts = lastPath;
        if (!pts || pts.length < 2) return;

        var n = pts.length;
        if (n > CFG.MAX_PTS) n = CFG.MAX_PTS;

        var sx = [], sy = [], vis = [];
        for (var i = 0; i < n; i++) {
            var p = pts[i];
            var s = I.w2s(p[0], p[1] + CFG.Y_OFF, p[2]);
            if (s && s[2]) { sx.push(s[0]); sy.push(s[1]); vis.push(1); }
            else { sx.push(0); sy.push(0); vis.push(0); }
        }

        // 连线
        var segs = 0;
        for (var k = 0; k < n - 1; k++) {
            if (!vis[k] || !vis[k + 1]) continue;
            I.draw.line(sx[k], sy[k], sx[k + 1], sy[k + 1],
                        CFG.LINE_R, CFG.LINE_G, CFG.LINE_B, CFG.LINE_A, CFG.WIDTH);
            segs++;
        }

        // 节点圆点 + 序号
        var dots = 0;
        for (var m = 0; m < n; m++) {
            if (!vis[m]) continue;
            I.draw.circle(sx[m], sy[m], CFG.DOT_R_PX,
                          CFG.DOT_R, CFG.DOT_G, CFG.DOT_B, CFG.DOT_A, true);
            dots++;
            if (CFG.SHOW_IDX && m % 3 === 0) {
                I.draw.text(sx[m] + 6, sy[m] - 6, 13, 255, 255, 120, 230,
                            '' + m, false, 0, 0, 0, 0, 200);
            }
        }

        // 起点/终点标注
        if (vis[0]) {
            I.draw.circle(sx[0], sy[0], 8, 60, 255, 60, 255, true);
            I.draw.text(sx[0] + 10, sy[0] - 18, 15, 60, 255, 60, 255, 'START', true);
        }
        if (vis[n - 1]) {
            I.draw.circle(sx[n - 1], sy[n - 1], 8, 255, 60, 60, 255, true);
            I.draw.text(sx[n - 1] + 10, sy[n - 1] - 18, 15, 255, 60, 60, 255, 'END', true);
        }

        // 左上角信息
        var tot = 0;
        for (var q = 1; q < n; q++) {
            var a2 = pts[q - 1], b3 = pts[q];
            var ddx = b3[0] - a2[0], ddy = b3[1] - a2[1], ddz = b3[2] - a2[2];
            tot += Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        }
        I.draw.text(30, 60, 17, 255, 255, 255, 240,
                    'NAV seq=' + lastSeq + '  pts=' + pts.length +
                    '  len=' + tot.toFixed(1) + 'm  segs=' + segs,
                    true, 0, 0, 0, 0, 220);
    });

    I.log('[navdraw] 已挂上：解析 FindPath 回包并绘制路径线');
})();