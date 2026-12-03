// ============================================================
// insight.js — 洞知模拟器页面逻辑
// 左手排轴（用户自己决定何时放什么技能），右手结算：
//   引擎按编排轴确定性结算（除暴击期望外无任何随机——判定改为轴上
//   「判中」标记，命中与否由玩家声明，不插队、不做概率枚举），
//   输出唯一执行序列的各角色伤害；结果区常驻「每一下伤害构成」卡片
//   逐击展示各系数（攻防项 × 克制 × 创伤面 × 洞知面 × 暴击期望 ×
//   最终减免）与主段 / 稳态段 / 期望伤害；逐段明细按完整伤害公式展示
//   过程与来源拆分。
// 排轴便捷性：
//   · 点击步骤可「选中」（插到其后），◉ 按钮选中（插到其前）
//   · 每步支持 上移 / 下移 / 复制 / 删除；撤销按钮 + Ctrl+Z
//   · 击毁 / 黑森林步骤可切换「判中」标记（标记 = 该次判定命中，37 得层）
//   · 改轴 / 改设置后结果区自动重新结算，预演与结果永远一致
// ============================================================
"use strict";

(function () {
  const S = window.InsightSim;
  const CHARS = S.CHARS;
  const ACTIONS = S.ACTIONS;
  const JUDGE_PAIR = S.JUDGE_PAIR;
  const SAVE_KEY = 'insight-cfg-v4';
  const MAX_SEQ = 500;         // 技能轴长度上限：超出会被截断（引擎枚举递归深度随轴长增长，超长轴会栈溢出）

  /* 示例轴 = 页面默认轴 = 实测模板轴（三角色完整阵容的实测排布） */
  const DEMO_SEQ = ['pes', 'hong', 'c37', 'hong', 'c37', 'hong', 'hong', 'hong', 'c37', 'pes', 'hong', 'c37'];

  /* 默认配置 = 实测模板值（三角色完整阵容实测对照：打开页面即可复现实测数值） */
  function defaultCfg() {
    return {
      points: 10,
      pesStacks: 8,                   // 8 层档队列（+10% 创伤加成 / +7.5% 穿透）
      kappa: 30,                      // 克制伤害 +30%（属性克制）
      passiveReduce: 40,              // 37 被动：敌方受创减免降低 40%
      passiveInsightReduce: 40,       // 37 被动：敌方洞知受创减免降低 40%
      enablePermGrowths: true,        // 「行动 5/7 次永久加成」实测存在，默认启用
      permChannel: 'insight',         // 永久加成生效通道：洞知创伤加成（实测反推）
      pesInsightBuff: 12,             // 佩施塔心相：施放后（含当次）全队洞知创伤 +12（不可叠加）
      c37Aoe: true,                   // 37 归谬为群体攻击
      pesAoe: true,                   // 佩施塔黑森林为群体攻击（实测明示）
      pesSelfQueueFace: 30,           // 佩施塔自身施放创伤面独立值 +30（实测反推；穿透仍取队列档位值）
      terminateChaseSeparate: false,  // 终结技追伤并入主段（截图口径）
      skill: {
        c37Base: 800, hongBase: 900, hongTripleBase: 2000,
        hongCrit: 60, hongTripleCrit: 80,
        termBase: 3000, termCrit: 100, termChase: 150, benRate: 40,
      },
      stats: {
        c37:  { atk: 2326, critRate: 100, critDmg: 237.8, bonus: 20.5, critHeart: 12, critPassive: 15, dealtChar: 0, dealtHeart: 0, insightStack: 0, insightBonus: 40 },
        hong: { atk: 2327, critRate: 100, critDmg: 199.5, bonus: 26, critHeart: 0, critPassive: 0, dealtChar: 8, dealtHeart: 16, insightStack: 6, insightBonus: 40 },
        pes:  { atk: 1538, critRate: 100, critDmg: 155.1, bonus: 9, critHeart: 0, critPassive: 0, dealtChar: 0, dealtHeart: 0, insightStack: 0, insightBonus: 0 },
      },
      enemy: { def: 1200, defM: 1300, reduce: 50, insightReduce: 40, critDef: 30, aoeReduce: 50, finalReduce: 30 },
      seq: DEMO_SEQ.slice(),
    };
  }

  /* 引擎消费的角色数值：面板 + 各来源（心相/被动）合并 */
  function engineStats(id) {
    const s = cfg.stats[id];
    return {
      atk: s.atk,
      critRate: s.critRate,
      critDmg: s.critDmg + s.critHeart + s.critPassive,
      bonus: s.bonus + s.dealtChar + s.dealtHeart,
      insightBonus: s.insightBonus,
      insightStack: s.insightStack,
    };
  }

  const cfg = defaultCfg();
  const smoothScroll = !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);   // 动效敏感用户降级为瞬时滚动
  const clampAtk = (v) => Math.min(1e9, Math.max(0, v));            // 上限防有限大数溢出显示 ∞
  const clampBonus = (v) => Math.min(1e4, Math.max(0, v));
  const clampRate = (v) => Math.min(100, Math.max(0, v));
  const clampRateX = (v) => Math.min(1e5, Math.max(0, v));   // 技能倍率 / 暴伤提升等大数值百分比（默认 800~3000，上限须远超默认值）
  const clampCritDmg = (v) => Math.min(1000, Math.max(0, v));       // 暴击创伤面板值：基础 180，上限宽松面板界
  const clampDef = (v) => Math.min(1e9, Math.max(0, v));

  let undoStack = [];          // seq 快照栈：撤销用（仅覆盖技能轴操作，不覆盖数值面板改动）
  let redoStack = [];          // 被撤销的 seq 快照：重做用
  const fieldRestore = new Map();  // input id → {obj, key, def}：数值面板没有撤销，双击字段标签可恢复该字段模板默认值
  function registerRestore(el, obj, key, def) {
    if (el && el.id) fieldRestore.set(el.id, { obj, key, def });
  }
  let selectedIdx = -1;        // 当前选中的步骤下标
  let selectedMode = 'after';  // 锚点模式：after = 插到选中步之后（点击步骤 / 自动选中）；before = 插到其之前（◉ 按钮）
  let focusFollow = null;      // ▲▼ 移动后焦点应跟随到的目标 {i, act}（下标为交换后的新位置）
  let kbdFocusRestore = false; // 仅键盘触发的操作才恢复重建前的焦点：鼠标点击的隐形焦点恢复会让 Enter 在相邻步骤上重复危险操作
  let statusTimer = 0;         // 结果播报去抖定时器
  let openChipBtns = new Set(); // 窄屏展开过「⋯」操作按钮的步骤下标：重建轴区后保持展开态
  let detailOpen = false;      // 最可能路径明细展开状态（自动刷新后保持）
  let seqDetailKey = null;     // 当前展开的「序列明细」所对应序列的文本标识（自动刷新后按文本找回，轴改动后失效）

  /* ---------- 本地存取（逐字段校验，坏档回退默认） ---------- */
  const clampPoints = (v) => {          // 非法输入（含清空、0、越界）统一收敛到边界语义
    const n = Number(v);
    return Math.min(10, Math.max(6, Math.round(Number.isFinite(n) ? n : 6)));
  };

  function loadSaved() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); }
    catch (e) { saved = null; }
    if (!saved || typeof saved !== 'object') return;
    applySaved(saved);
  }

  /* 字段级校验应用一份配置（本地存档 / 导入文件共用）；坏档只跳过对应字段，不整体拒绝 */
  function applySaved(saved) {
    if (Array.isArray(saved.seq)) cfg.seq = saved.seq.filter(t => ACTIONS[t]).slice(0, MAX_SEQ);   // 未知类型剔除 + 长度截断，允许空轴
    if (saved.points !== undefined) cfg.points = clampPoints(saved.points);
    if (Number(saved.pesStacks) >= 8) cfg.pesStacks = 8;
    else if (Number(saved.pesStacks) >= 6) cfg.pesStacks = 6;
    for (const [src, obj, keys, clamp] of [
      [saved, cfg, ['kappa', 'passiveReduce', 'passiveInsightReduce'], clampRate],
      [saved, cfg, ['pesInsightBuff', 'pesSelfQueueFace'], clampBonus],
      [saved.enemy || {}, cfg.enemy, ['def', 'defM'], clampDef],
      [saved.enemy || {}, cfg.enemy, ['reduce', 'insightReduce', 'critDef', 'aoeReduce', 'finalReduce'], clampRate],
      [saved.skill || {}, cfg.skill, Object.keys(cfg.skill), clampRateX],
    ]) {
      for (const k of keys) {
        const v = Number(src[k]);
        if (Number.isFinite(v)) obj[k] = clamp(v);
      }
    }
    if (saved.enablePermGrowths !== undefined) cfg.enablePermGrowths = !!saved.enablePermGrowths;
    if (saved.permChannel === 'face' || saved.permChannel === 'insight') cfg.permChannel = saved.permChannel;
    if (saved.c37Aoe !== undefined) cfg.c37Aoe = !!saved.c37Aoe;
    if (saved.pesAoe !== undefined) cfg.pesAoe = !!saved.pesAoe;
    if (saved.terminateChaseSeparate !== undefined) cfg.terminateChaseSeparate = !!saved.terminateChaseSeparate;
    const STAT_KEYS = { atk: clampAtk, critRate: clampRate, critDmg: clampCritDmg, bonus: clampBonus, critHeart: clampBonus, critPassive: clampBonus, dealtChar: clampBonus, dealtHeart: clampBonus, insightStack: clampBonus, insightBonus: clampBonus };
    if (saved.stats && typeof saved.stats === 'object') {
      for (const id of Object.keys(cfg.stats)) {
        const s = saved.stats[id];
        if (!s || typeof s !== 'object') continue;
        for (const k of Object.keys(STAT_KEYS)) {
          const v = Number(s[k]);
          if (Number.isFinite(v)) cfg.stats[id][k] = STAT_KEYS[k](v);   // isFinite 守护：防坏档带 Infinity 进引擎
        }
      }
    }
  }

  function save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(cfg)); } catch (e) { /* 存满则忽略 */ }
  }

  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('zh-CN');
  const fmtPct = (p) => (p * 100).toFixed(p > 0.01 ? 2 : 4) + '%';
  const fmtNum = (n) => String(Math.round(n * 100) / 100);   // 过程算式用：最多两位小数、去尾零
  // 因子 / 下限原值用：4 位小数 + 千分位——两卡（每一下伤害构成 / 逐段明细）共用同一精度，并排验算不出现两个数
  const fmtX = (n) => {
    const s = String(Math.round(n * 10000) / 10000);
    const dot = s.indexOf('.');
    const intPart = dot < 0 ? s : s.slice(0, dot);
    const decPart = dot < 0 ? '' : s.slice(dot);
    return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + decPart;
  };

  /* 状态播报：双通道写入——侧栏内 #restoreNotice（无 role，仅就地视觉提示；触发点旁立即可见）+
     轴区 #shareNotice（role=status，读屏播报的唯一来源，避免侧栏展开时同一消息被连播两遍） */
  /* 悬浮提示视口上缘裁切守卫：锚点贴近视口顶时 bottom:calc(100%+N) 定位会落在负坐标区（反馈丢失）——翻到锚点下方。
     存活期内借 window scroll 复查（提示显示期间用户滚动也会改变裁切状态）；集合自动清理已摘除的节点 */
  const liveFloaters = new Set();
  const checkFloaters = () => {
    for (const el of liveFloaters) {
      if (!el.isConnected) { liveFloaters.delete(el); continue; }
      const r = el.getBoundingClientRect();
      if (r.height > 0) el.classList.toggle('float-below', r.top < 0);
    }
  };
  window.addEventListener('scroll', checkFloaters, { passive: true });
  function flipIfClipped(el) {
    liveFloaters.add(el);
    requestAnimationFrame(checkFloaters);
  }
  /* 字段级就地提示条（与双击恢复默认的 .restore-tip 同款）：锚在被改字段的 .field 上。
     越界收敛 / 无效输入时侧栏顶部通知可能在折叠块深处的一屏之外，红框闪烁不带原因——就地给出「被改成了什么」；
     读屏走 srLive（srOnly），避免通知条与就地条两份可视反馈竞争 */
  function fieldTip(el, msg) {
    const field = el.closest && el.closest('.field');
    if (!field) return;
    let tip = field.querySelector('.restore-tip');
    if (!tip) {
      tip = document.createElement('span');
      tip.className = 'restore-tip';
      field.appendChild(tip);
    }
    tip.textContent = msg;
    clearTimeout(tip._t);
    tip._t = setTimeout(() => { if (tip.parentNode) tip.parentNode.removeChild(tip); }, 1500);
  }
  function announce(msg, scope, srOnly) {
    // 覆盖性操作的结果确认（导入 / 载入 / 存方案）含数字、需要时间读完：停留 4.5s；短回显（恢复默认 / 越界收敛）保持 1.5s
    const delay = /^(导入成功|已载入方案|已存为对比方案|已恢复自动开合|已清除本次开合记忆)/.test(msg) ? 4500 : 1500;
    if (srOnly) {
      // 就地可视提示已由调用方显示（如双击恢复默认的 .restore-tip）：只走隐藏读屏通道，避免两句同义金色提示同屏竞争
      const sr = $('srLive');
      if (sr) {
        if (sr.textContent === msg) { sr.textContent = ''; requestAnimationFrame(() => { sr.textContent = msg; }); }   // 连续同文播报：先清再写产生变更，读屏不静默
        else sr.textContent = msg;
        clearTimeout(sr._t);
        sr._t = setTimeout(() => { sr.textContent = ''; }, delay);
      }
    } else {
      // 按触发点归属分流：侧栏操作只写 restoreNotice、轴区操作只写 shareNotice——侧栏展开时同一句不在两处同屏重复
      const ids = scope === 'sidebar' ? ['restoreNotice'] : scope === 'axis' ? ['shareNotice'] : ['restoreNotice', 'shareNotice'];
      for (const id of ids) {
        const el = $(id);
        if (!el) continue;
        if (el.textContent === msg) { el.textContent = ''; requestAnimationFrame(() => { el.textContent = msg; }); }   // 延迟窗口内同文重播：先清再写产生变更，读屏不静默
        else el.textContent = msg;
        clearTimeout(el._t);
        el._t = setTimeout(() => { el.textContent = ''; }, delay);
        flipIfClipped(el);
      }
    }
    // 侧栏默认收起（restoreNotice 不可见）、对比表又在页面下方（shareNotice 两屏开外）：
    // 存方案成功必须在触发点（工具栏按钮旁）就地给出可见反馈；提示本身可点击，一键滚到对比表
    if (/^已存为对比方案/.test(msg)) {
      const anchor = $('saveCompare');
      if (anchor && anchor.parentNode) {
        let tip = document.getElementById('cmpSaveTip');
        if (!tip) {
          tip = document.createElement('button');
          tip.type = 'button';
          tip.id = 'cmpSaveTip';
          tip.className = 'cmp-save-tip';
          tip.title = '点击滚动到下方对比方案表';
          anchor.insertAdjacentElement('afterend', tip);
        }
        tip.textContent = '✔ 已存入对比表——点此查看';
        flipIfClipped(tip);
        const focusCmpLanding = () => {                     // 读屏 / 键盘上下文随视口走到对比表，而非留在顶部工具栏
          const cb = $('compareBox');                       // 聚焦盒顶（滚动落点处）：聚焦下方 p.hint 常落在视口外
          if (cb) { cb.setAttribute('tabindex', '-1'); cb.focus({ preventScroll: true }); }
        };
        tip.onclick = () => {
          const cb = $('compareBox');
          if (!cb) return;
          // 滚动偏移按断点与吸顶摘要条实际高度同口径（宽 72 / 中间档 100 / 窄屏 124）：落点不被吸附的摘要条压住
          const mqNarrow = window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
          const mqMid = window.matchMedia && window.matchMedia('(max-width: 1180px)').matches;
          const off = mqNarrow ? 124 : mqMid ? 100 : 72;
          const top = cb.getBoundingClientRect().top + window.pageYOffset - off;
          window.scrollTo({ top: Math.max(0, top), behavior: smoothScroll ? 'smooth' : 'auto' });
          focusCmpLanding();
        };
        clearTimeout(tip._t);
        tip._t = setTimeout(() => {
          if (document.activeElement === tip) {           // 键盘用户正聚焦提示时摘除会掉焦点：落到对比表（与滚动方向一致）
            focusCmpLanding();
            if (document.activeElement === tip) {
              const anchor2 = $('saveCompare');
              if (anchor2) anchor2.focus();
            }
          }
          if (tip.parentNode) tip.parentNode.removeChild(tip);   // 摘除节点而非清空文字：不留空壳按钮（可聚焦且无可达名称）
        }, 6000);
      }
    }
  }

  /* ---------- 对比方案：不同入场设置 / 不同技能轴的伤害并排对比 ----------
     方案 = 入场设置 + 技能轴的完整快照（localStorage 持久化，最多 6 组）：
     同一技能轴存「改设置前 / 后」即可比设置；同一设置存「改轴前 / 后」即可比轴 */
  const CMP_KEY = 'insight-compare-v1';
  const compareCache = new Map();        // cfgJSON → 结算摘要（方案快照不可变，缓存安全）
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function loadCompareList() {
    try { const a = JSON.parse(localStorage.getItem(CMP_KEY) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveCompareList(list) {
    try { localStorage.setItem(CMP_KEY, JSON.stringify(list)); } catch (e) { /* 存满则忽略 */ }
  }
  function engineStatsOf(c, id) {        // 引擎消费的角色数值（与 engineStats 同口径，但作用于任意快照）
    const s = (c.stats && c.stats[id]) || {};
    const num = (k) => (Number.isFinite(Number(s[k])) ? Number(s[k]) : 0);
    return { atk: num('atk'), critRate: num('critRate'), critDmg: num('critDmg') + num('critHeart') + num('critPassive'), bonus: num('bonus') + num('dealtChar') + num('dealtHeart'), insightBonus: num('insightBonus'), insightStack: num('insightStack') };
  }
  function schemeResult(c) {
    const key = JSON.stringify(c);
    if (compareCache.has(key)) return compareCache.get(key);
    let res;
    try {
      const en = S.enumerate({
        points: c.points, pesStacks: c.pesStacks, seq: c.seq,
        kappa: c.kappa, passiveReduce: c.passiveReduce, passiveInsightReduce: c.passiveInsightReduce,
        enablePermGrowths: c.enablePermGrowths, permChannel: c.permChannel, pesInsightBuff: c.pesInsightBuff,
        c37Aoe: c.c37Aoe, pesAoe: c.pesAoe, pesSelfQueueFace: c.pesSelfQueueFace,
        terminateChaseSeparate: c.terminateChaseSeparate, skill: c.skill,
        stats: { c37: engineStatsOf(c, 'c37'), hong: engineStatsOf(c, 'hong'), pes: engineStatsOf(c, 'pes') },
        enemy: c.enemy,
      });
      const modal = en.sequences[0];
      res = { ok: true, total: en.totalExpected, charExpected: en.charExpected, seqCount: en.sequences.length };
    } catch (err) { res = { ok: false }; }
    compareCache.set(key, res);
    return res;
  }
  let lastCompareSig = null;             // 上次渲染的签名：方案集合 + ＝当前标记。无变化时跳过重建，避免打断悬停 / 点击 / 键盘焦点
  function renderCompare(force) {
    const box = $('compareBox');
    if (!box) return;
    const schemes = loadCompareList();
    const sig = schemes.map((s) => s.id).join(',');
    if (!force && sig === lastCompareSig) {
      // 方案集合未变：唯一可能变化的是「＝当前」标记（当前 cfg 与某方案一致）——就地增删徽标，不重建 innerHTML
      // （重建会打断行悬停与 mousedown→click 之间的「载入 / 删除」点击，正是轴区 / 结果区用跳过重建消除的竞态）
      const byId = new Map(schemes.map((s) => [s.id, s]));
      for (const tr of box.querySelectorAll('tbody tr')) {
        const btn = tr.querySelector('button[data-cmp-load]');
        const s = btn && byId.get(btn.getAttribute('data-cmp-load'));
        const th = tr.querySelector('th[scope="row"]');
        if (!th) continue;
        const cur = th.querySelector('.cmp-cur');
        const want = s && JSON.stringify(s.cfg) === JSON.stringify(cfg);
        if (want && !cur) {
          const span = document.createElement('span');
          span.className = 'cmp-cur';
          span.textContent = '＝当前';
          const sub = th.querySelector('.cmp-sub');
          th.insertBefore(span, sub);   // 与整表渲染模板同落点（名字后、块级摘要行前）：两条路径徽标位置一致
        } else if (!want && cur) cur.remove();
      }
      return;
    }
    lastCompareSig = sig;
    // 焦点救援：重建前记录聚焦中的方案按钮，重建后找回
    const prevCmpBtn = (() => {
      const el = document.activeElement;
      const b = el && el.closest && el.closest('button[data-cmp-load], button[data-cmp-del]');
      if (!b || !box.contains(b)) return null;
      return b.getAttribute('data-cmp-load') ? 'L' + b.getAttribute('data-cmp-load') : 'D' + b.getAttribute('data-cmp-del');
    })();
    // 焦点在键盘钩子增强的表容器上（←→ 横滚中）：重建后找回容器并还原横向滚动位置
    const prevCmpScroll = (() => {
      const el = document.activeElement;
      if (!el || !el.classList || !box.contains(el) || !el.classList.contains('cmp-scroll') || !el.hasAttribute('tabindex')) return null;
      return el.scrollLeft;
    })();
    if (!schemes.length) {
      box.innerHTML = '<p class="hint">还没有对比方案——调好一组数值 / 技能轴后点上方「＋ 存为对比方案」保存，可存多组并排对比：同一技能轴换不同入场设置（比设置），或同一设置换不同技能轴（比轴）。点「载入」可把方案恢复到编辑器继续修改。</p>';
      if (prevCmpBtn !== null || prevCmpScroll !== null) {   // 删除最后一个方案：表容器早退分支同样施救，焦点不静默掉 body
        const hint = box.querySelector('p.hint');
        if (hint) { hint.setAttribute('tabindex', '-1'); hint.focus(); }
      }
      return;
    }
    const rows = schemes.slice().sort((a, b) => a.ts - b.ts).map((s) => {
      const r = schemeResult(s.cfg);
      const isCurrent = JSON.stringify(s.cfg) === JSON.stringify(cfg);
      const c = s.cfg;
      const sum = '点' + c.points + ' · 佩' + (Number(c.pesStacks) >= 8 ? 8 : 6) + '层档 · 轴' + (Array.isArray(c.seq) ? c.seq.length : 0) + '步 · ' + (c.c37Aoe ? '归谬群体' : '归谬单体') + (c.enablePermGrowths ? ' · 永久加成开' : '');
      return '<tr><th scope="row">' + escapeHtml(s.name) + (isCurrent ? ' <span class="cmp-cur">＝当前</span>' : '') + '<span class="cmp-sub">' + escapeHtml(sum) + '</span></th>' +
        '<td>' + (r.ok ? '<b>' + fmt(r.total) + '</b>' : '<span class="hint">结算出错</span>') + '</td>' +
        '<td>' + (r.ok ? fmt(r.charExpected.hong) : '—') + '</td>' +
        '<td>' + (r.ok ? fmt(r.charExpected.c37) : '—') + '</td>' +
        '<td>' + (r.ok ? fmt(r.charExpected.pes) : '—') + '</td>' +
        '<td>' + (r.ok ? r.seqCount + ' 种' : '—') + '</td>' +
        '<td class="cmp-actions"><button class="mini-btn" data-cmp-load="' + s.id + '" title="把该方案恢复到上方编辑器（覆盖当前数值与技能轴，需确认）">载入</button> ' +
        '<button class="mini-btn danger" data-cmp-del="' + s.id + '" title="删除该方案（不可恢复）">删除</button></td></tr>';
    }).join('');
    box.innerHTML = '<div class="cmp-scroll"><table class="cmp-table"><thead><tr><th scope="col">方案</th><th scope="col">期望合计</th><th scope="col">红弩箭SP</th><th scope="col">37</th><th scope="col">佩施塔</th><th scope="col">序列数</th><th scope="col" class="cmp-actions">操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="hint">方案 = 入场设置 + 技能轴的完整快照：改设置前后各存一个即可比设置，改轴前后各存一个即可比轴；点「载入」恢复到编辑器继续调整。</p>';
    for (const b of box.querySelectorAll('button[data-cmp-load]')) {
      b.addEventListener('click', () => loadCompare(b.getAttribute('data-cmp-load')));
    }
    for (const b of box.querySelectorAll('button[data-cmp-del]')) {
      b.addEventListener('click', () => delCompare(b.getAttribute('data-cmp-del')));
    }
    // 键盘焦点救援
    if (prevCmpBtn === null && prevCmpScroll !== null) {
      const sc = box.querySelector('.cmp-scroll[tabindex]');
      if (sc) { sc.focus({ preventScroll: true }); sc.scrollLeft = prevCmpScroll; }
      else {
        const hint = box.querySelector('p.hint');
        if (hint) { hint.setAttribute('tabindex', '-1'); hint.focus(); }
      }
    }
    if (prevCmpBtn) {
      const b = box.querySelector(prevCmpBtn[0] === 'L' ? 'button[data-cmp-load="' + prevCmpBtn.slice(1) + '"]' : 'button[data-cmp-del="' + prevCmpBtn.slice(1) + '"]');
      if (b) b.focus();
      else {
        // 删除后原按钮必然不存在：逐级回退（剩余方案任一按钮 → 空表说明文字 → 保持原状），焦点不静默掉 body
        const anyBtn = box.querySelector('button[data-cmp-load], button[data-cmp-del]');
        if (anyBtn) anyBtn.focus();
        else {
          const hint = box.querySelector('p.hint');
          if (hint) { hint.setAttribute('tabindex', '-1'); hint.focus(); }
        }
      }
    }
  }
  function saveCompare() {
    const list = loadCompareList();
    // 默认名避开重复：取既有「方案 N」的最大序号 +1
    let maxN = 0;
    for (const s of list) { const m = /方案\s*(\d+)/.exec(s.name); if (m) maxN = Math.max(maxN, Number(m[1])); }
    const defName = '方案 ' + (maxN + 1);
    if (list.length >= 6) {                    // 上限 6 组：淘汰最早方案前必须确认（不可恢复）
      if (!window.confirm('对比方案最多保留 6 组，保存将删除最早的「' + list[0].name + '」（不可恢复）。确定继续？')) return;
    }
    const name = window.prompt('方案名称（用于对比表中识别，最多 30 字，超出会被截断）：', defName);
    if (name === null) return;
    const trimmed = (name.trim() || defName).slice(0, 30);
    list.push({ id: Date.now() + '-' + Math.floor(Math.random() * 10000), name: trimmed, cfg: JSON.parse(JSON.stringify(cfg)), ts: Date.now() });
    while (list.length > 6) list.shift();
    saveCompareList(list);
    announce('已存为对比方案：' + trimmed, 'axis');
    renderCompare(true);
  }
  function loadCompare(id) {
    const s = loadCompareList().find((x) => x.id === id);
    if (!s) return;
    if (JSON.stringify(s.cfg) === JSON.stringify(cfg)) { announce('「' + s.name + '」就是当前配置，无需载入', 'axis'); return; }
    if (!window.confirm('载入方案「' + s.name + '」将覆盖当前全部数值与技能轴（无法撤销），确定继续？')) return;
    applySaved(JSON.parse(JSON.stringify(s.cfg)));
    undoStack = []; redoStack = [];
    selectedIdx = -1; selectedMode = 'after';   // 覆盖性入口 = 干净替换：旧轴的插入锚点不带入新轴
    syncForm();
    changed();
    announce('已载入方案：' + s.name, 'axis');   // shareNotice 紧邻对比表，就地可见；不再另插提示条（避免同屏重复与表格跳动）
  }
  function delCompare(id) {
    const s = loadCompareList().find((x) => x.id === id);
    if (!s) return;
    if (!window.confirm('删除方案「' + s.name + '」？（不可恢复）')) return;
    saveCompareList(loadCompareList().filter((x) => x.id !== id));
    renderCompare();
    announce('已删除方案：' + s.name, 'axis');
  }

  /* ---------- 免文件的配置分享：复制 / 粘贴文本 ---------- */
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* 忽略 */ }
    document.body.removeChild(ta);
    if (ok) done();
    else window.prompt('复制失败，请手动全选复制以下配置文本：', text);
  }
  function copyConfigText() {
    const text = JSON.stringify(cfg);
    const done = () => announce('配置文本已复制，聊天窗口直接粘贴即可分享给他人', 'axis');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    else fallbackCopy(text, done);
  }
  function applyImportedText(raw, scope) {
    let saved;
    try {
      saved = JSON.parse(String(raw).replace(/[​﻿]/g, ''));   // 剔除聊天工具可能夹带的零宽字符（U+200B / U+FEFF），减少「明明有效却报无效」
      if (!saved || typeof saved !== 'object') throw new Error('not an object');
    } catch (e) {
      alert('导入失败：文本不是有效的配置 JSON。若内容来自导出的多行 JSON 文件（或粘贴后被截断），请改用「导入配置（JSON 文件）」，或重新完整复制后再粘贴。');
      return;
    }
    // 按最小类型校验计数：applySaved 内部会按类型跳过非法字段，计数口径与实际应用保持一致
    const present = CFG_KEYS.filter((k) => {
      const v = saved[k];
      if (v === undefined) return false;
      if (k === 'seq') return Array.isArray(v);
      if (k === 'stats' || k === 'enemy' || k === 'skill') return !!v && typeof v === 'object' && !Array.isArray(v);
      return true;
    });
    if (!present.length) {
      alert('导入失败：该文本不含任何可识别的配置内容。请确认复制的是本工具的配置文本（可点「复制配置文本」重新复制，或改用「导入配置（JSON 文件）」）。');
      return;
    }
    if (!confirmOverwrite('导入将覆盖文本中包含的 ' + present.length + ' 类字段（技能轴如包含则整体替换），未包含的字段保持当前值；无法撤销，确定继续？')) return;
    applySaved(saved);
    if (Array.isArray(saved.seq)) {     // 轴确被整体替换才清撤销栈 / 锚点：纯数值导入原轴未动，保留「删错步可撤回」
      undoStack = []; redoStack = [];   // 与确认文案「无法撤销」一致，避免「旧轴 + 新数值」混合态
      selectedIdx = -1; selectedMode = 'after';
    }
    syncForm();
    changed();
    const steps = Array.isArray(saved.seq) ? saved.seq.filter((t) => ACTIONS[t]).length : null;
    const truncNote = steps !== null && steps > MAX_SEQ ? '（超过 ' + MAX_SEQ + ' 步上限，已截断）' : '';
    announce('导入成功：' + present.length + ' 类字段' + (steps !== null ? ' · 轴 ' + Math.min(steps, MAX_SEQ) + ' 步' : '') + (truncNote || ''), scope);   // 单行短句：通知条叠印面积最小
  }
  function pasteConfigText() {
    // 优先直读剪贴板（本地/受信上下文多数浏览器可用）：复制 → 一键导入，免去 prompt 单行小框贴大段 JSON
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then((text) => {
        if (text && text.trim()) {
          // 先验：剪贴板内容不是配置文本（能 parse 成 JSON 但不含任何配置字段、或根本非 JSON——复制后又被覆盖是常见状态）
          // 都给语境化出路 + 同流程内手动粘贴补救，不让任何失败分支死在笼统 alert
          let ok = false;
          try {
            const v = JSON.parse(String(text).replace(/[​﻿]/g, ''));
            ok = !!v && typeof v === 'object' && !Array.isArray(v) && CFG_KEYS.some(k => v[k] !== undefined);
          } catch (e) { /* 非 JSON */ }
          if (ok) {
            applyImportedText(text, 'axis');
          } else {
            alert('剪贴板当前内容不是配置文本——请先复制配置文本（点「复制配置文本」，或复制对方发来的那段）后再试，或在下一步手动粘贴。');
            const raw = window.prompt('手动粘贴配置文本（JSON；注意：单行输入只保留首行，多行文本请改用「导入配置（JSON 文件）」）：');
            if (raw !== null) applyImportedText(raw, 'axis');
          }
        } else {
          // 空 / 纯空白：同样给手动粘贴出口（玩家可能只是想直接贴而不依赖剪贴板）
          announce('剪贴板为空或无有效内容，可手动粘贴', 'axis');
          const raw = window.prompt('剪贴板为空或无有效内容，请手动粘贴配置文本（JSON；注意：单行输入只保留首行，多行文本请改用「导入配置（JSON 文件）」）：');
          if (raw !== null) applyImportedText(raw, 'axis');
        }
      }, () => {
        // 授权被拒 / 读取失败：回退手动粘贴
        const raw = window.prompt('无法读取剪贴板（或未授权），请手动粘贴配置文本（JSON；注意：单行输入只保留首行，多行文本请改用「导入配置（JSON 文件）」）：');
        if (raw !== null) applyImportedText(raw, 'axis');
      });
      return;
    }
    const raw = window.prompt('粘贴配置文本（JSON，可从聊天窗口直接粘贴；注意：单行输入只保留首行，多行 JSON 文件请用「导入配置（JSON 文件）」）：');
    if (raw === null) return;
    applyImportedText(raw, 'axis');
  }

  /* ---------- 入场设置绑定 ---------- */
  // input：输入即更新结果（不回写输入框，避免打断输入）；change：失焦时归一化并回显；越界被收敛时短暂标红提示
  function liveNum(el, obj, key, clamp) {
    el.addEventListener('input', () => {
      const typed = el.value.trim();
      if (typed === '' || !Number.isFinite(Number(typed))) return;   // 清空 / 未打完不生效，留待 change 归一化（与入场点字段一致，避免期望值闪跳）
      const v = Number(el.value);
      if (Number.isFinite(v)) { obj[key] = clamp(v); changed(); }
    });
    el.addEventListener('change', () => {
      const typed = el.value.trim();
      const v = Number(typed);
      const invalid = typed === '' || !Number.isFinite(v);
      if (Number.isFinite(v)) obj[key] = clamp(v);
      if (invalid) {                            // 清空 / 非数字 → 标红 + 就地提示 + 读屏播报（垃圾输入保留原值，文案如实）
        if (typed !== '') { announce('输入 ' + typed + ' 不是有效数字，已保留原值 ' + obj[key], 'sidebar', true); fieldTip(el, '不是有效数字，已保留原值 ' + obj[key]); }
        else { announce('输入为空，已按 ' + obj[key] + ' 结算', 'sidebar', true); fieldTip(el, '为空，按 ' + obj[key] + ' 结算'); }
      } else if (v !== obj[key]) {              // 数值越界被收敛 → 标红 + 就地提示 + 播报；纯格式规范化（如 50.0 → 50）静默改写
        announce('输入 ' + typed + ' 超出范围，已按 ' + obj[key] + ' 结算', 'sidebar', true);
        fieldTip(el, '超出范围，按 ' + obj[key] + ' 结算');
      }
      if (invalid || v !== obj[key]) {
        el.classList.add('clamp-warn');
        setTimeout(() => el.classList.remove('clamp-warn'), 700);
      }
      el.value = obj[key];                      // 无条件回显生效值（与入场点字段一致，避免「输入框空白但按 0 结算」）
      changed();
    });
  }

  function bindConfig() {
    syncForm();
    $('cfgStacks').value = String(cfg.pesStacks);
    $('cfgKappa').value = cfg.kappa;
    $('cfgPassiveReduce').value = cfg.passiveReduce;
    $('cfgPassiveInsightReduce').value = cfg.passiveInsightReduce;
    $('cfgPerm').value = cfg.enablePermGrowths ? 'on' : 'off';
    $('cfgPermChannel').value = cfg.permChannel;
    $('cfgPesInsightBuff').value = cfg.pesInsightBuff;
    $('cfgC37Aoe').value = cfg.c37Aoe ? 'aoe' : 'single';
    $('cfgPesAoe').value = cfg.pesAoe ? 'aoe' : 'single';
    $('cfgPesSelfQueueFace').value = cfg.pesSelfQueueFace;
    $('cfgTermChase').value = cfg.terminateChaseSeparate ? 'separate' : 'merged';
    for (const [id, key] of [['enemyDef', 'def'], ['enemyDefM', 'defM'], ['enemyReduce', 'reduce'], ['enemyInsightReduce', 'insightReduce'], ['enemyCritDef', 'critDef'], ['enemyAoeReduce', 'aoeReduce'], ['enemyFinalReduce', 'finalReduce']]) {
      $(id).value = cfg.enemy[key];
    }
    for (const [id, key] of [['skillC37Base', 'c37Base'], ['skillHongBase', 'hongBase'], ['skillHongTripleBase', 'hongTripleBase'], ['skillHongCrit', 'hongCrit'], ['skillHongTripleCrit', 'hongTripleCrit'], ['skillTermBase', 'termBase'], ['skillTermCrit', 'termCrit'], ['skillTermChase', 'termChase'], ['skillBenRate', 'benRate']]) {
      $(id).value = cfg.skill[key];
    }
    for (const box of document.querySelectorAll('.char-mini')) {
      const id = box.dataset.char;
      for (const k of ['atk', 'critRate', 'critDmg', 'bonus', 'critHeart', 'critPassive', 'dealtChar', 'dealtHeart', 'insightStack', 'insightBonus']) {
        const el = box.querySelector('[data-stat="' + k + '"]');
        if (el) el.value = cfg.stats[id][k];
      }
    }

    let pointsOriginal = cfg.points;
    $('cfgPoints').addEventListener('focus', () => { pointsOriginal = cfg.points; });
    const onPoints = (e) => {
      const typed = e.target.value.trim();
      if (e.type === 'input') {
        // 未打完的中间态不生效：空串 / 非数字 / 低于下限（重输 10 时先敲出的「1」）都留待 change 归一化，避免「点 6」闪现
        const n = Number(typed);
        if (typed === '' || !Number.isFinite(n) || n < 6) return;
        cfg.points = clampPoints(typed);
        changed();
        return;
      }
      // change：与 liveNum 同口径——比较「本次原始输入」与「归一后的生效值」决定提示（不能比 change 前后的 cfg 值：input 阶段已改写）
      const n = Number(typed);
      const warn = () => {
        e.target.classList.add('clamp-warn');
        setTimeout(() => e.target.classList.remove('clamp-warn'), 700);
      };
      if (typed === '') {
        cfg.points = clampPoints('');
        e.target.value = cfg.points;
        warn();
        announce('输入为空，已按最小值 ' + cfg.points + ' 结算', 'sidebar', true);
        fieldTip(e.target, '为空，按最小值 ' + cfg.points);
      } else if (!Number.isFinite(n)) {
        cfg.points = pointsOriginal;              // 垃圾输入保留进入编辑前的原值（与其他数值字段一致）
        e.target.value = cfg.points;
        warn();
        announce('输入 ' + typed + ' 不是有效数字，已保留原值', 'sidebar', true);
        fieldTip(e.target, '不是有效数字，已保留原值');
      } else {
        cfg.points = clampPoints(typed);
        e.target.value = cfg.points;
        if (Number(typed) !== Math.round(Number(typed))) {
          warn();
          announce('已四舍五入为 ' + cfg.points, 'sidebar', true);
          fieldTip(e.target, '已四舍五入为 ' + cfg.points);
        } else if (Number(typed) !== cfg.points) {
          warn();
          announce('超出范围，已按 ' + cfg.points + ' 结算', 'sidebar', true);
          fieldTip(e.target, '超出范围，按 ' + cfg.points + ' 结算');
        }
      }
      changed();
    };
    $('cfgPoints').addEventListener('input', onPoints);   // 与其余数值输入一致：边打边更新
    $('cfgPoints').addEventListener('change', onPoints);
    $('cfgStacks').addEventListener('change', (e) => { cfg.pesStacks = Number(e.target.value) >= 8 ? 8 : 6; changed(); });
    const dc = defaultCfg();                             // 双击标签恢复用：模板默认值（不取当前值，存档载入后也不变）
    registerRestore($('cfgPoints'), cfg, 'points', dc.points);
    liveNum($('cfgKappa'), cfg, 'kappa', clampRate);
    liveNum($('cfgPassiveReduce'), cfg, 'passiveReduce', clampRate);
    liveNum($('cfgPassiveInsightReduce'), cfg, 'passiveInsightReduce', clampRate);
    registerRestore($('cfgKappa'), cfg, 'kappa', dc.kappa);
    registerRestore($('cfgPassiveReduce'), cfg, 'passiveReduce', dc.passiveReduce);
    registerRestore($('cfgPassiveInsightReduce'), cfg, 'passiveInsightReduce', dc.passiveInsightReduce);
    liveNum($('cfgPesInsightBuff'), cfg, 'pesInsightBuff', clampBonus);
    liveNum($('cfgPesSelfQueueFace'), cfg, 'pesSelfQueueFace', clampBonus);
    registerRestore($('cfgPesInsightBuff'), cfg, 'pesInsightBuff', dc.pesInsightBuff);
    registerRestore($('cfgPesSelfQueueFace'), cfg, 'pesSelfQueueFace', dc.pesSelfQueueFace);
    $('cfgPerm').addEventListener('change', (e) => { cfg.enablePermGrowths = e.target.value === 'on'; changed(); });
    $('cfgPermChannel').addEventListener('change', (e) => { cfg.permChannel = e.target.value === 'insight' ? 'insight' : 'face'; changed(); });
    $('cfgPesAoe').addEventListener('change', (e) => { cfg.pesAoe = e.target.value === 'aoe'; changed(); });
    $('cfgC37Aoe').addEventListener('change', (e) => { cfg.c37Aoe = e.target.value === 'aoe'; changed(); });
    $('cfgTermChase').addEventListener('change', (e) => { cfg.terminateChaseSeparate = e.target.value === 'separate'; changed(); });
    for (const [id, key] of [['enemyDef', 'def'], ['enemyDefM', 'defM'], ['enemyReduce', 'reduce'], ['enemyInsightReduce', 'insightReduce'], ['enemyCritDef', 'critDef'], ['enemyAoeReduce', 'aoeReduce'], ['enemyFinalReduce', 'finalReduce']]) {
      registerRestore($(id), cfg.enemy, key, dc.enemy[key]);
      liveNum($(id), cfg.enemy, key, key === 'def' || key === 'defM' ? clampDef : clampRate);
    }
    for (const [id, key] of [['skillC37Base', 'c37Base'], ['skillHongBase', 'hongBase'], ['skillHongTripleBase', 'hongTripleBase'], ['skillHongCrit', 'hongCrit'], ['skillHongTripleCrit', 'hongTripleCrit'], ['skillTermBase', 'termBase'], ['skillTermCrit', 'termCrit'], ['skillTermChase', 'termChase'], ['skillBenRate', 'benRate']]) {
      registerRestore($(id), cfg.skill, key, dc.skill[key]);
      liveNum($(id), cfg.skill, key, clampRateX);
    }
    for (const box of document.querySelectorAll('.char-mini')) {
      const id = box.dataset.char;
      const st = cfg.stats[id];
      for (const k of ['atk', 'critRate', 'critDmg', 'bonus', 'critHeart', 'critPassive', 'dealtChar', 'dealtHeart', 'insightStack', 'insightBonus']) {
        const el = box.querySelector('[data-stat="' + k + '"]');
        if (!el || el.disabled) continue;   // 禁用字段（如非红弩箭SP 的洞知叠加）无该机制，不注册恢复 / 绑定
        registerRestore(el, st, k, dc.stats[id][k]);
        const clamp = k === 'atk' ? clampAtk : k === 'critRate' ? clampRate : k === 'critDmg' ? clampCritDmg : clampBonus;
        liveNum(el, st, k, clamp);
      }
    }
    // 双击字段标签恢复该字段模板默认值（数值面板无撤销，给逐字段恢复入口；label 的 for 指向已注册字段时生效）
    for (const label of document.querySelectorAll('label[for]')) {
      const r = fieldRestore.get(label.htmlFor);
      if (!r) continue;
      label.title = (label.title ? label.title + '；' : '') + '双击恢复默认值 ' + r.def;
      label.addEventListener('dblclick', () => {
        r.obj[r.key] = r.def;
        const el = document.getElementById(label.htmlFor);
        el.value = r.def;
        // 双击易与「选词」手势混淆且恢复不可撤销：就在字段旁显示金色提示（不用红色——红色语义留给「越界被收敛」）
        // tip 必须是 .field 的子节点：.field 是 position:relative 锚点，插成兄弟节点会以文档为包含块、渲染到页面远处
        const fieldEl = label.closest('.field');
        if (fieldEl) {
          let tip = fieldEl.querySelector('.restore-tip');
          if (!tip) {
            tip = document.createElement('div');
            tip.className = 'restore-tip';
            fieldEl.appendChild(tip);
          }
          tip.textContent = '已恢复默认 ' + r.def;
          clearTimeout(tip._t);
          tip._t = setTimeout(() => { if (tip.parentNode) tip.parentNode.removeChild(tip); }, 1500);
        }
        const mini = label.closest('.char-mini');
        const ctx = mini && mini.querySelector('h3') ? mini.querySelector('h3').textContent.trim() + ' · ' : '';
        const name = label.firstChild && label.firstChild.textContent ? label.firstChild.textContent.trim() : label.htmlFor;
        announce('已恢复默认：' + ctx + name + ' = ' + r.def, 'sidebar', true);   // 可视提示由就地 .restore-tip 承担，这里只走读屏
        changed();
      });
    }
    $('exportCfg').addEventListener('click', exportCfg);
    $('importCfg').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', importCfgFile);
    $('copyCfgText').addEventListener('click', copyConfigText);
    $('pasteCfgText').addEventListener('click', pasteConfigText);
    /* 重置必须就地逐层赋值、不可替换嵌套对象引用：bindConfig 的事件闭包（liveNum / registerRestore）
       在绑定时捕获了 cfg.skill / cfg.enemy / cfg.stats[id] 的对象引用，Object.assign(cfg, defaultCfg())
       会换成新对象 → 重置后这些输入框静默写进脱离 cfg 的旧对象（界面显示变了、结算纹丝不动） */
    const resetValuesInPlace = () => {
      const d = defaultCfg();
      for (const k of Object.keys(d.skill)) cfg.skill[k] = d.skill[k];
      Object.assign(cfg.enemy, d.enemy);
      for (const id of Object.keys(d.stats)) Object.assign(cfg.stats[id], d.stats[id]);
      for (const k of ['points', 'pesStacks', 'kappa', 'passiveReduce', 'passiveInsightReduce', 'enablePermGrowths', 'permChannel', 'pesInsightBuff', 'c37Aoe', 'pesAoe', 'pesSelfQueueFace', 'terminateChaseSeparate']) cfg[k] = d[k];
    };
    $('resetStats').addEventListener('click', () => {
      // 数值已是默认（仅技能轴与默认不同）时静默放行，避免「确认后什么都没变」的困惑；比较时排除 seq
      const strip = (o) => { const c = Object.assign({}, o); delete c.seq; return JSON.stringify(c); };
      if (strip(cfg) !== strip(defaultCfg()) && !window.confirm('将把全部数值恢复为默认（保留当前技能轴）；数值改动无法撤销，确定继续？')) return;
      resetValuesInPlace();               // 仅重置数值：cfg.seq 不动，玩家排好的轴保留
      announce('已恢复默认数值，技能轴保留', 'sidebar');
      syncForm(); changed();
    });
    $('resetCfg').addEventListener('click', () => {
      if (!confirmOverwrite()) return;
      resetValuesInPlace();
      cfg.seq = defaultCfg().seq.slice();
      undoStack = []; redoStack = [];     // 与确认文案「无法撤销」一致：重置后不可用撤销找回旧轴，避免「旧轴 + 新数值」混合态
      selectedIdx = -1; selectedMode = 'after';   // 覆盖性入口 = 干净替换：旧轴的插入锚点不带入新轴
      announce('已全部重置为默认配置', 'sidebar');
      syncForm(); changed();
    });
  }

  /* 配置覆盖保护：当前配置与默认模板一致时静默放行，否则需确认（防止一键载入悄悄抹掉自己调的数值）；msg 描述本次将发生的覆盖范围 */
  function confirmOverwrite(msg) {
    if (JSON.stringify(cfg) === JSON.stringify(defaultCfg())) return true;
    return window.confirm(msg || '将覆盖当前全部配置与技能轴（无法撤销），确定继续？');
  }

  /* 仅把 cfg 当前值回写到表单控件（不绑事件，可重复调用） */
  function syncForm() {
    $('cfgPoints').value = cfg.points;
    $('cfgStacks').value = String(cfg.pesStacks);
    $('cfgKappa').value = cfg.kappa;
    $('cfgPassiveReduce').value = cfg.passiveReduce;
    $('cfgPassiveInsightReduce').value = cfg.passiveInsightReduce;
    $('cfgPerm').value = cfg.enablePermGrowths ? 'on' : 'off';
    $('cfgPermChannel').value = cfg.permChannel;
    $('cfgPesInsightBuff').value = cfg.pesInsightBuff;
    $('cfgC37Aoe').value = cfg.c37Aoe ? 'aoe' : 'single';
    $('cfgPesAoe').value = cfg.pesAoe ? 'aoe' : 'single';
    $('cfgPesSelfQueueFace').value = cfg.pesSelfQueueFace;
    $('cfgTermChase').value = cfg.terminateChaseSeparate ? 'separate' : 'merged';
    for (const [id, key] of [['enemyDef', 'def'], ['enemyDefM', 'defM'], ['enemyReduce', 'reduce'], ['enemyInsightReduce', 'insightReduce'], ['enemyCritDef', 'critDef'], ['enemyAoeReduce', 'aoeReduce'], ['enemyFinalReduce', 'finalReduce']]) {
      $(id).value = cfg.enemy[key];
    }
    for (const [id, key] of [['skillC37Base', 'c37Base'], ['skillHongBase', 'hongBase'], ['skillHongTripleBase', 'hongTripleBase'], ['skillHongCrit', 'hongCrit'], ['skillHongTripleCrit', 'hongTripleCrit'], ['skillTermBase', 'termBase'], ['skillTermCrit', 'termCrit'], ['skillTermChase', 'termChase'], ['skillBenRate', 'benRate']]) {
      $(id).value = cfg.skill[key];
    }
    for (const box of document.querySelectorAll('.char-mini')) {
      const id = box.dataset.char;
      for (const k of ['atk', 'critRate', 'critDmg', 'bonus', 'critHeart', 'critPassive', 'dealtChar', 'dealtHeart', 'insightStack', 'insightBonus']) {
        const el = box.querySelector('[data-stat="' + k + '"]');
        if (el) el.value = cfg.stats[id][k];
      }
    }
  }

  /* 导出配置为 JSON 文件下载 */
  function exportCfg() {
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'insight-config.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /* 导入配置文件：JSON 解析 + 字段级校验后应用（坏档只跳过对应字段，不整体拒绝）；成功 / 近空文件均明确反馈 */
  const CFG_KEYS = ['seq', 'points', 'pesStacks', 'skill', 'stats', 'enemy', 'kappa', 'passiveReduce', 'passiveInsightReduce', 'enablePermGrowths', 'permChannel', 'pesInsightBuff', 'c37Aoe', 'pesAoe', 'pesSelfQueueFace', 'terminateChaseSeparate'];
  function importCfgFile(ev) {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';                                   // 允许连续导入同一文件
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => alert('导入失败：文件读取失败，请重试或换一个文件。');
    reader.onload = () => applyImportedText(String(reader.result), 'sidebar');
    reader.readAsText(file);
  }

  let runTimer = 0;
  /* 侧栏状态文案：数值（不含技能轴）与模板一致 → 「已按实测模板预填」，否则 → 「已修改，改动自动保存」。
     放在公共出口 changed() 里按 cfg 整体判定，覆盖 打字 / 双击恢复默认 / 重置 / 载入方案 / 导入 全部入口（重置回模板后能变回来）。
     宽屏收起态 summary 是竖排细条：文字状态由 .sum-dot（金点 = 有修改）承担，完整文案进 title 悬浮提示 */
  function syncSidebarSummary() {
    const sum = document.querySelector('.cfg-sidebar > summary');
    if (!sum) return;
    const vals = (c) => { const o = JSON.parse(JSON.stringify(c)); delete o.seq; return JSON.stringify(o); };
    const modified = vals(cfg) !== vals(defaultCfg());
    const statusEl = sum.querySelector('.sum-status');
    const statusTxt = modified ? '—— 已修改，改动自动保存' : '—— 已按实测模板预填';
    if (statusEl && statusEl.textContent !== statusTxt) statusEl.textContent = statusTxt;
    const dot = sum.querySelector('.sum-dot');
    if (dot) dot.classList.toggle('on', modified);
    // 动作提示按当前状态给准确动词（「点击展开 / 收起」在任一状态下都有一半是错的）
    const sb = sum.closest('.cfg-sidebar');
    const actionEl = sum.querySelector('.sum-action');
    const actionTxt = sb && sb.open ? '（点击收起）' : '（点击展开）';
    if (actionEl && actionEl.textContent !== actionTxt) actionEl.textContent = actionTxt;
    // title 只在「收起（竖排细条，状态文字已隐藏）」时设置：展开态与可见文字重复是噪音
    sum.title = sb && !sb.open ? '入场设置' + statusTxt + actionTxt : '';
  }
  function changed() {
    save();
    syncSidebarSummary();
    renderAxis();                                         // 预演轻量，立即刷新
    clearTimeout(runTimer);
    runTimer = setTimeout(runAll, 150);                   // 全量结算防抖：逐键输入不卡顿，停手 150ms 后刷新
  }

  /* ---------- 技能轴编辑 ---------- */
  function pushUndo() {
    undoStack.push(cfg.seq.slice());
    if (undoStack.length > 50) undoStack.shift();
    redoStack = [];                                       // 新操作使重做分支失效
  }

  /* 添加位置：选中步之前（◉ 模式）或之后（点击 / 自动选中模式）；无选中则追加到末尾。
     自动选中恒为 after，保证「按出手顺序连点添加」所得轴序 = 点击顺序 */
  function insertPos() {
    if (selectedIdx < 0 || selectedIdx >= cfg.seq.length) return cfg.seq.length;
    return selectedMode === 'before' ? selectedIdx : selectedIdx + 1;
  }

  function addAction(type) {
    pushUndo();
    const pos = insertPos();
    cfg.seq.splice(pos, 0, type);
    selectedIdx = pos;                      // 选中新插入的步骤，方便连续插入
    selectedMode = 'after';
    changed();
  }

  function bindAxis() {
    $('addHong').addEventListener('click', () => addAction('hong'));
    $('addHongJ').addEventListener('click', () => addAction('hongJ'));
    $('addC37').addEventListener('click', () => addAction('c37'));
    $('addC37Free').addEventListener('click', () => addAction('c37free'));
    $('addPes').addEventListener('click', () => addAction('pes'));
    $('addPesJ').addEventListener('click', () => addAction('pesJ'));
    $('loadDemo').addEventListener('click', () => { pushUndo(); cfg.seq = DEMO_SEQ.slice(); selectedIdx = -1; selectedMode = 'after'; changed(); });
    $('clearSeq').addEventListener('click', () => { if (!cfg.seq.length) return; pushUndo(); cfg.seq = []; selectedIdx = -1; selectedMode = 'after'; changed(); });
    $('undoBtn').addEventListener('click', doUndo);
    $('redoBtn').addEventListener('click', doRedo);
    $('saveCompare').addEventListener('click', saveCompare);
    $('jumpResults').addEventListener('click', () => {
      const el = $('results');
      const sec = el && el.closest('section');
      if (!sec) return;
      sec.scrollIntoView({ behavior: smoothScroll ? 'smooth' : 'auto', block: 'start' });   // 滚到含标题的 section，落点不越过「计算结果」标题
      const h = sec.querySelector('h2');
      if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }        // 焦点随视口移动，键盘/读屏不脱节
    });
    $('runBtn').addEventListener('click', runAll);
    // Ctrl/Cmd + Z 撤销、Ctrl/Cmd + Shift + Z 或 Ctrl + Y 重做（输入框内不拦截，避免吞掉文本撤销）
    // 注意：撤销/重做仅作用于技能轴操作，不作用于数值面板改动
    document.addEventListener('keydown', (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.target.closest('input, select, textarea')) return;
      const k = ev.key.toLowerCase();
      if (k === 'z' && !ev.shiftKey) { ev.preventDefault(); doUndo(); }
      else if ((k === 'z' && ev.shiftKey) || k === 'y') { ev.preventDefault(); doRedo(); }
    });
  }

  function doUndo() {
    if (!undoStack.length) return;
    // 快捷键本身是纯键盘操作：焦点在轴上时置位救援标记，renderAxis 重建后焦点不丢
    const ae = document.activeElement;
    const list = $('axisList');
    if (ae && list && list.contains(ae)) kbdFocusRestore = true;
    redoStack.push(cfg.seq.slice());
    cfg.seq = undoStack.pop();
    selectedIdx = -1;
    selectedMode = 'after';
    changed();
  }

  function doRedo() {
    if (!redoStack.length) return;
    const ae = document.activeElement;
    const list = $('axisList');
    if (ae && list && list.contains(ae)) kbdFocusRestore = true;
    undoStack.push(cfg.seq.slice());
    cfg.seq = redoStack.pop();
    selectedIdx = -1;
    selectedMode = 'after';
    changed();
  }

  function moveStep(i, d, viaKbd) {
    const j = i + d;
    if (j < 0 || j >= cfg.seq.length) return;
    pushUndo();
    const t = cfg.seq[i]; cfg.seq[i] = cfg.seq[j]; cfg.seq[j] = t;
    if (selectedIdx === i) selectedIdx = j;      // 选中步被移动 → 锚点跟随
    else if (selectedIdx === j) selectedIdx = i; // 选中步是交换伙伴 → 锚点同样跟随
    if (viaKbd) focusFollow = { i: j, act: d < 0 ? 'up' : 'down' };   // 仅键盘操作才让焦点跟随（鼠标不产生隐形焦点）
    kbdFocusRestore = !!viaKbd;
    changed();
  }

  /* 跨距离移动（⤒ 轴首 / ⤓ 轴末）：免去长轴逐格点 ▲▼；act 按实际方向记录，避免焦点错落到反向按钮上回车反向移动 */
  function moveStepTo(i, j, act, viaKbd) {
    if (j < 0 || j >= cfg.seq.length || j === i) return;
    pushUndo();
    const t = cfg.seq.splice(i, 1)[0];
    cfg.seq.splice(j, 0, t);
    if (selectedIdx === i) selectedIdx = j;                  // 选中步被移动 → 锚点跟随
    else if (i < selectedIdx && j >= selectedIdx) selectedIdx--;   // 选中锚点在移动区间内 → 下标随之平移
    else if (i > selectedIdx && j <= selectedIdx) selectedIdx++;
    if (viaKbd) focusFollow = { i: j, act: act || 'totop' };
    kbdFocusRestore = !!viaKbd;
    changed();
  }

  /* 预演：确定性跑一遍轴（轴上标注与结算结果完全一致） */
  function preview() {
    return S.simulate(pickCfg());
  }

  let lastAxisSig = null;
  /* 轴区渲染输出依赖的全部字段的签名：轴内容 / 选中态 / 撤销栈 / 全部结算数值。
     轴上每步直接展示逐击伤害与原始属性（期望 / 不暴击 / 暴击、攻防穿透等）——
     改攻击力 / 倍率 / 敌方数值等任何结算数值都必须重绘轴区，故签名纳入整个 pickCfg（含 seq 本身，重复无碍） */
  const axisSig = () => JSON.stringify([pickCfg(), selectedIdx, selectedMode, undoStack.length, redoStack.length]);
  /* 插入位置提示（吸顶副本经 MutationObserver 自动跟随）：文本未变不重赋值，避免 aria-live 重复播报 */
  function syncInsPos() {
    const posEl = $('insPosHint');
    if (!posEl) return;
    const next = (selectedIdx >= 0 && selectedIdx < cfg.seq.length)
      ? '已选中：第 ' + (selectedIdx + 1) + ' 步 —— 新步骤将插到其' + (selectedMode === 'before' ? '前' : '后') + '（再点一次取消）'
      : (cfg.seq.length ? '插入位置：轴末尾（点击某步可改插入点）' : '插入位置：轴末尾');
    if (posEl.textContent !== next) posEl.textContent = next;
  }
  /* 轴步骤卡内的「这一击伤害」块：归属（角色·技能）+ 预演徽标 + 期望 / 不暴击 / 暴击三口径 + 原始属性行。
     数值取自预演（与结算结果完全一致）：跳过的步没有伤害。
     归属前缀必须有：同一角色可能在本步有多次出手（如免点归谬），无标注会被读成「同一角色打了两下」 */
  function chipDmgHtml(ev) {
    const c = ev.calc;
    if (!c) return '';
    const critPct = String(Math.round(c.critRate * 1000) / 10);
    const benParts = (ev.extraParts || []).filter(p => !p.chase);   // 稳态段类额外伤害（如 37 的【稳态本源创伤】）：期望已含，预演下单独成行展示
    const facTitle = '该步实伤构成：攻防项 = 攻击力 − 敌防×(1−穿透)，主段逐段取整；' +
      '创伤加成为「面板+被动+永久加成+黑森林队列」合计，暴伤面为「面板暴伤+技能暴伤−暴防」生效值，洞知面为洞知创伤加成与减免相抵后的倍率；' +
      (benParts.length ? '稳态段各系数与主段相同，倍率换为稳态倍率另算一段，已含于期望' : '期望 = 主段' + (c.extDmg > 0 ? ' + 稳态段' : ''));
    const critSure = c.critRate >= 1;
    const np = (s) => '<span class="np">' + s + '</span>';   // 标签+数值原子化：窄屏折行不拆词、不把「期望」和它的数值分到两行
    return '<span class="chip-calc">' +
      '<span class="chip-dmg"><b class="chip-who" style="color:' + CHARS[ev.char].color + '">' + CHARS[ev.char].name + '·' + ev.name + '</b>' +
      '<span class="chip-mode">预演</span>' +
      np('期望 <b>' + fmt(c.final) + '</b>') +
      np('｜ 不暴击 ' + fmt(c.nonCrit)) +
      np(critSure ? '｜ 全暴击 = 期望' : '｜ 暴击 ' + fmt(c.crit)) + '</span>' +
      // 额外伤害行：稳态段类（稳态本源创伤等）单独展示——它已含于期望，但倍率行只写基础倍率，不单列会被漏算
      (benParts.length
        ? '<span class="chip-dmg chip-extra">' + np('↳ 稳态 <b>' + fmt(c.extDmg) + '</b>') +
          np('（' + benParts.map(p => p.label + ' +' + fmtX(p.pct) + '%').join('、') + '，已含于期望）') + '</span>'
        : '') +
      '<span class="chip-fac" title="' + escapeHtml(facTitle) + '">' +
      np('攻 ' + fmt(c.atk)) +
      (ev.baseChase
        ? np('· 倍率 基础 <b>' + fmtX(ev.baseChase.rate) + '%</b> + 追伤 <b>' + fmtX(ev.baseChase.chase) + '%</b>×' + ev.baseChase.actions + '次 = <b>' + fmtX(ev.base) + '%</b>')
        : np('· 倍率 <b>' + fmtX(ev.base) + '%</b>')) +
      np('· 穿透 ' + fmtNum(c.pen) + '%' + (ev.penSrc ? '〔' + ev.penSrc + '〕' : '')) +
      np('· 创伤加成 ' + fmtNum(c.bonus) + '%') +
      // 全暴击时「暴击率 100%」已由「全暴击 = 期望」表达，行尾不再重复
      np('· 暴伤面 ' + fmtNum(c.critMul * 100) + '%' + (critSure ? '' : '（暴击率 ' + critPct + '%）')) +
      np('· 洞知面 ×' + fmtX(c.insightMul)) + '</span>' +
      '</span>';
  }
  function renderAxis() {
    // 轴内容 / 选中态 / 概率版本 / 撤销栈 / 三连倍率徽标均未变时跳过重建：保住悬停高亮、正在拖选的文本、mousedown→click 之间的 chip
    // （与结果区 renderResults 的双签名跳过同口径；数值逐键输入不再每键重建轴区）
    const sig = axisSig();
    if (sig === lastAxisSig) return;
    lastAxisSig = sig;
    const pv = preview();
    const bySeq = new Map();                       // seqIndex → 主事件（含 stAfter）
    for (const e of pv.log) {
      if ((e.kind === 'atk' || e.kind === 'skip') && e.seqIndex !== undefined && e.seqIndex >= 0 && !bySeq.has(e.seqIndex)) {
        bySeq.set(e.seqIndex, e);
      }
    }
    if (selectedIdx >= cfg.seq.length) selectedIdx = cfg.seq.length - 1;
    $('undoBtn').disabled = undoStack.length === 0;
    $('redoBtn').disabled = redoStack.length === 0;
    $('clearSeq').disabled = cfg.seq.length === 0;
    // 键盘兜底：「清空/撤销/重做」按下后自身变禁用会把焦点丢到 body → 落回仍可用的工具栏按钮
    const ae = document.activeElement;
    if (ae && ae.disabled && (ae === $('clearSeq') || ae === $('undoBtn') || ae === $('redoBtn'))) {
      ($('undoBtn').disabled ? $('loadDemo') : $('undoBtn')).focus();
    }
    const posEl = $('insPosHint');
    if (posEl) syncInsPos();

    // 资源条：预演标注 + 各步之后（点=洞知点 佩=降低消耗层数 归=复归原点 稳=稳态本源创伤 队=黑森林增益队列 心=佩施塔心相已激活）
    const strip = $('axisStrip');
    const pesBase = cfg.pesStacks >= 8 ? 8 : 6;
    const stLegend = '资源速记图例：点=洞知点 ｜ 佩=佩施塔「降低消耗」层数 ｜ 归=37【复归原点】层数（上限 2） ｜ 稳=【稳态本源创伤】层数 ｜ 队=黑森林增益队列 ｜ 心✓=佩施塔心相已激活（施放后全队洞知创伤提升，持续到战斗结束）';   // 缩写不离图例：悬停 / 读屏随处可查
    let html = '<span class="res-chip res-term">预演标注（与结算结果一致）</span>';
    html += '<span class="res-chip" title="' + escapeHtml(stLegend) + '">入场 点' + cfg.points + ' · 佩' + cfg.pesStacks + '/' + pesBase + ' · 归0/2 · 稳0 · 队0/' + pesBase + '</span>';
    for (let i = 0; i < cfg.seq.length; i++) {
      const e = bySeq.get(i);
      if (e && e.stAfter) {
        const s = e.stAfter;
        const skipTag = e.kind === 'skip' ? ' ⚠' : '';
        html += '<span class="res-chip' + (e.kind === 'skip' ? ' res-bad' : '') + '"' + (e.kind === 'skip' ? ' title="' + escapeHtml(e.text) + '。' + escapeHtml(stLegend) + '"' : ' title="' + escapeHtml(stLegend) + '"') + '>' + (i + 1) + '后 点' + s.insight + ' · 佩' + s.pesStacks + '/' + s.pesBase + ' · 归' + s.gui + '/2 · 稳' + s.ben + ' · 队' + s.charges + '/' + s.pesBase + (s.pesBuffed ? ' · 心✓' : '') + skipTag + '</span>';
      }
    }
    // 轴末终结攻击 chip：带三口径伤害（期望 / 不暴击 / 暴击；追伤单独结算口径时并入三数）
    const termEv = pv.log.find(e => e.kind === 'atk' && e.term);
    let termChipTxt = '（红弩箭SP未出手，无终结攻击）';
    if (termEv) {
      let exp = termEv.calc.final, non = termEv.calc.nonCrit, cri = termEv.calc.crit;
      for (const ev of pv.log) {
        if (ev.kind === 'chase') { exp += ev.dmg; non += ev.nonCrit || 0; cri += ev.critDmg || 0; }   // 追伤只由终结攻击产生
      }
      termChipTxt = '含终结攻击 · 预演期望 ' + fmt(exp) + '（不暴击 ' + fmt(non) +
        (termEv.calc.critRate >= 1 ? ' / 全暴击 = 期望' : ' / 暴击 ' + fmt(cri)) + '）';
    }
    html += '<span class="res-chip res-term">' + termChipTxt + '</span>';
    const stripTop = strip.scrollTop;   // 重建 innerHTML 会把 scrollTop 归零：先存后还，长轴时 chips 阅读位置不丢
    strip.innerHTML = html;
    strip.scrollTop = stripTop;

    // 轴步骤
    const list = $('axisList');
    const listHint = $('axisListHint');
    if (!cfg.seq.length) {
      // 键盘用户删除 / 撤销到最后一步时焦点会被重建丢弃 → 逐级回退（undoBtn → redoBtn → loadDemo）：
      // 连按 Ctrl+Z 清空整轴后 undoStack 已空、undoBtn disabled，只押一个会把焦点静默掉到 body
      const ae2 = document.activeElement;
      if (ae2 && list.contains(ae2)) {
        const fb = ['undoBtn', 'redoBtn', 'loadDemo'].map((id) => document.getElementById(id)).find((b) => b && !b.disabled);
        if (fb) fb.focus();
      }
      list.removeAttribute('role');   // 空态没有 listitem：摘除 role，避免读屏报「列表结构无效」
      list.innerHTML = '<p class="hint">轴为空 —— 从上方按钮添加行动，或载入示例轴。</p>';
      if (listHint) listHint.hidden = true;
      return;
    }
    if (list) list.setAttribute('role', 'list');
    let out = '';
    // 轴仍与示例轴逐字相同时提示（修改后自然消失），避免玩家把预填轴当成自己的轴。
    // 提示放列表外的专用容器：role=list 的直接子级只允许 listitem
    const demoHint = JSON.stringify(cfg.seq) === JSON.stringify(DEMO_SEQ)
      ? '当前为示例轴（实测模板排布），可直接修改或「清空」后自行编排。'
      : '';
    if (listHint) {
      listHint.textContent = demoHint;
      listHint.hidden = !demoHint;
    }
    openChipBtns = new Set(Array.from(openChipBtns).filter(n => n < cfg.seq.length));   // 删步后失效的展开态下标清理
    for (let i = 0; i < cfg.seq.length; i++) {
      const type = cfg.seq[i];
      const def = ACTIONS[type];
      const chipOpen = openChipBtns.has(i);
      const ch = CHARS[def.char];
      const e = bySeq.get(i);
      const bad = e && e.kind === 'skip';
      // 「跳过」是确定性的：结算与预演完全一致——提示该步不会出手及原因
      const skipNote = bad ? '；注意：结算与预演一致——该步不会出手（前置条件不满足），可调整前面的步骤或删除本步' : '';
      const triple = e && e.kind === 'atk' && e.aoe && !e.term && e.char === 'hong';   // 该步实为三连（仅红弩箭SP；37 归谬默认也是群体，勿误标）
      // 三连标注动态生成实际次数（第 3/6/9 次击毁…；跳过的击毁不计入）
      const hongNo = triple
        ? pv.log.filter(x => x.kind === 'atk' && x.char === 'hong' && !x.term && x.seqIndex !== undefined && x.seqIndex <= i).length
        : 0;
      let stTxt = '';
      if (e && e.stAfter) {
        const s = e.stAfter;
        // 「N后」口径前缀 + 与顶部资源条一致的「·」分隔：无前缀会被读成出手前的资源（第 1 步耗 1 点后显示「点9」尤其误导）
        stTxt = (i + 1) + '后 点' + s.insight + ' · 佩' + s.pesStacks + '/' + s.pesBase + ' · 归' + s.gui + '/2 · 稳' + s.ben + ' · 队' + s.charges + '/' + s.pesBase + (s.pesBuffed ? ' · 心✓' : '');
      }
      // 读屏可达名称：把跳过警告 / 预演伤害并入 aria-label，焦点落在该步时即可听到（否则会被固定名称覆盖）
      // 本步全部攻击逐击伤害块
      const stepAtks = e && e.kind === 'atk' ? pv.log.filter(x => x.kind === 'atk' && x.seqIndex === i) : [];
      const stepFinal = stepAtks.reduce((s, x) => s + (x.calc ? x.calc.final : 0), 0);
      let chipAria = '第' + (i + 1) + '步 ' + ch.name + '·' + def.name;
      if (bad) chipAria += '，跳过：' + (e.text.split('跳过：')[1] || e.text);
      else if (stepAtks.length) chipAria += '，预演期望伤害 ' + fmt(stepFinal) + '，逐击期望 / 不暴击 / 暴击与原始属性见卡内下方';
      // 窄屏（≤720px）操作按钮折叠为单个「⋯」展开钮：看每步伤害是主诉求，8 个常驻按钮会把伤害内容挤出两屏
      const moreBtn = '<button data-act="more" data-i="' + i + '" aria-expanded="' + (chipOpen ? 'true' : 'false') + '" aria-label="展开 / 收起第' + (i + 1) + '步的操作按钮" title="展开 / 收起操作按钮">⋯</button>';
      // 「判中」标记切换（仅击毁 / 黑森林步有对应标记类型）：标记 = 该次判定命中 → 37 +1 层【复归原点】
      const judgeBtn = JUDGE_PAIR[type]
        ? '<button data-act="judge" data-i="' + i + '" aria-pressed="' + (type.endsWith('J') ? 'true' : 'false') + '" aria-label="切换第' + (i + 1) + '步的「判定命中」标记：标记后该次攻击判定命中，37 获得 1 层【复归原点】" title="标记判定命中（37 +1 层【复归原点】）/ 取消标记">' + (type.endsWith('J') ? '✅判中' : '⚪判中') + '</button>'
        : '';
      out += '<div class="axis-chip chip-' + def.char + (bad ? ' chip-bad' : '') + (i === selectedIdx ? ' chip-selected' : '') + '" data-i="' + i + '" tabindex="0" role="listitem" aria-label="' + chipAria + '" title="点序号 / 名称选中 / 取消（详见卡尾帮助）">' +
        '<span class="chip-idx">' + (i + 1) + '</span>' +
        '<span class="chip-name">' + ch.name + '·' + def.name + '</span>' +
        (bad ? '<span class="chip-warn" title="' + escapeHtml(e.text + skipNote) + '">⚠ 跳过：' + escapeHtml(e.text.split('跳过：')[1] || e.text) +
          '<span class="chip-warn-sub">结算与预演一致：该步不会出手，可调整前面的步骤或删除</span>' + '</span>' : '') +
        (i === selectedIdx && selectedMode === 'after' ? '<span class="chip-auto">已选中（后插锚点）</span>' : '') +
        (triple ? '<span class="chip-auto">第 ' + hongNo + ' 次击毁 → 三连 ' + cfg.skill.hongTripleBase + '%</span>' : '') +
        '<span class="chip-st"' + (stTxt ? ' title="' + escapeHtml(stLegend) + '"' : '') + '>' + stTxt + '</span>' +
        '<span class="chip-btns">' +
        moreBtn +
        judgeBtn +
        '<button data-act="up" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="上移第' + (i + 1) + '步" title="上移">▲</button>' +
        '<button data-act="down" data-i="' + i + '"' + (i === cfg.seq.length - 1 ? ' disabled' : '') + ' aria-label="下移第' + (i + 1) + '步" title="下移">▼</button>' +
        '<button data-act="totop" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="把第' + (i + 1) + '步移到轴首" title="移到轴首">⤒</button>' +
        '<button data-act="tobottom" data-i="' + i + '"' + (i === cfg.seq.length - 1 ? ' disabled' : '') + ' aria-label="把第' + (i + 1) + '步移到轴末" title="移到轴末">⤓</button>' +
        '<button data-act="copy" data-i="' + i + '" aria-label="复制第' + (i + 1) + '步" title="复制一步到其后">⧉</button>' +
        '<button data-act="del" data-i="' + i + '" aria-label="删除第' + (i + 1) + '步" title="删除（可用撤销找回）" class="danger">✕</button>' +
        '<button data-act="select" data-i="' + i + '" aria-pressed="' + (i === selectedIdx && selectedMode === 'before' ? 'true' : 'false') + '" aria-label="选中第' + (i + 1) + '步：新步骤插到其之前" title="选中（插到其之前）/ 取消">' + (i === selectedIdx && selectedMode === 'before' ? '◉ 已选中(前)' : '◉ 选中(前)') + '</button>' +
        '<button data-act="selectafter" data-i="' + i + '" aria-pressed="' + (i === selectedIdx && selectedMode === 'after' ? 'true' : 'false') + '" aria-label="选中第' + (i + 1) + '步：新步骤插到其后" title="选中（插到其后）/ 取消">' + (i === selectedIdx && selectedMode === 'after' ? '⤵ 已选中(后)' : '⤵ 选中(后)') + '</button>' +
        '</span>' +
        (stepAtks.length ? stepAtks.map(chipDmgHtml).join('') : '') +
        '</div>';
    }
    // 轴末自动终结攻击卡：不属于任何编排步（无轴 N 标记、无操作按钮），展示终结技系数与伤害
    // 与编排步骤卡同构（同一 chipDmgHtml），仅不可交互、不参与撤销 / 选中
    if (termEv) {
      const ts = termEv.stAfter;
      const termStTxt = ts ? '末后 点' + ts.insight + ' · 佩' + ts.pesStacks + '/' + ts.pesBase + ' · 归' + ts.gui + '/2 · 稳' + ts.ben + ' · 队' + ts.charges + '/' + ts.pesBase + (ts.pesBuffed ? ' · 心✓' : '') : '';
      const termChases = pv.log.filter(x => x.kind === 'chase');   // 追伤单独结算口径时终结技才产生；另成一段、独立取整
      const chaseSum = termChases.reduce((s, x) => s + x.dmg, 0);
      out += '<div class="axis-chip chip-hong chip-term-auto" role="listitem" aria-label="轴末自动发动的终结攻击，预演期望伤害 ' + fmt(termEv.calc.final + chaseSum) + '">' +
        '<span class="chip-idx" title="轴末自动发动，不属于任何编排步">终</span>' +
        '<span class="chip-name">' + CHARS.hong.name + '·终结攻击</span>' +
        '<span class="chip-auto">轴末自动发动 · 0 点 · 不触发判定</span>' +
        '<span class="chip-st"' + (termStTxt ? ' title="' + escapeHtml(stLegend) + '"' : '') + '>' + termStTxt + '</span>' +
        chipDmgHtml(termEv) +
        (chaseSum > 0 ? '<span class="chip-dmg chip-extra"><span class="np">➤ 阶段追伤（单独结算）<b>' + fmt(chaseSum) + '</b></span><span class="np">（已计入序列合计，未含于上方主段期望）</span></span>' : '') +
        '</div>';
    } else if (cfg.seq.length) {
      out += '<div class="axis-chip chip-term-none" role="listitem"><span class="chip-warn">（红弩箭SP未出手，轴末无终结攻击）</span></div>';
    }
    // 记录键盘焦点位置，重建后恢复（避免焦点掉回页首要重新 Tab）
    // ▲▼ 移动后焦点须跟随被移动步的新下标（此时旧下标处已是别的步骤）
    const prevFocus = (() => {
      if (!kbdFocusRestore) return null;   // 鼠标点击的焦点是隐形的（无 focus-visible 圈），恢复它会让 Enter 落到玩家不知情的按钮上
      if (focusFollow) { const f = focusFollow; focusFollow = null; return f; }
      const el = document.activeElement;
      if (!el || !list.contains(el)) return null;
      const chip = el.closest('.axis-chip');
      if (!chip) return null;
      const btn = el.closest('button');
      return { i: chip.dataset.i, act: btn ? btn.dataset.act : null };
    })();

    list.innerHTML = out;

    // 点击步骤本体 → 选中为「后插」锚点 / 取消；◉ 按钮 → 「前插」锚点；↑↓ 在步骤间移动焦点
    const toggleSelect = (i, mode) => {
      const m = mode || 'after';
      if (selectedIdx === i && selectedMode === m) {
        selectedIdx = -1;
      } else {
        selectedIdx = i;
        selectedMode = m;
      }
      // 选中态变化走增量路径：不整表重建（保住悬停高亮 / 拖选文本 / mousedown→click 竞态），与对比表「＝当前」徽标增量同策略
      for (const chip of list.querySelectorAll('.axis-chip')) {
        const sel = Number(chip.dataset.i) === selectedIdx;
        chip.classList.toggle('chip-selected', sel);
        const mark = Array.from(chip.querySelectorAll(':scope > .chip-auto')).find((x) => x.textContent === '已选中（后插锚点）');
        if (sel && selectedMode === 'after') {
          if (!mark) {
            const s = document.createElement('span');
            s.className = 'chip-auto';
            s.textContent = '已选中（后插锚点）';
            const st = chip.querySelector('.chip-st');
            chip.insertBefore(s, st || chip.querySelector('.chip-btns'));   // 与整表模板同落点（跳过警告后、资源态前）
          }
        } else if (mark) mark.remove();
        for (const b of chip.querySelectorAll('button[data-act="select"], button[data-act="selectafter"]')) {
          const pressed = sel && b.dataset.act === (selectedMode === 'before' ? 'select' : 'selectafter');
          b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
        }
      }
      syncInsPos();
      lastAxisSig = axisSig();   // 签名与增量后的真实状态保持一致，下一次无关变更不被误判
    };
    const moveFocus = (chip, d) => {
      const chips = Array.from(list.querySelectorAll('.axis-chip'));
      const next = chips[chips.indexOf(chip) + d];
      if (!next) return;
      // 焦点在按钮上时优先移动到相邻步的同位按钮（禁用则回退到 chip 本体；
      // 不回退到 ◉ 按钮——否则 Enter 语义从「切换选中」漂移成「设前插锚点」）
      const ae3 = document.activeElement;
      const btn = ae3 && ae3.closest ? ae3.closest('button') : null;
      const act = btn ? btn.dataset.act : null;
      let target = (act && next.querySelector('button[data-act="' + act + '"]:not([disabled])')) || next;
      if (target !== next && target.offsetParent === null) target = next;   // 窄屏被「⋯」折叠隐藏的按钮不可聚焦：回退步骤本体，焦点不静默丢失
      target.focus();
    };
    for (const chip of list.querySelectorAll('.axis-chip')) {
      chip.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;      // 点按钮不触发选中
        // 热区只限序号 / 技能名：点卡内空白（如拖选伤害数字后松手）不再隐蔽地切换插入锚点
        if (!ev.target.closest('.chip-idx, .chip-name')) return;
        kbdFocusRestore = ev.currentTarget.matches(':focus-visible');   // 键盘激活才恢复焦点
        toggleSelect(Number(chip.dataset.i), 'after');
      });
      chip.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
          const chips = Array.from(list.querySelectorAll('.axis-chip'));
          const next = chips[chips.indexOf(chip) + (ev.key === 'ArrowUp' ? -1 : 1)];
          if (!next) return;                          // 首步 ↑ / 末步 ↓：放行页面滚动，与滚动容器钩子的边界策略一致
          ev.preventDefault();                        // 焦点在按钮上时 ↑↓ 也冒泡到 chip 处理
          moveFocus(chip, ev.key === 'ArrowUp' ? -1 : 1);
        } else if ((ev.key === 'Enter' || ev.key === ' ') && !ev.target.closest('button')) {
          ev.preventDefault();                        // 与点击行为对称：chip 本体键盘切换「后插」选中
          kbdFocusRestore = true;
          toggleSelect(Number(chip.dataset.i), 'after');
        }
      });
    }
    for (const btn of list.querySelectorAll('button')) {
      btn.addEventListener('click', (ev) => {
        const i = Number(ev.target.dataset.i);
        const act = ev.target.dataset.act;
        const viaKbd = ev.currentTarget.matches(':focus-visible');   // 鼠标点击不恢复焦点，防止 Enter 误触相邻步骤的危险按钮
        if (act === 'more') {                         // 窄屏「⋯」：展开 / 收起该步其余操作按钮（不触发结算）
          const chipEl = ev.target.closest('.axis-chip');
          if (chipEl) {
            const i0 = Number(ev.target.dataset.i);
            const open = chipEl.classList.toggle('btns-open');
            ev.target.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (open) openChipBtns.add(i0); else openChipBtns.delete(i0);
          }
          return;
        }
        if (act === 'del') {
          pushUndo();
          cfg.seq.splice(i, 1);
          if (selectedIdx === i) selectedIdx = -1;
          else if (selectedIdx > i) selectedIdx--;
        } else if (act === 'copy') {
          pushUndo();
          cfg.seq.splice(i + 1, 0, cfg.seq[i]);
          if (selectedIdx < 0) {              // 仅在无锚点时才自动选中副本，不覆盖用户已设的前插锚点
            selectedIdx = i + 1;
            selectedMode = 'after';
          } else if (selectedIdx >= i + 1) {
            selectedIdx++;                    // 锚点步骤被复制挤后一位 → 下标跟随，防止悄悄滑到别的步骤
          }
        } else if (act === 'select') {
          kbdFocusRestore = viaKbd;
          toggleSelect(i, 'before');          // ◉ 按钮 = 前插锚点（toggleSelect 内已含 renderAxis，勿重复渲染）
          return;
        } else if (act === 'selectafter') {
          kbdFocusRestore = viaKbd;
          toggleSelect(i, 'after');           // ⤵ 按钮 = 后插锚点（读屏可达的显式控件，与 chip 本体点击等效）
          return;
        } else if (act === 'judge') {
          // 「判中」标记切换：击毁↔击毁·判中 / 黑森林↔黑森林·判中（整步替换，可撤销）
          const pair = JUDGE_PAIR[cfg.seq[i]];
          if (!pair) return;
          pushUndo();
          cfg.seq[i] = pair;
        } else if (act === 'up') { moveStep(i, -1, viaKbd); return; }
        else if (act === 'down') { moveStep(i, 1, viaKbd); return; }
        else if (act === 'totop') { moveStepTo(i, 0, 'totop', viaKbd); return; }
        else if (act === 'tobottom') { moveStepTo(i, cfg.seq.length - 1, 'tobottom', viaKbd); return; }
        kbdFocusRestore = viaKbd;
        changed();
      });
    }

    // 恢复重建前的键盘焦点；目标按钮已禁用（如▲移到顶）或步骤已不存在时逐级回退，保住键盘链路
    if (prevFocus) {
      let target = null;
      const chip = list.querySelector('.axis-chip[data-i="' + prevFocus.i + '"]');
      if (chip) {
        const b = prevFocus.act ? chip.querySelector('button[data-act="' + prevFocus.act + '"]') : null;
        target = (b && !b.disabled && b.offsetParent !== null) ? b : chip;   // 窄屏折叠隐藏的按钮不可聚焦：回退步骤本体
      }
      if (!target) target = list.querySelector('.axis-chip[data-i="' + Math.min(Number(prevFocus.i), cfg.seq.length - 1) + '"]')   // 删除中间步：原后一位顶上来（data-i == 原下标），落回原位不远跳
        || list.querySelector('.axis-chip:last-child');
      if (target) target.focus();
    }
  }

  /* ---------- 结算：确定性结算 + 逐段明细 ---------- */
  let lastResultSig = null;    // 上次结算结果签名：跨断点等触发的不变重渲染走静默路径（不播报、不闪烁）
  let lastRender = null;       // { cfgKey, en, modalSim }：形态切换类按钮（收起为摘要 / 恢复自动开合）配置未变时直接重渲染，免去全量重枚举

  function runAll() {
    try {
    save();
    const cfgObj = pickCfg();
    const cfgKey = JSON.stringify(cfgObj);
    const en = S.enumerate(cfgObj);
    // 结果签名：与上次完全一致（如仅跨断点重渲染、数值未变）时不播报、不闪烁，避免无关的「改动已生效」提示
    const sig = [en.sequences.length, Math.round(en.totalExpected), Math.round(en.charExpected.hong), Math.round(en.charExpected.c37), Math.round(en.charExpected.pes),
      en.sequences[0] ? en.sequences[0].text : '', en.sequences.map((s) => Math.round(s.prob * 1e6)).join(','),
      en.sequences.map((s) => Math.round(s.sums.c37 + s.sums.hong + s.sums.pes)).join(',')].join('|');   // 构成指纹：概率分布与逐序列合计均联串（求和会被此消彼长抵消），构成变了即使加权期望相同也不跳过重建
    const unchanged = sig === lastResultSig;
    lastResultSig = sig;
    // 唯一确定性路径：直接回放得到逐段明细日志
    const modal = en.sequences[0];
    const modalSim = modal ? S.simulate(pickCfg()) : null;
    lastRender = { cfgKey, en, modalSim };
    renderResults(en, modalSim, unchanged);
    // 轴旁常驻迷你摘要：结果区在页面底部、视口外时也能随时看到当前期望
    const sumEl = $('axisSummaryText');
    if (sumEl) {
      const hasAtk = en.sequences.some(s => s.text !== '');
      // 「标签+数值」原子 span：窄屏 CJK 任意断行会把「最可能」拆到两行、数值与标签分离
      sumEl.innerHTML = !en.sequences.length || !modal ? '该轴没有可结算的行动'
        : !hasAtk ? '该轴没有任何实际出手（所有步骤都被跳过）'
        : '伤害合计 <span class="np">' + fmt(en.totalExpected) + '</span>（按编排轴确定性结算）';
    }
    renderAxis();   // 重绘轴标注，使跳过步提示与最新结算一致
    renderCompare();   // 对比表刷新「＝当前」标记与各方案伤害（方案快照不可变，结算结果有缓存，开销可控）
    // 读屏播报：结果已随改动刷新（视觉隐藏的 aria-live 区域）；去抖避免逐键刷屏
    const status = $('resultsStatus');
    if (status && !unchanged) {
      const text = modal
        ? '已重新结算：期望合计 ' + fmt(en.totalExpected) + '（按编排轴确定性结算）'
        : '该轴没有可结算的行动';
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { status.textContent = text; }, 400);
    }
    } catch (err) {
      // 结算异常（如异常配置导致栈溢出）不允许静默：结果区给出可见错误（警示色，不与普通说明混淆），
      // 并立即写入 aria-live 播报区（清掉旧的成功播报去抖定时器，避免过期「已重新结算」盖住错误）
      clearTimeout(statusTimer);
      const box = $('results');
      const hadFocusInBox = document.activeElement && box && box.contains(document.activeElement);   // 出错时焦点常留在结果区：覆盖后聚焦 runBtn，不掉回页首
      const msg = '结算出错：' + (err && err.message ? err.message : '未知错误');
      if (box) box.innerHTML = '<p class="res-error">' + msg + '。请尝试「清空」（可用撤销找回）或缩短技能轴，或展开「入场设置」（窄屏时位于技能轴下方）后点「全部重置（数值 + 技能轴）」重试。</p>';
      const status = $('resultsStatus');
      if (status) status.textContent = msg;
      const sumEl = $('axisSummaryText');
      if (sumEl) sumEl.textContent = '结算出错（原因与处理见下方结果区）';
      // 失效全部跳过重建签名：否则 Ctrl+Z 回到出错前恰好同签名的轴时，成功结算会被误判 unchanged
      // 而跳过重建——结果区驻留「结算出错」与吸顶摘要互相矛盾，且只有再改配置打破签名才能恢复
      lastResultSig = null;
      lastRenderState = null;
      lastRender = null;
      if (hadFocusInBox) { const b = $('runBtn'); if (b) b.focus(); }
    }
  }

  function pickCfg() {
    return {
      points: cfg.points, pesStacks: cfg.pesStacks, seq: cfg.seq,
      kappa: cfg.kappa, passiveReduce: cfg.passiveReduce, passiveInsightReduce: cfg.passiveInsightReduce,
      enablePermGrowths: cfg.enablePermGrowths, permChannel: cfg.permChannel, pesInsightBuff: cfg.pesInsightBuff,
      c37Aoe: cfg.c37Aoe, pesAoe: cfg.pesAoe, pesSelfQueueFace: cfg.pesSelfQueueFace,
      terminateChaseSeparate: cfg.terminateChaseSeparate, skill: cfg.skill,
      stats: {
        c37: engineStats('c37'), hong: engineStats('hong'), pes: engineStats('pes'),
      },
      enemy: cfg.enemy,
    };
  }

  let restOpen = false;        // 「展开其余序列」折叠状态（自动刷新后保持）
  // 「每一下伤害构成」折叠状态：null = 自动（短轴展开 / 长轴收起），true/false = 用户手动开合后固定。
  // 手动开合持久化到 localStorage（与侧栏开合记忆策略一致），刷新后仍尊重用户选择
  let hitsOpen = (() => {
    try { const v = localStorage.getItem('insight-hits-open'); return v === '1' ? true : v === '0' ? false : null; }
    catch (e) { return null; }
  })();
  let hitsPrefPending = false;   // 按钮驱动的开合已写好偏好：toggle 事件异步到达时据此跳过，不覆盖
  let hitsSessionOpen = null;    // 自动模式下的会话级开合：summary「看一眼」在本会话内记住（不写 localStorage），刷新后回自动判定

  let lastRenderState = '';    // 结果区形态签名（折叠状态 + 断点）：与内容签名共同决定是否需要重建
  function renderResults(en, modalSim, unchanged) {
    const box = $('results');
    const hasAtk = en.sequences.some(s => s.text !== '');
    if (!cfg.seq.length || !hasAtk) {
      const ae = document.activeElement;
      if (ae && box.contains(ae)) $('runBtn').focus();
      box.innerHTML = '<p class="hint">' + (!cfg.seq.length ? '轴为空，没有可结算的行动。' : '该轴没有任何实际出手（所有步骤都被跳过）。') + '</p>';
      lastRenderState = '';
      return;
    }
    // 内容签名未变且折叠形态 / 断点也未变时跳过整体重建：保住悬停高亮、正在拖选的文本、mousedown→click 之间的按钮
    // （焦点有救援，但悬停 / 选择 / 点击竞态没有——不重建才是唯一保险）
    const stateKey = [hitsOpen, hitsSessionOpen, restOpen, window.innerWidth > 1180 ? 'w' : 'n'].join('|');
    if (unchanged && stateKey === lastRenderState) return;
    lastRenderState = stateKey;

    // 焦点救援：记录焦点所在情景面板 / 序列「明细」按钮，重建后恢复
    const prevToggleKey = (() => {
      const el = document.activeElement;
      if (!el || !box.contains(el)) return null;
      const panel = el.closest('.scn-panel');
      return panel ? panel.dataset.key : null;
    })();
    const prevSeqBtnIdx = (() => {
      const el = document.activeElement;
      if (!el || !el.closest || !el.closest('button[data-seq-idx]')) return null;
      return el.closest('button[data-seq-idx]').getAttribute('data-seq-idx');
    })();
    // 焦点在折叠 summary 上（每一下伤害构成 / 展开其余序列）也要救援：这是长轴折叠态该卡唯一的键盘入口
    const prevSummaryKey = (() => {
      const el = document.activeElement;
      if (!el || !el.closest || !el.closest('summary')) return null;
      const det = el.closest('details');
      if (!det) return null;
      return det.id === 'hitsDetails' ? 'hits' : det.id === 'restSeqDetails' ? 'rest' : null;
    })();
    // 焦点在键盘钩子增强的表容器上（←→ 横滚中）：重建后找回容器并还原滚动位置
    const prevResScroll = (() => {
      const el = document.activeElement;
      if (!el || !el.classList || !box.contains(el) || !el.classList.contains('cmp-scroll') || !el.hasAttribute('tabindex')) return null;
      return { x: el.scrollLeft, y: el.scrollTop };
    })();
    // 焦点落在溢出击卡片（或其公式行）上时也要救援：按（击序号, 行序号）记录，重建后找回。
    // 只在命中卡片的 .hit-block 上计数——序列明细面板里也有 .atk-item（atkRow 输出），混入会错位。
    // row = -1 表示焦点在击卡片容器本身
    const prevHitOv = (() => {
      const ae = document.activeElement;
      if (!ae || !ae.classList) return null;
      const items = Array.from(box.querySelectorAll('.atk-item.hit-block'));
      const item = ae.closest('.atk-item.hit-block');
      if (!item || !item._hitOv) return null;
      const onRow = ae.classList.contains('hit-formula') && item.contains(ae);
      return {
        item: items.indexOf(item),
        row: onRow ? Array.from(item.querySelectorAll('.hit-formula')).indexOf(ae) : -1,
        step: (item.querySelector('.atk-step') || {}).textContent || '',   // 身份特征（#N）：击数错位时校验，避免聚焦到顺位补位的另一击
      };
    })();
    // 卡片自身控件（回顶按钮 / 收起按钮 / 扁平态 h3）的焦点救援：改动重建后按形态找回，不掉回页首
    const prevHitsCtl = (() => {
      const el = document.activeElement;
      if (!el || !el.closest) return null;
      if (el.closest('[data-hits-top]')) return 'top';
      if (el.closest('[data-hits-minimize]')) return 'collapse';   // 收起为摘要后重建为折叠形态：目标与收起按钮一致
      if (el.closest('[data-hits-collapse]')) return 'collapse';
      if (el.closest('[data-hits-auto]')) return 'collapse';   // 恢复自动后重建：折叠态回 summary、扁平态回回顶按钮，不掉回 body
      const card = el.closest('#hitsCard');
      return card && el === card.querySelector('h3') ? 'h3' : null;
    })();
    // 重建前记录所有公式行的横向滚动位置：自动重结算后逐行还原，避免玩家滚开查看的行全部弹回行首。
    // 收起态（display:none）行 scrollLeft 恒为 0，优先取滚动时记录的 _savedScroll（「收起→改动→再展开」场景）；
    // 连同 .atk-step 的 #N 一起记录（删轴后卡片顺位会变，按下标对位会把滚动位置还原到别的击上）
    const prevHitScrolls = Array.from(box.querySelectorAll('.atk-item.hit-block'))
      .map(item => ({
        step: (item.querySelector('.atk-step') || {}).textContent || '',
        scrolls: Array.from(item.querySelectorAll('.hit-formula')).map(el => el._savedScroll || el.scrollLeft),
      }));

    const modal = en.sequences[0];

    // 期望总览
    let html = '<div class="card cmp-box"><h3>伤害总览（暴击期望口径，确定性结算；各角色独立累计）</h3><div class="cmp-scroll"><table class="cmp-table"><thead><tr><th scope="col">角色</th><th scope="col">期望伤害</th><th scope="col">最小 / 最大</th></tr></thead><tbody>';
    const minS = en.sequences.reduce((m, s) => ({ c37: Math.min(m.c37, s.sums.c37), hong: Math.min(m.hong, s.sums.hong), pes: Math.min(m.pes, s.sums.pes) }), { c37: Infinity, hong: Infinity, pes: Infinity });
    const maxS = en.sequences.reduce((m, s) => ({ c37: Math.max(m.c37, s.sums.c37), hong: Math.max(m.hong, s.sums.hong), pes: Math.max(m.pes, s.sums.pes) }), { c37: 0, hong: 0, pes: 0 });
    // 合计行取「整条序列三角色之和」的真实极值（各角色极值往往不在同一条序列中，独立相加会失真）
    const sumOf = (s) => s.sums.c37 + s.sums.hong + s.sums.pes;
    const minT = en.sequences.reduce((m, s) => Math.min(m, sumOf(s)), Infinity);
    const maxT = en.sequences.reduce((m, s) => Math.max(m, sumOf(s)), 0);
    for (const id of ['hong', 'c37', 'pes']) {
      html += '<tr><th scope="row" class="cmp-char" style="color:' + CHARS[id].color + '">' + CHARS[id].name + '</th>' +
        '<td><b>' + fmt(en.charExpected[id]) + '</b></td>' +
        '<td>' + fmt(minS[id]) + ' / ' + fmt(maxS[id]) + '</td></tr>';
    }
    html += '<tr><th scope="row" class="cmp-char">合计期望</th><td><b>' + fmt(en.totalExpected) + '</b></td><td>' + fmt(minT) + ' / ' + fmt(maxT) + '</td></tr>';
    html += '</tbody></table><p class="hint">按编排轴确定性结算（除暴击期望外无随机）：判定命中与否由轴上的「判中」标记声明，不插队。此处数值即该轴打出的实际期望。</p></div></div>';

    // 每一下伤害构成（常驻卡片，排在序列表之前）：按最可能序列逐击展示各系数与该击期望伤害
    if (modalSim) {
      // 逐击分组：atk 事件 + 其后紧跟的 chase（终结技追伤单独结算）归入同一击，追伤值并入「这一击期望」
      const blocks = [];
      for (const ev of modalSim.log) {
        if (ev.kind === 'atk') blocks.push({ atk: ev, chases: [] });
        else if (ev.kind === 'chase' && blocks.length) blocks[blocks.length - 1].chases.push(ev);
      }
      const lowProb = modal.prob < 0.2;
      // 长轴整卡平铺会把序列表 / 明细推得很远：超过阈值默认收起为折叠面板（用户手动开合后跨自动刷新固定）。
      // 阈值按视口宽度区分：宽屏（与 .insight-cols 单栏断点一致取 1181px+）平铺不拥挤，放宽到 15 击；
      // 首访默认轴（约 13 击）在宽屏直接展开，玩家第一眼能看到这张主打卡片。
      // 手动表达过偏好（hitsOpen 非 null）时恒用折叠形态：收起选择不会因窗口拉宽被静默推翻，展开选择也保留收起入口
      const wide = window.matchMedia && window.matchMedia('(min-width: 1181px)').matches;
      let collapse;
      let open;
      if (hitsOpen !== null) {
        collapse = true; open = hitsOpen;                     // 手动偏好：恒折叠形态
      } else {
        collapse = blocks.length > (wide ? 15 : 8);           // 形态始终按阈值判定：会话记忆不接管形态选择
        open = !collapse;
        if (collapse && hitsSessionOpen !== null) open = hitsSessionOpen;   // 本应折叠时，「看一眼」的会话开合作为初始 open（长轴下不被自动合上）
        else if (!collapse && hitsSessionOpen !== null) hitsSessionOpen = null;   // 轴变短走扁平形态：残留会话记忆静默清理（避免出现无效的「清除记忆」按钮）
      }
      const pathTotal = blocks.reduce((s, b) => s + b.atk.calc.final + b.chases.reduce((x, ev) => x + ev.dmg, 0), 0);
      const cardHead = '每一下伤害构成（按编排轴结算）';
      const critNote = '（暴击期望口径）';   // 两态共用同一拼接，杜绝口径尾注漂移
      const lowMark = '';
      // 展开即见第一击：完整口径说明集中到卡尾；卡顶只留两行决策性信息——#N/轴 N 精简图例（解释紧跟的击行标记）与低概率 ⚠
      const inner =
        '<p class="hint">#N = 引擎实际出手序号 · 轴 N = 你编排的第 N 步（完整图例见卡尾说明）</p>' +
        '<div class="scn-detail">' + blocks.map(b => hitRow(b.atk, b.chases)).join('') + '</div>' +
        '<p class="hint"><b>#N = 引擎实际出手序号；轴 N = 你编排的第 N 步</b>（被跳过的轴步不出现，故轴 N 可能不连续；终结攻击由轴末自动发动、不属于任何编排步，故无轴 N 标记）。以下为该轴的逐击实际数值（暴击期望口径）。逐击展示每个系数（攻防项 / 克制 / 创伤面 / 洞知面 / 暴击期望 / 最终减免 / 倍率）与该击的主段、稳态段、伤害；更完整的来源拆分见页面底部「结算路径明细」卡片。</p>' +
        '<p class="hint hit-keys-hint">公式行过宽时可在行内横向滚动：触屏直接滑动；键盘用户聚焦击卡片后 ↓ 进入公式行、↑ ↓ 在行间移动、← → 滚动当前行、Home / End 把当前行跳到行首 / 行尾（焦点还在击卡片上时则跳到首行 / 末行）。仅公式行过宽的击卡片会进入 Tab 链；未溢出的卡片内容完整可见、无需滚动操作。</p>';
      if (collapse) {
        // summary title 随模式披露持久化语义：两种折叠态视觉相同，但 summary 开合的生命周期不同（手动=永久 / 自动=本次访问）
        const sumModeTitle = hitsOpen !== null
          ? '当前为手动模式：开合会被记住（刷新后仍生效），可用下方「恢复自动开合」退出'
          : '当前为自动开合：随手开合仅本次访问有效，刷新后恢复自动判定';
        // 折叠摘要省略口径尾注（窄屏一行），口径解释放进 title（悬停可见、零行宽成本）
        const sumCritTitle = '；路径合计为暴击期望口径，与上方总览的加权期望不同';
        html += '<div class="card cmp-box" id="hitsCard"><details class="help-details" id="hitsDetails"' + (open ? ' open' : '') + '>' +
          // aria-label 精简可达名称：不写「已展开/已收起」——details 原生已播报开合状态，写死会过期自相矛盾；低概率 ⚠ 是收起态的决策依据，读屏也要能听到
          '<summary title="' + sumModeTitle + sumCritTitle + '" aria-label="每一下伤害构成，共 ' + blocks.length + ' 击，合计 ' + fmt(pathTotal) + '，暴击期望口径' + (hitsOpen !== null ? '，手动模式，开合会被记住' : '，自动开合，本次访问内有效') + '，回车或空格展开 / 收起逐击明细">' +
          '<h3 class="hits-sum-h3">' + cardHead + '</h3> <span class="atk-tag" title="' + sumModeTitle + '">开合：' + (hitsOpen !== null ? '手动（记忆）' : '自动') + '</span> —— 共 ' + blocks.length + ' 击 · 合计 ' + fmt(pathTotal) + '。点击 / 回车 / 空格展开 / 收起逐击明细</summary>' +
          // 展开态卡顶也给「收起为摘要」：长卡读到开头想收起并记住，不必滚到卡底（与卡尾按钮同款行为）
          '<div class="hits-end"><button class="mini-btn" data-hits-collapse aria-label="收起为摘要（卡片顶部）" title="收起为只留一行摘要的形态；会记住此选择（刷新后仍作用于所有轴），下方「恢复自动开合」可撤销">收起为摘要</button></div>' + inner +
          '<div class="hits-end"><button class="mini-btn" data-hits-collapse aria-label="收起为摘要（卡片末尾）" title="收起为只留一行摘要的形态；会记住此选择（刷新后仍作用于所有轴），下方「恢复自动开合」可撤销">收起为摘要</button></div></details>' +
          '<p class="hint">折叠态摘要行的「开合：自动」表示随手开合仅本次访问有效（刷新后回自动判定），「开合：手动（记忆）」则会记住你的选择（可用卡外「恢复自动开合」撤销）。</p>' +
          // 「恢复自动开合」放 details 外：手动 / 会话级折叠态下也常驻可见，不用展开整卡去找退出入口。
          // 自动模式（会话级开合）下文案改「清除本次开合记忆」——按钮此刻的真实语义，避免与「开合：自动」徽标自相矛盾
          ((collapse && (hitsOpen !== null || hitsSessionOpen !== null)) ? '<div class="hits-end"><button class="mini-btn" data-hits-auto title="清除手动偏好与会话级开合，恢复按轴长自动开合（宽屏 >15 击、窄屏 >8 击时默认收起）">' + (hitsOpen !== null ? '恢复自动开合' : '清除本次开合记忆（回到自动判定）') + '</button></div>' : '') + '</div>';
      } else {
        // 扁平态标题与折叠态 summary 信息对齐：击数、路径合计、口径尾注与低概率 ⚠ 直接可见（critNote 共用同一拼接）。
        // 卡顶给「收起为摘要」入口：读完开头想收起不必滚完整卡（点击后恒用折叠形态）
        html += '<div class="card cmp-box" id="hitsCard"><h3>' + cardHead + ' —— 共 ' + blocks.length + ' 击 · 合计 ' + fmt(pathTotal) + critNote + '</h3>' +
          '<div class="hits-end"><button class="mini-btn" data-hits-minimize aria-label="收起为摘要（卡片顶部）" title="改为折叠形态：只留一行摘要（击数与路径合计），点摘要可再展开；会记住此选择（刷新后仍作用于所有轴），折叠后可用「恢复自动开合」撤销">收起为摘要</button></div>' + inner +
          '<div class="hits-end"><button class="mini-btn" data-hits-minimize aria-label="收起为摘要（卡片末尾）" title="改为折叠形态：只留一行摘要（击数与路径合计），点摘要可再展开；会记住此选择（刷新后仍作用于所有轴），折叠后可用「恢复自动开合」撤销">收起为摘要</button> <button class="mini-btn" data-hits-top>↑ 回到卡片顶部</button></div></div>';
      }
    }

    // 执行序列（确定性：唯一一行）；结构保留表格以便「明细」回放入口一致
    const TOP_N = 15;
    const top = en.sequences.slice(0, TOP_N);
    const rest = en.sequences.slice(TOP_N);
    const seqRow = (s, idx) => {
      const sum = sumOf(s);
      return '<tr><td class="seq-no">' + (idx + 1) + '</td><td class="seq-prob">' + fmtPct(s.prob) + '</td><td class="seq-text">' + s.text + '</td>' +
        '<td>' + fmt(s.sums.hong) + '</td><td>' + fmt(s.sums.c37) + '</td><td>' + fmt(s.sums.pes) + '</td>' +
        '<td class="seq-sum">' + fmt(sum) + '</td>' +
        '<td class="seq-detail-col"><button class="mini-btn" data-seq-idx="' + idx + '" aria-label="查看序号 ' + (idx + 1) + ' 行序列明细" title="回放该序列，查看逐段伤害明细">明细</button></td></tr>';
    };
    html += '<div class="card cmp-box"><h3>执行序列（确定性结算，共 ' + en.sequences.length + ' 行，概率 100%）</h3><div class="cmp-scroll"><table class="cmp-table"><thead><tr><th scope="col">序号</th><th scope="col">概率</th><th scope="col">实际打出的攻击序列</th><th scope="col">红弩箭SP</th><th scope="col">37</th><th scope="col">佩施塔</th><th scope="col">合计</th><th scope="col" class="seq-detail-col">明细</th></tr></thead><tbody>';
    top.forEach((s, k) => { html += seqRow(s, k); });
    if (rest.length) {
      html += '</tbody></table></div><details class="help-details" id="restSeqDetails"' + (restOpen ? ' open' : '') + '><summary>其余 ' + rest.length + ' 行序列 —— 点击 / 回车 / 空格展开 / 收起</summary><div class="cmp-scroll"><table class="cmp-table"><thead><tr><th scope="col">序号</th><th scope="col">概率</th><th scope="col">实际打出的攻击序列</th><th scope="col">红弩箭SP</th><th scope="col">37</th><th scope="col">佩施塔</th><th scope="col">合计</th><th scope="col" class="seq-detail-col">明细</th></tr></thead><tbody>';
      rest.forEach((s, k) => { html += seqRow(s, TOP_N + k); });
      html += '</tbody></table></div></details>';
    } else {
      html += '</tbody></table></div>';
    }
    html += '<p class="hint">序列为按编排轴实际打出的攻击（含轴末终结攻击，被跳过的步骤不出现）；右侧为各角色伤害与合计，点「明细」可回放逐段伤害。</p></div>';
    html += '<div id="seqDetailPanel"></div>';

    // 结算路径逐段明细
    if (modalSim) {
      html += '<div class="card scn-panel" data-key="modal"><div class="scn-head"><h3>结算路径明细（与上方「每一下伤害构成」同一路径，查看更细的来源拆分）</h3>' +
        '<button class="scn-toggle mini-btn" aria-expanded="false" aria-controls="scn-detail-modal">展开逐段明细</button></div><div class="scn-detail" id="scn-detail-modal">';
      html += renderLog(modalSim.log);
      html += '</div></div>';
    }
    box.innerHTML = html;

    // 公式行溢出兜底可达性：出现横向滚动时给键盘用户一个可聚焦容器，左右方向键即可滚动查看被截断的「= 数值」。
    // 窗口缩放 / 旋转后溢出状态会变化：每次渲染与 resize（防抖）都重跑检测，不再溢出的行清理掉 tabindex / 地标角色
    applyHitOverflow(box);
    // 折叠 summary 焦点救援：重建后按原入口找回；折叠形态已消失时回退到原上下文附近（hits→首张击卡片、
    // 其余序列→第一个「明细」按钮），都不存在才落到 runBtn——与 prevHitOv 的「贴近原上下文」策略一致
    if (prevSummaryKey) {
      const det = box.querySelector(prevSummaryKey === 'hits' ? '#hitsDetails' : '#restSeqDetails');
      const sum = det && det.querySelector('summary');
      if (sum) sum.focus();
      else if (prevSummaryKey === 'hits') {
        const first = box.querySelector('.atk-item.hit-block');
        if (first) {
          if (first._hitOv) first.focus();   // 已是 roving tabindex 的溢出卡：保持 tabIndex=0，避免被降为 -1 后永久退出 Tab 链
          else { first.tabIndex = -1; first.focus(); }
        }
        else { const b = $('runBtn'); if (b) b.focus(); }
      } else {
        const btn = box.querySelector('button[data-seq-idx]');
        if (btn) btn.focus();
        else { const b = $('runBtn'); if (b) b.focus(); }
      }
    }
    // 卡片控件焦点救援：折叠态回「收起按钮」（缺失则 summary）、扁平态回「回顶按钮」（缺失则 h3）、都不在落 runBtn
    if (prevHitsCtl) {
      const det = box.querySelector('#hitsDetails');
      let target;
      if (det) {
        target = det.querySelector('[data-hits-collapse]') || det.querySelector('summary');
      } else if (prevHitsCtl === 'top') {
        target = box.querySelector('[data-hits-top]') || box.querySelector('#hitsCard h3');
      } else {
        // 原点击在卡顶（summary / 收起按钮 / 恢复自动）：变扁平后回卡顶 h3，不把视口甩到卡底的回顶按钮
        target = box.querySelector('#hitsCard h3') || box.querySelector('[data-hits-top]');
      }
      if (target) {
        if (target.tagName === 'H3') target.tabIndex = -1;
        focusEl(target);   // 跨断点自动收起后按钮可能已不可见：可见性守卫回退 summary / runBtn
      }
      else { const b = $('runBtn'); if (b) b.focus(); }
    }
    // 焦点落点可见性守卫：闭合 details 内的元素 focus() 会静默失败，统一回退折叠 summary / runBtn（自包含：无 TDZ 依赖）
    function focusEl(el) {
      const d = box.querySelector('#hitsDetails');
      const sum = d && d.querySelector('summary');
      const canF = (x) => !!(x && x.offsetParent !== null);
      if (canF(el)) { el.focus(); return; }
      if (canF(sum)) sum.focus();
      else { const b = $('runBtn'); if (b) b.focus(); }
    }
    // 逐行还原横向滚动位置（不再溢出的行会自然钳回 0）：按 .atk-step 的 #N 身份找回原击（找不到整卡放弃），
    // 行数变化（稳态段增减）→ 行序号语义错位，宁可不还原也不还原错位
    {
      const items = Array.from(box.querySelectorAll('.atk-item.hit-block'));
      prevHitScrolls.forEach(rec => {
        const item = items.find(it => {
          const s = it.querySelector('.atk-step');
          return s && s.textContent === rec.step;
        });
        if (!item) return;
        const rows = Array.from(item.querySelectorAll('.hit-formula'));
        if (rows.length !== rec.scrolls.length) return;
        rows.forEach((el, j) => {
          if (rec.scrolls[j]) {
            el._savedScroll = rec.scrolls[j];   // 同步记忆：后续「收起→再展开」路径据此还原
            el.scrollLeft = rec.scrolls[j];     // 收起态行不可见时 scrollLeft 赋值无效，_savedScroll 保证展开还原
          }
        });
      });
    }
    // 焦点救援：重建前焦点在溢出击卡片 / 公式行上 → 找回同位置（仍溢出时聚焦并还原滚动位置；
    // 不再溢出时与 resize 路径同策略：焦点挪到所属击本身，不掉回 body）
    if (prevHitOv) {
      const item = box.querySelectorAll('.atk-item.hit-block')[prevHitOv.item];
      // 身份校验：改轴删击后索引可能顺位落到另一击上（.atk-step 的 #N 一致才算找回原击）
      const stepEl = item && item.querySelector('.atk-step');
      const valid = item && stepEl && stepEl.textContent === prevHitOv.step;
      // 长轴自动收起后击卡片/公式行在闭合 details 内、不可聚焦：统一回退到折叠 summary（上方 focusEl 助手）
      if (valid && item._hitOv) {
        if (prevHitOv.row < 0) {
          focusEl(item);
        } else {
          const el = item.querySelectorAll('.hit-formula')[prevHitOv.row];
          focusEl(el && el._hitOvRow ? el : item);
        }
      } else if (valid) {
        // 原击还在但不再溢出：临时 tabIndex=-1 聚焦（DOM 上已有 tabIndex=0 时直接聚焦，防标记与 DOM 脱钩）
        if (item.getAttribute('tabindex') === '0') focusEl(item);
        else { item.tabIndex = -1; focusEl(item); }
      } else {
        // 原击已不存在 / 错位到别的击：回退第一张击卡片（溢出卡保持 tabIndex=0 不降级），无卡片才落到 runBtn
        const first = box.querySelector('.atk-item.hit-block');
        if (first) {
          if (first._hitOv || first.getAttribute('tabindex') === '0') focusEl(first);
          else { first.tabIndex = -1; focusEl(first); }
        }
        else focusEl(null);
      }
    }
    if (!hitOvResizeBound) {
      hitOvResizeBound = true;
      let t = 0;
      window.addEventListener('resize', () => {
        clearTimeout(t);
        t = setTimeout(() => { const b = $('results'); if (b) applyHitOverflow(b); }, 200);
      });
    }

    // 序列「明细」按钮：回放该序列逐段伤害
    const seqPanel = box.querySelector('#seqDetailPanel');
    const renderSeqDetail = (idx, fromBtn) => {
      const s = en.sequences[idx];
      if (!s || !seqPanel) return;
      const sim = S.simulate(pickCfg());
      seqPanel.innerHTML = '<div class="card scn-panel" data-key="seq"><div class="scn-head"><h3>执行序列明细（第 ' + (idx + 1) + ' 行）</h3><button class="mini-btn" data-seq-close>收起明细</button></div><div class="scn-detail">' + renderLog(sim.log) + '</div></div>';
      seqPanel.querySelector('[data-seq-close]').addEventListener('click', () => {
        seqDetailKey = null;
        seqPanel.innerHTML = '';
        if (fromBtn) focusEl(fromBtn);   // 来源按钮可能已随「其余序列」折叠不可见：可见性守卫统一回退
        else {
          // 自动刷新恢复的面板没有来源按钮：回退聚焦序列表第一个可见「明细」按钮，键盘焦点不掉到页首
          const b = Array.from(document.querySelectorAll('button[data-seq-idx]')).find((x) => x.offsetParent !== null);
          if (b) b.focus();
        }
      });
    };
    for (const btn of box.querySelectorAll('button[data-seq-idx]')) {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.seqIdx);
        seqDetailKey = en.sequences[idx] ? en.sequences[idx].text : null;   // 按序列文本记录：自动刷新后可找回
        renderSeqDetail(idx, btn);
        seqPanel.scrollIntoView({ behavior: smoothScroll ? 'smooth' : 'auto', block: 'nearest' });
      });
    }
    // 自动刷新后恢复展开中的序列明细；轴已改动使原序列不复存在时收起并提示
    if (seqPanel && seqDetailKey !== null) {
      const idx = en.sequences.findIndex(x => x.text === seqDetailKey);
      if (idx >= 0) renderSeqDetail(idx, null);
      else {
        seqDetailKey = null;
        seqPanel.innerHTML = '<p class="hint">技能轴已改动，原序列明细已收起，可在序列表重新点「明细」。</p>';
      }
    }
    // 键盘焦点救援：序列表「明细」按钮在重建后回到原行按钮（不可见时由 focusEl 回退，不静默掉 body）
    if (prevSeqBtnIdx !== null) {
      const b = box.querySelector('button[data-seq-idx="' + prevSeqBtnIdx + '"]');
      if (b) focusEl(b);
      else { const rb = $('runBtn'); if (rb) rb.focus(); }
    }
    if (prevSeqBtnIdx === null && prevResScroll !== null) {
      const sc = box.querySelector('.cmp-scroll[tabindex]');
      if (sc) { sc.focus({ preventScroll: true }); sc.scrollLeft = prevResScroll.x; sc.scrollTop = prevResScroll.y; }
      else { const rb = $('runBtn'); if (rb) rb.focus({ preventScroll: true }); }   // 不再溢出：落到同区恒可用的 runBtn
    }

    // 刷新高亮：让「改动已生效」对视觉用户可感知（结果区在页面底部，视口外改动易被忽略）。
    // 结果未变的重渲染（跨断点等）不闪：闪了反而暗示「数值变了」
    const overview = box.querySelector('.cmp-box');
    if (overview && !unchanged) {
      overview.classList.remove('res-flash');
      void overview.offsetWidth;                          // 重置动画
      overview.classList.add('res-flash');
      setTimeout(() => overview.classList.remove('res-flash'), 600);
    }

    // 明细展开状态（改动自动刷新后保持）：按 key 精确取「最可能路径」面板，
    // 不能取第一个 .scn-panel——序列明细面板（#seqDetailPanel 内）排在它之前且没有 .scn-toggle，会致 null 崩溃
    const panel = box.querySelector('.scn-panel[data-key="modal"]');
    if (panel) {
      const det = panel.querySelector('.scn-detail');
      const btn = panel.querySelector('.scn-toggle');
      const apply = (open) => {
        det.style.display = open ? '' : 'none';
        btn.textContent = open ? '收起逐段明细' : '展开逐段明细';
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      apply(detailOpen);
      btn.addEventListener('click', () => {
        const open = det.style.display === 'none';
        apply(open);
        detailOpen = open;
      });
    }

    // 「展开其余序列」折叠状态保持（与逐段明细同策略）
    const restEl = box.querySelector('#restSeqDetails');
    if (restEl) restEl.addEventListener('toggle', () => {
      restOpen = restEl.open;
      if (!restEl.open && restEl.contains(document.activeElement)) {   // 收起时焦点在表内：救援到 summary（与 hitsDetails 同策略）
        const sum = restEl.querySelector('summary');
        if (sum) sum.focus();
      }
    });

    // 「每一下伤害构成」折叠状态保持（仅长轴折叠形态下存在）
    const hitsEl = box.querySelector('#hitsDetails');
    // 卡片末尾的收起 / 回顶按钮：长卡逐击看到最后不用再滚回顶部找入口
    // 折叠形态有卡顶 / 卡尾两个「收起为摘要」按钮（行为一致）：逐个绑定，不能单数查询漏掉卡尾入口
    for (const collapseBtn of box.querySelectorAll('[data-hits-collapse]')) {
      if (!hitsEl) break;
      collapseBtn.addEventListener('click', () => {
        hitsPrefPending = true;   // 按钮驱动：偏好已写，随后的异步 toggle 事件不再覆盖
        hitsEl.open = false;
        hitsOpen = false;
        try { localStorage.setItem('insight-hits-open', '0'); } catch (e5) { /* 存满则忽略 */ }
        const sum = hitsEl.querySelector('summary');
        if (sum) sum.focus();
      });
    }
    const topBtn = box.querySelector('[data-hits-top]');
    if (topBtn) topBtn.addEventListener('click', () => {
      const card = box.querySelector('#hitsCard');
      const h = card && card.querySelector('h3');
      if (h) {
        h.tabIndex = -1;
        h.focus({ preventScroll: true });   // 先无滚动聚焦、再平滑滚到落点（与 jumpResults 同款，避免「顿一下再滚」）
        h.scrollIntoView({ behavior: smoothScroll ? 'smooth' : 'auto', block: 'start' });
      }
    });
    // 形态切换类按钮：配置未变时直接用缓存的结算结果重渲染（runAll 的全量重枚举会造成可感知卡顿）
    const rerenderHitsSilent = () => {
      const rbox = $('results');
      if (!rbox || !lastRender || lastRender.cfgKey !== JSON.stringify(pickCfg())) return false;
      renderResults(lastRender.en, lastRender.modalSim, true);
      return true;
    };
    // 扁平形态有卡顶 / 卡尾两个「收起为摘要」按钮（行为一致）：逐个绑定
    for (const minBtn of box.querySelectorAll('[data-hits-minimize]')) {
      minBtn.addEventListener('click', () => {
        hitsOpen = false;   // 收起为摘要：恒用折叠形态（跨断点 / 跨刷新都尊重这一选择）
        try { localStorage.setItem('insight-hits-open', '0'); } catch (e6) { /* 存满则忽略 */ }
        if (!rerenderHitsSilent()) runAll();   // 同步重渲染，点击即收起
      });
    }
    const autoBtn = box.querySelector('[data-hits-auto]');
    if (autoBtn) autoBtn.addEventListener('click', () => {
      const wasManual = hitsOpen !== null;   // 两种模式按钮文案不同（恢复自动开合 / 清除本次开合记忆），播报与点击的按钮保持一致
      hitsOpen = null;          // 清除手动偏好，恢复按轴长自动开合（宽 >15 / 窄 >8 击收起）
      hitsSessionOpen = null;   // 会话级「看一眼」也一并清除，让自动判定真正生效
      try { localStorage.removeItem('insight-hits-open'); } catch (e7) { /* 忽略 */ }
      if (!rerenderHitsSilent()) runAll();
      // 长轴下自动判定常为收起：点击后形态可能完全不变。announce 双通道都在视口外，就地在卡内显示一次性提示。
      // 注意：上面已整体重建 #hitsCard，旧按钮已不在 DOM——挂载点必须从新 DOM 重新查询（新按钮旁，扁平态则卡顶标题后）
      const nowCollapsed = !!box.querySelector('#hitsDetails');
      const msg = (wasManual ? '已恢复自动开合' : '已清除本次开合记忆') + '（当前轴长下自动为' + (nowCollapsed ? '收起' : '展开') + '）';
      announce(msg, 'axis');   // hitsCard 处有就地 hits-tip；restoreNotice 现有 role=status，双写会在侧栏展开时读两遍
      const oldTip = box.querySelector('.hits-tip');
      if (oldTip) oldTip.remove();                        // 连点去重：先移除旧提示再插新的（与 restore-tip 的复用策略一致）
      const tip = document.createElement('div');
      tip.className = 'hits-tip';
      tip.textContent = msg;
      // 挂载点 = 触发按钮所在的 .hits-end 行（长卡展开态下卡顶与卡底相距一屏以上，锚到卡顶提示会落在视口外）：
      // 行容器 position:relative（css），提示条绝对定位悬浮该行上缘——提示贴着触发点，且不动流内高度
      const endRow = autoBtn.closest('.hits-end') || box.querySelector('#hitsCard .hits-end');
      if (endRow) {
        endRow.appendChild(tip);
        flipIfClipped(tip);
        clearTimeout(tip._t);
        tip._t = setTimeout(() => { if (tip.parentNode) tip.parentNode.removeChild(tip); }, 2500);
      }
    });
    if (hitsEl) hitsEl.addEventListener('toggle', () => {
      if (hitsPrefPending) {
        hitsPrefPending = null;   // 按钮驱动的开合：偏好已由按钮写入并持久化，这里不再覆盖
      } else if (hitsOpen !== null) {
        // 手动模式下用 summary 继续调整偏好
        hitsOpen = hitsEl.open;
        try { localStorage.setItem('insight-hits-open', hitsEl.open ? '1' : '0'); } catch (e2) { /* 存满则忽略 */ }
      } else {
        hitsSessionOpen = hitsEl.open;   // 自动模式：summary 的开合记在会话级（不写 localStorage），边看边改不再被合上
      }
      // hitsOpen === null（自动模式）：summary 的随手开合不持久化为偏好——下次重结算仍按自动判定
      if (!hitsEl.open && hitsEl.contains(document.activeElement)) {
        // 收起时焦点还在卡内容内：移到 summary（该卡收起态唯一的键盘入口），不掉回 body
        const sum = hitsEl.querySelector('summary');
        if (sum) sum.focus();
      }
      if (hitsEl.open) {
        applyHitOverflow(box);   // 收起时行 display:none、scrollWidth=0 被判「不溢出」：展开后必须重判，恢复遮罩 / roving tabindex
        // display:none 期间浏览器会把 scrollLeft 清零：展开后按滚动时记录的值还原（与自动重结算的还原策略一致）
        for (const el of box.querySelectorAll('.hit-formula')) {
          if (el._savedScroll) el.scrollLeft = el._savedScroll;
        }
      }
    });

    // 恢复重建前的键盘焦点
    if (prevToggleKey !== null) {
      const p = box.querySelector('.scn-panel[data-key="' + prevToggleKey + '"]');
      // 序列明细面板没有 .scn-toggle，对应「收起明细」按钮；面板已收起时回退到序列表第一个「明细」按钮
      let btn = p && (prevToggleKey === 'seq' ? p.querySelector('[data-seq-close]') : p.querySelector('.scn-toggle'));
      if (!btn && prevToggleKey === 'seq') btn = box.querySelector('button[data-seq-idx]');
      if (btn) btn.focus();
    }
  }

  function renderLog(log) {
    let out = '';
    for (const e of log) {
      if (e.kind === 'atk') out += atkRow(e);
      else if (e.kind === 'skip') out += '<div class="log-line log-skip">⚠ ' + e.text + '</div>';
      else if (e.kind === 'chase') out += '<div class="log-line log-chase">➤ ' + e.text + '：<b>' + fmt(e.dmg) + '</b></div>';
      else if (e.kind === 'pesbuff') out += '<div class="log-line log-buff">🌿 ' + e.text + '</div>';
      else if (e.kind === 'perm') out += '<div class="log-line log-perm">★ ' + e.text + '</div>';
      else if (e.kind === 'hint') out += '<div class="log-line log-skip">ℹ️ ' + e.text + '</div>';
      else if (e.kind === 'buff') out += '<div class="log-line log-buff">· ' + e.text + '</div>';
    }
    return out;
  }

  /* 每一下伤害构成（常驻卡片行）：一行乘式给出全部系数与该击主段 / 稳态段 / 期望伤害。
     chases = 该击后紧跟的 chase 事件（终结技追伤单独结算），其值并入「这一击期望」与「若全部暴击」 */
  /* 公式行溢出兜底（roving tabindex）：每张溢出的击卡片是一个 Tab 停留点（长轴下避免几十个公式行各占一格），
     聚焦击卡片后 ↑↓ 在公式行间移动、←→ 滚动当前行、Home/End 跳行首行尾；
     行级维护右缘渐隐提示（滚到行尾即隐藏）；role=group 不进读屏地标列表 */
  let hitOvResizeBound = false;
  const hitOvScroll = (ev) => {   // 滚动位置同步两侧渐隐提示：到行尾隐藏右缘、回滚后恢复；滚离行首显示左缘
    const el = ev.currentTarget;
    el._savedScroll = el.scrollLeft;   // 记录最新滚动位置：details 收起/展开（display:none）会把 scrollLeft 清零，展开后按此还原
    const wrap = el.parentNode;
    if (wrap && wrap.classList.contains('hit-wrap')) {
      wrap.classList.toggle('hit-ov-start', el.scrollLeft > 0);
      wrap.classList.toggle('hit-ov-end', el.scrollLeft >= el.scrollWidth - el.clientWidth - 1);
    }
  };
  const hitItemKeydown = (ev) => {
    if (ev.shiftKey) return;   // Shift+方向键 / Home / End 交还浏览器默认行为（如 Firefox 光标浏览下选中文本），不拦截
    const item = ev.currentTarget;
    const rows = Array.from(item.querySelectorAll('.hit-formula'));
    if (!rows.length) return;
    const cur = rows.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (cur < 0 && ev.key === 'ArrowUp') return;   // 容器上 ↑ 不进入行：与「↑ 在行间移动」的心智一致（↓ 进入首行是自然的）
      const ni = cur + (ev.key === 'ArrowDown' ? 1 : -1);
      if (ni < 0 || ni >= rows.length) return;       // 首行 ↑ / 末行 ↓：放行页面滚动，与 chips / 滚动容器钩子的边界策略一致
      rows[ni].focus();
      ev.preventDefault();
    } else if (ev.key === 'Home' || ev.key === 'End') {
      // 焦点在某行：Home/End 把该行滚到行首/行尾（与提示文案「跳行首 / 行尾」一致）；
      // 焦点在容器上（尚未进入公式行）：跳到首行 / 末行（不接管会触发浏览器默认整页滚动）
      if (cur >= 0) {
        const el = rows[cur];
        el.scrollLeft = ev.key === 'Home' ? 0 : el.scrollWidth;
      } else {
        rows[ev.key === 'Home' ? 0 : rows.length - 1].focus();
      }
      ev.preventDefault();
    } else if (cur >= 0) {   // ←→ 仅在焦点位于某行时滚动该行
      const el = rows[cur];
      if (ev.key === 'ArrowRight') { el.scrollLeft += 48; ev.preventDefault(); }
      else if (ev.key === 'ArrowLeft') { el.scrollLeft -= 48; ev.preventDefault(); }
    }
  };
  function applyHitOverflow(box) {
    // 只数命中卡片的 .hit-block（序列明细面板里也有 .atk-item，混入会让「第 N 击」序号虚大）
    const items = Array.from(box.querySelectorAll('.atk-item.hit-block'));
    for (const item of items) {
      const rows = Array.from(item.querySelectorAll('.hit-formula'));
      const overs = rows.map(el => el.scrollWidth > el.clientWidth + 1);
      const anyOver = overs.some(Boolean);
      // 行级：渐隐遮罩类与滚动监听（行 tabindex 恒为 -1，由击容器统一进入）
      rows.forEach((el, i) => {
        const wrap = el.parentNode;
        if (wrap && wrap.classList.contains('hit-wrap')) {
          const classic = el.offsetHeight - el.clientHeight > 2;   // 经典滚动条占据布局高度，遮罩需让出；悬浮滚动条则全高遮罩
          wrap.classList.toggle('hit-ov', overs[i]);
          wrap.classList.toggle('hit-ov-sb', overs[i] && classic);
          wrap.classList.toggle('hit-ov-start', overs[i] && el.scrollLeft > 0);
          wrap.classList.toggle('hit-ov-end', overs[i] && el.scrollLeft >= el.scrollWidth - el.clientWidth - 1);
        }
        if (overs[i] && !el._hitOvRow) { el._hitOvRow = true; el.addEventListener('scroll', hitOvScroll, { passive: true }); }
        else if (!overs[i] && el._hitOvRow) { el._hitOvRow = false; el.removeEventListener('scroll', hitOvScroll); }
      });
      // 击级：一张溢出击卡片一个 Tab 停留点
      if (anyOver && !item._hitOv) {
        item._hitOv = true;
        item.tabIndex = 0;
        item.setAttribute('role', 'group');
        item.addEventListener('keydown', hitItemKeydown);
        for (const el of rows) el.tabIndex = -1;
      } else if (!anyOver && item._hitOv) {
        const focusedInside = document.activeElement && item.contains(document.activeElement);
        item._hitOv = false;
        item.removeAttribute('tabindex');
        item.removeAttribute('role');
        item.removeAttribute('aria-label');
        item.removeEventListener('keydown', hitItemKeydown);
        for (const el of rows) el.removeAttribute('tabindex');
        if (focusedInside) { item.tabIndex = -1; item.focus(); }   // resize 后不再溢出：焦点留在击上，不掉回 body
      }
      if (item._hitOv) {
        // 身份前置（#N 与可见序号同源 / 角色·技能 / 轴 N）、操作说明后置缩短：读屏听到的编号与明眼人看到的「#N」一致
        const stepTxt = (item.querySelector('.atk-step') || {}).textContent || ('#' + (items.indexOf(item) + 1));
        const whoEl = item.querySelector('.atk-char');
        const seqEl = item.querySelector('.atk-seqtag');
        item.setAttribute('aria-label', '击 ' + stepTxt + ' · ' + (whoEl ? whoEl.textContent : '') + (seqEl ? '（' + seqEl.textContent + '）' : '') + '，含横向滚动公式行：↓ 进入行，↑ ↓ 行间移动，← → 滚动，Home / End 行首行尾（卡片上则跳首 / 末行）');
      }
    }
    // 宽屏下公式行通常能自然折行、无任何溢出：键盘滚动说明是纯噪音，按实际溢出状态显隐
    const keysHint = box.querySelector('.hit-keys-hint');
    if (keysHint) keysHint.style.display = items.some(it => it._hitOv) ? '' : 'none';
  }

  function hitRow(e, chases) {
    const c = e.calc;
    const tags = [];
    if (e.term) tags.push('终结');
    if (e.free) tags.push('免点');
    if (e.aoe && !e.term) tags.push('群体');
    tags.push(e.cost > 0 ? '耗 ' + e.cost + ' 点' : '0 点');

    // 每个原子包一层 nowrap span：数值永不断行，原子间以空格 / × 提供换行点
    const fac = (s) => '<span class="hit-fac">' + s + '</span>';
    // 因子显示用模块级 fmtX（4 位小数 + 千分位，两卡共用同一精度）：逐因子乘起来能与结果对上

    // 暴击期望 = 1 + 暴击率 × (暴伤面 − 1)：展开写法可直接验算；暴击率 100% 时期望即暴伤面
    let critRatePct = String(Math.round(c.critRate * 1000) / 10);
    if (c.critRate < 1 && parseFloat(critRatePct) >= 100) critRatePct = String(Math.round(c.critRate * 10000) / 100);   // 99.97% 这类输入四舍五入到 100% 会让展开式自相矛盾，多留一位小数
    const critFloorContent = (c.critMulRaw < 1.1) ? '触发下限 1.1，原值 ' + fmtX(c.critMulRaw) : '';   // 与说明并组，避免「）（」相邻误读
    const critTxt = c.critRate >= 1
      ? fac('暴击期望 <b>' + fmtX(c.critFactor) + '</b>') + (critFloorContent
        ? '（暴击率 100%，即暴伤面 ' + fmtX(c.critMul) + '；' + critFloorContent + '）'
        : '（暴击率 100%，即暴伤面 ' + fmtX(c.critMul) + '）')
      : fac('暴击期望 <b>' + fmtX(c.critFactor) + '</b>') + '（1 + ' + fac('暴击率 ' + critRatePct + '%') + ' × ' + fac('（暴伤面 ' + fmtX(c.critMul) + ' − 1）') + (critFloorContent ? '；' + critFloorContent : '') + '）';

    // 攻防项拆出算式：用的哪个防御 / 有无穿透（含来源标注，页面上没有独立的穿透输入框）/ 是否触发下限（触发时内联 max 两臂原值，可验算）。
    // 穿透写进敌防数字上（×(1−穿透) 归属敌防，而非整个减式），消除「先减后乘」的线性误读；
    // 敌防为 0 时穿透不参与攻防项（引擎只乘在敌防上）：明说并省略相关段。
    // 算式拆成多个原子（标签/攻击力/敌防/穿透各一），窄屏可在 − 与原子边界换行，不被迫整行横滚
    const rawAtkDef = c.atk - c.enemyDef * (1 - c.pen / 100);
    const floored = c.atk > 0 && rawAtkDef < c.atk * 0.1;
    const penSrc = (e.penSrc ? '〔' + e.penSrc + '〕' : '');
    const defSeg = fac('敌防' + (e.type ? '（' + e.type + '）' : '')) + ' ' + fac(fmt(c.enemyDef) + (c.pen > 0 ? '×(1 − ' + fmtX(c.pen) + '%穿透' + penSrc + ')' : ''));
    const atkDefTxt = c.enemyDef > 0
      ? fac('攻防项 <b>' + fmtX(c.atkDef) + '</b>') + '（' + fac('攻击力 ' + fmt(c.atk)) + ' − ' + defSeg +
        (floored ? ' = ' + fmtX(rawAtkDef) + '，触发下限 攻击力×10% = ' + fmtX(c.atk * 0.1) : '') + ' ）'   // 收括号前留空格：三层嵌套「〕)）」不连排，空格也是换行点
      : fac('攻防项 <b>' + fmtX(c.atkDef) + '</b>') + '（' + fac('攻击力 ' + fmt(c.atk)) + '，' + (e.type ? e.type + '防御为 0' : '敌防为 0') + '，穿透未参与）';

    // 倍率构成（终结技「追伤并入主段」时拆出基础 + 追伤，避免出现输入框里找不到的合成倍率）
    const rateTxt = e.baseChase
      ? fac('倍率 基础 <b>' + fmtX(e.baseChase.rate) + '%</b>') + ' + ' + fac('阶段追伤 <b>' + fmtX(e.baseChase.chase) + '%</b>×' + e.baseChase.actions + ' 次行动') + ' = <b>' + fmtX(e.base) + '%</b>'
      : fac('倍率 <b>' + fmtX(e.base) + '%</b>');

    // 创伤面 / 洞知面 =1 时区分三种情形：被下限截断（带原值）/ 有加成且恰好相抵 / 双侧为 0 未启用
    const zoneNote = c.faceRaw < 0.3 ? '（触发下限 0.3，原值 ' + fmtX(c.faceRaw) + '）'
      : (c.zone === 1 ? (c.bonus > 0 ? '（加成与减免相抵）' : '（未启用）') : '');
    const gStackVal = c.insightParts ? c.insightParts.gStack : 0;
    const insTotal = c.insightParts ? (c.insightParts.bonus + c.insightParts.gStack) : 0;
    // 洞知面来源括注：佩施塔心相 / 永久加成（洞知通道）非零时列出（与创伤面的 bonusNote 粒度对齐）
    const insSrc = c.insightParts || {};
    const insSrcNote = (insSrc.pesBuff || insSrc.perm)
      ? '（' + [insSrc.pesBuff ? '佩施塔心相 +' + fmtNum(insSrc.pesBuff) + '%' : '', insSrc.perm ? '永久加成 +' + fmtNum(insSrc.perm) + '%' : ''].filter(Boolean).join('，') + '）'
      : '';
    // 相抵分支把叠加值并入同一句（不再并排单独报「含叠加」造成「叠加没被相抵吃掉」的歧义）；无叠加时只留相抵
    const insOffset = c.insightMulRaw >= 1 && c.insightMul === 1 && insTotal > 0;
    const insNote = c.insightMulRaw < 1 ? '（触发下限 1，原值 ' + fmtX(c.insightMulRaw) + '）'
      : (insOffset ? ('（加成与减免相抵' + (gStackVal > 0 ? '；其中叠加 +' + fmtNum(gStackVal) + '% 已一并相抵' : '') + '）') : (c.insightMul === 1 ? '（未启用）' : ''));
    // 动态来源括注：黑森林队列 / 永久加成 / 洞知叠加非零时才显示（与攻防项的穿透来源标注粒度对齐）
    const bp = c.bonusParts || { own: 0, perm: 0, queue: 0 };
    const bonusNote = (bp.perm || bp.queue) ? '（' + [bp.perm ? '永久加成 +' + fmtNum(bp.perm) + '%' : '', bp.queue ? '黑森林队列 +' + fmtNum(bp.queue) + '%' : ''].filter(Boolean).join('，') + '）' : '';
    const stackNote = gStackVal ? '（含叠加 +' + fmtNum(gStackVal) + '%）' : '';
    const aoeNote = c.aoePts ? (e.term ? '（按群体结算，含受群体伤害降低 −' : '（含受群体伤害降低 −') + fmtNum(c.aoePts) + '%）' : '';   // 群体击（含无「群体」标签的终结攻击）创伤面扣了群体减伤，就地标注并说明缘由
    // 多组括注并为一组、以「；」分隔（相邻双括号「）（」易被误读为嵌套）；单组维持原样。
    // 相抵分支已内联叠加值，不再并 stackNote
    const faceNotes = [zoneNote, bonusNote, aoeNote].filter(Boolean).map(s => s.replace(/^（/, '').replace(/）$/, ''));
    const faceNoteAll = faceNotes.length ? '（' + faceNotes.join('；') + '）' : '';
    const insNotes = (insOffset ? [insNote] : [insNote, insSrcNote, stackNote]).filter(Boolean).map(s => s.replace(/^（/, '').replace(/）$/, ''));
    const insNoteAll = insNotes.length ? '（' + insNotes.join('；') + '）' : '';
    const factors = [
      atkDefTxt,
      fac('克制 <b>' + fmtX(c.kappaMul) + '</b>' + (c.kappaMul === 1 ? '（未启用）' : '')),
      fac('创伤面 <b>' + fmtX(c.zone) + '</b>' + faceNoteAll),
      fac('洞知面 <b>' + fmtX(c.insightMul) + '</b>' + insNoteAll),
      critTxt,
      fac('最终减免 <b>' + fmtX(c.finMul) + '</b>' + (c.finMul === 1 ? '（未启用）' : '')),
      rateTxt,
    ];

    const benParts = (e.extraParts || []).filter(p => !p.chase);   // chase 部分单独结算，不产「稳态段」行
    const chaseSum = (chases || []).reduce((s, ev) => s + ev.dmg, 0);
    const chaseCritSum = (chases || []).reduce((s, ev) => s + (ev.critDmg || ev.dmg), 0);

    const lines = ['主段 = ' + factors.join(' × ') + ' = <span class="hit-eq">' + fmt(c.mainDmg) + '</span>'];
    for (const p of benParts) {
      // 倍率是「换为」而非再乘：各系数与主段相同，倍率替换为追伤倍率（避免玩家把两个倍率相乘验算出错）
      lines.push('稳态段 = 各系数与主段相同，倍率 <b>' + fmtX(e.base) + '%</b> 换为追伤倍率 <b>+' + fmtX(p.pct) + '%</b>（' + p.label + '） = <span class="hit-eq">' + fmt(c.extDmg) + '</span>');
    }
    const chaseHtml = (chases || []).map(ev => '<div class="log-line log-chase">➤ ' + (ev.short || ev.text) + '：<b>' + fmt(ev.dmg) + '</b></div>').join('');

    const total = '这一击（暴击期望口径） = 主段 <b>' + fmt(c.mainDmg) + '</b>' +
      (benParts.length ? ' + 稳态段 <b>' + fmt(c.extDmg) + '</b>' : '') +
      (chaseSum > 0 ? ' + 追伤（单独结算）<b>' + fmt(chaseSum) + '</b>' : '') +
      ' = <b class="atk-final">' + fmt(c.final + chaseSum) + '</b>' +
      (c.critRate < 1 ? ' ｜ 若全部暴击 ' + fmt(c.crit + chaseCritSum) : '');   // 暴击率 100% 时两数恒等，省略避免「哪个是实际伤害」的困惑

    const headHtml = '<div class="atk-head"><span class="atk-step">#' + e.step + '</span>' +
      (e.seqIndex >= 0 ? '<span class="atk-tag atk-seqtag">轴 ' + (e.seqIndex + 1) + '</span>' : '') +
      '<span class="atk-char" style="color:' + CHARS[e.char].color + '">' + CHARS[e.char].name + '·' + e.name + '</span>' +
      tags.map(t => '<span class="atk-tag">' + t + '</span>').join('') + '</div>';

    if (c.atk === 0) {   // 与逐段明细同口径：攻击力为 0 时不渲染整行乘式（保留 hit-block：卡片序 = 溢出计数序不变式）
      return '<div class="atk-item hit-block' + (e.term ? ' atk-term' : '') + '">' + headHtml +
        '<div class="atk-dmg"><span class="atk-noatk">攻击力为 0，实伤为 0</span></div></div>';
    }

    return '<div class="atk-item hit-block' + (e.term ? ' atk-term' : '') + '">' + headHtml +
      lines.map(l => '<div class="hit-wrap"><div class="hit-formula">' + l + '</div></div>').join('') + chaseHtml +
      '<div class="atk-dmg">' + total + '</div></div>';
  }

  function atkRow(e) {
    const c = e.calc;
    const tags = [];
    if (e.term) tags.push('终结');
    if (e.free) tags.push('免点');
    if (e.aoe && !e.term) tags.push('群体');
    tags.push(e.cost > 0 ? '耗 ' + e.cost + ' 点' : '0 点');

    // 倍率段构成（倍率数值统一 fmtX 千分位，与 hitRow 并排一致；类型不在倍率段重复标注——攻防项行已有「敌防（现实）」）
    const comp = [];
    if (e.baseChase) {   // 终结技「追伤并入主段」：拆出基础与追伤的构成，避免明细出现输入框里找不到的合成倍率
      comp.push('基础 <b>' + fmtX(e.baseChase.rate) + '%</b> + 阶段追伤 <b>' + fmtX(e.baseChase.chase) + '%</b>×' + e.baseChase.actions + ' 次行动 = <b>' + fmtX(e.base) + '%</b>');
    } else {
      comp.push('基础 <b>' + fmtX(e.base) + '%</b>');
    }
    for (const p of e.extraParts || []) comp.push('追伤 <b>+' + fmtX(p.pct) + '%</b>（' + p.label + '）');

    // 计算过程：攻防项 → 创伤面 → 暴伤面 → 洞知面 → 主段/稳态段 → 期望
    const penTxt = c.pen > 0 ? '×(1 − ' + fmtX(c.pen) + '%穿透' + (e.penSrc ? '〔' + e.penSrc + '〕' : '') + ')' : '';   // 穿透紧跟敌防（只乘在敌防上），避免「先减后乘」误读
    const rawAtkDef = c.atk - c.enemyDef * (1 - c.pen / 100);
    const floored = c.atk > 0 && rawAtkDef < c.atk * 0.1;
    const proc = [];
    proc.push('攻防项 = 攻击力 ' + fmt(c.atk) + (c.enemyDef ? ' − 敌防' + (e.type ? '（' + e.type + '）' : '') + ' ' + fmt(c.enemyDef) + penTxt : '（' + (e.type || '') + '防御为 0，穿透未参与）') + ' = <b>' + fmtX(c.atkDef) + '</b>' + (floored ? '（' + fmtX(rawAtkDef) + '，触发下限 攻击力×10% = ' + fmtX(c.atk * 0.1) + '）' : ''));
    proc.push('克制 ×' + fmtX(c.kappaMul) + (c.kappaMul === 1 ? '（未启用）' : ''));
    // 创伤/伤害提升来源拆分（角色侧 = 面板+心相+被动合并值；另有永久加成与黑森林队列时逐项列出，与洞知面行的拆分风格一致）
    const bp = c.bonusParts || { own: c.bonus, perm: 0, queue: 0 };
    let bonusTxt = '创伤/伤害提升 ' + fmtNum(c.bonus) + '%';
    const bonusParts = [];
    if (bp.perm) bonusParts.push('永久加成 +' + fmtNum(bp.perm) + '%');
    if (bp.queue) bonusParts.push('黑森林队列 +' + fmtNum(bp.queue) + '%');
    if (bonusParts.length) bonusTxt += '（角色侧 ' + fmtNum(bp.own) + '% + ' + bonusParts.join(' + ') + '）';
    const reduceNote = (c.passiveReduce > 0) ? '（输入 ' + fmtNum(c.enemyReduceRaw) + ' − 37被动 ' + fmtNum(c.passiveReduce) + '）' : '';
    const zoneFloor = (c.faceRaw < 0.3) ? '（触发下限 0.3，原值 ' + fmtX(c.faceRaw) + '）' : '';   // 与 hitRow 同款下限标注 + 同一 fmtX 精度：两卡并排验算不出现两个数
    proc.push('创伤面 = (100 + ' + bonusTxt + ' − 受创减免 ' + fmtNum(c.enemyReduce) + '%' + reduceNote + (c.aoePts ? ' − 受群体伤害降低 ' + fmtNum(c.aoePts) + '%' : '') + ')/100 = <b>' + fmtX(c.zone) + '</b>' + zoneFloor);
    let critRatePct = String(Math.round(c.critRate * 1000) / 10);   // 保留 1 位小数（去尾零），99.5% 不会被显示成 100%
    if (c.critRate < 1 && parseFloat(critRatePct) >= 100) critRatePct = String(Math.round(c.critRate * 10000) / 100);   // 99.97% 这类输入四舍五入到 100% 会与下限标注/尾注矛盾，多留一位小数
    const critFloor = (c.critMulRaw < 1.1) ? '（触发下限 1.1，原值 ' + fmtX(c.critMulRaw) + '）' : '';
    proc.push('暴伤面 = (面板+心相+被动 ' + fmtNum(c.critDmgPanel) + '% + 技能 ' + fmtNum(e.crit) + '% − 暴防 ' + fmtNum(c.critDef) + '%)/100 = <b>' + fmtX(c.critMul) + '</b>' + critFloor + '，暴击率 ' + critRatePct + '%');
    const ip = c.insightParts || { bonus: 0, gStack: 0, reduce: 0, perm: 0, pesBuff: 0 };
    const insReduceNote = (c.passiveInsightReduce > 0) ? '（输入 ' + fmtNum(c.enemyInsightReduceRaw) + ' − 37被动 ' + fmtNum(c.passiveInsightReduce) + '）' : '';
    const insFloor = (c.insightMulRaw < 1) ? '（触发下限 1，原值 ' + fmtX(c.insightMulRaw) + '）' : '';
    // 洞知创伤加成来源拆分（角色侧 = 面板值；佩施塔心相 / 永久加成（洞知通道）非零时逐项列出，与创伤面行同风格）
    const insSrcParts = [];
    if (ip.pesBuff) insSrcParts.push('佩施塔心相 +' + fmtNum(ip.pesBuff) + '%');
    if (ip.perm) insSrcParts.push('永久加成 +' + fmtNum(ip.perm) + '%');
    const insBonusTxt = '洞知创伤加成 ' + fmtNum(ip.bonus) + '%' + (insSrcParts.length ? '（角色侧 ' + fmtNum(ip.bonus - ip.pesBuff - ip.perm) + '% + ' + insSrcParts.join(' + ') + '）' : '');
    proc.push('洞知面 = 1 + (' + insBonusTxt + ' + 叠加 ' + fmtNum(ip.gStack) + '% − 洞知受创减免 ' + fmtNum(ip.reduce) + '%' + insReduceNote + ')/100 = <b>' + fmtX(c.insightMul) + '</b>' + insFloor);
    proc.push('最终减免 ×' + fmtX(c.finMul) + (c.finMul === 1 ? '（未启用）' : ''));

    const dmgLine = c.atk > 0
      ? '主段 <b>' + fmt(c.mainDmg) + '</b>' + (c.extDmg > 0 ? ' + 稳态段 <b>' + fmt(c.extDmg) + '</b>' : '') + ' = 期望 <b class="atk-final">' + fmt(c.final) + '</b>（暴击期望口径，≠总览加权值）' + (c.critRate < 1 ? ' ｜ 若全部暴击 ' + fmt(c.crit) : '')
      : '<span class="atk-noatk">攻击力为 0，实伤为 0</span>';

    return '<div class="atk-item' + (e.term ? ' atk-term' : '') + '">' +
      '<div class="atk-head"><span class="atk-step">#' + e.step + '</span>' +
      (e.seqIndex >= 0 ? '<span class="atk-tag atk-seqtag">轴 ' + (e.seqIndex + 1) + '</span>' : '') +
      '<span class="atk-char" style="color:' + CHARS[e.char].color + '">' + CHARS[e.char].name + '·' + e.name + '</span>' +
      tags.map(t => '<span class="atk-tag">' + t + '</span>').join('') + '</div>' +
      '<div class="atk-comp">' + comp.join(' ｜ ') + '</div>' +
      '<div class="atk-proc">' + proc.join('<br>') + '</div>' +
      '<div class="atk-dmg">' + (c.atk > 0 ? dmgLine : dmgLine) + '</div></div>';
  }

  /* ---------- 启动（坏档兜底：清存档回默认后重载） ---------- */
  try {
    // 入场设置 = 整个窗口最左侧的固定叠加层（抽屉）：收起为 46px 竖排细条贴窗口左缘，
    // 展开为覆盖式面板（不挤压内容区）。用户表达过选择（localStorage 有记录）后恒尊重之；
    // 默认收起。同步 JS 兜底类供不支持 :has() 的浏览器区分收起 / 展开态
    const sidebar = document.querySelector('.cfg-sidebar');
    if (sidebar) {
      const sideSec = sidebar.closest('.cfg-side-sec');
      const applyCollapsed = () => {
        if (!sideSec) return;
        sideSec.classList.toggle('cfg-collapsed', !sidebar.open);
        sideSec.classList.toggle('cfg-opened', sidebar.open);
      };
      let sidePref = null;
      let applyingSideDefault = false;
      try { sidePref = localStorage.getItem('insight-sidebar-open'); } catch (e2) { /* 忽略 */ }
      if (sidePref === '1') sidebar.open = true;
      else if (sidePref !== '0') {
        applyingSideDefault = true;               // toggle 监听器据此跳过偏好写入：未表达过的选择不固化
        sidebar.open = false;                     // 默认收起（任意窗口宽度都保持最左细条）
        applyingSideDefault = false;
      }
      applyCollapsed();
      sidebar.addEventListener('toggle', () => {
        if (!applyingSideDefault) {
          try { localStorage.setItem('insight-sidebar-open', sidebar.open ? '1' : '0'); sidePref = sidebar.open ? '1' : '0'; } catch (e3) { /* 忽略 */ }
        }
        applyCollapsed();
        syncSidebarSummary();   // 动作提示（点击收起/展开）、收起细条的 title 与状态随开合刷新
      });
    }
    loadSaved();
    syncSidebarSummary();                                 // 启动即校准：载入的存档若与模板不一致，摘要文案不能还宣称「预填」
    bindConfig();
    bindAxis();
    renderAxis();
    runAll();
  } catch (e) {
    try { alert('本地存档异常，已重置为默认配置。'); } catch (_) { /* 忽略 */ }
    try { localStorage.removeItem(SAVE_KEY); } catch (_) { /* 忽略 */ }
    location.reload();
  }
})();

