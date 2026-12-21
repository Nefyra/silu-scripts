// 怪物俱乐部 / 科技牌 自动打牌脚本
// 依赖：card_tx.js（上行包库）
// 注意：自动打牌会影响对局结果，账号风险自行承担。
(function () {
    'use strict';

    var CONFIG = {
        API_KEY: '',                // 由下面 I.config 的「API Key」参数填入
        API_URL: 'https://api.deepseek.com/chat/completions',
        MODEL: 'deepseek-flash',
        TEMPERATURE: 0.25,
        MAX_TOKENS: 400,
        HTTP_TIMEOUT_MS: 20000,
        PROXY: '',
        INSECURE: true,
        AUTO_ROLE: true,
        AUTO_RATE: true,
        DEFAULT_ROLE: 1,
        DEFAULT_SKIN: 1,
        DEFAULT_RATE: 1,
        REQUEST_COOLDOWN_MS: 1800,
        SHOW_MODEL_TEXT: true,
        SHOW_LEARNING: true
    };

    // 改完需在详情页点「重载」才会生效（I.config 按脚本名持久化）。
    var cfg = (typeof I.config === 'function') ? I.config({
        apiKey: { type: 'string', label: 'API Key', default: '' }
    }) : null;
    if (cfg && cfg.apiKey != null) CONFIG.API_KEY = String(cfg.apiKey).trim();

    var CH = [
        0x0001,
        0x043B, 0x043C, 0x043D,
        0x0820, 0x0821, 0x0822, 0x0823, 0x0824, 0x0825, 0x0826,
        0x0827, 0x0829, 0x082B, 0x082C, 0x082D, 0x082F, 0x0830,
        0x0832, 0x0833, 0x0834, 0x0835, 0x0836, 0x0837
    ];

    var STAGE = {
        0: '未用', 1: 'Match', 2: 'CountDown', 3: 'Game', 6: 'Over',
        26: 'RoundEnd', 29: '选角色', 31: 'MeetingStart', 32: 'BandIntro', 33: 'Pause'
    };
    var ALIVE = { 0: '?', 1: '活', 2: '死', 3: '魂' };
    var CARDTYPE = { 0: '?', 1: '△', 2: '○', 3: '◇', 4: '★' };

    var S = {
        active: false,
        stage: -1,
        round: 0,
        main: 0,
        turn: 0n,
        turnSeq: 0,
        rate: 0,
        rateTurn: 0n,
        rateSeq: 0,
        rateSentSeq: -1,
        countdown: 0,
        cardType: {},
        players: {},
        lastFlip: null,
        turns: [],
        discards: [],
        flips: [],
        events: [],
        learn: {},
        lastDiscardUid: 0n,
        lastDiscardCards: [],
        hasDiscard: false,
        selfUid: 0n,
        selfSrc: '',
        allowInfer: false,
        roleCache: {},
        roleChosen: false,
        roleAt: 0,
        roleAttemptAt: 0
    };

    // 模型显示 / 请求状态
    var modelText = '';
    var modelTextAt = 0;
    var req = { id: -1, acc: [], key: '', startedAt: 0 };
    var pending = null;          // { key, action, text }
    var actedKey = '';
    var lastReqAt = 0;
    var lastSendAt = 0;
    var tx = null;
    var enabled = true;

    var SYSTEM_PROMPT =
        '你是卡牌游戏“怪物俱乐部/科技牌”的自动打牌决策器，目标是尽量存活并让对手先出局。' +
        '你只输出一个 JSON 对象，不要输出解释、Markdown、代码围栏或多余文字。' +
        '牌面：△=Triangle，○=Circle，◇=Lozenge，★=Star；★ 是万能牌，可当作当前主牌。' +
        '牌堆：3 种普通牌（△/○/◇）各 6 张，另有 2 张 ★ 万能牌，共 20 张。' +
        '规则：每回合可以出 1-3 张手牌，并声称它们全是当前主牌类型；★ 可当作主牌。' +
        '没有上一手出牌时必须出牌；有上一手出牌时可以继续出牌或质疑上一手。' +
        '质疑成功=上一手出的牌里存在既不是主牌也不是★的牌，出牌者被射；' +
        '质疑失败=上一手全是主牌/★，质疑者被射。被射者可能死亡并退出。' +
        '“转轮”显示当前空仓/总仓，空仓越少越危险。' +
        '可选动作只有两种：' +
        '{"action":"discard","cards":[手牌ID...],"think":"不超过20字"}；' +
        '{"action":"flip","think":"不超过20字"}。' +
        'discard 的 cards 必须是当前手牌 ID，1 到 3 张；' +
        'flip 只能质疑上一手，没有上一手时不能 flip。' +
        '决策时要综合：自己的主牌/★数量、上一手出了几张、对手历史诈唬与质疑战绩、' +
        '对手是否爱质疑、当前转轮危险程度、谁存活、当前倍率。' +
        '策略不是永远出真牌：真牌多时可以正常出牌并控制出牌张数；' +
        '没有主牌时可以少量诈唬（优先只出 1 张，降低被抓损失）；' +
        '对手有诈唬前科或一次出了多张主牌时可提高质疑意愿；' +
        '自己转轮危险、对手一直很诚实或自己牌很好时不要无脑质疑。' +
        '要根据每一局的新信息重新判断，不要机械重复上一回合的选择。';

    function log() {
        var a = ['[auto_play]'];
        for (var i = 0; i < arguments.length; i++) a.push(arguments[i]);
        try { I.log.apply(I, a); } catch (e) {}
    }

    function add(f, n, v) { if (!f[n]) f[n] = []; f[n].push(v); }
    function first(f, n) { var a = f[n]; return (a && a.length) ? a[0] : null; }
    function firstNum(f, n) { var v = first(f, n); return v === null ? 0 : Number(v); }
    function firstBig(f, n) { var v = first(f, n); return v === null ? 0n : v; }

    function readVar(b, p) {
        var v = 0n, sh = 0n;
        while (p.n < b.length) {
            var x = b[p.n++];
            v |= BigInt(x & 0x7f) << sh;
            if (!(x & 0x80)) break;
            sh += 7n;
        }
        return v;
    }

    function parse(b, start) {
        var f = {}, p = { n: start || 0 };
        while (p.n < b.length) {
            var key = readVar(b, p);
            var kn = Number(key);
            if (!kn) break;
            var fn = kn >> 3, wt = kn & 7;
            if (fn <= 0) break;
            if (wt === 0) {
                add(f, fn, readVar(b, p));
            } else if (wt === 2) {
                var len = Number(readVar(b, p));
                if (!(len >= 0) || p.n + len > b.length) break;
                add(f, fn, b.slice(p.n, p.n + len));
                p.n += len;
            } else if (wt === 5) {
                if (p.n + 4 > b.length) break;
                add(f, fn, b.slice(p.n, p.n + 4));
                p.n += 4;
            } else if (wt === 1) {
                if (p.n + 8 > b.length) break;
                add(f, fn, 0n);
                p.n += 8;
            } else {
                break;
            }
        }
        return f;
    }

    function packed(b) {
        var a = [], p = { n: 0 };
        while (p.n < b.length) a.push(Number(readVar(b, p)));
        return a;
    }

    function parseCard(b) {
        var f = parse(b, 0);
        return { id: firstNum(f, 1), type: firstNum(f, 4) };
    }

    function getP(uid) {
        var k = uid.toString();
        if (!S.players[k]) {
            S.players[k] = {
                uid: uid, role: 0, skin: 0, alive: 0,
                cur: 0, total: 0, hand: [], rate: 0
            };
        }
        return S.players[k];
    }

    function clearHands() {
        for (var k in S.players) S.players[k].hand = [];
    }

    function clearLearning() {
        S.turns = [];
        S.discards = [];
        S.flips = [];
        S.events = [];
        S.learn = {};
    }

    function addEvent(text) {
        if (!S.events) S.events = [];
        S.events.push({ round: S.round, text: String(text) });
        if (S.events.length > 80) S.events.shift();
    }

    function getStat(uid) {
        if (!uid) return { discards: 0, verified: 0, lied: 0, truth: 0, flips: 0, flipWins: 0, flipLosses: 0 };
        var k = uid.toString();
        if (!S.learn[k]) {
            S.learn[k] = { discards: 0, verified: 0, lied: 0, truth: 0, flips: 0, flipWins: 0, flipLosses: 0 };
        }
        return S.learn[k];
    }

    function reset(keepStage) {
        S.round = 0; S.main = 0; S.turn = 0n; S.turnSeq = 0;
        S.rate = 0; S.rateTurn = 0n; S.rateSeq = 0; S.rateSentSeq = -1;
        S.countdown = 0; S.cardType = {}; S.players = {}; S.lastFlip = null;
        clearLearning();
        S.lastDiscardUid = 0n; S.lastDiscardCards = []; S.hasDiscard = false;
        pending = null; actedKey = '';
        if (!keepStage) S.stage = -1;
    }

    function setCard(id, type) {
        if (id > 0 && type >= 0) S.cardType[id] = type;
    }

    function tryInferSelf() {
        if (S.selfUid || !S.allowInfer) return;
        var players = 0, hands = 0, candidates = 0, found = 0n;
        for (var k in S.players) {
            players++;
            var p = S.players[k];
            if (!p.hand || p.hand.length === 0) continue;
            hands++;
            var ok = true;
            for (var i = 0; i < p.hand.length; i++) {
                var t = S.cardType[p.hand[i]];
                if (t === undefined || t <= 0) { ok = false; break; }
            }
            if (ok) { candidates++; found = p.uid; }
        }
        if (players >= 2 && hands >= 2 && candidates === 1) {
            S.selfUid = found;
            S.selfSrc = 'infer';
        }
    }

    function parseRate(b) {
        var p = { n: 0 }, uid = 0n, rate = 0;
        while (p.n < b.length) {
            var key = readVar(b, p);
            var kn = Number(key), fn = kn >> 3, wt = kn & 7;
            if (!fn) break;
            if (fn === 1 && wt === 0) {
                uid = readVar(b, p);
            } else if (fn === 2 && wt === 5) {
                var z = Number(readVar(b, p));
                var v = (z >>> 1) ^ -(z & 1);
                rate = v / 100;
            } else {
                break;
            }
        }
        return { uid: uid, rate: rate };
    }

    function onDown(b, chan, cmd) {
        if (!b || b.length < 4) return;
        if (b[0] !== 0 || b[1] !== 3) return;
        var body = b.slice(4);
        var f;
        S.active = true;

        switch (chan) {
            case 0x0001: { // RetSceneLogin
                f = parse(body, 0);
                var su = firstBig(f, 2);
                if (su) { S.selfUid = su; S.selfSrc = 'login'; }
                break;
            }
            case 0x043B: { // 1083 LiarsBarStage
                f = parse(body, 0);
                var ns = firstNum(f, 1);
                if (ns === 29 && S.stage !== 29) {
                    S.roleCache = {};
                    S.roleChosen = false;
                    S.roleAt = Date.now();
                    S.roleAttemptAt = 0;
                }
                if (ns !== 3) pending = null;
                S.stage = ns;
                // 结束/离开牌局：清空轮切、出牌、质疑历史和对手画像
                if (ns !== 3) clearLearning();
                break;
            }
            case 0x043C: { // 1084 LiarsBarStart
                f = parse(body, 0);
                var st = firstNum(f, 1);
                reset(false);
                S.stage = st;
                var uids = f[3];
                if (uids) {
                    for (var i = 0; i < uids.length; i++) {
                        var arr = packed(uids[i]);
                        for (var j = 0; j < arr.length; j++) {
                            if (arr[j]) getP(BigInt(arr[j]));
                        }
                    }
                }
                for (var rk in S.roleCache) {
                    var rp = S.players[rk];
                    if (rp) {
                        rp.role = S.roleCache[rk].role;
                        rp.skin = S.roleCache[rk].skin;
                    }
                }
                S.allowInfer = true;
                tryInferSelf();
                break;
            }
            case 0x043D: // 1085 LiarsBarUpdatePlayer
                break;
            case 0x0820: { // 2080 Shuffle
                f = parse(body, 0);
                S.main = firstNum(f, 1);
                S.round = firstNum(f, 3);
                addEvent('开局/洗牌，主牌=' + typeName(S.main));
                clearHands();
                S.hasDiscard = false;
                S.lastDiscardUid = 0n;
                S.lastDiscardCards = [];
                S.turnSeq = 0;
                pending = null;
                if (S.round > 1) S.allowInfer = false;
                var mp = f[2];
                if (mp) {
                    for (var m = 0; m < mp.length; m++) {
                        var e = parse(mp[m], 0);
                        var k = firstNum(e, 1), v = firstNum(e, 2);
                        if (k > 0 && v >= 1 && v <= 4) setCard(k, v);
                    }
                }
                tryInferSelf();
                break;
            }
            case 0x0821: { // 2081 Deal
                f = parse(body, 0);
                var uid1 = firstBig(f, 1);
                if (!uid1) break;
                var p1 = getP(uid1), ids = [];
                var ls = f[2];
                if (ls) {
                    for (var a = 0; a < ls.length; a++) ids = ids.concat(packed(ls[a]));
                }
                p1.hand = ids;
                tryInferSelf();
                break;
            }
            case 0x0822: { // 2082 Discard
                f = parse(body, 0);
                var uid2 = firstBig(f, 1);
                if (!uid2) break;
                var p2 = getP(uid2), rm = [];
                var ls2 = f[2];
                if (ls2) {
                    for (var a2 = 0; a2 < ls2.length; a2++) rm = rm.concat(packed(ls2[a2]));
                }
                var set = {};
                for (var r = 0; r < rm.length; r++) set[rm[r]] = 1;
                p2.hand = p2.hand.filter(function (x) { return !set[x]; });
                S.allowInfer = false;
                S.hasDiscard = true;
                S.lastDiscardUid = uid2;
                S.lastDiscardCards = rm;
                var st2 = getStat(uid2);
                st2.discards++;
                S.discards.push({
                    round: S.round, uid: uid2, cards: rm.slice(),
                    types: rm.map(function (id) { return S.cardType[id] || 0; }),
                    main: S.main
                });
                if (S.discards.length > 40) S.discards.shift();
                addEvent(uidText(uid2) + ' 出' + rm.length + '张 ' +
                    typeList(rm.map(function (id) { return S.cardType[id] || 0; })) +
                    '（声称' + typeName(S.main) + '）');
                pending = null;
                break;
            }
            case 0x0823: { // 2083 UpdateCard
                f = parse(body, 0);
                var entries = f[1];
                if (entries) {
                    for (var c = 0; c < entries.length; c++) {
                        var e2 = parse(entries[c], 0);
                        var key = firstNum(e2, 1);
                        var val = first(e2, 2);
                        if (val) {
                            var card = parseCard(val);
                            if (!card.id) card.id = key;
                            setCard(card.id, card.type);
                        } else if (key) {
                            setCard(key, 0);
                        }
                    }
                }
                tryInferSelf();
                break;
            }
            case 0x0824: // 2084 SwitchTurn
                f = parse(body, 0);
                var prevTurn = S.turn;
                S.turn = firstBig(f, 1);
                S.turnSeq++;
                S.turns.push({ round: S.round, from: prevTurn, to: S.turn });
                if (S.turns.length > 40) S.turns.shift();
                addEvent('轮到 ' + uidText(S.turn));
                pending = null;
                break;
            case 0x0825: // 2085 Flip
                f = parse(body, 0);
                if (firstBig(f, 1)) getP(firstBig(f, 1));
                if (firstBig(f, 2)) getP(firstBig(f, 2));
                S.allowInfer = false;
                addEvent(uidText(firstBig(f, 1)) + ' 被 ' +
                    uidText(firstBig(f, 2)) + ' 质疑');
                break;
            case 0x0826: { // 2086 FlipResult
                f = parse(body, 0);
                S.allowInfer = false;
                var u1 = firstBig(f, 1), u2 = firstBig(f, 2);
                if (u1) getP(u1);
                if (u2) getP(u2);
                var cards = [], list = f[3];
                if (list) {
                    for (var x = 0; x < list.length; x++) {
                        var cc = parseCard(list[x]);
                        if (cc.id) { cards.push(cc.id); setCard(cc.id, cc.type); }
                    }
                }
                var okFlag = firstNum(f, 4) !== 0;
                S.lastFlip = { a: u1, b: u2, cards: cards, ok: okFlag };
                S.flips.push({
                    round: S.round, target: u1, challenger: u2, ok: okFlag,
                    cards: cards.slice(),
                    types: cards.map(function (id) { return S.cardType[id] || 0; })
                });
                if (S.flips.length > 30) S.flips.shift();
                if (u1) {
                    var ts = getStat(u1);
                    ts.verified++;
                    if (okFlag) ts.lied++; else ts.truth++;
                }
                if (u2) {
                    var cs = getStat(u2);
                    cs.flips++;
                    if (okFlag) cs.flipWins++; else cs.flipLosses++;
                }
                addEvent(uidText(u2) + ' 质疑 ' + uidText(u1) +
                    (okFlag ? ' 成功' : ' 失败') + '，翻出 ' +
                    typeList(cards.map(function (id) { return S.cardType[id] || 0; })));
                S.hasDiscard = false;
                S.lastDiscardCards = [];
                break;
            }
            case 0x0827: { // 2087 ShootStart
                f = parse(body, 0);
                var sh = firstBig(f, 1);
                if (sh) {
                    var ps = getP(sh);
                    var av = firstNum(f, 4);
                    if (av) ps.alive = av;
                    addEvent(uidText(sh) + ' 被射击，状态=' + (ALIVE[av] || av));
                }
                break;
            }
            case 0x082C: { // 2092 UpdateHand
                f = parse(body, 0);
                var uh = firstBig(f, 1);
                if (!uh) break;
                var ph = getP(uh), hand = [], cl = f[2];
                if (cl) {
                    for (var y = 0; y < cl.length; y++) {
                        var c3 = parseCard(cl[y]);
                        if (c3.id) { hand.push(c3.id); setCard(c3.id, c3.type); }
                    }
                }
                ph.hand = hand;
                tryInferSelf();
                break;
            }
            case 0x082D: { // 2093 ChooseRole
                f = parse(body, 0);
                var ur = firstBig(f, 1);
                if (ur) {
                    var pr = getP(ur);
                    pr.role = firstNum(f, 2);
                    pr.skin = firstNum(f, 3);
                    S.roleCache[ur.toString()] = { role: pr.role, skin: pr.skin };
                }
                break;
            }
            case 0x0832: { // 2098 UpdateRole
                f = parse(body, 0);
                var ub = firstBig(f, 1);
                if (ub) {
                    var pb = getP(ub);
                    pb.cur = firstNum(f, 2);
                    pb.total = firstNum(f, 3);
                }
                break;
            }
            case 0x0833: { // 2099 ChooseRate
                var rr = parseRate(body);
                if (rr.uid) {
                    var pp = getP(rr.uid);
                    pp.rate = rr.rate;
                }
                break;
            }
            case 0x0834: { // 2100 UpdateRate
                var rr2 = parseRate(body);
                S.rate = rr2.rate;
                break;
            }
            case 0x0835: // 2101 PlayerRateTurn
                f = parse(body, 0);
                S.rateTurn = firstBig(f, 1);
                S.rateSeq++;
                S.rateSentSeq = -1;
                break;
            case 0x0836: // 2102 GameRestart
                f = parse(body, 0);
                if (firstNum(f, 2) === 0) reset(false);
                break;
            case 0x0837: // 2103 UpdateBackTimeNotice
                f = parse(body, 0);
                S.countdown = firstNum(f, 1);
                break;
        }
    }

    function playersSorted() {
        var a = [];
        for (var k in S.players) a.push(S.players[k]);
        a.sort(function (x, y) {
            return x.uid < y.uid ? -1 : (x.uid > y.uid ? 1 : 0);
        });
        return a;
    }

    function selfPlayer() {
        if (!S.selfUid) return null;
        return S.players[S.selfUid.toString()] || null;
    }

    function typeName(t) {
        return CARDTYPE[t] || ('?' + t);
    }

    function typeList(types) {
        if (!types || !types.length) return '-';
        var s = '';
        for (var i = 0; i < types.length; i++) s += typeName(types[i]);
        return s;
    }

    function isMainCard(id) {
        var t = S.cardType[id];
        return t === S.main || t === 4;
    }

    function uidText(u) {
        return u ? u.toString() : '?';
    }

    function handText(p) {
        if (!p || !p.hand || !p.hand.length) return '-';
        var a = [];
        for (var i = 0; i < p.hand.length; i++) {
            var id = p.hand[i];
            a.push(id + ':' + typeName(S.cardType[id]));
        }
        return a.join(' ');
    }

    function myKey() {
        return S.stage + ':' + S.round + ':' + S.turnSeq + ':' + S.turn.toString();
    }

    function isMyTurn() {
        return S.stage === 3 && S.selfUid && S.turn === S.selfUid;
    }

    function handSummary(p) {
        if (!p) return { text: '无', main: 0, wild: 0, total: 0 };
        var cnt = {}, wild = 0, mainReal = 0;
        for (var i = 0; i < p.hand.length; i++) {
            var t = S.cardType[p.hand[i]] || 0;
            cnt[t] = (cnt[t] || 0) + 1;
            if (t === 4) wild++;
            else if (t === S.main) mainReal++;
        }
        var parts = [];
        for (var tt = 1; tt <= 4; tt++) if (cnt[tt]) parts.push(typeName(tt) + cnt[tt]);
        var unknown = cnt[0] || 0;
        var txt = '共' + p.hand.length + '张';
        if (parts.length) txt += '（' + parts.join(' ') + '）';
        if (unknown) txt += ' 未知' + unknown;
        return { text: txt, main: mainReal + wild, wild: wild, total: p.hand.length };
    }

    function buildUserPrompt() {
        var L = [];
        L.push('请根据当前牌局，只输出一个 JSON 动作。');
        L.push('牌堆：3种普通牌（△/○/◇）各6张 + 2张★万能牌，共20张；★可当作当前主牌。');
        L.push('规则：每回合出1-3张并声称都是当前主牌；没有上一手时只能出牌，有上一手时可出牌或质疑。质疑成功=上一手里有非主牌且非★，出牌者被射；质疑失败=质疑者被射。');

        var me2 = selfPlayer();
        var hs = handSummary(me2);
        L.push('当前：阶段=' + (STAGE[S.stage] || ('#' + S.stage)) +
            ' 轮次=' + S.round +
            ' 主牌=' + typeName(S.main) +
            ' 倍率=' + (S.rate ? S.rate.toFixed(2) : '-') +
            ' 倒计时=' + S.countdown +
            ' 当前回合uid=' + uidText(S.turn) +
            ' 你的uid=' + uidText(S.selfUid));

        if (S.hasDiscard) {
            L.push('上一手出牌：uid=' + uidText(S.lastDiscardUid) +
                ' 张数=' + S.lastDiscardCards.length +
                ' 声称=' + typeName(S.main) +
                ' 实际牌型=' + typeList(S.lastDiscardCards.map(function (id) {
                    return S.cardType[id] || 0;
                })) + '（?=未知）');
        } else {
            L.push('上一手出牌：无，本回合只能出牌，不能质疑。');
        }

        if (me2) {
            var rev = me2.total ? Math.max(0, me2.total - me2.cur) : -1;
            var risk = rev < 0 ? '未知' :
                (rev <= 1 ? '高危' : (rev <= 2 ? '偏高' : '较安全'));
            L.push('你的处境：转轮空仓=' + (rev < 0 ? '?' : rev) + '/' +
                (me2.total || '?') + ' 风险=' + risk);
            L.push('你的手牌ID：' + (me2.hand.length ? me2.hand.join(', ') : '无'));
            L.push('你的手牌：' + handText(me2) + '；' + hs.text +
                '；其中可当主牌=' + hs.main + '（含★' + hs.wild + '）');
        } else {
            L.push('你的手牌：未知');
        }

        var ev = S.events.slice(-25);
        L.push('最近事件（按发生顺序，R=轮次）：' +
            (ev.length ? ev.map(function (e) {
                return 'R' + e.round + ' ' + e.text;
            }).join(' | ') : '无'));

        var ds = S.discards.slice(-10);
        L.push('出牌记录：' + (ds.length ? ds.map(function (d) {
            return 'R' + d.round + ' ' + uidText(d.uid) + ' 出' + typeList(d.types) +
                '(称' + typeName(d.main) + ')';
        }).join(' | ') : '无'));
        var fs = S.flips.slice(-8);
        L.push('质疑记录：' + (fs.length ? fs.map(function (f) {
            return 'R' + f.round + ' ' + uidText(f.challenger) + '质疑' + uidText(f.target) +
                (f.ok ? '成功' : '失败') + ' 翻' + typeList(f.types);
        }).join(' | ') : '无'));

        L.push('对手画像（出=出牌次数 验=被质疑次数 真=被证实诚实次数 诈=被证实诈唬次数 质=发起质疑次数 成=质疑成功 败=质疑失败）：');
        var anyRow = false;
        var ps0 = playersSorted();
        for (var q = 0; q < ps0.length; q++) {
            var pp0 = ps0[q];
            if (S.selfUid && pp0.uid === S.selfUid) continue;
            var st0 = S.learn[pp0.uid.toString()];
            if (!st0 || (!st0.discards && !st0.flips)) continue;
            anyRow = true;
            L.push('- ' + uidText(pp0.uid) +
                ' 出' + st0.discards + ' 验' + st0.verified +
                ' 真' + st0.truth + ' 诈' + st0.lied +
                ' 质' + st0.flips + ' 成' + st0.flipWins + ' 败' + st0.flipLosses);
        }
        if (!anyRow) L.push('- 暂无');

        L.push('玩家列表（转轮=空仓/总仓，空仓越少越危险）：');
        var ps = playersSorted();
        for (var i = 0; i < ps.length; i++) {
            var p = ps[i];
            var me = S.selfUid && p.uid === S.selfUid ? ' [我]' : '';
            var cur = S.turn && p.uid === S.turn ? ' [当前回合]' : '';
            var rev2 = p.total ? Math.max(0, p.total - p.cur) + '/' + p.total : '-';
            L.push('- uid=' + p.uid.toString() + me + cur +
                ' 角色=' + p.role + '/' + p.skin +
                ' ' + (ALIVE[p.alive] || ('#' + p.alive)) +
                ' 转轮=' + rev2 +
                ' 手牌数=' + (p.hand ? p.hand.length : 0) +
                ' 已知手牌=' + handText(p) +
                ' 倍率=' + (p.rate ? p.rate.toFixed(2) : '-'));
        }

        L.push('你的合法动作：');
        L.push('1) {"action":"discard","cards":[手牌ID...],"think":"简短原因"}，cards 只能从你的手牌ID里选，1-3 张。');
        L.push('2) {"action":"flip","think":"简短原因"}，仅当“上一手出牌”不为无时可用。');
        L.push('决策要求：先算你手里真正的主牌/★数量，再看上一手张数与对手历史画像，结合最近事件和转轮风险决定；不要永远出真牌或无脑质疑，也不要只看当前手牌而忽略历史。');
        L.push('只输出 JSON。');
        return L.join('\n');
    }

    function parseModelAction(text) {
        var s = String(text || '').replace(/```json/gi, '').replace(/```/g, '');
        var a = s.indexOf('{'), b = s.lastIndexOf('}');
        if (a < 0 || b < a) return null;
        try {
            return JSON.parse(s.slice(a, b + 1));
        } catch (e) {
            return null;
        }
    }

    function validateAction(a) {
        if (!a || typeof a !== 'object') return null;
        var action = String(a.action || '').toLowerCase();
        var me = selfPlayer();
        var hand = me ? me.hand : [];
        var think = String(a.think || '').slice(0, 60);
        if (action === 'flip') {
            if (S.hasDiscard && S.lastDiscardUid === S.selfUid) return null;
            if (!S.hasDiscard && hand.length > 0) return null;
            return { action: 'flip', think: think };
        }
        if (action === 'discard' || action === 'play') {
            var arr = a.cards || a.cardIds || a.ids || [];
            if (!arr || typeof arr.length !== 'number') return null;
            var ids = [];
            for (var i = 0; i < arr.length && ids.length < 3; i++) {
                var id = Number(arr[i]);
                if (!isFinite(id) || Math.floor(id) !== id || id <= 0) continue;
                if (hand.indexOf(id) < 0) continue;
                if (ids.indexOf(id) >= 0) continue;
                ids.push(id);
            }
            if (!ids.length) return null;
            return { action: 'discard', cards: ids, think: think };
        }
        return null;
    }

    function fallbackAction() {
        var me = selfPlayer();
        var hand = me ? me.hand.slice() : [];
        if (!hand.length) return { action: 'flip', think: '没有手牌' };
        var matches = [];
        for (var i = 0; i < hand.length; i++) {
            if (isMainCard(hand[i])) matches.push(hand[i]);
        }
        if (!matches.length && S.hasDiscard && S.lastDiscardUid !== S.selfUid) {
            return { action: 'flip', think: '没有主牌，质疑' };
        }
        var pick = matches.length ? matches.slice(0, 3) : hand.slice(0, 1);
        return { action: 'discard', cards: pick, think: '兜底出牌' };
    }

    function setModelText(s) {
        modelText = String(s || '');
        modelTextAt = Date.now();
    }

    // 屏幕只显示模型 JSON 里的 think 字段
    function thinkText(s) {
        var raw = String(s || '');
        var a = raw.indexOf('{'), b = raw.lastIndexOf('}');
        if (a >= 0 && b > a) {
            try {
                var o = JSON.parse(raw.slice(a, b + 1));
                if (o && Object.prototype.hasOwnProperty.call(o, 'think')) {
                    return String(o.think === undefined || o.think === null ? '' : o.think) || '（无 think）';
                }
            } catch (e) {}
        }
        return raw;
    }

    function failRequest(reason) {
        log('模型请求失败:', reason);
        setModelText('[模型请求失败] ' + reason);
        var fb = fallbackAction();
        if (fb && isMyTurn()) {
            pending = { key: myKey(), action: fb, text: modelText };
        }
    }

    function startRequest(key) {
        if (typeof I.http === 'undefined' || I.http.available === false) {
            failRequest('I.http 不可用');
            return;
        }
        if (!CONFIG.API_KEY) {
            failRequest('未设置 API Key：请在脚本详情页的「API Key」参数里填写后重载');
            return;
        }
        var body = JSON.stringify({
            model: CONFIG.MODEL,
            messages: [
                { role: 'system', content: SYSTEM_PROMPT },
                { role: 'user', content: buildUserPrompt() }
            ],
            temperature: CONFIG.TEMPERATURE,
            max_tokens: CONFIG.MAX_TOKENS,
            thinking: { type: 'disabled' },
            stream: false
        });
        var id = I.http.start({
            url: CONFIG.API_URL,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + CONFIG.API_KEY
            },
            body: body,
            connectTimeoutMs: 10000,
            timeoutMs: CONFIG.HTTP_TIMEOUT_MS,
            proxy: CONFIG.PROXY,
            insecure: CONFIG.INSECURE,
            maxBuffer: 1 << 20
        });
        if (id < 0) {
            failRequest('http.start 失败');
            return;
        }
        req.id = id;
        req.acc = [];
        req.key = key;
        req.startedAt = Date.now();
        setModelText('模型思考中...');
        log('请求模型 key=' + key);
    }

    function drain(id) {
        for (;;) {
            var r = I.http.read(id, 8192);
            if (!r || !r.data) break;
            var d = r.data;
            for (var i = 0; i < d.length; i++) req.acc.push(d[i] & 255);
            if (r.done || d.length === 0) break;
        }
    }

    function utf8Decode(b) {
        var s = '', i = 0, n = b.length, c, c2, c3, c4, cp;
        while (i < n) {
            c = b[i++] & 0xff;
            if (c < 0x80) s += String.fromCharCode(c);
            else if (c < 0xe0 && i < n) {
                c2 = b[i++] & 0xff;
                s += String.fromCharCode(((c & 0x1f) << 6) | (c2 & 0x3f));
            } else if (c < 0xf0 && i + 1 < n) {
                c2 = b[i++] & 0xff; c3 = b[i++] & 0xff;
                s += String.fromCharCode(((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f));
            } else if (i + 2 < n) {
                c2 = b[i++] & 0xff; c3 = b[i++] & 0xff; c4 = b[i++] & 0xff;
                cp = ((c & 0x07) << 18) | ((c2 & 0x3f) << 12) | ((c3 & 0x3f) << 6) | (c4 & 0x3f);
                if (cp > 0xffff) {
                    cp -= 0x10000;
                    s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
                } else {
                    s += String.fromCharCode(cp);
                }
            }
        }
        return s;
    }

    function finishRequest() {
        var text = utf8Decode(req.acc);
        var content = '';
        try {
            var obj = JSON.parse(text);
            if (obj && obj.choices && obj.choices[0] && obj.choices[0].message) {
                content = obj.choices[0].message.content || '';
            } else if (obj && obj.error) {
                failRequest('API: ' + (obj.error.message || JSON.stringify(obj.error)));
                return;
            }
        } catch (e) {
            failRequest('响应解析失败');
            return;
        }
        content = String(content).trim();
        if (!content) {
            failRequest('模型回复为空');
            return;
        }
        setModelText(content);
        log('模型输出:', content);
        var a = validateAction(parseModelAction(content));
        if (!a) {
            a = fallbackAction();
            log('模型动作无效，使用兜底:', JSON.stringify(a));
        }
        if (isMyTurn() && req.key === myKey()) {
            pending = { key: req.key, action: a, text: content };
        }
    }

    function canSend() {
        if (!tx) return false;
        try {
            return Number(I.raw('rawpacket_ready', [])) === 1;
        } catch (e) {
            return false;
        }
    }

    function sendPending() {
        if (!enabled) return;
        if (!pending) return;
        if (!isMyTurn() || pending.key !== myKey()) {
            pending = null;
            return;
        }
        if (!canSend()) return;
        var now = Date.now();
        if (now - lastSendAt < 700) return;
        var a = pending.action, ret;
        try {
            if (a.action === 'flip') ret = tx.flip();
            else if (!pending.selectAt) {
                // 游戏里选牌(2090)和出牌(2082)是两步；先选中，下一 tick 再出牌。
                ret = tx.select(a.cards);
                if (ret === 0) {
                    pending.selectAt = now;
                    lastSendAt = now;
                    log('已选牌', JSON.stringify(a.cards));
                    return;
                }
                if (ret === -4) {
                    log('选牌参数错误，丢弃');
                    pending = null;
                    return;
                }
                log('选牌失败 ret=' + ret);
                return;
            } else {
                ret = tx.discard(a.cards);
            }
        } catch (e) {
            log('发送异常:', e);
            ret = -4;
        }
        lastSendAt = now;
        if (ret === 0) {
            actedKey = pending.key;
            log('已出牌', JSON.stringify(a));
            pending = null;
        } else if (ret === -4) {
            log('动作参数错误，丢弃');
            pending = null;
        } else {
            log('发送失败 ret=' + ret);
        }
    }

    function autoRoleTick() {
        if (!enabled) return;
        if (!CONFIG.AUTO_ROLE || S.stage !== 29 || S.roleChosen) return;
        if (!S.roleAt) S.roleAt = Date.now();
        if (Date.now() - S.roleAt < 900) return;
        if (Date.now() - S.roleAttemptAt < 1200) return;
        S.roleAttemptAt = Date.now();
        if (!tx) return;
        var r = tx.chooseRole(CONFIG.DEFAULT_ROLE, CONFIG.DEFAULT_SKIN);
        if (r === 0) {
            S.roleChosen = true;
            log('已选择角色', CONFIG.DEFAULT_ROLE, CONFIG.DEFAULT_SKIN);
        } else if (r === -4) {
            S.roleChosen = true;
            log('选角色参数错误');
        }
    }

    function autoRateTick() {
        if (!enabled) return;
        if (!CONFIG.AUTO_RATE || S.stage !== 3) return;
        if (!S.rateTurn || S.rateTurn !== S.selfUid) return;
        if (S.rateSentSeq === S.rateSeq) return;
        if (!tx || !canSend()) return;
        var r = tx.chooseRate(CONFIG.DEFAULT_RATE);
        if (r === 0) {
            S.rateSentSeq = S.rateSeq;
            log('已选择倍率', CONFIG.DEFAULT_RATE);
        } else if (r === -4) {
            S.rateSentSeq = S.rateSeq;
        }
    }

    function maybeRequest() {
        if (!enabled || !isMyTurn()) return;
        var me0 = selfPlayer();
        // 手牌为空（可能还没收到发牌包，或这回合无牌可出）时不调用模型
        if (!me0 || !me0.hand || me0.hand.length === 0) return;
        var key = myKey();
        if (actedKey === key) return;
        if (pending && pending.key === key) return;
        if (req.id >= 0) return;
        if (Date.now() - lastReqAt < CONFIG.REQUEST_COOLDOWN_MS) return;
        lastReqAt = Date.now();
        startRequest(key);
    }

    function tick() {
        // 0) card_tx 没加载就自动重试（不用手动先加载）
        if (!tx) tryLoadTx();

        // 1) HTTP 轮询
        if (req.id >= 0) {
            var p = I.http.poll(req.id);
            if (p) {
                if (p.state === 'running') {
                    if (p.buffered > 0) drain(req.id);
                } else {
                    drain(req.id);
                    if (p.state === 'done' && (p.status === 200 || p.status === 0)) {
                        finishRequest();
                    } else {
                        failRequest('state=' + p.state + ' status=' + p.status + ' err=' + p.error);
                    }
                    I.http.release(req.id);
                    req.id = -1;
                    req.acc = [];
                    req.key = '';
                }
            }
        }

        // 2) 当前回合的处理
        if (pending && (!isMyTurn() || pending.key !== myKey())) pending = null;
        if (pending) sendPending();
        else maybeRequest();

        // 3) 选角色 / 倍率
        autoRoleTick();
        autoRateTick();

        // 4) 模型输出显示
        if (CONFIG.SHOW_MODEL_TEXT) drawModelText();
        if (CONFIG.SHOW_LEARNING) drawLearning();
    }

    function wrapText(s, maxChars) {
        var raw = String(s || '').replace(/\r/g, '').split('\n');
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var line = raw[i];
            if (!line) { out.push(''); continue; }
            while (line.length > maxChars) {
                out.push(line.slice(0, maxChars));
                line = line.slice(maxChars);
            }
            out.push(line);
        }
        if (out.length > 5) {
            out = out.slice(0, 5);
            out[4] = out[4].slice(0, Math.max(0, maxChars - 3)) + '...';
        }
        return out;
    }

    function drawModelText() {
        if (!S.active && !modelText) return;
        var text = thinkText(modelText);
        if (!text) {
            if (!isMyTurn()) return;
            text = '模型思考中...';
        }
        var scr = I.screen();
        var sw = scr && scr[0] ? scr[0] : 1080;
        var cx = sw / 2;
        var maxChars = Math.max(24, Math.floor((sw - 60) / 20));
        var lines = wrapText(text, Math.min(48, maxChars));
        var w = Math.min(sw - 20, 900);
        var lh = 24;
        var h = lines.length * lh + 16;
        var y0 = 8;
        I.draw.rect(cx - w / 2, y0, w, h, 0, 0, 0, 170, true, 0, 8);
        for (var i = 0; i < lines.length; i++) {
            I.draw.text(cx, y0 + 8 + i * lh, 20, 255, 235, 120, 255,
                lines[i], true, 1, 0, 0, 0, 255);
        }
    }

    function drawLearning() {
        if (!S.active || S.stage !== 3) return;
        var scr = I.screen();
        var sw = scr && scr[0] ? scr[0] : 1080;
        var lines = ['对手学习'];
        var any = false;
        var ps = playersSorted();
        for (var i = 0; i < ps.length; i++) {
            var p = ps[i];
            if (S.selfUid && p.uid === S.selfUid) continue;
            var st = S.learn[p.uid.toString()];
            if (!st || (!st.discards && !st.flips)) continue;
            any = true;
            lines.push(p.uid.toString().slice(-6) +
                ' 出' + st.discards + ' 验' + st.verified +
                ' 诈' + st.lied + ' 质' + st.flips + ' 成' + st.flipWins);
        }
        if (!any) lines.push('暂无');
        var x = sw - 12, y = 150;
        var w = 360, lh = 17, size = 13;
        var h = lines.length * lh + 12;
        I.draw.rect(x - w, y - 6, w, h, 0, 0, 0, 150, true, 0, 6);
        for (var j = 0; j < lines.length; j++) {
            I.draw.text(x, y + j * lh, j === 0 ? 14 : size,
                j === 0 ? 255 : 180, j === 0 ? 210 : 255, j === 0 ? 80 : 180, 255,
                lines[j], true, 2, 0, 0, 0, 255);
        }
    }

    // 依赖上行库（card_tx）：不用手动先加载，tick 里会自动重试
    var txNextTryAt = 0;

    function tryLoadTx() {
        if (tx) return tx;
        try { tx = I.require('card_tx'); } catch (e) { tx = null; }
        if (tx) {
            log('card_tx 已就绪 ✔');
            return tx;
        }
        var now = Date.now();
        if (now - txNextTryAt < 2000) return null;
        txNextTryAt = now;
        // 如果脚本管理器里有 card_tx，就自动把它跑起来
        try {
            if (I.script && typeof I.script.list === 'function') {
                var ls = I.script.list() || [];
                for (var i = 0; i < ls.length; i++) {
                    if (!ls[i] || ls[i].running) continue;
                    var nm = String(ls[i].name || '');
                    if (nm === 'card_tx' || nm === 'card_tx.js') {
                        I.script.run(ls[i].name);
                        log('尝试自动运行脚本管理器里的 card_tx');
                        break;
                    }
                }
            }
        } catch (e) {}
        return null;
    }

    tryLoadTx();
    if (!tx) log('提示: card_tx 还没加载，会自动重试；也可以手动 jsfile .../card/card_tx.js');

    I.net.onDown(CH, function (b, chan, cmd) {
        try { onDown(b, chan, cmd); } catch (e) { log('onDown ERR', e); }
    });
    I.onTick(function () {
        try { tick(); } catch (e) { log('tick ERR', e); }
    });

    globalThis.AUTOPLAY = {
        config: CONFIG,
        state: function () {
            return {
                enabled: enabled,
                stage: S.stage,
                self: S.selfUid.toString(),
                turn: S.turn.toString(),
                myTurn: isMyTurn(),
                hand: selfPlayer() ? selfPlayer().hand.slice() : [],
                pending: pending,
                modelText: modelText,
                reqId: req.id
            };
        },
        setEnabled: function (v) {
            enabled = !!v;
            log('enabled=' + enabled);
        }
    };

    log('自动打牌已加载 ✔ 模型=' + CONFIG.MODEL + ' 需要 card_tx');
    if (!CONFIG.API_KEY) log('未设置 API Key：请在脚本详情页的「API Key」参数里填写后点「重载」');
})();
