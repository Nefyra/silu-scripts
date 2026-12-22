/* ============================================================================
 * 合并脚本（silu）：auto_chat.js + skip_ads.js + no_sniper_sway.js
 *   · 自动聊天：接入 DeepSeek，在游戏聊天里自动接话（使用前请在 CONFIG.API_KEY 填自己的 key）
 *   · 狙击枪优化：秒开镜（skip_ads）+ 去晃动（no_sniper_sway）
 * 注：为安全起见，上传版已把原 auto_chat.js 里硬编码的 API_KEY 清空。
 * ============================================================================ */

// ======================= 第 1 段：auto_chat.js =======================
/* ============================================================================
 * silu 自动聊天脚本 —— 接入 DeepSeek 大模型，在游戏里自动接话
 * ============================================================================
 *
 * 工作原理：
 *   1) 监听游戏聊天下行通道 0x003C，解析出「发送者ID + 聊天文本」
 *   2) 监听成员信息通道 0x07D2，维护 ID → 昵称
 *   3) 把「最近的聊天记录 + 这条新消息」发给 DeepSeek，得到一句回复
 *   4) 通过 raw_chat（通道 0x003C）把回复发回游戏聊天
 *
 * 运行方式（工作线程，用 jsfile）：
 *     把本文件放到 /sdcard/silu/auto_chat.js
 *     在 silu 的 TCP 终端里执行：  jsfile /sdcard/silu/auto_chat.js
 *   停止：脚本管理器「运行中」点停止，或执行  js I.onTick(0)
 *
 * ⚠️ 使用前必须先在下面 CONFIG 里填好 DEEPSEEK_API_KEY（换成你自己的）。
 * ⚠️ 自动发言属于自动化行为，可能违反游戏 ToS / 有账号风险，后果自负。
 * ⚠️ 请先在游戏里用 jsfile 手动验证，确认没问题再考虑 autoload。
 * ============================================================================ */

