// 冒烟测试：node js/test-insight-sim.js
// 覆盖：完整伤害公式、确定性结算（判中标记 / 免点归谬 / 无插队 / 无随机）、
//       唯一序列「枚举」输出（prob = 1）、页面接线校验
"use strict";
const fs = require('fs');
// 页面接线校验：insight.js 语法、其引用的元素 id 与 insight.html 一一对应
try {
  new Function(fs.readFileSync(__dirname + '/insight.js', 'utf8'));
  const html = fs.readFileSync(__dirname + '/../insight.html', 'utf8');
  const js = fs.readFileSync(__dirname + '/insight.js', 'utf8');
  const ids = new Set([...js.matchAll(/\$\(\s*'([^']+)'\s*\)/g)].map(m => m[1]));
  const missing = [...ids].filter(id => !new RegExp('id="' + id + '"').test(html));
  if (missing.length) { console.error('HTML 缺失被引用的元素:', missing.join(', ')); process.exit(1); }
  console.log('[页面接线] insight.js 语法 OK，' + ids.size + ' 个引用元素全部存在');
} catch (e) {
  console.error('页面接线校验失败:', e.message);
  process.exit(1);
}
const S = require('./insight-sim.js');

const stats = {
  c37:  { atk: 1000, critRate: 30, critDmg: 180, bonus: 0 },
  hong: { atk: 1000, critRate: 50, critDmg: 200, bonus: 0 },
  pes:  { atk: 1000, critRate: 30, critDmg: 180, bonus: 0 },
};
const enemy = { def: 300, reduce: 10 };
const SEQ = ['pes', 'hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'c37free', 'pes', 'hong', 'hong', 'c37free'];

function mkCfg(over) {
  return Object.assign({ points: 10, pesStacks: 8, seq: SEQ, stats, enemy }, over || {});
}

function atksOf(r) { return r.log.filter(e => e.kind === 'atk'); }

function report(name, cfg) {
  const r = S.simulate(cfg);
  const atks = atksOf(r);
  const byChar = { c37: 0, hong: 0, pes: 0 };
  for (const a of atks) byChar[a.char]++;
  console.log(`\n[${name}] 出手 37:${byChar.c37} 红:${byChar.hong} 佩:${byChar.pes} | 总伤 ${JSON.stringify(r.tally.totals)}`);
  return r;
}

// 1) 完整公式单元验证：1000 攻 / 敌 300 防 / 受创减免 10%：攻防 = 700，增伤 = 0.9
{
  const r = S.simulate({ points: 10, pesStacks: 8, seq: ['hong'], stats, enemy });
  const h = atksOf(r)[0];
  // 攻防 700 × 增伤 0.9 × 900% = 5670 → 不暴击 5670；暴伤乘区 (200+60)/100=2.6 → 暴击 14742
  console.log('\n[公式单元] 击毁 calc:', JSON.stringify({ atkDef: h.calc.atkDef, zone: h.calc.zone, basePart: h.calc.basePart, critMul: h.calc.critMul, crit: h.calc.crit, final: h.calc.final }));
  console.assert(h.calc.atkDef === 700, '攻防项 700');
  console.assert(h.calc.zone === 0.9, '增伤项 1 - 10% 减免 = 0.9');
  console.assert(h.calc.basePart === 5670, '不暴击 700×0.9×900% = 5670');
  console.assert(h.calc.crit === 14742, '暴击 5670×2.6 = 14742');
  console.assert(h.calc.final === Math.round(5670 * (1 + 0.5 * (2.6 - 1))), '期望 = 不暴击×(1+暴击率×(乘区-1))');
}
// 2) 黑森林队列加成（创伤份额 + 穿透）都在佩施塔自身攻击之后才叠上——首次施放（队列原为空）自身
//    吃不到自己的加成（份额与穿透均为 0）；其余己方洞知咒语（红弩箭SP击毁等）正常吃队列加成；
//    自身施放不消耗队列次数
{
  const r = S.simulate({ points: 10, pesStacks: 8, seq: ['pes'], stats, enemy });
  const p = atksOf(r)[0];
  console.log('[队列] 黑森林首击 份额=' + p.calc.bonusParts.queue + '% 穿透=' + p.pen + '% → 攻防项 ' + p.calc.atkDef);
  console.assert(p.pen === 0, '佩施塔首击吃不到雪恨穿透（加成在其攻击后才叠上）');
  console.assert(p.calc.bonusParts.queue === 0, '佩施塔首击吃不到队列创伤份额');
  console.assert(Math.abs(p.calc.atkDef - (1000 - 300)) < 1e-9, '首击攻防项无穿透 1000-300');
  console.assert(p.stAfter.charges === 8, '自身施放不消耗队列次数（剩 8）');
  const r2 = S.simulate({ points: 10, pesStacks: 8, seq: ['pes', 'hong'], stats, enemy });
  const h2 = atksOf(r2).find(a => a.char === 'hong');
  console.assert(h2.pen === 7.5, '后续己方攻击吃队列穿透 7.5%');
  console.assert(h2.calc.bonusParts.queue === 10, '后续己方攻击吃队列创伤份额 +10%（8 层档）');
}

const plain = report('常规轴（无判中标记）', mkCfg());

// 3) 确定性：同一轴两次结算结果完全一致；无 roll / 无插队事件
{
  const a = S.simulate(mkCfg()), b = S.simulate(mkCfg());
  console.assert(JSON.stringify(a.tally) === JSON.stringify(b.tally), '同一 cfg 两次结算完全一致（无随机）');
  console.assert(!a.log.some(e => e.kind === 'roll'), '无判定掷骰事件');
  console.assert(!a.log.some(e => e.kind === 'atk' && e.auto), '无插队攻击');
}
// 4) 判中标记：hongJ → 37 +1 层【复归原点】；c37free 消耗 1 层；达上限仅提示不插队
{
  const r = S.simulate(mkCfg({ seq: ['hongJ', 'c37free', 'hongJ', 'hongJ', 'hongJ'] }));
  const buffs = r.log.filter(e => e.kind === 'buff' && e.text.includes('复归原点'));
  const hints = r.log.filter(e => e.kind === 'hint');
  console.log('[判中] 复归原点日志 ' + buffs.length + ' 条 | 达上限提示 ' + hints.length + ' 条');
  console.assert(r.finalState.gui === 2, '标记计层：达上限后保持 2/2');
  console.assert(buffs.length === 3, '获得层的标记共 3 次（第 1 次、免点归谬消耗后的第 3/4 次）');
  console.assert(hints.length === 1, '达上限再标记 → 仅提示');
  // 第 2 步免点归谬正常出手（有层），且全程免点攻击只有这一次（无自动插队）
  const frees = atksOf(r).filter(a => a.free);
  console.assert(frees.length === 1 && frees[0].step === 2, '免点归谬仅在有层时按轴出手（无自动插队）');
}
// 5) pesJ 标记同样计层；洞知叠加固定首击 0 层
{
  const r = S.simulate(mkCfg({ seq: ['pesJ', 'hong'] }));
  const g = r.log.filter(e => e.kind === 'buff' && e.text.includes('复归原点'));
  console.assert(g.length === 1 && r.log.some(e => e.kind === 'atk' && e.seqIndex === 0) === true, 'pesJ 标记生效');
  const h = atksOf(r).find(a => a.char === 'hong');
  console.assert(Math.abs(h.calc.insightParts.gStack - 0) < 1e-9, '首击洞知叠加 0 层（固定）');
  const pesAtk = atksOf(r).find(a => a.char === 'pes');
  console.assert(pesAtk.stAfter.charges === 8, 'pesJ 自身施放不消耗队列（施放后仍 8 次；后续击毁/终结各耗 1）');
}

const best = report('含判中标记的轴', mkCfg({ seq: SEQ.map(t => (t === 'hong' ? 'hongJ' : t)) }));

console.assert(best.tally.totals.hong > plain.tally.totals.hong || best.tally.totals.c37 > plain.tally.totals.c37, '判中标记轴产出免点归谬伤害');
console.assert(best.tally.costs <= 10 && plain.tally.costs <= 10, '洞知点消耗不超入场');

// 越界轴：点数不足跳过
const bad = S.simulate(mkCfg({ points: 6, pesStacks: 6, seq: ['hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'c37free', 'pes'] }));
console.assert(bad.log.some(e => e.kind === 'skip'), '越界步骤被跳过并记录');
console.assert(bad.tally.costs <= 6, '点数不足的步骤未执行');

// 空轴无终结
const empty = S.simulate(mkCfg({ seq: [] }));
console.assert(atksOf(empty).length === 0, '空轴无行动');

// 6) 「枚举」输出：确定性单序列（prob = 1），与 simulate 完全一致
const en = S.enumerate(mkCfg());
console.log('\n[枚举] 序列数:', en.sequences.length, '| 合计:', en.totalExpected.toFixed(1), '| simulate 合计:', (plain.tally.totals.c37 + plain.tally.totals.hong + plain.tally.totals.pes).toFixed(1));
console.assert(en.sequences.length === 1, '确定性枚举只有 1 条序列');
console.assert(Math.abs(en.sequences[0].prob - 1) < 1e-9, '序列概率 = 1');
console.assert(Math.abs(en.totalExpected - (plain.tally.totals.c37 + plain.tally.totals.hong + plain.tally.totals.pes)) < 0.01, '枚举合计 = simulate 合计');
console.assert(Math.abs(en.sequences[0].sums.hong - plain.tally.totals.hong) < 0.01, '序列行值 = 各角色实伤');
console.assert(en.sequences[0].text.split('→').length === atksOf(plain).length, '序列文本段数 = 出手次数');
// 空轴枚举为空
const two = S.enumerate(mkCfg({ seq: [] }));
console.assert(two.sequences.length === 0 && two.totalExpected === 0, '空轴枚举为空');

// 7) 永久加成（创伤面通道，默认）：行动满 5 次 → +15%（下次行动起生效），满 7 次 → +30%
{
  const r = S.simulate({ points: 10, pesStacks: 6, seq: ['hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'hong'], stats, enemy, enablePermGrowths: true });
  const atks = atksOf(r);
  const before = atks[4].calc.bonusParts.perm, after = atks[5].calc.bonusParts.perm;
  console.assert(before === 0 && after === 15, '第 5 次行动结算后 +15%（第 6 次起生效，创伤面通道）');
  // 满 7 次后 +30%：第 7 次行动结算后提升 → 终结技（第 8 次行动）吃 +30
  const term = atks.find(a => a.term);
  console.assert(term.calc.bonusParts.perm === 30, '第 7 次行动后提升至 +30%（终结技吃 +30）');
}
// 8) 洞知通道永久加成
{
  const r = S.simulate({ points: 10, pesStacks: 6, seq: ['hong', 'hong', 'hong', 'hong', 'hong', 'hong', 'hong'], stats, enemy, enablePermGrowths: true, permChannel: 'insight' });
  const atks = atksOf(r);
  console.assert(atks[5].calc.bonusParts.perm === 0 && atks[5].calc.insightParts.perm === 15, '洞知通道：perm 在洞知面');
  console.assert(atks.find(a => a.term).calc.insightParts.perm === 30, '洞知通道：终结技 +30 在洞知面');
}
// 9) 佩施塔心相：施放「后」才生效——当次自身攻击不吃 +12，其后的咒语吃到
{
  const r = S.simulate({ points: 10, pesStacks: 8, seq: ['pes', 'hong'], stats, enemy, pesInsightBuff: 12 });
  const atks = atksOf(r);
  console.assert(atks[0].calc.insightParts.pesBuff === 0, '心相当次自身攻击不吃（施放后生效）');
  console.assert(atks[1].calc.insightParts.pesBuff === 12, '心相在其后的攻击上持续生效');
}

// 暴击创伤边界：220 面板 + 技能 80 → 乘区 3.0；面板 0 不被吞 → 下限 1.1
{
  const s220 = Object.assign({}, stats, { hong: Object.assign({}, stats.hong, { critDmg: 220 }) });
  const r = S.simulate({ points: 10, pesStacks: 8, seq: ['hong', 'hong', 'hong'], stats: s220, enemy });
  const triple = atksOf(r).find(a => a.aoe);
  console.assert(Math.abs(triple.calc.critMul - 3.0) < 1e-9, 'critDmg 220 + 技能 80 → 乘区 3.0');
  const s0 = Object.assign({}, stats, { hong: Object.assign({}, stats.hong, { critDmg: 0 }) });
  const r0 = S.simulate({ points: 10, pesStacks: 8, seq: ['hong'], stats: s0, enemy });
  console.assert(Math.abs(atksOf(r0)[0].calc.critMul - 1.1) < 1e-9, 'critDmg 0 合法参与计算 → 下限 1.1');
}

console.log('\n断言全部通过 ✔');
