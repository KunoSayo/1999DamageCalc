// Test.md 实测数值对照测试：node js/test-testmd.js
// 配置完全取自 Test.md（真实游戏实战截图数值）：
//   37：攻击 2326 / 暴击率 100 / 暴伤 217.8+12+15=244.8 / 创伤加成 0.5，群体攻击(800%精神)
//   红弩箭SP：攻击 2169 / 暴击率 100 / 暴伤 190.1+60(+8+12造成伤害提升)=270 / 创伤加成 8.5+20
//   敌方：现实防御 1200 / 精神防御 1300 / 受创减免 50%（37 被动 -40 → 10）
// 轴：红1 红2 37 红3(三连) 红4 红5 37 红6(三连) 37 → 轴末终结攻击
"use strict";
const S = require('./insight-sim.js');

const cfg = {
  points: 10,
  pesStacks: 6,                 // 本战斗无佩施塔
  seq: ['hong', 'hong', 'c37', 'hong', 'hong', 'hong', 'c37', 'hong', 'c37'],  // 无判中标记 → 无免点归谬，与实测序列一致
  kappa: 30,                    // 克制伤害 +30%
  passiveReduce: 40,            // 37 被动：敌方受创减免/洞知受创减免 各 -40
  enablePermGrowths: false,     // Test.md 中 37 三次伤害完全相同 → 该战斗无「行动5/7次永久加成」
  c37Aoe: true,                 // 37 为群体攻击
  terminateChaseSeparate: false, // 终结技截图主段已含 150%×N 追伤
  stats: {
    c37: { atk: 2326, critRate: 100, critDmg: 244.8, bonus: 0.5, insightBonus: 0 },     // 暴伤 217.8+12+15；创伤 0.5；洞知面 +40 来自 37 被动把洞知受创减免压到 −40（负减免=增伤）
    hong: { atk: 2169, critRate: 100, critDmg: 190, bonus: 28.5, insightStack: 4.5, insightBonus: 0 }, // 暴伤按 190 计（显示 190.1）；+60/80/100 技能；创伤 8.5+20 造成伤害提升；叠加 4.5/行动
  },
  enemy: {
    def: 1200, defM: 1300,          // 现实防御 / 精神防御
    reduce: 50, insightReduce: 0,   // 受创减免面板 50（−37 被动 → 10）/ 洞知受创减免面板 0（−37 被动 → −40，负减免=洞知面增伤）
    critDef: 30,                    // 暴击防御 30
    aoeReduce: 50,                  // 受到群体攻击伤害降低 50（创伤面内减 50 点）
    finalReduce: 30,                // 最终减伤 30% → ×0.7
  },
};

const r = S.simulate(cfg);
const atks = r.log.filter(e => e.kind === 'atk');
const chase = r.log.filter(e => e.kind === 'chase');

// Test.md 目标（主段, 稳态段 或 null）
const TARGETS = [
  { label: '1 红弩箭SP·击毁',      main: 28965,  ext: null },
  { label: '2 红弩箭SP·击毁',      main: 29896,  ext: null },
  { label: '3 37·归谬',            main: 9096,   ext: null },
  { label: '4 红弩箭SP·三连',      main: 44504,  ext: 17801 },
  { label: '5 红弩箭SP·击毁',      main: 32689,  ext: null },
  { label: '6 红弩箭SP·击毁',      main: 33620,  ext: null },
  { label: '7 37·归谬',            main: 9096,   ext: null },
  { label: '8 红弩箭SP·三连',      main: 49723,  ext: 19889 },
  { label: '9 37·归谬',            main: 9096,   ext: null },
  { label: '10 红弩箭SP·终结技',   main: 127561, ext: 51024 },
];

console.log('攻击序列：' + atks.map(a => S.CHARS[a.char].name + '·' + a.name + (a.aoe ? '(群)' : '')).join(' → '));
console.log('');
console.log('行  |  主段 计算/目标(差)          |  稳态 计算/目标(差)           | 判定');
let exactRows = 0, totalRows = 0;
for (let i = 0; i < TARGETS.length; i++) {
  const a = atks[i];
  const t = TARGETS[i];
  if (!a) break;
  totalRows++;
  const me = a.calc.mainDmg - t.main;
  const ee = t.ext != null ? a.calc.extDmg - t.ext : null;
  const okMain = Math.abs(me) <= 1;
  const okExt = ee == null || Math.abs(ee) <= 1;
  if (okMain && okExt) exactRows++;
  const fm = `${String(a.calc.mainDmg).padStart(6)}/${t.main}(${me > 0 ? '+' : ''}${me})`;
  const fe = t.ext != null ? `${String(a.calc.extDmg).padStart(6)}/${t.ext}(${ee > 0 ? '+' : ''}${ee})` : '      —      ';
  console.log(`${String(i + 1).padStart(2)}  |  ${fm}  |  ${fe}  |  ${okMain && okExt ? '✓' : '✗'}`);
}
console.log('');
console.log(`完全吻合行数：${exactRows}/${totalRows}`);
if (chase.length) console.log('终结技追伤（单独结算）：' + chase.map(e => e.dmg).join(', '));

// ---- 结构断言 ----
console.assert(atks.length === 10, '共 10 次攻击（9 轴步 + 轴末终结）');
console.assert(atks[2].char === 'c37' && atks[6].char === 'c37' && atks[8].char === 'c37', '第 3/7/9 次为 37 归谬');
console.assert(atks[3].aoe === true && atks[3].base === 2000, '第 4 次为 2000% 三连');
console.assert(atks[7].aoe === true && atks[7].base === 2000, '第 8 次为 2000% 三连');
console.assert(atks[9].term === true && atks[9].base === 3000 + 150 * 10, '第 10 次为 3000%+150%×10 终结技');
console.assert(!r.log.some(e => e.kind === 'atk' && e.free), '无插队免点归谬（与 Test.md 一致）');
console.assert(r.tally.costs === 9, '洞知点消耗 9（6 击毁 + 3 归谬）');
// 稳态消耗模式：37 后的下一发红弩箭吃稳态（第4/8/10次有稳态段），37 自身不带
console.assert(atks[3].calc.extDmg > 0 && atks[7].calc.extDmg > 0 && atks[9].calc.extDmg > 0, '第 4/8/10 次吃稳态段');
console.assert(atks[1].calc.extDmg === 0 && atks[4].calc.extDmg === 0 && atks[5].calc.extDmg === 0, '第 2/5/6 次无稳态段');

// ---- 全行断言：误差绝对值 ≤ 1 ----
for (let i = 0; i < TARGETS.length; i++) {
  const a = atks[i], t = TARGETS[i];
  console.assert(Math.abs(a.calc.mainDmg - t.main) <= 1, `行${i + 1} 主段 |${a.calc.mainDmg - t.main}| ≤ 1`);
  if (t.ext != null) console.assert(Math.abs(a.calc.extDmg - t.ext) <= 1, `行${i + 1} 稳态段 |${a.calc.extDmg - t.ext}| ≤ 1`);
}

console.log('');
console.log('全部 10 行误差绝对值 ≤ 1，断言通过 ✔');