(function () {
  'use strict';

  /* ==========================================================================
   * ① 配置区 —— 只需要改这一块
   * ========================================================================== */
  var CONFIG = {
    // ---- DeepSeek 密钥 / 接口 ----
    API_KEY: '',   // ← DeepSeek 密钥
    API_URL: 'https://api.deepseek.com/chat/completions',
    MODEL: 'deepseek-flash',                  // 官方当前模型名（也可用 deepseek-v4-pro）
    TEMPERATURE: 1.3,
    MAX_TOKENS: 200,                          // 单次回复上限（token）
    HTTP_TIMEOUT_MS: 20000,                   // 单次请求超时
    PROXY: '',                                // 传空串禁用坏代理（游戏内 libcurl 被设了无法解析的代理名）
    INSECURE: true,                           // 跳过 CA 校验（游戏内 libcurl 无可用 CA 证书）

    // ---- 触发规则 ----
    // REPLY_ALL = false：只有消息里出现 TRIGGER 才回复（推荐，避免刷屏）
    // REPLY_ALL = true ：任何人的任何新消息都回复（慎用，人多会刷屏/烧额度）
    REPLY_ALL: true,
    TRIGGER: '@ai',                           // 触发词，大小写不敏感；REPLY_ALL=true 时忽略

    // ---- 频率限制（防止刷屏） ----
    PER_USER_COOLDOWN_MS: 8000,               // 同一个玩家两次回复的最小间隔
    GLOBAL_COOLDOWN_MS: 2500,                 // 全局两条回复之间的最小间隔
    MAX_QUEUE: 8,                             // 待回复队列上限，超了丢最旧的

    // ---- 回复格式 ----
    MAX_REPLY_CHARS: 80,                      // 回复最多保留多少字（超了截断）
    PREFIX_NICK: false,                       // 回复前是否加「昵称: 」前缀（关=纯回复，不带“玩家123: ”）
    CONTEXT_LINES: 8,                         // 送给模型的最近聊天记录条数

    // ---- 角色设定（系统提示词）——想要什么风格的机器人就改这里 ----
    SYSTEM_PROMPT:
      '你是一个正在玩多人游戏的中文聊天机器人。' +
      '说话简短、口语化、有点幽默，像个真人玩家；' +
      '每次回复控制在 30 个字以内，不要用表情符号，' +
      '绝对不要说自己是 AI 或机器人，必要时礼貌搪塞；' +
      '只输出你要说的那一句话本身，不要加引号、不要加任何解释或前后缀。',

    // ---- 调试 ----
    SHOW_HUD: false,                          // true = 屏幕左上角显示运行状态
    VERBOSE: true                             // true = I.log 打印收发/报错详情
  };

  /* ==========================================================================
   * ② 运行时状态
   * ========================================================================== */
  var NAMES = {};            // senderId(number) -> 昵称
  var history = [];          // 最近聊天上下文 [{who, text}]
  var queue = [];            // 待回复任务 [{sid, nick, text}]
  var inflight = -1;         // 当前异步 HTTP 请求 id（-1 表示无）
  var inflightTask = null;   // 当前请求对应的任务
  var inflightAcc = [];      // 当前请求累计收到的字节
  var lastReplyGlobal = 0;   // 上次全局回复时间
  var lastReplyUser = {};    // 每个玩家上次回复时间
  var sendOk = 0, sendFail = 0, reqOk = 0, reqFail = 0;

  /* ==========================================================================
   * ③ 基础工具
   * ========================================================================== */
  function log() {
    if (!CONFIG.VERBOSE) return;
    var a = ['[auto_chat]'];
    for (var i = 0; i < arguments.length; i++) a.push(arguments[i]);
    try { I.log.apply(I, a); } catch (e) {}
  }

  // UTF-8 解码（number[] 或 Uint8Array 均可，按下标访问）
  function utf8Decode(b) {
    var s = '', i = 0, n = b.length, c, c2, c3, c4, cp;
    while (i < n) {
      c = b[i++] & 0xff;
      if (c < 0x80) { s += String.fromCharCode(c); }
      else if (c < 0xe0 && i < n) { c2 = b[i++] & 0xff; s += String.fromCharCode(((c & 0x1f) << 6) | (c2 & 0x3f)); }
      else if (c < 0xf0 && i + 1 < n) {
        c2 = b[i++] & 0xff; c3 = b[i++] & 0xff;
        s += String.fromCharCode(((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f));
      } else if (i + 2 < n) {
        c2 = b[i++] & 0xff; c3 = b[i++] & 0xff; c4 = b[i++] & 0xff;
        cp = ((c & 0x07) << 18) | ((c2 & 0x3f) << 12) | ((c3 & 0x3f) << 6) | (c4 & 0x3f);
        if (cp > 0xffff) { cp -= 0x10000; s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); }
        else { s += String.fromCharCode(cp); }
      }
    }
    return s;
  }

  // UTF-8 编码：字符串 -> number[]
  function utf8Encode(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {  // 代理对 → 合成码点
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          i++;
        }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  // varint 解析：返回 [值, 新位置]
  function readVarint(b, p) {
    var v = 0, s = 0, x;
    for (;;) {
      x = b[p++] & 255;
      v += (x & 0x7f) * Math.pow(2, s);
      if (!(x & 0x80)) break;
      s += 7;
    }
    return [v, p];
  }

  // 按字符数截断（尽量不把字切坏）
  function clampChars(str, max) {
    if (!str) return '';
    if (str.length <= max) return str;
    return str.slice(0, max);
  }

  /* ==========================================================================
   * ④ 发送聊天（raw_chat 便捷封装）
   * ========================================================================== */
  function sendChat(text) {
    if (!text) return -1;
    var bytes = utf8Encode(text);
    if (bytes.length > 480) {                  // 协议上限 480 字节
      // 按字节安全截断（避免半个多字节字符）
      var cut = 480;
      while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut--;
      bytes = bytes.slice(0, cut);
    }
    var p = I.alloc(bytes.length || 1);
    for (var i = 0; i < bytes.length; i++) I.writeU8(p + BigInt(i), bytes[i] & 255);
    var r = I.raw('raw_chat', [p, bytes.length]);
    I.free(p);
    return r;
  }

  /* ==========================================================================
   * ⑤ 接收聊天 + 昵称
   * ========================================================================== */
  // 成员信息 0x07D2：维护 id → 昵称
  function onMember(b) {
    try {
      for (var i = 4; i + 2 < b.length; i++) {
        if ((b[i] & 255) === 0x08) {
          var r = readVarint(b, i + 1), id = r[0], p = r[1];
          if ((b[p] & 255) === 0x12) {
            var q = readVarint(b, p + 1);
            NAMES[id] = utf8Decode2(b, q[1], q[0]);
          }
        }
      }
    } catch (e) {}
  }

  // 从字节数组区间解码（复用 utf8Decode 的连续读取逻辑）
  function utf8Decode2(b, off, len) {
    var sub = [];
    for (var k = 0; k < len; k++) sub.push(b[off + k] & 255);
    return utf8Decode(sub);
  }

  // 聊天 0x003C：解析 senderId + 文本，然后决定是否入队
  function onChat(b) {
    try {
      var p = 4;                               // 跳过 00 03 00 3c
      if ((b[p] & 255) !== 0x08) return;
      var r = readVarint(b, p + 1), sid = r[0]; p = r[1];
      if ((b[p] & 255) !== 0x12) return;
      var lr = readVarint(b, p + 1), len = lr[0]; p = lr[1];
      var text = utf8Decode2(b, p, len);
      if (!text) return;

      var nick = NAMES[sid] || ('玩家' + String(sid).slice(-6));
      log('收到聊天', nick, ':', text);

      // 记录到上下文
      history.push({ who: nick, text: text });
      if (history.length > 60) history.shift();

      // 是否要回复
      if (!shouldReply(sid, text)) return;

      // 去触发词，送给模型的是干净内容
      var clean = text;
      if (!CONFIG.REPLY_ALL && CONFIG.TRIGGER) {
        var re = new RegExp(CONFIG.TRIGGER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig');
        clean = text.replace(re, '').replace(/\s+/g, ' ').trim() || text;
      }

      enqueue({ sid: sid, nick: nick, text: clean });
    } catch (e) {
      log('onChat 解析异常', e);
    }
  }

  function shouldReply(sid, text) {
    var now = Date.now();
    // 触发词判定
    if (!CONFIG.REPLY_ALL) {
      if (!CONFIG.TRIGGER) return false;
      if (String(text).toLowerCase().indexOf(CONFIG.TRIGGER.toLowerCase()) < 0) return false;
    }
    // 冷却判定（入队时先粗判，真正发送时还会再判一次）
    if (now - lastReplyGlobal < CONFIG.GLOBAL_COOLDOWN_MS) return false;
    if (lastReplyUser[sid] && now - lastReplyUser[sid] < CONFIG.PER_USER_COOLDOWN_MS) return false;
    return true;
  }

  function enqueue(task) {
    if (queue.length >= CONFIG.MAX_QUEUE) queue.shift();  // 丢最旧
    queue.push(task);
    log('入队', task.nick, '队列', queue.length);
  }

  /* ==========================================================================
   * ⑥ 调用 DeepSeek（异步，不阻塞游戏线程）
   * ========================================================================== */
  function buildMessages(task) {
    var msgs = [{ role: 'system', content: CONFIG.SYSTEM_PROMPT }];
    // 最近上下文（去掉最后一条＝当前这条，避免重复）
    var ctxLines = [];
    var from = Math.max(0, history.length - 1 - CONFIG.CONTEXT_LINES);
    for (var i = from; i < history.length - 1; i++) {
      ctxLines.push(history[i].who + ': ' + history[i].text);
    }
    var user = '';
    if (ctxLines.length) user += '【最近的聊天记录】\n' + ctxLines.join('\n') + '\n\n';
    user += '请针对 ' + task.nick + ' 的这条消息回复一句话：\n"' + task.text + '"';
    msgs.push({ role: 'user', content: user });
    return msgs;
  }

  function startRequest(task) {
    if (typeof I.http === 'undefined' || I.http.available === false) {
      log('I.http 不可用（本次构建未编入 curl）');
      return false;
    }
    var body = JSON.stringify({
      model: CONFIG.MODEL,
      messages: buildMessages(task),
      temperature: CONFIG.TEMPERATURE,
      max_tokens: CONFIG.MAX_TOKENS,
      thinking: { type: 'disabled' },   // 关闭思考链：更快、更省，回复直接可发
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
    if (id < 0) { log('http.start 失败'); return false; }
    inflight = id;
    inflightTask = task;
    inflightAcc = [];
    log('请求 DeepSeek…', task.nick);
    return true;
  }

  function drain(id) {
    for (;;) {
      var r = I.http.read(id, 8192);
      if (!r || !r.data) break;
      var d = r.data;
      for (var i = 0; i < d.length; i++) inflightAcc.push(d[i] & 255);
      if (r.done || d.length === 0) break;
    }
  }

  function finishRequest() {
    var text = utf8Decode(inflightAcc);
    try {
      var obj = JSON.parse(text);
      var content = '';
      if (obj && obj.choices && obj.choices[0] && obj.choices[0].message) {
        content = obj.choices[0].message.content || '';
      } else if (obj && obj.error) {
        log('API 错误', JSON.stringify(obj.error));
        reqFail++;
        return;
      }
      content = String(content)
        .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, '')   // 去掉首尾引号空白
        .trim();
      if (!content) { log('模型回复为空'); return; }
      reqOk++;
      doSend(inflightTask, content);
    } catch (e) {
      log('响应解析失败', e, text.slice(0, 200));
      reqFail++;
    }
  }

  function doSend(task, content) {
    var reply = clampChars(content, CONFIG.MAX_REPLY_CHARS);
    var out = CONFIG.PREFIX_NICK ? (task.nick + ': ' + reply) : reply;
    var now = Date.now();
    // 发送前再判一次冷却（排队期间时间可能已变）
    if (now - lastReplyGlobal < CONFIG.GLOBAL_COOLDOWN_MS) {
      log('全局冷却中，跳过回复', task.nick);
      return;
    }
    var r = sendChat(out);
    if (r === 0) {
      sendOk++;
      lastReplyGlobal = now;
      lastReplyUser[task.sid] = now;
      history.push({ who: '我', text: reply });
      log('已回复', out);
    } else {
      sendFail++;
      log('发送失败 ret=' + r, out);
    }
  }

  /* ==========================================================================
   * ⑦ 每帧驱动
   * ========================================================================== */
  function tick() {
    var now = Date.now();

    // 1) 处理进行中的 HTTP 请求
    if (inflight >= 0) {
      var p = I.http.poll(inflight);
      if (p) {
        if (p.state === 'running') {
          if (p.buffered > 0) drain(inflight);
        } else {
          drain(inflight);                     // 读干剩余
          if (p.state === 'done' && (p.status === 200 || p.status === 0)) {
            finishRequest();
          } else {
            log('请求失败 state=' + p.state + ' status=' + p.status + ' err=' + p.error);
            reqFail++;
          }
          I.http.release(inflight);
          inflight = -1;
          inflightTask = null;
          inflightAcc = [];
        }
      }
    }

    // 2) 若空闲且有队列，发起下一个请求
    if (inflight < 0 && queue.length > 0 && now - lastReplyGlobal >= CONFIG.GLOBAL_COOLDOWN_MS) {
      var task = queue.shift();
      if (!startRequest(task)) {
        log('启动请求失败，丢弃该条');
      }
    }

    // 3) 可选 HUD
    if (CONFIG.SHOW_HUD) {
      var line = 'AI聊天 队列' + queue.length + ' 状态' + (inflight >= 0 ? '请求中' : '空闲') +
                 ' 成功' + sendOk + ' 失败' + sendFail;
      I.draw.text(20, 80, 16, 0, 255, 180, 255, line, true);
    }
  }

  /* ==========================================================================
   * ⑧ 初始化 / 注册
   * ========================================================================== */
  try { I.onTick(0); } catch (e) {}            // 热重载：先清旧回调
  try { I.net.onDown(null); } catch (e) {}     // 清当前作用域旧的下行监听

  if (!CONFIG.API_KEY || CONFIG.API_KEY.indexOf('在这里') >= 0) {
    log('⚠️ 还没填 API_KEY！请编辑本脚本 CONFIG.API_KEY 后重跑，否则无法回复。');
  }

  I.net.onDown(0x003C, onChat);   // 聊天
  I.net.onDown(0x07D2, onMember); // 成员昵称
  I.onTick(function () {
    try { tick(); } catch (e) { log('tick ERR', e); }
  });

  // 对外句柄，方便调试 / 手动停止
  globalThis.AUTOCHAT = {
    stop: function () { try { I.onTick(0); I.net.onDown(null); } catch (e) {} I.log('auto_chat 已停止'); },
    config: CONFIG,
    stats: function () { return { sendOk: sendOk, sendFail: sendFail, reqOk: reqOk, reqFail: reqFail, queue: queue.length }; },
    say: sendChat,
    // 自检：模拟一条消息走完整流程（会真实发一条聊天消息，前缀“自检”）
    test: function (text) { enqueue({ sid: -999, nick: '自检', text: text || '你好，自动聊天已就绪' }); return 'queued'; }
  };

  log('自动聊天脚本已加载 ✔  触发=' + (CONFIG.REPLY_ALL ? '所有人' : CONFIG.TRIGGER) + '  模型=' + CONFIG.MODEL);
})();


// ======================= 第 2 段：skip_ads.js（秒开镜） =======================
var __res = (function () {
    try {
        var k = I.findClass('GunShotSOConfig');
        var ck = I.findClass('UnityEngine.AnimationCurve');
        var cm = 0n, evm = 0n;

        function init() {
            if (!k) k = I.findClass('GunShotSOConfig');
            if (!k) return false;
            if (!ck) ck = I.findClass('UnityEngine.AnimationCurve');
            if (!ck) return false;
            if (!cm) cm = I.method(ck, 'Constant', 3);
            if (!evm) {
                var ms = I.methods(ck);
                for (var i = 0; i < ms.length; i++) if (ms[i].argc === 1 && ms[i].ret === 'System.Single') evm = ms[i].mi;
            }
            return cm && evm;
        }

        function scan() {
            var out = [];
            try {
                var rk = I.findClass('UnityEngine.Resources');
                var fmi = rk ? I.method(rk, 'FindObjectsOfTypeAll', 1) : 0n;
                if (fmi) {
                    var arr = I.call(fmi, 0, [I.typeOf(k)]);
                    if (arr) {
                        var n = I.readI32(arr + 0x18n);
                        for (var i = 0; i < n; i++) out.push(I.readPtr(arr + 0x20n + BigInt(i) * 8n));
                    }
                }
            } catch (e) { }
            return out;
        }

        function applyAll(objs) {
            var log = [];
            for (var i = 0; i < objs.length; i++) {
                var o = objs[i];
                var cv = I.readPtr(o + 160n);   // ADSFOVCurve
                if (!cv) continue;
                var adst = I.readF32(o + 152n); // ADSTime
                if (adst <= 0.02) continue;
                var v = I.call(evm, cv, [adst]);
                var ncv = I.call(cm, 0, [0, adst, v]);
                if (!ncv) continue;
                I.writePtr(o + 160n, ncv);
                I.writeF32(o + 152n, 0.01);
                log.push('#' + i + ' ADSTime ' + adst + '->0.01, 终值=' + v);
            }
            return log.join(' | ');
        }

        var objs = [];
        if (init()) objs = scan();
        var first = applyAll(objs);

        var tick = 0;
        I.onTick(function () {
            tick++;
            if (tick % 120 !== 0) return;
            try {
                if (tick % 600 === 0) { if (init()) objs = scan(); }
                applyAll(objs);
            } catch (e) { }
        });

        if (first) return '已跳过开镜过程: ' + first + ' (已挂 onTick)';
        return '暂未找到带 ADSFOVCurve 的 GunShotSOConfig 实例，已挂 onTick 等待进入有枪场景';
    } catch (e) { return 'ERR ' + e; }
})();
I.log(__res);


// ======================= 第 3 段：no_sniper_sway.js（去晃动） =======================
var __res = (function () {
    try {
        var k = I.findClass('GunMoveSwaySOConfig');
        var offX = -1, offY = -1;

        function init() {
            if (!k) k = I.findClass('GunMoveSwaySOConfig');
            if (!k) return false;
            if (offX < 0) { offX = I.off(k, 'AmpX'); offY = I.off(k, 'AmpY'); }
            return offX >= 0 && offY >= 0;
        }

        function scan() {
            var out = [];
            try {
                var rk = I.findClass('UnityEngine.Resources');
                var mi = rk ? I.method(rk, 'FindObjectsOfTypeAll', 1) : 0n;
                if (mi) {
                    var arr = I.call(mi, 0, [I.typeOf(k)]);
                    if (arr) {
                        var n = I.readI32(arr + 0x18n);
                        for (var i = 0; i < n; i++) out.push(I.readPtr(arr + 0x20n + BigInt(i) * 8n));
                    }
                }
            } catch (e) { }
            if (!out.length) { var o = I.findObjectOfType(k); if (o) out.push(o); }
            return out;
        }

        var objs = [];
        if (init()) objs = scan();

        function apply(objs) {
            var log = [];
            for (var i = 0; i < objs.length; i++) {
                var o = objs[i];
                log.push('#' + i + ' AmpX ' + I.readF32(o + BigInt(offX)) + '->0, AmpY ' + I.readF32(o + BigInt(offY)) + '->0');
                I.writeF32(o + BigInt(offX), 0);
                I.writeF32(o + BigInt(offY), 0);
            }
            return log.join(' | ');
        }

        var first = objs.length ? apply(objs) : '';

        var tick = 0;
        I.onTick(function () {
            tick++;
            if (tick % 120 !== 0) return;
            try {
                if (tick % 600 === 0) { if (init()) objs = scan(); }
                for (var i = 0; i < objs.length; i++) {
                    var o = objs[i];
                    if (I.readF32(o + BigInt(offX)) !== 0) I.writeF32(o + BigInt(offX), 0);
                    if (I.readF32(o + BigInt(offY)) !== 0) I.writeF32(o + BigInt(offY), 0);
                }
            } catch (e) { }
        });

        if (first) return '已去掉狙击枪镜头摇晃: ' + first + ' (共 ' + objs.length + ' 个配置, 已挂 onTick)';
        return '暂未找到 GunMoveSwaySOConfig 实例，已挂 onTick 等待进入有枪场景';
    } catch (e) { return 'ERR ' + e; }
})();
I.log(__res);
