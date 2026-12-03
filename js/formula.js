// 重返未来：1999 伤害公式
// 最终伤害 = 攻防项 × 增伤项 × 威力项 × 暴击项 × 属性克制 × 技能倍率
"use strict";

/**
 * 乘区条目的实际倍率
 * kind = "percent"：1 + value% （克制、术法/仪式威力等独立加成乘区）
 * kind = "rate"   ：value%    （技能倍率等本身即为倍率的乘区）
 * kind = "fixed"  ：value     （直接输入倍率）
 * kind = "add"    ：不单独相乘，加总进增伤项（创伤加成、通用增伤、受创减免）
 */
function cardMultiplier(card) {
  const v = Number(card.value) || 0;
  if (card.kind === "fixed") return v;
  if (card.kind === "rate") return v / 100;
  return 1 + v / 100;
}

/**
 * @param {object} state 角色卡 / 敌人卡 / 乘区条目列表
 * @returns 计算结果（基础攻防项、各乘区、不暴击 / 暴击 / 期望伤害）
 */
function calcDamage(state) {
  const c = state.character;
  const e = state.enemy;

  const atk = Number(c.atk) || 0;
  const def = Number(e.def) || 0;
  const pen = (Number(c.pen) || 0) / 100;

  // 攻防项，下限为攻击力 × 10%
  const floor = atk * 0.1;
  let base = atk - def * (1 - pen);
  const floored = base < floor;
  if (floored) base = floor;

  const steps = [];
  let mult = 1;

  // 增伤项：1 + 创伤加成/通用增伤条目 − 受创减免（敌方面板 + 负值条目），下限 0.3
  let addSum = 0;
  for (const card of state.cards) {
    if (!card.enabled || card.kind !== "add") continue;
    addSum += (Number(card.value) || 0) / 100;
  }
  // 敌方受创减免允许为负（受到伤害提升类减益）；整体伤害由增伤项 0.3 下限兜底
  const enemyReduce = Math.min((Number(e.dmgReduce) || 0) / 100, 1);
  const dmgZone = Math.max(1 + addSum - enemyReduce, 0.3);
  mult *= dmgZone;
  steps.push({ name: "增伤项", mult: dmgZone });

  // 其余乘区条目依次独立连乘
  for (const card of state.cards) {
    if (!card.enabled || card.kind === "add") continue;
    const m = cardMultiplier(card);
    mult *= m;
    steps.push({ name: card.name, mult: m });
  }

  const nonCrit = base * mult;

  // 暴击项：暴击创伤（面板值，基础 180%）− 暴击防御，下限 1.1
  const critMult = Math.max((Number(c.critDmg) || 0) / 100 - (Number(e.critDef) || 0) / 100, 1.1);
  const crit = nonCrit * critMult;

  // 期望伤害 = 不暴击 × (1 + 暴击率 × (暴击乘区 − 1))
  const critRate = Math.min(Math.max((Number(c.critRate) || 0) / 100, 0), 1);
  const expected = nonCrit * (1 + critRate * (critMult - 1));

  return { atk, base, floored, steps, mult, nonCrit, crit, critMult, expected };
}
