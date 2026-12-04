// ============================================================
// insight-sim.js — 「1999 洞知」战斗模拟引擎（排轴计算器核心）
// 角色：37 / 红弩箭SP / 佩施塔
// 【确定性结算】除暴击期望外不模拟任何随机：轴完全按玩家编排的顺序执行
//   （+轴末终结攻击），判定不参与结算——玩家在排轴时用「判中」标记
//   （击毁·判中 / 黑森林·判中）手动声明该次攻击判定命中。
// 伤害公式（与主计算器 js/formula.js 同口径）：
//   攻防项 = 攻击力 − 敌方防御 × (1 − 穿透率)   （下限为攻击力 × 10%）
//   增伤项 = 1 + 创伤加成合计 − 敌方受创减免    （下限 0.3）
//   倍率段 = 基础倍率 + 追伤倍率（稳态 ×40% / 终结阶段追伤）
//   不暴击 = 攻防项 × 增伤项 × 倍率段
//   暴伤乘区 = (暴击创伤面板 + 技能暴击创伤提升) / 100（下限 1.1）
//   期望伤害 = 不暴击 × (1 + 暴击率 × (暴伤乘区 − 1))
// 规则要点（标记 / 队列 / 永久加成等）：
//   · 洞知点全队共享（入场 6~10），行动扣减，不足则该步无法执行
//   · 37 归谬 800% 精神创伤；结算后 +1 层【稳态本源创伤】
//     （下一发任意己方洞知咒语追加其基础倍率 ×40% 追伤，层数−1）
//   · 判定改为手动标记：「击毁·判中 / 黑森林·判中」轴步 = 该次攻击判定
//     命中 → 37 +1 层【复归原点】（上限 2）；已达上限再标记 → 仅提示
//     （游戏内此时会插队免点归谬，本模拟器不插队，需免点归谬请手动放轴）
//   · 37 免点归谬轴步：消耗 1 层【复归原点】，层数不足则跳过
//   · 红弩箭SP 击毁 900%现实(暴击创伤+60%)，每行动 2 次，第 3 次 2000%(+80%)；
//     洞知创伤叠加固定「首击 0 层」（每次己方攻击后自身 +N%，可叠加）
//   · 终结攻击（轴末自动）：3000%(暴击创伤+100%) + 150%×己方总行动数；
//     不耗点；结算时吃稳态 / 黑森林队列 / 永久加成
//   · 佩施塔黑森林 500%现实：层数攒满基础消耗（6/8）才可 0 点施放；
//     每层换一份增益队列（6 点档 +20%创伤加成/+15%穿透；
//     8 点档 +10%/+7.5%）；每份己方洞知咒语结算时消耗 1 次并生效；
//     佩施塔自身施放固定「仅吃加成不消耗次数」
//   · 其他友方每次行动后佩施塔 +1 层（上限 = 基础消耗）
//   · 己方行动 5 次 → 全队永久 +15%；7 次 → +30%（通道可配）
//   · 【实测反推机制】（默认关闭 / 中性，配置开启后生效）：
//     - pesInsightBuff：佩施塔心相「自身施放洞知咒语后，全队洞知创伤
//       提升 N%（不可叠加）」——含她当次自身攻击，自施放起持续生效
//     - permChannel:'insight'：行动 5/7 次永久加成改并入「洞知创伤加成」
//       通道（默认 'face' 并入创伤加减面）
//     - 自身施放无独立创伤面加成：吃队列创伤份额（不可配置）
//       （百分点；0 = 吃队列档位份额）
//     - pesAoe：黑森林为群体攻击（吃「受群体伤害降低」）
// 队列加成的穿透率参与攻防项、创伤加成参与增伤项。
// 使用方式：用户自行编排技能轴（seq），引擎逐步确定性执行，轴末自动结算；
//   enumerate(cfg) 返回唯一确定性序列（prob = 1）与各角色伤害。
// ============================================================
"use strict";

