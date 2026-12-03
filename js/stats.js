// 排轴 / 卡牌页共享的枚举定义
"use strict";

// 单位属性（我方 / 敌方通用）
const STAT_DEFS = [
  { key: "atk", label: "攻击力", pct: false },
  { key: "pen", label: "穿透率", pct: true },
  { key: "critRate", label: "暴击率", pct: true },
  { key: "critDmg", label: "暴击创伤", pct: true },
  { key: "def", label: "防御力", pct: false },
  { key: "dmgReduce", label: "受创减免", pct: true },
  { key: "critDef", label: "暴击防御", pct: true },
  { key: "trauma", label: "创伤加成", pct: true },
  { key: "generic", label: "通用增伤", pct: true },
  { key: "spell", label: "术法威力", pct: true },
  { key: "ult", label: "仪式威力", pct: true },
];
const STAT_LABEL = Object.fromEntries(STAT_DEFS.map((d) => [d.key, d.label]));

// Buff 施加范围
const SCOPES = {
  self: "使用者",
  target: "目标",
  allies: "我方全体",
  enemies: "敌方全体",
};

// 卡牌类型
const CARD_KINDS = {
  skill: "技能（吃术法威力）",
  ult: "大招（吃仪式威力）",
  other: "其他（不吃威力）",
};
