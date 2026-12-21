// 怪物俱乐部 / 科技牌 上行包库
// 只负责“构造 protobuf 正文 + 用 silu raw_send_ch 发场景模块 3 的包”。
//
// 用法：
//   1) 先加载一次本文件（工作线程）：
//        jsfile /sdcard/silu/card_tx.js
//   2) 其他脚本里：
//        var tx = I.require('card_tx');
//   然后调用：
//        tx.flip();                        // 2085 翻牌/质疑（正文为空）
//        tx.select([1001, 1002]);          // 2090 选牌
//        tx.discard([1001, 1002]);         // 2082 出牌
//        tx.chooseRate(2);                 // 2099 选择倍率
//        tx.chooseRole(roleId, skinId);    // 2093 选角色/皮肤
//        tx.useAbility(abilityId, true);   // 2097 使用技能
//        tx.sendChat('你好');              // 2094 发送聊天
//        tx.restart();                     // 2102 重新开始
//        tx.rotateHead([x,y,z], [x,y,z]);  // 2091 转头（可选）
//   每个函数返回 raw_send_ch 的结果：0 成功，-1 发包引擎未就绪，-3 发送失败，-4 参数错误。
//
// 注意：raw_send_ch 固定用场景模块 3；正文最大 1024 字节；标量/列表字段为 0 或空时省略（protobuf 规则）。