/* 资源预演 chips 区（#axisStrip）滚动示能：chips 区限高自滚动后，细滚动条在触屏/悬停前不可见，
   末尾「含终结攻击」标注易被裁在滚动区外而无察觉——未滚到底时显示底部渐隐（类由本钩子切换，样式见 css/insight.css 的 .axis-strip.strip-fade）。
   renderAxis 只重写 innerHTML，容器元素与其上的类不受影响。 */
(() => {
  const strip = document.getElementById('axisStrip');
  if (!strip || !strip.classList) return;
  const update = () => {
    // 渐隐示能类挂在包裹层（.axis-strip-wrap）上：伪元素绝对定位在包裹层可视盒上下缘，
    // 不进入 strip 的 flex 线——sticky flex 项方案会因行间 gap 在类切换瞬间引起内容跳动
    const wrap = strip.parentElement;
    if (!wrap || !wrap.classList) return;
    const canScroll = strip.scrollHeight > strip.clientHeight + 1;
    wrap.classList.toggle('strip-fade',
      canScroll && strip.scrollTop + strip.clientHeight < strip.scrollHeight - 1);
    wrap.classList.toggle('strip-fade-top', canScroll && strip.scrollTop > 0);   // 双向示能：顶部还有内容也给出线索
  };
  strip.addEventListener('scroll', update, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(update).observe(strip);
  if (window.MutationObserver) new MutationObserver(update).observe(strip, { childList: true });
  window.addEventListener('resize', update, { passive: true });
  update();
})();

/* ---------- 主题改版追加的交互钩子（第 2 批） ---------- */

/* 自滚动容器键盘可达（.cmp-scroll 横向 / #axisStrip 纵向）：溢出时容器可聚焦 + aria-label + 方向键滚动。
   方向键在容器内任何非文本控件（含按钮）上聚焦时都滚动最近容器（表内按钮无方向键语义；文本控件的 ←→ 是光标移动）。
   渲染频繁，MutationObserver + rAF 合并检测。 */
(() => {
  const targets = [
    { sel: '.cmp-scroll', axis: 'x', label: null },   // label 按所属卡片的 h3 动态生成，避免多个同名 region 地标无法区分
    { sel: '#axisStrip', axis: 'y', label: '资源预演标注，超出可视高度时可上下方向键滚动' },
  ];
  const labelFor = (t, el) => {
    if (t.label) return t.label;
    if (el.closest('.compare-box')) return '对比方案表（内容超宽时可左右方向键滚动）';   // 无 h3 的卡片给专名，地标可识别
    const rest = el.closest('#restSeqDetails');   // 同卡内的两张表（主表 / 其余序列）区分开，避免 region 撞名
    const cb = el.closest('.cmp-box');
    const h3 = cb && cb.querySelector('h3');
    const base = h3 ? h3.textContent.trim() : '数据表';
    return rest ? base + '——其余序列（内容超宽时可左右方向键滚动）' : base + '（内容超宽时可左右方向键滚动）';
  };
  const enhance = () => {
    for (const t of targets) {
      for (const el of document.querySelectorAll(t.sel)) {
        const ov = t.axis === 'x' ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1;
        if (ov && !el.hasAttribute('tabindex')) {
          el.setAttribute('tabindex', '0');
          el.setAttribute('role', 'region');              // 无 role 的 div 上 aria-label 多数读屏不播报，region 让可达名称生效
          el.setAttribute('aria-label', labelFor(t, el));
        } else if (!ov && el.hasAttribute('tabindex')) {
          if (el.contains(document.activeElement)) {      // 摘除前先焦点救援，避免键盘位置静默掉到 body
            // 回退落点按容器归属分流且逐级兜底：结果区表格 → runBtn（同区、恒可用）；
            // #axisStrip 全是纯 span → undoBtn → redoBtn → loadDemo → jumpResults（撤销栈为空时 undoBtn disabled，不能只押一个）
            const f = el.querySelector('button:not([disabled]), a, input, select, [tabindex]:not([tabindex="-1"])')
              || (el.id === 'axisStrip'
                ? ['undoBtn', 'redoBtn', 'loadDemo', 'jumpResults'].map((id) => document.getElementById(id)).find((b) => b && !b.disabled)
                : document.getElementById('runBtn'));
            if (f) f.focus();
          }
          el.removeAttribute('tabindex');
          el.removeAttribute('role');
          el.removeAttribute('aria-label');
        }
      }
    }
  };
  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; enhance(); }); };
  if (window.MutationObserver) new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });   // details 展开/收起只改 open 属性：折叠块内的宽表展开后也要补挂 tabindex
  window.addEventListener('resize', schedule, { passive: true });
  document.addEventListener('keydown', (e) => {
    const axis = e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? 'x' : (e.key === 'ArrowUp' || e.key === 'ArrowDown' ? 'y' : null);
    if (!axis) return;
    const t = e.target;
    if (!t || !t.closest) return;
    const tag = (t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || t.isContentEditable) return;
    // 只在方向键与容器滚动轴一致时接管：横向表上的 ↑↓、纵向 chips 区上的 ←→ 都放行页面默认滚动
    const box = t.closest(axis === 'x' ? '.cmp-scroll' : '#axisStrip');
    if (!box) return;
    // 已滚到边界时放行页面默认滚动：容器滚完滚页面，不在边界形成方向键死区
    const pos = axis === 'x' ? box.scrollLeft : box.scrollTop;
    const max = axis === 'x' ? box.scrollWidth - box.clientWidth : box.scrollHeight - box.clientHeight;
    const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    if ((!forward && pos <= 0) || (forward && pos >= max - 1)) return;
    e.preventDefault();
    if (axis === 'x') box.scrollLeft += (e.key === 'ArrowRight' ? 1 : -1) * 56;
    else box.scrollTop += (e.key === 'ArrowDown' ? 1 : -1) * 40;
  });
  enhance();
})();

/* sticky 摘要条同步插入位置提示：长轴下锚点步与工具栏 #insPosHint 都可能滚出视口，
   吸顶摘要条是唯一常驻可见处——有锚点时显示「插入：第 N 步前/后」（aria-hidden：播报由 insPosHint 的 aria-live 负责，避免重复朗读） */
(() => {
  const src = document.getElementById('insPosHint');
  const dst = document.getElementById('insPosSticky');
  if (!src || !dst) return;
  let srcVisible = true;
  const sync = () => {
    const m = /已选中：第\s*(\d+)\s*步.*插到其(前|后)/.exec(src.textContent || '');
    dst.textContent = (!srcVisible && m) ? '插入：第 ' + m[1] + ' 步' + m[2] : '';   // 仅工具栏提示滚出视口时补位，避免同屏两种措辞重复
  };
  if (window.MutationObserver) new MutationObserver(sync).observe(src, { childList: true, characterData: true, subtree: true });
  if (window.IntersectionObserver) new IntersectionObserver((es) => { srcVisible = es[0].isIntersecting; sync(); }).observe(src);
  sync();
})();
