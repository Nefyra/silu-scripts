// 说明：
//   1) 第一次抛竿需要手动，或者先执行 js FISH.setCast(x,y,z) 指定落点；脚本会从 1107 里记住 CastPos，之后自动循环。
//   2) 监听 0x0453 FishSync 和 0x0842 背包快照；不读取内存，不依赖模型。
//   3) 背包装到 sellAt 条后，自动把鱼槽里的鱼按 1108 Sell 出售（每批 50 条）。
//   4) 停用：js FISH.setEnabled(false)  或  FISH.stop()
//   5) 调整张力阈值：FISH.setTension(75, 48)  含义=张力>=75松手，<=48再收线
// 注意：自动钓鱼会影响结果，账号风险自行承担。
(function () {
    'use strict';

    var CFG = {
        ENABLED: true,
        AUTO_CAST: true,
        SHOW_HUD: true,
        HOLD_MAX: 75,             // 张力达到此值松手
        RELEASE_TO: 48,           // 张力降到此值继续收线
        STRUGGLE_HOLD_MAX: 65,    // 鱼挣扎时更早松手
        STRUGGLE_RELEASE_TO: 42,  // 鱼挣扎时更低才继续
        AIM_HOLD_MS: 180,         // Cast(0) 后多久发 Cast(2)
        CAST_TIMEOUT_MS: 15000,   // 抛竿后等咬钩超时
        RESULT_CAST_DELAY_MS: 3500, // 收完一条后隔多久再抛
        AUTO_SELL: true,            // 背包快满时自动卖鱼
        AUTO_UNLOAD: true,          // 物品栏(4格鱼槽)里的鱼自动卸到背包
        UNLOAD_COOLDOWN_MS: 1200,   // 两次卸鱼请求最短间隔
        SELL_AT: 198,               // 主背包达到多少条时卖鱼
        SELL_BATCH: 50,             // 每次卖多少条鱼
        SELL_COOLDOWN_MS: 3000,     // 两次卖鱼请求最短间隔
        AUTO_BUY_BAIT: true,        // 没饵时自动买
        BAIT_NAME: '奶酪诱饵',       // 香肠诱饵/奶酪诱饵/鲜虾诱饵/灯笼果/史莱姆冻/龙爪花瓣
        BAIT_BUY_COUNT: 10,         // 没饵时买多少个
        BUY_BAIT_COOLDOWN_MS: 2000  // 两次买饵请求最短间隔
    };

    // 持久化管理器里的可调参数；改完在详情页点“重载”生效。
    var cfg = (typeof I.config === 'function') ? I.config({
        enabled: { type: 'bool', label: '启用自动钓鱼', default: CFG.ENABLED },
        autoCast: { type: 'bool', label: '自动抛竿', default: CFG.AUTO_CAST },
        showHud: { type: 'bool', label: '显示状态', default: CFG.SHOW_HUD },
        holdMax: { type: 'number', label: '收线停止张力', default: CFG.HOLD_MAX, min: 0, max: 100 },
        releaseTo: { type: 'number', label: '松手后继续张力', default: CFG.RELEASE_TO, min: 0, max: 100 },
        struggleHoldMax: { type: 'number', label: '挣扎时停止张力', default: CFG.STRUGGLE_HOLD_MAX, min: 0, max: 100 },
        struggleReleaseTo: { type: 'number', label: '挣扎时继续张力', default: CFG.STRUGGLE_RELEASE_TO, min: 0, max: 100 },
        aimHoldMs: { type: 'number', label: '抛竿蓄力(ms)', default: CFG.AIM_HOLD_MS, min: 0, max: 3000 },
        castTimeoutMs: { type: 'number', label: '等咬钩超时(ms)', default: CFG.CAST_TIMEOUT_MS, min: 1000, max: 60000 },
        resultCastDelayMs: { type: 'number', label: '收竿后重抛延迟(ms)', default: CFG.RESULT_CAST_DELAY_MS, min: 0, max: 20000 },
        autoSell: { type: 'bool', label: '背包快满自动卖鱼', default: CFG.AUTO_SELL },
        autoUnload: { type: 'bool', label: '鱼槽自动卸到背包', default: CFG.AUTO_UNLOAD },
        unloadCooldownMs: { type: 'number', label: '卸鱼请求间隔(ms)', default: CFG.UNLOAD_COOLDOWN_MS, min: 300, max: 30000 },
        sellAt: { type: 'number', label: '背包达到多少条卖鱼', default: CFG.SELL_AT, min: 1, max: 200 },
        sellBatch: { type: 'number', label: '每批卖鱼数量', default: CFG.SELL_BATCH, min: 1, max: 200 },
        sellCooldownMs: { type: 'number', label: '卖鱼请求间隔(ms)', default: CFG.SELL_COOLDOWN_MS, min: 500, max: 60000 },
        autoBuyBait: { type: 'bool', label: '没饵自动买', default: CFG.AUTO_BUY_BAIT },
        baitName: { type: 'string', label: '诱饵名称(香肠诱饵/奶酪诱饵/鲜虾诱饵/灯笼果/史莱姆冻/龙爪花瓣)', default: CFG.BAIT_NAME },
        baitBuyCount: { type: 'number', label: '没饵时购买数量', default: CFG.BAIT_BUY_COUNT, min: 1, max: 99 },
        buyBaitCooldownMs: { type: 'number', label: '买饵请求间隔(ms)', default: CFG.BUY_BAIT_COOLDOWN_MS, min: 500, max: 60000 }
    }) : null;
    if (cfg) {
        CFG.ENABLED = !!cfg.enabled;
        CFG.AUTO_CAST = !!cfg.autoCast;
        CFG.SHOW_HUD = !!cfg.showHud;
        CFG.HOLD_MAX = Number(cfg.holdMax);
        CFG.RELEASE_TO = Number(cfg.releaseTo);
        CFG.STRUGGLE_HOLD_MAX = Number(cfg.struggleHoldMax);
        CFG.STRUGGLE_RELEASE_TO = Number(cfg.struggleReleaseTo);
        CFG.AIM_HOLD_MS = Number(cfg.aimHoldMs);
        CFG.CAST_TIMEOUT_MS = Number(cfg.castTimeoutMs);
        CFG.RESULT_CAST_DELAY_MS = Number(cfg.resultCastDelayMs);
        CFG.AUTO_SELL = !!cfg.autoSell;
        CFG.AUTO_UNLOAD = !!cfg.autoUnload;
        CFG.UNLOAD_COOLDOWN_MS = Number(cfg.unloadCooldownMs);
        CFG.SELL_AT = Number(cfg.sellAt);
        CFG.SELL_BATCH = Number(cfg.sellBatch);
        CFG.SELL_COOLDOWN_MS = Number(cfg.sellCooldownMs);
        CFG.AUTO_BUY_BAIT = !!cfg.autoBuyBait;
        CFG.BAIT_NAME = cfg.baitName != null ? String(cfg.baitName) : CFG.BAIT_NAME;
        CFG.BAIT_BUY_COUNT = Math.max(1, Math.min(99, Math.floor(Number(cfg.baitBuyCount) || 10)));
        CFG.BUY_BAIT_COOLDOWN_MS = Number(cfg.buyBaitCooldownMs);
    }

    // 六种诱饵内嵌表：配置里填名称（也支持唯一前缀，如“奶酪”）。
    var BAITS = [
        { name: '香肠诱饵', id: 93004006 },
        { name: '奶酪诱饵', id: 93004001 },
        { name: '鲜虾诱饵', id: 93004002 },
        { name: '灯笼果', id: 93004003 },
        { name: '史莱姆冻', id: 93004004 },
        { name: '龙爪花瓣', id: 93004005 }
    ];
    function baitIdFromName(v) {
        v = String(v == null ? '' : v).trim();
        if (!v) return 0;
        if (/^\d+$/.test(v)) return Number(v);
        for (var i = 0; i < BAITS.length; i++) if (BAITS[i].name === v) return BAITS[i].id;
        var hit = 0;
        for (var j = 0; j < BAITS.length; j++) {
            if (BAITS[j].name.indexOf(v) === 0) {
                if (hit) return 0;
                hit = BAITS[j].id;
            }
        }
        return hit;
    }
    CFG.BAIT_ID = baitIdFromName(CFG.BAIT_NAME);

    var CMD = { FishOperation: 1106, FishSync: 1107, FishOutPlay: 1108 };
    var UP = { Cast: 1, Cancel: 2, React: 3, ReelOn: 4, ReelOff: 5 };
    var DN = { None: 0, Cast: 1, Bite: 2, Struggle: 3, Values: 4, Result: 5, Cancel: 6, React: 7, ReelOn: 8, ReelOff: 9 };

    var S = {
        active: false,
        state: 'idle',       // idle / aiming / casting / fight / result
        op: 0,
        err: 0,
        uid: 0n,
        tension: 0,
        distRaw: 0,
        timeLeft: 0,
        struggling: false,
        resultOk: false,
        fishId: 0,
        castPos: null,
        holding: false,
        reacted: false,
        wantStart: false,
        aimAt: 0,
        cast2At: 0,
        waitSince: 0,
        autoCastAt: 0,
        lastSendAt: 0,
        lastBiteAt: 0,
        lastResultAt: 0,
        bagKnown: false,
        bagCount: 0,
        fishItems: [],        // [{slotId,itemId,uniqueId}] 鱼槽(4格)
        barAll: [],           // 物品栏原始槽位（诊断用）
        bagFish: [],          // [{itemId,uniqueId}] 主背包里已识别的鱼
        bagAll: [],           // 主背包原始物品（诊断用）
        fishItemIds: {},      // 识别为鱼的 itemId 集合
        unloadPending: 0,
        lastUnloadAt: 0,
        lastUnloadInfo: '',
        sellPending: false,
        lastSellAt: 0,
        lastSellInfo: '',
        baitCount: 0,
        lastBuyAt: 0,
        buyWaitUntil: 0,
        lastBuyInfo: '',
        lastWarn: ''
    };

    var enabled = CFG.ENABLED;

    function log() {
        try { I.log('[auto_fish] ' + Array.prototype.slice.call(arguments).join(' ')); } catch (e) {}
    }
    function warnOnce(s) {
        if (S.lastWarn === s) return;
        S.lastWarn = s;
        log('WARN ' + s);
    }

    // protobuf 编码
    function toBig(v) {
        if (typeof v === 'bigint') return v;
        if (typeof v === 'string') return BigInt(v);
        if (typeof v === 'number') {
            if (!isFinite(v) || Math.floor(v) !== v) throw new Error('not int: ' + v);
            return BigInt(v);
        }
        throw new Error('not int: ' + v);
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
    function key(field, wire) { return varint(BigInt(field) * 8n + BigInt(wire)); }
    function encUint(field, v) {
        if (v === undefined || v === null || v === 0 || v === 0n) return [];
        return key(field, 0).concat(varint(v));
    }
    function encMessage(field, bytes) {
        if (!bytes || !bytes.length) return [];
        return key(field, 2).concat(varint(bytes.length), bytes);
    }
    function packedUint(field, arr) {
        if (!arr || !arr.length) return [];
        var bytes = [];
        for (var i = 0; i < arr.length; i++) bytes = bytes.concat(varint(arr[i]));
        return key(field, 2).concat(varint(bytes.length), bytes);
    }
    function zigzag32(n) {
        n = n | 0;
        return ((n << 1) ^ (n >> 31)) >>> 0;
    }
    function encVec3(v) {
        if (!v) return [];
        var a = Array.isArray(v) ? v : [v.x, v.y, v.z];
        var out = [];
        for (var i = 0; i < 3; i++) {
            if (a[i]) out = out.concat(key(i + 1, 5), varint(zigzag32(Math.round(Number(a[i]) * 100))));
        }
        return out;
    }

    function sendOp(op, vec, list) {
        var b = encUint(1, op);
        if (vec) b = b.concat(encMessage(2, encVec3(vec)));
        if (list && list.length) b = b.concat(packedUint(3, list));
        if (!b.length) b = [8, 0];
        if (b.length > 1024) {
            warnOnce('body too large');
            return -4;
        }
        var ptr = 0n;
        try {
            ptr = I.alloc(BigInt(b.length));
            I.writeBytes(ptr, b);
            return I.raw('raw_send_ch', [CMD.FishOperation, ptr, b.length]);
        } catch (e) {
            warnOnce('send ERR ' + e);
            return -99;
        } finally {
            if (ptr) I.free(ptr);
        }
    }

    function readVar(b, p) {
        var r = 0n, sh = 0n;
        for (var i = 0; i < 10; i++) {
            if (p.i >= b.length) break;
            var c = b[p.i++];
            r |= BigInt(c & 0x7f) << sh;
            if (!(c & 0x80)) break;
            sh += 7n;
        }
        return r;
    }
    function parse(b, start) {
        var f = {};
        var p = { i: start || 0 };
        while (p.i < b.length) {
            var k = readVar(b, p);
            if (k === 0n) break;
            var field = Number(k >> 3n), wire = Number(k & 7n);
            if (field <= 0) break;
            if (wire === 0) {
                f[field] = readVar(b, p);
            } else if (wire === 2) {
                var len = Number(readVar(b, p));
                if (!isFinite(len) || len < 0 || p.i + len > b.length) break;
                f[field] = b.slice(p.i, p.i + len);
                p.i += len;
            } else if (wire === 5) {
                f[field] = readVar(b, p);
            } else if (wire === 1) {
                p.i += 8;
            } else {
                break;
            }
        }
        return f;
    }
    function zz(v) {
        var n = BigInt(v);
        return Number((n >> 1n) ^ (-(n & 1n)));
    }
    function parseVec(buf) {
        if (!buf || !buf.length) return null;
        var v = parse(buf, 0);
        return [
            zz(v[1] || 0n) / 100,
            zz(v[2] || 0n) / 100,
            zz(v[3] || 0n) / 100
        ];
    }
    function num(v, def) {
        if (v === undefined || v === null) return def || 0;
        return Number(v);
    }

    function parseRep(b, start) {
        var f = {};
        var p = { i: start || 0 };
        while (p.i < b.length) {
            var k = readVar(b, p);
            if (k === 0n) break;
            var field = Number(k >> 3n), wire = Number(k & 7n);
            if (field <= 0) break;
            var val;
            if (wire === 0) {
                val = readVar(b, p);
            } else if (wire === 2) {
                var len = Number(readVar(b, p));
                if (!isFinite(len) || len < 0 || p.i + len > b.length) break;
                val = b.slice(p.i, p.i + len);
                p.i += len;
            } else if (wire === 5) {
                val = readVar(b, p);
            } else if (wire === 1) {
                p.i += 8;
                continue;
            } else {
                break;
            }
            if (!f[field]) f[field] = [];
            f[field].push(val);
        }
        return f;
    }

    // 1108 FishOutPlayOperation 的列表是连续三元组/参数，按 packed varint 写入字段 3。
    function packedBig(field, arr) {
        if (!arr || !arr.length) return [];
        var bytes = [];
        for (var i = 0; i < arr.length; i++) bytes = bytes.concat(varint(arr[i]));
        return key(field, 2).concat(varint(bytes.length), bytes);
    }

    function sendSell(items) {
        var vals = [];
        for (var i = 0; i < items.length; i++) {
            vals.push(items[i].itemId, items[i].uniqueId, 1);
        }
        var b = encUint(1, 9).concat(packedBig(3, vals)); // op = Sell(9)
        if (b.length > 2048) {
            warnOnce('sell body too large');
            return -4;
        }
        var ptr = 0n;
        try {
            ptr = I.alloc(BigInt(b.length));
            I.writeBytes(ptr, b);
            return I.raw('raw_send_ch', [CMD.FishOutPlay, ptr, b.length]);
        } catch (e) {
            warnOnce('sell ERR ' + e);
            return -99;
        } finally {
            if (ptr) I.free(ptr);
        }
    }

    // 1108 FishOutPlayOperation: op=SetItem(6), 参数 [0(从物品栏卸下), uniqueId, slotId, extra]
        var args = [equip ? 1 : 0, uniqueId, slotId, extra || 0];
        var b = encUint(1, 6).concat(packedBig(3, args));
        var ptr = 0n;
        try {
            ptr = I.alloc(BigInt(b.length));
            I.writeBytes(ptr, b);
            return I.raw('raw_send_ch', [CMD.FishOutPlay, ptr, b.length]);
        } catch (e) {
            warnOnce('SetItem ERR ' + e);
            return -99;
        } finally {
            if (ptr) I.free(ptr);
        }
    }

    // 1108 FishOutPlayOperation: op=Buy(8), 参数 [itemId, count]
    function sendBuyBait(itemId, count) {
        var b = encUint(1, 8).concat(packedBig(3, [itemId, count]));
        var ptr = 0n;
        try {
            ptr = I.alloc(BigInt(b.length));
            I.writeBytes(ptr, b);
            return I.raw('raw_send_ch', [CMD.FishOutPlay, ptr, b.length]);
        } catch (e) {
            warnOnce('Buy ERR ' + e);
            return -99;
        } finally {
            if (ptr) I.free(ptr);
        }
    }

    function parseBag(b) {
        if (!b || b.length < 4 || b[0] !== 0 || b[1] !== 3) return false;
        var outer = parseRep(b, 4);
        var bagBytes = outer[2] && outer[2][0];
        if (!bagBytes) return false;
        var bag = parseRep(bagBytes, 0);

        function isFishItem(itemId) {
            // 鱼物品 930010xx；930020xx 是鱼竿，930030xx 卷线器，93004xx 饵，
            // 93005xx 鱼钩，93006xx 鱼线，93007xx 鱼护，93008xx 工具/道具。
            return itemId >= 93001000 && itemId < 93002000;
        }
        var fish = [];
        var barAll = [];
        var fishNode = bag[1] && bag[1][0];
        if (fishNode) {
            var fc = parseRep(fishNode, 0);
            var slots = fc[1] || [];
            for (var i = 0; i < slots.length; i++) {
                var sf = parseRep(slots[i], 0);
                var itemBytes = sf[3] && sf[3][0];
                if (!itemBytes) continue;
                var it = parseRep(itemBytes, 0);
                var itemId = it[1] && it[1][0];
                var uniqueId = it[2] && it[2][0];
                var slotId = sf[1] && sf[1][0];
                var hasBucket = !!(sf[4] && sf[4][0]);
                barAll.push({ slotId: slotId || 0, itemId: itemId || 0, uniqueId: uniqueId || 0, bucket: hasBucket });
                if (itemId && uniqueId && isFishItem(itemId)) {
                    // 普通鱼在物品栏顶层，SetItem(false) 用 3 个参数。
                    fish.push({ slotId: slotId || 0, subSlot: null, itemId: itemId, uniqueId: uniqueId, top: true });
                    S.fishItemIds[itemId] = 1;
                }
                var bucketBytes = sf[4] && sf[4][0];
                if (!bucketBytes) continue;
                var bc = parseRep(bucketBytes, 0);
                var kids = bc[1] || [];
                var parentSlot = sf[1] && sf[1][0];
                for (var k = 0; k < kids.length; k++) {
                    var kf = parseRep(kids[k], 0);
                    var kItemBytes = kf[3] && kf[3][0];
                    if (!kItemBytes) continue;
                    var kit = parseRep(kItemBytes, 0);
                    var kItemId = kit[1] && kit[1][0];
                    var kUniqueId = kit[2] && kit[2][0];
                    if (kItemId && kUniqueId && isFishItem(kItemId)) {
                        fish.push({
                            slotId: parentSlot || 0,          // 鱼护所在槽位
                            subSlot: (kf[1] && kf[1][0]) || 0, // 鱼在鱼护内的位置
                            itemId: kItemId,
                            uniqueId: kUniqueId,
                            top: false
                        });
                        S.fishItemIds[kItemId] = 1;
                    }
                }
            }
        }
        S.fishItems = fish;
        S.barAll = barAll;

        var general = bag[3] || [];
        S.bagCount = general.length;
        var bagFish = [];
        var bagAll = [];
        var baitCount = 0;
        var seen = {};
        for (var j = 0; j < general.length; j++) {
            var g = parseRep(general[j], 0);
            var gi = g[1] && g[1][0];
            var gu = g[2] && g[2][0];
            var gc = (g[3] && g[3][0]) || 0;
            var giN = Number(gi || 0), gcN = Number(gc || 0);
            if (gi && gu) bagAll.push({ itemId: gi, uniqueId: gu, count: gc });
            if (giN === CFG.BAIT_ID) baitCount += gcN;
            if (gi && gu && S.fishItemIds[gi] && !seen[gu]) {
                seen[gu] = 1;
                bagFish.push({ itemId: gi, uniqueId: gu });
            }
        }
        S.bagFish = bagFish;
        S.bagAll = bagAll;
        S.baitCount = baitCount;
        if (baitCount > 0) S.buyWaitUntil = 0;
        if (S.unloadPending) {
            var still = false;
            for (var k = 0; k < fish.length; k++) if (fish[k].uniqueId === S.unloadPending) { still = true; break; }
            if (!still) S.unloadPending = 0;
        }
        S.bagKnown = true;
        S.sellPending = false;
        return true;
    }

    function tryTakeOut(force) {
        if (!force && !CFG.AUTO_UNLOAD) return false;
        if (!force && S.state !== 'idle' && S.state !== 'result') return false;
        if (!S.bagKnown || !S.fishItems.length) return false;
        if (S.bagCount >= 200) {
            warnOnce('背包已满，等待卖鱼后再卸鱼');
            return false;
        }
        var now = Date.now();
        if (now - S.lastUnloadAt < CFG.UNLOAD_COOLDOWN_MS) return false;
        var slot = S.fishItems[0];
        if (!slot || !slot.itemId) return false;
        var r = sendSetItem(slot.uniqueId, slot.slotId, slot.top ? 0 : (slot.subSlot || 0), false);
        if (r === 0) {
            S.unloadPending = slot.uniqueId;
            S.lastUnloadAt = now;
            S.lastUnloadInfo = '卸鱼 uid=' + slot.uniqueId;
            log('自动卸鱼 uid=' + slot.uniqueId + ' item=' + slot.itemId + ' 物品栏 ' + S.fishItems.length + '/4');
            return true;
        }
        warnOnce('SetItem send=' + r);
        return false;
    }

    function tryBuyBait(force) {
        if (!force && !CFG.AUTO_BUY_BAIT) return false;
        if (!force && S.state !== 'idle' && S.state !== 'result') return false;
        if (!S.bagKnown) return false;
        if (!CFG.BAIT_ID) {
            warnOnce('诱饵名称无法识别: ' + CFG.BAIT_NAME);
            return false;
        }
        if (S.baitCount > 0) return false;
        var now = Date.now();
        if (now < S.buyWaitUntil) return false;
        if (now - S.lastBuyAt < CFG.BUY_BAIT_COOLDOWN_MS) return false;
        var r = sendBuyBait(CFG.BAIT_ID, CFG.BAIT_BUY_COUNT);
        if (r === 0) {
            S.lastBuyAt = now;
            S.buyWaitUntil = now + 5000;
            S.lastBuyInfo = '买饵 ' + CFG.BAIT_NAME + ' x' + CFG.BAIT_BUY_COUNT;
            log('自动买饵 ' + CFG.BAIT_NAME + '(' + CFG.BAIT_ID + ') x' + CFG.BAIT_BUY_COUNT);
            return true;
        }
        warnOnce('Buy bait send=' + r);
        return false;
    }

    function trySell(force) {
        if (!CFG.AUTO_SELL && !force) return false;
        if (S.sellPending) return false;
        if (!S.bagKnown) {
            warnOnce('还没有收到 0x0842 背包快照；先打开一次背包');
            return false;
        }
        if (!force && S.bagCount < CFG.SELL_AT) return false;
        if (!S.bagFish.length) {
            if (S.fishItems.length) warnOnce('鱼还在物品栏，等待自动卸到背包后再卖');
            else if (S.bagCount >= CFG.SELL_AT) warnOnce('背包快满但没有识别到背包里的鱼');
            return false;
        }
        var now = Date.now();
        if (now - S.lastSellAt < CFG.SELL_COOLDOWN_MS) return false;
        var sellList = S.bagFish;
        var n = Math.min(CFG.SELL_BATCH, sellList.length);
        var r = sendSell(sellList.slice(0, n));
        if (r === 0) {
            S.sellPending = true;
            S.lastSellAt = now;
            S.lastSellInfo = '卖鱼 ' + n + ' 条';
            log('自动出售 ' + n + ' 条鱼（背包 ' + S.bagCount + '/' + 200 + '）');
            return true;
        }
        warnOnce('sell send=' + r);
        return false;
    }

    function castTarget() {
        return S.castPos || [0, 0, 0];
    }

    function startReel(withReact) {
        var now = Date.now();
        if (now - S.lastSendAt < 180) return;
        S.lastSendAt = now;
        if (withReact && !S.reacted) {
            var r1 = sendOp(UP.React, castTarget(), null);
            if (r1 === 0) S.reacted = true;
            else warnOnce('React send=' + r1);
        }
        var r2 = sendOp(UP.ReelOn, castTarget(), null);
        if (r2 === 0) {
            S.holding = true;
            log('ReelOn');
        } else {
            warnOnce('ReelOn send=' + r2);
        }
    }

    function stopReel(reason) {
        if (!S.holding) return;
        var now = Date.now();
        if (now - S.lastSendAt < 180) return;
        S.lastSendAt = now;
        var r = sendOp(UP.ReelOff, castTarget(), null);
        S.holding = false;
        log('ReelOff (' + reason + ') r=' + r);
    }

    function doCast() {
        if (!enabled || !CFG.AUTO_CAST) return false;
        if (S.state === 'fight' || S.state === 'casting' || S.state === 'aiming') return false;
        if (CFG.AUTO_UNLOAD && S.fishItems.length) {
            warnOnce('物品栏里还有鱼，等自动卸到背包后再抛竿');
            if (S.state !== 'result') {
                S.state = 'idle';
                S.autoCastAt = 0;
            }
            return false;
        }
        if (CFG.AUTO_SELL && S.bagKnown && S.bagCount >= 200) {
            warnOnce('背包已满，等待自动卖鱼');
            S.state = 'idle';
            S.autoCastAt = 0;
            return false;
        }
        if (CFG.AUTO_BUY_BAIT && CFG.BAIT_ID && S.bagKnown && S.baitCount <= 0) {
            warnOnce('没有' + CFG.BAIT_NAME + '，等待自动买饵');
            tryBuyBait();
            S.state = 'idle';
            S.autoCastAt = 0;
            return false;
        }
        if (!S.castPos) {
            warnOnce('需要先手动抛竿一次，或 FISH.setCast(x,y,z)');
            S.state = 'idle';
            S.autoCastAt = 0;
            return false;
        }
        var r = sendOp(UP.Cast, S.castPos, [0]);
        if (r !== 0) {
            warnOnce('Cast(0) send=' + r);
            S.state = 'idle';
            S.autoCastAt = 0;
            return false;
        }
        S.state = 'aiming';
        S.aimAt = Date.now();
        S.cast2At = S.aimAt + CFG.AIM_HOLD_MS;
        S.holding = false;
        S.reacted = false;
        S.wantStart = false;
        S.autoCastAt = 0;
        log('Cast(0) target=' + S.castPos.map(function (x) { return x.toFixed(1); }).join(','));
        return true;
    }

    function onSync(b) {
        if (!b || b.length < 4) return;
        if (b[0] !== 0 || b[1] !== 3) return;
        var f = parse(b.slice(4), 0);
        var op = num(f[2], 0);
        var err = num(f[1], 0);
        S.op = op;
        S.err = err;
        if (err !== 0) {
            warnOnce('FishSync error=' + err + ' op=' + op);
            return;
        }
        S.active = true;
        if (f[3] !== undefined) S.uid = BigInt(f[3]);
        if (f[4] !== undefined) S.tension = num(f[4], 0) / 100;
        if (f[5] !== undefined) S.distRaw = num(f[5], 0);
        if (f[6] !== undefined) S.timeLeft = num(f[6], 0);
        if (f[7] !== undefined) S.struggling = num(f[7], 0) !== 0;
        if (f[8] !== undefined) S.resultOk = num(f[8], 0) !== 0;
        if (f[9] !== undefined) S.fishId = num(f[9], 0);
        if (f[10] && f[10].length) {
            var p = parseVec(f[10]);
            if (p) S.castPos = p;
        }
        switch (op) {
            case DN.Cast:
                S.state = 'casting';
                S.waitSince = Date.now();
                S.holding = false;
                S.reacted = false;
                log('FishSync Cast');
                break;

            case DN.Bite:
                S.state = 'fight';
                S.wantStart = true;
                S.cast2At = 0;
                S.lastBiteAt = Date.now();
                if (S.fishId) log('咬钩 fish=' + S.fishId);
                break;

            case DN.Values:
                if (S.state !== 'fight' && S.state !== 'result') S.state = 'fight';
                if (S.state === 'fight' && !S.holding && !S.reacted) S.wantStart = true;
                break;

            case DN.Result:
                S.holding = false;
                S.reacted = false;
                S.wantStart = false;
                S.state = 'result';
                S.lastResultAt = Date.now();
                S.autoCastAt = Date.now() + CFG.RESULT_CAST_DELAY_MS;
                log('结果 ' + (S.resultOk ? '成功' : '失败') + ' fish=' + S.fishId + ' tension=' + S.tension.toFixed(1));
                break;

            case DN.Cancel:
                S.holding = false;
                S.reacted = false;
                S.wantStart = false;
                S.cast2At = 0;
                S.state = 'idle';
                S.autoCastAt = 0;
                log('钓鱼取消');
                break;

            case DN.React:
            case DN.ReelOn:
            case DN.ReelOff:
            case DN.Struggle:
                // 这些是同步状态，不需要额外动作
                break;

            default:
                // 其它修正包保留状态
                break;
        }
    }

    function tick() {
        var now = Date.now();
        if (enabled) {
            // 抛竿：Cast(0) 后过一小段时间发 Cast(2)，与正常操作序列一致
            if (S.cast2At && now >= S.cast2At) {
                S.cast2At = 0;
                var r = sendOp(UP.Cast, S.castPos, [2]);
                S.state = 'casting';
                S.waitSince = now;
                log('Cast(2) r=' + r);
            }
            // 抛竿后等待咬钩超时
            if (S.state === 'casting' && now - S.waitSince > CFG.CAST_TIMEOUT_MS) {
                S.state = 'idle';
                S.holding = false;
                S.autoCastAt = 0;
                warnOnce('等待咬钩超时');
            }
            // 咬钩后出 React + ReelOn
            if (S.state === 'fight' && S.wantStart) {
                S.wantStart = false;
                startReel(!S.reacted);
            }
            // 张力控制
            if (S.state === 'fight') {
                var hi = S.struggling ? CFG.STRUGGLE_HOLD_MAX : CFG.HOLD_MAX;
                var lo = S.struggling ? CFG.STRUGGLE_RELEASE_TO : CFG.RELEASE_TO;
                if (S.holding && S.tension >= hi) {
                    stopReel('张力高');
                } else if (!S.holding && S.tension <= lo) {
                    startReel(!S.reacted);
                }
            }
            // 鱼槽里有鱼就自动卸到背包
            if (S.fishItems.length) tryTakeOut();
            else tryBuyBait();
            // 成功后自动再抛；物品栏有鱼时先等自动卸鱼，没饵时先等自动买饵
            if (S.state === 'result' && CFG.AUTO_CAST && S.autoCastAt && now >= S.autoCastAt) {
                if (CFG.AUTO_UNLOAD && S.fishItems.length) {
                    S.autoCastAt = now + 500;
                } else if (CFG.AUTO_BUY_BAIT && CFG.BAIT_ID && S.bagKnown && S.baitCount <= 0) {
                    S.autoCastAt = now + 500;
                } else if (!doCast()) {
                    S.state = 'idle';
                }
            }
        }
        if (CFG.SHOW_HUD) draw();
    }

    var STAGE = { idle: '空闲', aiming: '瞄准', casting: '等咬钩', fight: '收线', result: '结果' };
    function draw() {
        try {
            var sw = (I.screen() || {}).w || 1080;
            var x = 14, y = 300;
            var l1 = '[自动钓鱼] ' + (enabled ? 'ON' : 'OFF') + ' ' + (STAGE[S.state] || S.state) + (S.fishId ? ' 鱼#' + S.fishId : '');
            var l2 = '张力 ' + S.tension.toFixed(1) + ' 时间 ' + S.timeLeft + ' 挣扎 ' + (S.struggling ? '是' : '否') + ' 距离 ' + (S.distRaw / 100).toFixed(1);
            var l3 = S.castPos
                ? ('落点 ' + S.castPos[0].toFixed(1) + ',' + S.castPos[2].toFixed(1) + ' ' + (S.holding ? '收线' : '松线'))
                : '等待手动抛竿';
            I.draw.text(x, y, 15, 255, 220, 80, 255, l1, true, 0, 0, 0, 0, 255);
            I.draw.text(x, y + 18, 14, 235, 235, 235, 255, l2, false, 0, 0, 0, 0, 255);
            I.draw.text(x, y + 35, 13, 170, 210, 255, 255, l3, false, 0, 0, 0, 0, 255);
        } catch (e) {}
    }
    
    S.state = 'idle';
    S.holding = false;
    S.reacted = false;
    S.wantStart = false;
    S.autoCastAt = 0;
    S.cast2At = 0;
    S.castPos = null;

    I.net.onDown([0x0453], function (b, chan, cmd) {
        try { onSync(b); } catch (e) { warnOnce('onDown ERR ' + e); }
    });
    I.net.onDown([0x0842], function (b, chan, cmd) {
        try {
            if (parseBag(b)) { trySell(false); tryTakeOut(); }
        } catch (e) { warnOnce('bag ERR ' + e); }
    });
    I.onTick(function () {
        try { tick(); } catch (e) { warnOnce('tick ERR ' + e); }
    });

    globalThis.FISH = {
        config: CFG,
        state: function () {
            return {
                enabled: enabled,
                state: S.state,
                op: S.op,
                err: S.err,
                tension: S.tension,
                timeLeft: S.timeLeft,
                struggling: S.struggling,
                holding: S.holding,
                fishId: S.fishId,
                castPos: S.castPos,
                autoCastAt: S.autoCastAt ? (S.autoCastAt - Date.now()) : 0,
                bagKnown: S.bagKnown,
                bagCount: S.bagCount,
                fishCount: S.fishItems.length,
                bagFishCount: S.bagFish.length,
                bar: S.barAll.map(function (x) { return x.itemId + '@' + x.slotId + (x.bucket ? 'B' : ''); }),
                bag: S.bagAll.map(function (x) { return x.itemId; }),
                bagItems: S.bagAll.map(function (x) { return x.itemId + 'x' + x.count; }),
                unloadPending: S.unloadPending ? S.unloadPending.toString() : 0,
                sellPending: S.sellPending,
                lastSellInfo: S.lastSellInfo,
                baitId: CFG.BAIT_ID,
                baitName: CFG.BAIT_NAME,
                baitCount: S.baitCount,
                lastBuyInfo: S.lastBuyInfo
            };
        },
        setEnabled: function (v) {
            enabled = !!v;
            if (!enabled) {
                if (S.holding) stopReel('disable');
                S.autoCastAt = 0;
            }
            log('enabled=' + enabled);
            return enabled;
        },
        setCast: function (x, y, z) {
            S.castPos = [Number(x), Number(y), Number(z)];
            log('setCast=' + S.castPos.join(','));
            return S.castPos;
        },
        setTension: function (hi, lo) {
            if (hi) CFG.HOLD_MAX = Number(hi);
            if (lo) CFG.RELEASE_TO = Number(lo);
            log('tension hi=' + CFG.HOLD_MAX + ' lo=' + CFG.RELEASE_TO);
            return [CFG.HOLD_MAX, CFG.RELEASE_TO];
        },
        castNow: function () {
            S.state = 'idle';
            S.autoCastAt = 0;
            return doCast();
        },
        sellFish: function () {
            return trySell(true);
        },
        buyBait: function () {
            return tryBuyBait(true);
        },
        unloadFish: function () {
            return tryTakeOut(true);
        },
        stop: function () {
            enabled = false;
            if (S.holding) stopReel('stop');
            S.autoCastAt = 0;
            log('stopped');
            return 'stopped';
        }
    };

    log('自动钓鱼已加载 首次抛竿可手动 之后自动循环；自动卖鱼=' + (CFG.AUTO_SELL ? '开' : '关') + ' 自动卸鱼=' + (CFG.AUTO_UNLOAD ? '开' : '关') + ' 自动买饵=' + (CFG.AUTO_BUY_BAIT ? '开' : '关') + ' 饵=' + CFG.BAIT_NAME + '(' + CFG.BAIT_ID + ')x' + CFG.BAIT_BUY_COUNT + ' 阈值=' + CFG.SELL_AT);
})();