(function () {
    var CMD = {
        Stage: 1083,
        Start: 1084,
        UpdatePlayer: 1085,
        Shuffle: 2080,
        Deal: 2081,
        Discard: 2082,
        UpdateCard: 2083,
        SwitchTurn: 2084,
        Flip: 2085,
        FlipResult: 2086,
        ShootStart: 2087,
        AddInfoPanel: 2089,
        SelectCard: 2090,
        RotateHead: 2091,
        UpdateHand: 2092,
        ChooseRole: 2093,
        SendChat: 2094,
        UpdateAbilitys: 2095,
        UpdateAbilityEffects: 2096,
        UseAbility: 2097,
        UpdateRole: 2098,
        ChooseRate: 2099,
        UpdateRate: 2100,
        PlayerRateTurn: 2101,
        GameRestart: 2102
    };

    // 把 number / BigInt / 十进制字符串统一成 BigInt
    function toBig(v) {
        if (typeof v === 'bigint') return v;
        if (typeof v === 'string') return BigInt(v);
        if (typeof v === 'number') {
            if (!isFinite(v) || Math.floor(v) !== v) throw new Error('不是整数: ' + v);
            if (Math.abs(v) > 9007199254740991) throw new Error('大整数请用 BigInt 或字符串: ' + v);
            return BigInt(v);
        }
        throw new Error('不是整数: ' + v);
    }

    function varint(v) {
        var n = toBig(v);
        if (n < 0n) n = BigInt.asUintN(64, n);
        var out = [];
        while (n >= 0x80n) {
            out.push(Number(n & 0x7fn) | 0x80);
            n >>= 7n;
        }
        out.push(Number(n));
        return out;
    }

    function key(field, wire) {
        return varint(BigInt(field) * 8n + BigInt(wire));
    }

    function uint(field, v) {
        if (v === undefined || v === null || v === 0 || v === 0n) return [];
        return key(field, 0).concat(varint(v));
    }

    function bool(field, v) {
        return v ? key(field, 0).concat([1]) : [];
    }

    // 自定义 UTF-8（QuickJS 不保证有 TextEncoder）
    function utf8(s) {
        s = String(s);
        var out = [];
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i);
            if (c < 0x80) {
                out.push(c);
            } else if (c < 0x800) {
                out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
            } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
                var c2 = s.charCodeAt(i + 1);
                if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                    i++;
                    var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
                    out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63),
                        0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
                } else {
                    out.push(0xef, 0xbf, 0xbd);
                }
            } else {
                out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
            }
        }
        return out;
    }

    function str(field, s) {
        if (s === undefined || s === null || s === '') return [];
        var b = utf8(s);
        return key(field, 2).concat(varint(b.length), b);
    }

    function packedUint(field, arr) {
        if (!arr || !arr.length) return [];
        var bytes = [];
        for (var i = 0; i < arr.length; i++) bytes = bytes.concat(varint(arr[i]));
        return key(field, 2).concat(varint(bytes.length), bytes);
    }

    function message(field, bytes) {
        return key(field, 2).concat(varint(bytes.length), bytes);
    }

    function zigzag32(n) {
        n = n | 0;
        return ((n << 1) ^ (n >> 31)) >>> 0;
    }

    // 游戏里的 Vector3 不是 fixed32，而是: tag wire=5 + zigzag(round(x*100)) 的 varint
    function vec3(v) {
        if (!v) return [];
        var a = Array.isArray(v) ? v : [v.x, v.y, v.z];
        var out = [];
        if (a[0]) out = out.concat(key(1, 5), varint(zigzag32(Math.round(Number(a[0]) * 100))));
        if (a[1]) out = out.concat(key(2, 5), varint(zigzag32(Math.round(Number(a[1]) * 100))));
        if (a[2]) out = out.concat(key(3, 5), varint(zigzag32(Math.round(Number(a[2]) * 100))));
        return out;
    }

    function send(cmd, body) {
        body = body || [];
        if (typeof cmd !== 'number' || cmd < 0 || cmd > 0xffff) throw new Error('cmd 超出 16 位范围');
        // raw_send_ch 不接受 0 字节正文（会直接返回 -1）；
        // 空 protobuf 消息用合法的未知字段占位，服务端解析空消息时会忽略它。
        if (!body.length) body = [0x08, 0x00];
        if (body.length > 1024) throw new Error('正文超过 1024 字节');
        var ptr = 0n;
        try {
            if (body.length) {
                ptr = I.alloc(BigInt(body.length));
                I.writeBytes(ptr, body);
            }
            return I.raw('raw_send_ch', [cmd, ptr, body.length]);
        } finally {
            if (ptr) I.free(ptr);
        }
    }

    function ids(v) {
        return Array.isArray(v) ? v : [v];
    }

    var api = {
        CMD: CMD,
        send: send,
        // 方便别的脚本自己拼消息
        encode: {
            varint: varint,
            key: key,
            uint: uint,
            bool: bool,
            str: str,
            utf8: utf8,
            packedUint: packedUint,
            message: message,
            vec3: vec3
        },

        flip: function () {
            return send(CMD.Flip, []);
        },
        select: function (cardIds) {
            return send(CMD.SelectCard, packedUint(1, ids(cardIds)));
        },
        discard: function (cardIds) {
            return send(CMD.Discard, packedUint(1, ids(cardIds)));
        },
        chooseRate: function (rate) {
            return send(CMD.ChooseRate, uint(1, rate));
        },
        chooseRole: function (roleId, skinId) {
            return send(CMD.ChooseRole, uint(1, roleId).concat(uint(2, skinId)));
        },
        useAbility: function (abilityId, flag, targetIds) {
            var b = uint(1, abilityId);
            b = b.concat(packedUint(2, targetIds || []));
            b = b.concat(bool(3, flag));
            return send(CMD.UseAbility, b);
        },
        sendChat: function (text) {
            return send(CMD.SendChat, str(1, text));
        },
        restart: function () {
            return send(CMD.GameRestart, []);
        },
        rotateHead: function (from, to) {
            var b = [];
            if (from) b = b.concat(message(1, vec3(from)));
            if (to) b = b.concat(message(2, vec3(to)));
            return send(CMD.RotateHead, b);
        }
    };

    // 同一 worker 上下文里的其他脚本：
    //   var tx = I.require('card_tx');
    I.module('card_tx', function () { return api; });
    I.module('card_uplink', function () { return api; });
})();