(function (global) {

  const CHARS = {
    c37:  { id: 'c37',  name: '37',       color: '#e9c46a' },
    hong: { id: 'hong', name: '红弩箭SP', color: '#e76f51' },
    pes:  { id: 'pes',  name: '佩施塔',   color: '#7fc8d8' },
  };

  // 用户可放入轴中的行动类型（带「判中」后缀的 = 标记该次攻击判定命中 → 37 +1 层【复归原点】）
  const ACTIONS = {
    hong:    { type: 'hong',    char: 'hong', name: '击毁',       cost: 1, need: '消耗 1 洞知点' },
    hongJ:   { type: 'hongJ',   char: 'hong', name: '击毁·判中',  cost: 1, need: '消耗 1 洞知点；标记判定命中 → 37 +1 层【复归原点】' },
    c37:     { type: 'c37',     char: 'c37',  name: '归谬',       cost: 1, need: '消耗 1 洞知点' },
    c37free: { type: 'c37free', char: 'c37',  name: '免点归谬',   cost: 0, need: '消耗 1 层【复归原点】' },
    pes:     { type: 'pes',     char: 'pes',  name: '黑森林',     cost: 0, need: '层数攒满才可施放' },
    pesJ:    { type: 'pesJ',    char: 'pes',  name: '黑森林·判中', cost: 0, need: '层数攒满才可施放；标记判定命中 → 37 +1 层【复归原点】' },
  };
  const JUDGE_PAIR = { hong: 'hongJ', hongJ: 'hong', pes: 'pesJ', pesJ: 'pes' };   // 轴步「判中」标记的切换对

  /* ---------- 运行器：全部可变状态收拢在闭包内，供 simulate 与 enumerate 共用 ---------- */
  function createRunner(cfg) {
    const stats = cfg.stats || {};
    const enemy = cfg.enemy || {};
    const enemyDef = Math.max(0, Number(enemy.def) || 0);

    const log = [];
    let stepNo = 0;
    let curSeq = -1;                   // 当前正在执行的用户轴步骤下标（标记在事件上供预演）
    let lastLabel = '';                // 本步主攻击的序列标签
    let stepSums = { c37: 0, hong: 0, pes: 0 };   // 本步各角色实伤累计

    let insight = cfg.points;          // 洞知点（全队共享）
    let ben = 0;                       // 37【稳态本源创伤】层数
    let gui = 0;                       // 37【复归原点】层数（上限 2）
    let pesStacks = cfg.pesStacks;     // 佩施塔「降低消耗」层数
    let pesCharges = 0;                // 黑森林增益队列
    let pesBuffed = false;             // 佩施塔心相：施放洞知咒语后（含当次）全队洞知创伤提升，战斗内持续
    let allyActs = 0;                  // 己方总行动数
    let hongActs = 0, hongActed = false;
    let terminated = false;

    const pesBase = cfg.pesStacks >= 8 ? 8 : 6;
    const pesChargeA = cfg.pesStacks >= 8 ? 10 : 20;
    const pesChargePen = cfg.pesStacks >= 8 ? 7.5 : 15;
    const pesInsightBuff = Math.max(0, Number(cfg.pesInsightBuff) || 0);           // 心相：施放后全队洞知创伤 +%
    const permChannel = cfg.permChannel === 'insight' ? 'insight' : 'face';        // 永久加成生效通道（默认创伤面）
    const pesAoe = cfg.pesAoe === true;                                            // 黑森林群体攻击（吃受群体伤害降低）
    let permBonus = 0, perm15 = false, perm30 = false;
    const permFace = () => (permChannel === 'insight' ? 0 : permBonus);            // 并入创伤面的部分（洞知通道时为 0）

    const userStat = (c, k, dft) => { const s = stats[c]; const n = s ? Number(s[k]) : NaN; return Number.isFinite(n) ? n : dft; };
    const userAtk = (c) => Math.max(0, userStat(c, 'atk', 0));
    const kappaMul = 1 + (Number(cfg.kappa) || 0) / 100;                     // 克制伤害 +30% → ×1.3
    const finalReduce = Math.max(0, Number(enemy.finalReduce) || 0);         // 敌方最终减伤 %
    const critDef = Math.max(0, Number(enemy.critDef) || 0);                 // 敌方暴击防御 %
    const passiveReduce = Math.max(0, Number(cfg.passiveReduce) || 0);       // 37 被动：受创减免降低
    const passiveInsightReduce = Math.max(0, Number(cfg.passiveInsightReduce !== undefined ? cfg.passiveInsightReduce : cfg.passiveReduce) || 0); // 37 被动：洞知受创减免降低（缺省同 passiveReduce）
    const enemyReduce = Math.max(0, (Number(enemy.reduce) || 0) - passiveReduce);          // 受创减免（生效值）
    // 洞知受创减免（生效值，可为负）：37 被动 −40 作用于 0 面板 → 生效 −40；负减免在洞知面按增伤计入（不钳 0）
    const enemyInsightReduce = (Number(enemy.insightReduce) || 0) - passiveInsightReduce;
    const enemyAoeDmgDown = Math.max(0, Number(enemy.aoeReduce) || 0);       // 受到群体攻击伤害降低（创伤面内减点数）
    const hongStackPct = Number(userStat('hong', 'insightStack', 0)) || 0;   // 红弩箭SP 每次己方行动的洞知创伤叠加 %

    /* 技能倍率全部可配（缺省 = 实测默认值） */
    const SKD = { c37Base: 800, hongBase: 900, hongTripleBase: 2000, hongCrit: 60, hongTripleCrit: 80, termBase: 3000, termCrit: 100, termChase: 150, benRate: 40 };
    const SK = {};
    for (const k of Object.keys(SKD)) {
      const v = cfg.skill ? Number(cfg.skill[k]) : NaN;
      SK[k] = Number.isFinite(v) ? v : SKD[k];
    }

    /* 完整伤害公式（Test.md 实测口径）：
       创伤面 = 100 + 创伤加成 + 造成伤害提升 + 洞知创伤叠加 − 受创减免 − (群体攻击 ? 群体伤害降低 : 0)   [百分点]
       暴伤面 = 面板暴击创伤 + 技能暴伤提升 − 敌方暴击防御                                              [百分点]
       洞知面 = 洞知创伤加成 − 洞知受创减免（减免可为负：37 被动把 0 面板压到 −40，负值按增伤计入）[倍率]
       主段   = floor( (攻−防×(1−穿)) × 技能倍率% × 克制系数 × 创伤面/100 × 暴伤面/100 × 洞知面 × (1−最终减伤) )
       稳态段 = floor( (攻−防×(1−穿)) × 稳态倍率% × … 同上 )
       final  = 主段 + 稳态段（Test.md 截图按两段分开显示，0.4 比例已验证） */
    function calc(o) {
      const a = userAtk(o.char);
      const bonusOwn = (Number(userStat(o.char, 'bonus', 0)) || 0);            // 角色侧：创伤加成+造成伤害提升（面板/心相/被动合并）
      const bonus = bonusOwn + o.bonus;                                        // + 永久加成与黑森林队列（百分点）
      const def = o.type === '精神' && Number.isFinite(Number(enemy.defM))
        ? Math.max(0, Number(enemy.defM)) : enemyDef;                          // 精神攻击用精神防御
      const atkDef = Math.max(a - def * (1 - o.pen / 100), a * 0.1);           // 下限 攻击力×10%
      const faceRaw = (100 + bonus - enemyReduce - (o.aoe ? enemyAoeDmgDown : 0)) / 100;
      const face = Math.max(faceRaw, 0.3);                                     // 下限 0.3
      const permIns = permChannel === 'insight' ? permBonus : 0;               // 洞知通道的永久加成（face 通道时为 0）
      const insightBonus = (Number(userStat(o.char, 'insightBonus', 0)) || 0) + (pesBuffed ? pesInsightBuff : 0) + permIns;
      const gStack = o.gStack || 0;                                            // 「洞知创伤+4.5%/己方行动」叠加进洞知创伤加成
      const insightMulRaw = 1 + (insightBonus + gStack - enemyInsightReduce) / 100;
      const insightMul = Math.max(insightMulRaw, 1);                           // 下限 1
      const finMul = 1 - finalReduce / 100;
      const critRate = Math.min(1, Math.max(0, userStat(o.char, 'critRate', 0) / 100));
      const critDmg = userStat(o.char, 'critDmg', 180);                        // 面板暴击创伤，基础 180
      const critMulRaw = (critDmg + o.crit - critDef) / 100;
      const critMul = Math.max(critMulRaw, 1.1);                               // 下限 1.1
      const critFactor = 1 + critRate * (critMul - 1);
      const baseVal = atkDef * kappaMul * face * insightMul * o.base / 100;
      const extraVal = atkDef * kappaMul * face * insightMul * (o.extra || 0) / 100;
      const mainDmg = Math.floor(baseVal * critFactor * finMul);
      const extDmg = Math.floor(extraVal * critFactor * finMul);
      const crit = Math.floor(baseVal * critMul * finMul) + Math.floor(extraVal * critMul * finMul);
      const nonCrit = Math.floor(baseVal * finMul) + Math.floor(extraVal * finMul);   // 全不暴击口径（期望 = 加权，暴击 = 全暴击）
      const final = mainDmg + extDmg;
      return { atk: a, nonCrit, bonus, bonusParts: { own: bonusOwn, perm: permChannel === 'insight' ? 0 : permBonus, queue: Math.max(0, (Number(o.bonus) || 0) - (permChannel === 'insight' ? 0 : permBonus)), pesBuff: pesBuffed ? pesInsightBuff : 0 }, pen: o.pen, atkDef, zone: face, faceRaw, basePart: baseVal, extraPart: extraVal, insightMul, insightMulRaw, insightParts: { bonus: insightBonus, gStack, reduce: enemyInsightReduce, perm: permIns, pesBuff: pesBuffed ? pesInsightBuff : 0 }, aoePts: o.aoe ? enemyAoeDmgDown : 0, finMul, critRate, critMul, critMulRaw, critFactor, crit, final, mainDmg, extDmg, enemyDef: def, enemyReduce, enemyReduceRaw: Math.max(0, Number(enemy.reduce) || 0), passiveReduce, enemyInsightReduce, enemyInsightReduceRaw: Math.max(0, Number(enemy.insightReduce) || 0), passiveInsightReduce, critDef, kappaMul, critDmgPanel: critDmg };
    }

    /* 攻击结算公共部分：记日志、计行动数、佩施塔攒层、永久加成解锁 */
    function atk(o) {
      o.calc = calc(o);
      stepNo++;
      o.seqIndex = curSeq;
      log.push(Object.assign({ kind: 'atk', step: stepNo }, o));
      stepSums[o.char] += o.calc.final;
      lastLabel = CHARS[o.char].name + '·' + o.name + (o.free ? '(免)' : '') + (o.term ? '(终结)' : '');
      allyActs++;
      if (o.char !== 'pes' && !terminated) {
        pesStacks = Math.min(pesBase, pesStacks + 1);
      }
      if (cfg.enablePermGrowths === false) return;         // Test.md 类战斗：无「行动 5/7 次全队永久加成」机制
      if (allyActs >= 7) {
        if (!perm30) {
          perm15 = true; perm30 = true; permBonus = 30;
          log.push({ kind: 'perm', text: '友方行动达 7 次：全队永久' + (permChannel === 'insight' ? '洞知创伤加成' : '创伤加成') + '提升至 +30%（自其后的攻击起生效）' });
        }
      } else if (allyActs >= 5) {
        if (!perm15) {
          perm15 = true; permBonus = 15;
          log.push({ kind: 'perm', text: '友方行动达 5 次：全队永久' + (permChannel === 'insight' ? '洞知创伤加成' : '创伤加成') + ' +15%（自其后的攻击起生效）' });
        }
      }
    }

    /* 每份己方洞知咒语结算时消耗 1 次黑森林增益队列并生效
       keepCharge = true（佩施塔自身施放 bonusOnly 口径）：吃加成但不消耗次数 */
    function takeQueue(bo, keepCharge) {
      if (pesCharges > 0) {
        bo.bonus += pesChargeA;
        bo.pen += pesChargePen;
        bo.queueBonus = (bo.queueBonus || 0) + pesChargeA;   // 记录本次吃到的队列份额（供明细的创伤面来源拆分）
        bo.penSrc = '黑森林队列';                            // 穿透唯一来源（基础穿透为 0）：明细标注出处用
        if (!keepCharge) pesCharges--;
      }
    }

    /* 37 归谬（free = 免点攻击）：800% 精神创伤；结算后获得 1 层【稳态本源创伤】 */
    function cast37(free) {
      let extra = 0; const parts = [];
      if (ben > 0) { ben--; extra = Math.round(SK.c37Base * SK.benRate / 100); parts.push({ label: '稳态本源创伤', pct: extra }); }
      const bo = { bonus: permFace(), pen: 0 };
      takeQueue(bo);
      atk({
        char: 'c37', name: free ? '免点归谬' : '归谬', base: SK.c37Base, type: '精神',
        crit: 0, bonus: bo.bonus, bonusQueue: bo.queueBonus || 0, pen: bo.pen, penSrc: bo.penSrc || '', extra, extraParts: parts,
        free: !!free, cost: free ? 0 : 1, aoe: cfg.c37Aoe === true,   // Test.md：37 为群体攻击
      });
      if (!free) insight -= 1;
      ben += 1;
      log.push({ kind: 'buff', text: '37 获得 1 层【稳态本源创伤】' });
    }

    const free37 = () => cast37(true);

    /* 【判中】标记结算：+1 层【复归原点】；已达 2 层上限 → 仅提示（游戏内会插队，本模拟器不插队） */
    function gainGuiMark() {
      if (gui < 2) {
        gui++;
        log.push({ kind: 'buff', text: '判定命中（轴上标记）：37 获得【复归原点】×' + gui + '/2' });
      } else {
        log.push({ kind: 'hint', text: '判定命中（轴上标记），但【复归原点】已达上限 2/2：游戏内此时会立即插队一次免点归谬——本模拟器不插队，如需免点归谬请手动放入轴' });
      }
    }

    /* 红弩箭SP 击毁：900%现实(暴击创伤+60%)；每行动 2 次，第 3 次 2000%(+80%)
       洞知创伤叠加固定「首击 0 层」：每次己方攻击后 +insightStack%（可叠加） */
    function castHong() {
      hongActs++; hongActed = true;
      const aoe = hongActs % 3 === 0;
      const base = aoe ? SK.hongTripleBase : SK.hongBase;
      let extra = 0; const parts = [];
      if (ben > 0) { ben--; extra = Math.round(base * SK.benRate / 100); parts.push({ label: '稳态本源创伤', pct: extra }); }
      const stackN = allyActs;                                              // 首击 0 层（攻后 +1）
      const bo = { bonus: permFace(), pen: 0, gStack: hongStackPct * stackN };  // 叠加进洞知创伤加成
      takeQueue(bo);
      atk({
        char: 'hong', name: aoe ? '击毁·三连' : '击毁', base, type: '现实',
        crit: aoe ? SK.hongTripleCrit : SK.hongCrit, bonus: bo.bonus, bonusQueue: bo.queueBonus || 0, pen: bo.pen, penSrc: bo.penSrc || '', gStack: bo.gStack, extra, extraParts: parts,
        aoe, free: false, cost: 1,
      });
      insight -= 1;
    }

    /* 终结攻击（轴末自动）：3000%现实(暴击创伤+100%) + 150%×己方总行动数；
       不耗点、不触发 37 判定；吃稳态 / 黑森林队列 / 永久加成；攻击后退出阶段
       terminateChaseSeparate：150%×N 追伤不并入主段（Test.md 截图主段为纯 3000% 段），单独记一条追伤汇总 */
    function terminate() {
      terminated = true;
      const bo = { bonus: permFace(), pen: 0 };
      takeQueue(bo);
      const separate = cfg.terminateChaseSeparate === true;
      const parts = [];
      let extra = 0;
      let base = SK.termBase;
      let baseChase = null;                                              // 并入主段时记录「基础 + 追伤×行动数」构成
      const chaseActions = allyActs + 1;                                 // 终结技自身也计一次行动
      if (separate) {
        parts.push({ label: '阶段追伤 ' + SK.termChase + '%×' + chaseActions + ' 次行动（单独结算）', pct: chaseActions * SK.termChase, chase: true });
      } else {
        base += chaseActions * SK.termChase;                             // 追伤并入主段（Test.md 截图口径）
        baseChase = { rate: SK.termBase, chase: SK.termChase, actions: chaseActions };   // 带给明细：倍率构成拆解
      }
      if (ben > 0) { ben--; extra += Math.round(base * SK.benRate / 100); parts.push({ label: '稳态本源创伤', pct: Math.round(base * SK.benRate / 100) }); }
      bo.gStack = hongStackPct * allyActs;   // 终结攻击同样吃洞知创伤叠加（首击 0 层口径）
      const ev = {
        char: 'hong', name: '终结攻击', base, type: '现实',
        crit: SK.termCrit, bonus: bo.bonus, bonusQueue: bo.queueBonus || 0, pen: bo.pen, penSrc: bo.penSrc || '', gStack: bo.gStack, extra, extraParts: parts, baseChase,
        aoe: true, free: false, cost: 0, term: true,
      };
      atk(ev);
      if (separate) {                                    // 真正单独结算：主/稳态段之外，追伤独立成段（不与 extra 重复）
        const c = ev.calc;
        const chaseRatio = chaseActions * SK.termChase / SK.termBase;
        const chaseDmg = Math.floor(c.basePart * chaseRatio * c.critFactor * c.finMul);
        log.push({
          kind: 'chase',
          text: '阶段追伤 ' + SK.termChase + '%×' + chaseActions + ' 次行动（单独结算、独立取整：不计入本行主/稳态段，已计入序列合计）',
          short: '阶段追伤 ' + SK.termChase + '%×' + chaseActions + ' 次行动（单独取整）',   // 「每一下伤害构成」卡片用短文案
          dmg: chaseDmg,
          nonCrit: Math.floor(c.basePart * chaseRatio * c.finMul),               // 全不暴击口径（轴上终结 chip 的三数展示用）
          critDmg: Math.floor(c.basePart * chaseRatio * c.critMul * c.finMul),   // 全暴击口径（卡片合计行「若全部暴击」用）
        });
        stepSums.hong += chaseDmg;
      }
      log.push({ kind: 'buff', text: '终结攻击结算完毕，红弩箭SP 退出【弱点洞穿】阶段，战斗结束' });
    }

    /* 佩施塔黑森林：500%现实；攒满基础消耗层数才可 0 点施放；
       每层换一份增益队列（上限 = 基础消耗）；创伤份额与穿透都在「其攻击之后」叠上：
       施放前队列已激活（beforeAdd > 0）时自身攻击才吃得到（创伤 +10% / 穿透 +7.5%），
       首次触发（队列原为空）吃不到自己的加成；自身施放不消耗次数；
       心相：自本次施放「后」生效（当次自身攻击不吃 +12），其后的咒语才吃到 */
    function castPes() {
      const layers = pesStacks;
      pesStacks = 0;
      const beforeAdd = pesCharges;                         // 入队前的余量
      pesCharges = Math.min(pesBase, beforeAdd + layers);
      const net = pesCharges - beforeAdd;
      const selfPen = beforeAdd > 0 ? pesChargePen : 0;     // 自身攻击可吃的穿透：仅限施放前已激活的份额
      const qNote = '每次 +' + pesChargeA + '%创伤加成 / +' + pesChargePen + '%穿透；每份己方洞知咒语结算时消耗 1 次；加成在其攻击之后才叠上——队列原为空时佩施塔自身攻击吃不到自己的加成，自身施放也不消耗次数';
      log.push({
        kind: 'pesbuff',
        text: beforeAdd > 0
          ? '佩施塔 0 点施放（移除 ' + layers + ' 层）→ 增益队列原有 ' + beforeAdd + ' 次，补满至 ' + pesCharges + ' 次、净增 ' + net + ' 次（覆盖浪费 ' + (layers - net) + ' 层；' + qNote + '）'
          : '佩施塔 0 点施放（移除 ' + layers + ' 层）→ 增益队列 +' + layers + ' 次（' + qNote + '）',
      });
      let extra = 0; const parts = [];
      if (ben > 0) { ben--; extra = Math.round(500 * SK.benRate / 100); parts.push({ label: '稳态本源创伤', pct: extra }); }
      const bo = { bonus: permFace(), pen: 0 };
      if (beforeAdd > 0) {                                  // 自身攻击吃的是「施放前已存在」的份额（创伤 +10% / 穿透 +7.5%）；
        bo.bonus += pesChargeA;                             // 本次施放新添的层在其攻击之后才生效——队列原为空时自身攻击吃不到自己的加成
        bo.queueBonus = (bo.queueBonus || 0) + pesChargeA;
        bo.pen += selfPen;
        bo.penSrc = '黑森林队列';
      }                                                     // 自身施放不消耗队列次数
      atk({
        char: 'pes', name: '黑森林', base: 500, type: '现实',
        crit: 0, bonus: bo.bonus, bonusQueue: bo.queueBonus || 0, pen: bo.pen, penSrc: bo.penSrc || '', extra, extraParts: parts,
        aoe: pesAoe, free: false, cost: 0,
      });
      pesBuffed = true;                                     // 心相：自本次施放「后」生效——当次自身攻击不吃 +12，其后的咒语（含她自己的下次施放）才吃到
      if (pesInsightBuff > 0) log.push({ kind: 'buff', text: '佩施塔心相：己方全体洞知创伤提升 +' + pesInsightBuff + '%（不可叠加，自本次施放后生效）' });
    }

    function snap() {
      return { insight, pesStacks, pesBase, gui, ben, charges: pesCharges, pesBuffed };
    }

    /* 执行轴上的第 i 步（确定性：判中与否由轴步类型标记决定，无随机） */
    function execStep(i, type) {
      curSeq = i;
      lastLabel = '';
      stepSums = { c37: 0, hong: 0, pes: 0 };
      const def = ACTIONS[type];
      const start = log.length;
      if (!def || terminated) { curSeq = -1; return; }
      if (type === 'pes' || type === 'pesJ') {
        if (pesStacks < pesBase) {
          log.push({ kind: 'skip', seqIndex: i, stAfter: snap(), text: '佩施塔黑森林跳过：层数 ' + pesStacks + '/' + pesBase + ' 未攒满' });
          curSeq = -1;
          return;
        }
        castPes();
        if (type === 'pesJ') gainGuiMark();
      } else if (type === 'c37free') {
        if (gui < 1) {
          log.push({ kind: 'skip', seqIndex: i, stAfter: snap(), text: '37 免点归谬跳过：【复归原点】层数不足（' + gui + '/2，需要「判中」标记提供层数）' });
          curSeq = -1;
          return;
        }
        gui--;
        free37();
      } else {
        if (insight < 1) {
          log.push({ kind: 'skip', seqIndex: i, stAfter: snap(), text: CHARS[def.char].name + def.name + '跳过：洞知点不足（剩余 ' + insight + '）' });
          curSeq = -1;
          return;
        }
        if (type === 'hong' || type === 'hongJ') castHong();
        else cast37(false);
        if (type === 'hongJ') gainGuiMark();
      }
      // 本步资源快照直接回写到主事件（无判定延迟；佩施塔主事件是 pesbuff 之后的 atk）
      const ev = log.slice(start).find(e => (e.kind === 'atk' || e.kind === 'skip') && e.seqIndex === i);
      if (ev) ev.stAfter = snap();
      curSeq = -1;
    }

    return {
      execStep, terminate,
      get log() { return log; },
      get terminated() { return terminated; },
      get hongActed() { return hongActed; },
      get lastLabel() { return lastLabel; },
      get stepSums() { return stepSums; },
      sums() { return { c37: stepSums.c37, hong: stepSums.hong, pes: stepSums.pes }; },
      resetSums() { stepSums = { c37: 0, hong: 0, pes: 0 }; },
      /* 状态快照/恢复 */
      capture() {
        return {
          insight, ben, gui, pesStacks, pesCharges, pesBuffed, allyActs, hongActs, hongActed,
          terminated, perm15, perm30, permBonus, stepNo, lastLabel,
          logLen: log.length,
          sums: { c37: stepSums.c37, hong: stepSums.hong, pes: stepSums.pes },
        };
      },
      restore(s) {
        insight = s.insight; ben = s.ben; gui = s.gui;
        pesStacks = s.pesStacks; pesCharges = s.pesCharges; pesBuffed = s.pesBuffed; allyActs = s.allyActs;
        hongActs = s.hongActs; hongActed = s.hongActed; terminated = s.terminated;
        perm15 = s.perm15; perm30 = s.perm30; permBonus = s.permBonus;
        stepNo = s.stepNo; lastLabel = s.lastLabel;
        log.length = s.logLen;
        stepSums = { c37: s.sums.c37, hong: s.sums.hong, pes: s.sums.pes };
      },
      finalState() {
        return { insight, ben, gui, pesStacks, pesCharges, pesBuffed, allyActs, hongActs, terminated };
      },
    };
  }

  /* ---------- 确定性执行：轴按编排顺序逐步结算（无随机），轴末自动终结攻击 ---------- */
  function simulate(cfg) {
    const r = createRunner(cfg);
    const seq = cfg.seq || [];
    for (let i = 0; i < seq.length; i++) {
      if (r.terminated) break;
      r.execStep(i, seq[i]);
    }
    if (r.hongActed && !r.terminated) r.terminate();
    return { cfg, log: r.log, tally: tallyOf(r.log), finalState: r.finalState() };
  }

  /* ---------- 统计：按「角色 + 技能」合并；各角色独立累计，不跨角色相加 ---------- */
  function tallyOf(log) {
    const map = new Map(); const order = [];
    let costs = 0;
    for (const e of log) {
      if (e.kind !== 'atk') continue;
      const key = [e.char, e.name, e.base, e.free ? 'F' : 'C'].join('|');
      if (!map.has(key)) {
        map.set(key, { char: e.char, name: e.name, base: e.base, type: e.type, crit: e.crit, aoe: e.aoe, free: e.free, count: 0, finalSum: 0 });
        order.push(key);
      }
      const r = map.get(key);
      r.count++;
      r.finalSum += e.calc.final;
      costs += e.cost;
    }
    const rows = order.map(k => map.get(k));
    const totals = { c37: 0, hong: 0, pes: 0 };
    let totalActs = 0;
    for (const r of rows) { totals[r.char] += r.finalSum; totalActs += r.count; }
    return { rows, totals, costs, totalActs };
  }

  /* ---------- 确定性「枚举」：无随机分支，返回唯一执行序列（prob = 1） ----------
     保留与旧 API 相同的返回结构（charExpected / totalExpected / sequences / states），
     sequences 恒为 0 或 1 条：有实际出手时 1 条（概率 100%，script 为空数组供回放明细）。 */
  function enumerate(cfg) {
    const res = simulate(cfg);
    const totals = res.tally.totals;
    const hasAtk = res.log.some(e => e.kind === 'atk');
    const text = res.log.filter(e => e.kind === 'atk')
      .map(a => CHARS[a.char].name + '·' + a.name + (a.free ? '(免)' : '') + (a.term ? '(终结)' : ''))
      .join('→');
    return {
      charExpected: { c37: totals.c37, hong: totals.hong, pes: totals.pes },
      totalExpected: totals.c37 + totals.hong + totals.pes,
      sequences: hasAtk ? [{ text, prob: 1, sums: { c37: totals.c37, hong: totals.hong, pes: totals.pes } }] : [],
      states: 1,
    };
  }

  const api = { CHARS, ACTIONS, JUDGE_PAIR, simulate, enumerate, tallyOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.InsightSim = api;

})(typeof window !== 'undefined' ? window : globalThis);
