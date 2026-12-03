// 战斗排轴：单位管理、回合轴（我方/敌方回合交替）、Buff 结算、逐回合伤害计算
"use strict";

(() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const fmt = (n) => Math.round(n).toLocaleString("zh-CN");

  const newId = () => `b${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const ALLY_DEFAULT = {
    name: "角色", atk: 1200, pen: 0, critRate: 50, critDmg: 180,
    def: 0, dmgReduce: 0, critDef: 0, trauma: 0, generic: 0, spell: 0, ult: 0,
  };
  const ENEMY_DEFAULT = {
    name: "敌人", atk: 1000, pen: 0, critRate: 0, critDmg: 180,
    def: 650, dmgReduce: 0, critDef: 0, trauma: 0, generic: 0, spell: 0, ult: 0,
  };

  let state = Storage.read("battle", null);
  if (!state || !Array.isArray(state.allies) || !Array.isArray(state.enemies) || !Array.isArray(state.turns)) {
    state = { allies: [], enemies: [], turns: [] };
  }

  const freshUnit = (side) => ({ id: newId(), ...(side === "ally" ? ALLY_DEFAULT : ENEMY_DEFAULT) });
  const freshPlay = () => ({ id: newId(), cardId: "", attackerId: "", targetId: "", counter: false, extraFx: [] });
  const freshTurn = (phase) => ({ id: newId(), phase, plays: [] });

  const save = () => Storage.write("battle", state);
  const findUnit = (id) => state.allies.find((u) => u.id === id) || state.enemies.find((u) => u.id === id);
  const unitName = (id) => findUnit(id)?.name || "?";
  const getCard = (id) => Storage.list("cards").find((c) => c.id === id);
  const sideOf = (id) => (state.allies.some((u) => u.id === id) ? "ally" : "enemy");

  // ---------- Buff 结算 ----------

  const buffsFor = (uid, active) => active.filter((b) => b.targets.includes(uid));

  function unitEffective(base, buffs) {
    const eff = { ...base };
    for (const b of buffs) eff[b.stat] = (Number(eff[b.stat]) || 0) + (Number(b.value) || 0);
    return eff;
  }

  /** 一张牌的结算：attacker 对 target，考虑当前生效 Buff；返回伤害与双方生效 Buff 明细 */
  function playDamage(play, active) {
    const card = getCard(play.cardId);
    const A = findUnit(play.attackerId);
    const T = findUnit(play.targetId);
    if (!card || !A || !T) return null;
    const bA = buffsFor(A.id, active);
    const bT = buffsFor(T.id, active);
    const effA = unitEffective(A, bA);
    const effT = unitEffective(T, bT);

    const entries = [
      { name: "倍率", kind: "rate", value: card.multiplier, enabled: true },
      { name: "属性克制", kind: "percent", value: 30, enabled: !!play.counter },
    ];
    if (card.kind !== "other") {
      const pw = card.kind === "ult" ? effA.ult : effA.spell;
      entries.push({ name: card.kind === "ult" ? "仪式威力" : "术法威力", kind: "percent", value: Number(pw) || 0, enabled: true });
    }
    entries.push({ name: "增伤", kind: "add", value: (Number(effA.trauma) || 0) + (Number(effA.generic) || 0), enabled: true });

    const d = calcDamage({
      character: { atk: effA.atk, pen: effA.pen, critRate: effA.critRate, critDmg: effA.critDmg },
      enemy: { def: effT.def, dmgReduce: effT.dmgReduce, critDef: effT.critDef },
      cards: entries,
    });
    return { d, buffsA: bA, buffsT: bT, effA, effT, card };
  }

  function resolveScope(scope, play) {
    if (scope === "self") return [play.attackerId];
    if (scope === "target") return [play.targetId];
    if (scope === "allies") return state.allies.map((u) => u.id);
    if (scope === "enemies") return state.enemies.map((u) => u.id);
    return [];
  }

  /**
   * 顺序模拟整个回合轴：
   * 每回合内按出牌顺序结算（先出的 Buff 影响后面的牌），回合结束时所有 Buff 剩余 -1
   */
  function simulateBattle() {
    const active = []; // { name, stat, value, remaining, targets }
    const accum = {}; // 单位累计受到的期望伤害
    const turnsData = [];

    for (const turn of state.turns) {
      const playsData = [];
      for (const play of turn.plays) {
        const d = playDamage(play, active);
        if (!d) continue;
        playsData.push({ play, d });
        accum[play.targetId] = (accum[play.targetId] || 0) + d.expected;
        const card = getCard(play.cardId);
        for (const fx of card.effects || []) {
          const buff = Storage.list("buffs").find((b) => b.id === fx.buffId);
          const targets = resolveScope(fx.scope, play);
          if (buff && targets.length) {
            active.push({ name: buff.name, stat: buff.stat, value: Number(buff.value) || 0, remaining: buff.duration || 1, targets });
          }
        }
        // 出牌时手动附加的效果：指定任意单个单位
        for (const fx of play.extraFx || []) {
          const buff = Storage.list("buffs").find((b) => b.id === fx.buffId);
          if (buff && fx.unitId && findUnit(fx.unitId)) {
            active.push({ name: buff.name, stat: buff.stat, value: Number(buff.value) || 0, remaining: buff.duration || 1, targets: [fx.unitId] });
          }
        }
      }

      const snapshot = active.map((b) => ({ ...b, targetNames: b.targets.map(unitName).join("、") }));
      const enemiesEff = state.enemies.map((e) => ({
        unit: e,
        eff: unitEffective(e, buffsFor(e.id, active)),
        taken: accum[e.id] || 0,
      }));
      turnsData.push({ turn, playsData, snapshot, enemiesEff });

      for (const b of active) b.remaining--;
      for (let i = active.length - 1; i >= 0; i--) if (active[i].remaining <= 0) active.splice(i, 1);
    }
    return turnsData;
  }

  // ---------- 渲染 ----------

  const allyListEl = $("#allyList");
  const enemyListEl = $("#enemyList");
  const timelineEl = $("#timeline");

  function unitCardHTML(u, side) {
    const fields = STAT_DEFS;
    return `
      <div class="card unit-card ${side === "enemy" ? "enemy-unit" : ""}" data-uid="${u.id}">
        <div class="u-head">
          <h4>${side === "ally" ? "我方" : "敌方"}</h4>
          <input type="text" data-uid="${u.id}" data-field="name" value="${esc(u.name)}" />
          <button class="del" data-act="del-unit" data-uid="${u.id}" title="删除">×</button>
        </div>
        <div class="unit-fields">
          ${fields
            .map(
              (d) => `
          <div class="field"><label>${d.label}</label>
            <input type="number" data-uid="${u.id}" data-field="${d.key}" value="${u[d.key] ?? 0}" />
          </div>`
            )
            .join("")}
        </div>
      </div>`;
  }

  function renderUnits() {
    allyListEl.innerHTML = state.allies.length ? state.allies.map((u) => unitCardHTML(u, "ally")).join("") : `<p class="hint">（暂无我方单位）</p>`;
    enemyListEl.innerHTML = state.enemies.length ? state.enemies.map((u) => unitCardHTML(u, "enemy")).join("") : `<p class="hint">（暂无敌方单位）</p>`;
  }

  const detailOpen = new Set(); // 展开结算详情的出牌 id（仅内存态）

  function buffListText(list) {
    if (!list || !list.length) return "无";
    return list.map((b) => `${esc(b.name)} ${b.value >= 0 ? "+" : ""}${b.value}${STAT_LABEL[b.stat] || ""}`).join("，");
  }

  function playRowHTML(turn, play, pd) {
    const cards = Storage.list("cards");
    const buffLib = Storage.list("buffs");
    const card = getCard(play.cardId);
    const cardOpts =
      `<option value="">（选择卡牌）</option>` +
      cards
        .map(
          (c) =>
            `<option value="${c.id}" ${c.id === play.cardId ? "selected" : ""}>[${c.side === "ally" ? "我方" : "敌方"}] ${esc(c.name)} ${c.multiplier}%</option>`
        )
        .join("");
    const unitOpts = (sel, excludeId) =>
      [...state.allies, ...state.enemies]
        .filter((u) => u.id !== excludeId)
        .map((u) => `<option value="${u.id}" ${u.id === sel ? "selected" : ""}>${state.allies.includes(u) ? "我" : "敌"}·${esc(u.name)}</option>`)
        .join("");
    const dmgText = pd
      ? `期望 <b>${fmt(pd.d.expected)}</b> <small>不暴 ${fmt(pd.d.nonCrit)} / 暴 ${fmt(pd.d.crit)}</small>`
      : `<small>—</small>`;

    // 出牌时手动附加的效果（一行 = 一个指定单位 + 一个 Buff）
    const fxRows = (play.extraFx || [])
      .map(
        (fx, i) => `
      <div class="play-fx">
        <span class="fx-tag">附加</span>
        <select data-act="fx-buff" data-fx="${i}">
          ${buffLib.map((b) => `<option value="${b.id}" ${b.id === fx.buffId ? "selected" : ""}>${esc(b.name)} ${b.value >= 0 ? "+" : ""}${b.value}${STAT_LABEL[b.stat] || ""}</option>`).join("")}
        </select>
        <span>→</span>
        <select data-act="fx-unit" data-fx="${i}">${unitOpts(fx.unitId, "")}</select>
        <button class="del" data-act="del-fx" data-fx="${i}" title="移除">×</button>
      </div>`
      )
      .join("");

    // 结算详情：双方属性、生效 Buff、乘区过程
    let detail = "";
    if (detailOpen.has(play.id)) {
      if (pd) {
        const A = findUnit(play.attackerId);
        const T = findUnit(play.targetId);
        const chain = pd.d.steps.map((s) => `×${s.name}<b>(${s.mult.toFixed(2)})</b>`).join(" ");
        detail = `
        <div class="play-detail">
          <div>使用者 <b>${esc(A.name)}</b>：攻击 ${fmt(pd.effA.atk)} · 穿透 ${pd.effA.pen}% · 暴率 ${pd.effA.critRate}% · 暴伤 ${pd.effA.critDmg}%</div>
          <div>攻方 Buff：${buffListText(pd.buffsA)}</div>
          <div>目标 <b>${esc(T.name)}</b>：防御 ${fmt(pd.effT.def)} · 减免 ${pd.effT.dmgReduce}% · 暴防 ${pd.effT.critDef}%</div>
          <div>守方 Buff：${buffListText(pd.buffsT)}</div>
          <div>过程：攻防项 <b>${fmt(pd.d.base)}</b>${pd.d.floored ? "（10%下限）" : ""} ${chain} = <b>${fmt(pd.d.nonCrit)}</b>；暴击 ×${pd.d.critMult.toFixed(2)} → <b>${fmt(pd.d.crit)}</b>；期望 <b>${fmt(pd.d.expected)}</b></div>
        </div>`;
      } else {
        detail = `<div class="play-detail">（请选择卡牌、使用单位与目标）</div>`;
      }
    }

    return `
      <div class="play" data-play-id="${play.id}">
        <div class="play-main">
          <select data-act="card">${cardOpts}</select>
          <select data-act="attacker">
            <option value="">（使用单位）</option>${unitOpts(play.attackerId, "")}
          </select>
          <span>→</span>
          <select data-act="target">
            <option value="">（目标）</option>${unitOpts(play.targetId, play.attackerId)}
          </select>
          <label class="cnt" title="攻击方克制目标"><input type="checkbox" data-act="counter" ${play.counter ? "checked" : ""} />克制</label>
          <span class="dmg">${card ? esc(card.name) + "： " : ""}${dmgText}</span>
          <button class="mini-btn" data-act="toggle-detail" title="展开结算过程">${detailOpen.has(play.id) ? "收起" : "详情"}</button>
          <button class="del" data-act="del-play" title="移除出牌">×</button>
        </div>
        ${fxRows}
        <button class="mini-btn" data-act="add-fx" ${buffLib.length ? "" : "disabled"} title="给指定单位附加 Buff（可加多行指定多个目标）">＋ 附加效果(指定单位)</button>
        ${detail}
      </div>`;
  }

  function turnRowHTML(td, idx) {
    const { turn, playsData, snapshot, enemiesEff } = td;
    let allyExp = 0;
    let allyCrit = 0;
    for (const { play, d } of playsData) {
      if (sideOf(play.attackerId) === "ally") {
        allyExp += d.expected;
        allyCrit += d.crit;
      }
    }
    return `
      <div class="card turn-row ${turn.phase === "ally" ? "ally" : "enemy"}" data-turn-id="${turn.id}">
        <div class="turn-head">
          <span class="phase">${idx + 1} · ${turn.phase === "ally" ? "我方回合" : "敌方回合"}</span>
          <span class="turn-total">我方输出合计：期望 <b>${fmt(allyExp)}</b>（暴 <b>${fmt(allyCrit)}</b>）</span>
          <button data-act="del-turn" data-turn-id="${turn.id}" class="danger">删除回合</button>
        </div>
        <div class="turn-body">
          <div class="plays">
            ${turn.plays.map((p) => playRowHTML(turn, p, playsData.find((x) => x.play.id === p.id))).join("")}
            <button class="mini-btn" data-act="add-play" data-turn-id="${turn.id}">＋ 卡牌(目标)</button>
          </div>
          <div class="card turn-side">
            <div class="side-title">生效 Buff（回合结束时 -1）</div>
            <div class="buff-bar">
              ${snapshot.length
                ? snapshot.map((b) => `<span class="buff-chip" title="${esc(b.targetNames)}">${esc(b.name)} ${b.value >= 0 ? "+" : ""}${b.value}${STAT_LABEL[b.stat] || ""} 剩${b.remaining}</span>`).join("")
                : `<span class="hint">无</span>`}
            </div>
            <div class="side-title">怪物属性（回合开始时，含 Buff）</div>
            <div class="enemy-bar">
              ${enemiesEff.length
                ? enemiesEff
                    .map(
                      ({ unit, eff, taken }) => `
              <div class="e-line">
                <b>${esc(unit.name)}</b>　防 ${fmt(eff.def)} · 减免 ${eff.dmgReduce}% · 暴防 ${eff.critDef}%<br />
                <span class="taken">累计受伤 <b>${fmt(taken)}</b></span>
              </div>`
                    )
                    .join("")
                : `<span class="hint">（无敌方单位）</span>`}
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderTimeline() {
    const tds = simulateBattle();
    timelineEl.innerHTML = tds.length ? tds.map(turnRowHTML).join("") : `<p class="hint">（暂无回合，点击下方按钮新增，我方/敌方回合自动交替）</p>`;
  }

  function renderAll() {
    renderUnits();
    renderTimeline();
    save();
  }

  // ---------- 单位事件（输入局部更新，不重建输入框） ----------

  function onUnitInput(e) {
    const t = e.target;
    const uid = t.dataset?.uid;
    const field = t.dataset?.field;
    if (!uid || !field) return;
    const u = findUnit(uid);
    if (!u) return;
    u[field] = t.type === "number" ? Number(t.value) || 0 : t.value;
    renderTimeline(); // 只刷新回合轴，不动正在输入的单位卡
    save();
  }
  allyListEl.addEventListener("input", onUnitInput);
  enemyListEl.addEventListener("input", onUnitInput);

  function onUnitListClick(e) {
    if (e.target.dataset?.act !== "del-unit") return;
    const uid = e.target.dataset.uid;
    state.allies = state.allies.filter((u) => u.id !== uid);
    state.enemies = state.enemies.filter((u) => u.id !== uid);
    // 清理引用该单位的出牌
    state.turns.forEach((t) => (t.plays = t.plays.filter((p) => p.attackerId !== uid && p.targetId !== uid)));
    renderAll();
  }
  allyListEl.addEventListener("click", onUnitListClick);
  enemyListEl.addEventListener("click", onUnitListClick);

  function addUnit(side, preset) {
    const u = freshUnit(side);
    if (preset) Object.assign(u, preset);
    (side === "ally" ? state.allies : state.enemies).push(u);
    renderAll();
  }

  function fillPresetSelects() {
    const fill = (sel, kind) => {
      const names = Storage.list(kind).map((i) => i.name);
      sel.innerHTML = names.length ? names.map((n) => `<option>${esc(n)}</option>`).join("") : `<option value="">（计算器页暂无预设）</option>`;
    };
    fill($("#allyPresetSel"), "chars");
    fill($("#enemyPresetSel"), "enemies");
  }

  $("#addAllyBtn").addEventListener("click", () => {
    const p = Storage.get("chars", $("#allyPresetSel").value);
    addUnit("ally", p ? { name: p.name, atk: p.atk, pen: p.pen, critRate: p.critRate, critDmg: p.critDmg } : null);
  });
  $("#addAllyBlankBtn").addEventListener("click", () => addUnit("ally"));
  $("#addEnemyBtn").addEventListener("click", () => {
    const p = Storage.get("enemies", $("#enemyPresetSel").value);
    addUnit("enemy", p ? { name: p.name, def: p.def, dmgReduce: p.dmgReduce, critDef: p.critDef } : null);
  });
  $("#addEnemyBlankBtn").addEventListener("click", () => addUnit("enemy"));

  // ---------- 回合轴事件 ----------

  timelineEl.addEventListener("input", (e) => {
    const t = e.target;
    const playEl = t.closest(".play");
    if (!playEl) return;
    const turnEl = t.closest(".turn-row");
    const turn = state.turns.find((x) => x.id === turnEl.dataset.turnId);
    const play = turn?.plays.find((p) => p.id === playEl.dataset.playId);
    if (!play) return;
    const act = t.dataset.act;

    if (act === "card") {
      play.cardId = t.value;
      // 切换卡牌时，默认使用单位为卡牌归属方的第一个单位
      const card = getCard(play.cardId);
      if (card) {
        const pool = card.side === "ally" ? state.allies : state.enemies;
        play.attackerId = pool[0]?.id || "";
        play.targetId = (card.side === "ally" ? state.enemies : state.allies)[0]?.id || "";
      }
    } else if (act === "attacker") {
      play.attackerId = t.value;
    } else if (act === "target") {
      play.targetId = t.value;
    } else if (act === "counter") {
      play.counter = t.checked;
    } else if (act === "fx-buff" || act === "fx-unit") {
      const fx = (play.extraFx || [])[Number(t.dataset.fx)];
      if (fx) fx[act === "fx-buff" ? "buffId" : "unitId"] = t.value;
    }
    renderTimeline();
    save();
  });

  timelineEl.addEventListener("click", (e) => {
    const t = e.target;
    const act = t.dataset?.act;
    if (!act) return;

    if (act === "del-play") {
      const turn = state.turns.find((x) => x.id === t.closest(".turn-row").dataset.turnId);
      const pid = t.closest(".play").dataset.playId;
      turn.plays = turn.plays.filter((p) => p.id !== pid);
      detailOpen.delete(pid);
    } else if (act === "add-play") {
      const turn = state.turns.find((x) => x.id === t.dataset.turnId);
      if (!turn) return;
      if (!state.allies.length && !state.enemies.length) return alert("请先添加单位。");
      turn.plays.push(freshPlay());
    } else if (act === "toggle-detail") {
      const pid = t.closest(".play").dataset.playId;
      detailOpen.has(pid) ? detailOpen.delete(pid) : detailOpen.add(pid);
    } else if (act === "add-fx") {
      const turn = state.turns.find((x) => x.id === t.closest(".turn-row").dataset.turnId);
      const play = turn?.plays.find((p) => p.id === t.closest(".play")?.dataset.playId);
      const buffLib = Storage.list("buffs");
      if (!play) return;
      if (!buffLib.length) return alert("请先在「卡牌编辑」页创建效果（Buff）。");
      (play.extraFx = play.extraFx || []).push({ buffId: buffLib[0].id, unitId: (state.enemies[0] || state.allies[0] || {}).id || "" });
    } else if (act === "del-fx") {
      const turn = state.turns.find((x) => x.id === t.closest(".turn-row").dataset.turnId);
      const play = turn?.plays.find((p) => p.id === t.closest(".play")?.dataset.playId);
      play?.extraFx?.splice(Number(t.dataset.fx), 1);
    } else if (act === "del-turn") {
      if (!confirm("确定删除该回合？")) return;
      state.turns = state.turns.filter((x) => x.id !== t.dataset.turnId);
    }
    renderTimeline();
    save();
  });

  $("#addTurnBtn").addEventListener("click", () => {
    const last = state.turns[state.turns.length - 1];
    state.turns.push(freshTurn(!last || last.phase === "enemy" ? "ally" : "enemy"));
    renderTimeline();
    save();
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  });

  // ---------- 排轴方案 ----------

  function refreshSchemeSel() {
    const names = Storage.list("battles").map((i) => i.name);
    $("#schemeSel").innerHTML = names.length ? names.map((n) => `<option>${esc(n)}</option>`).join("") : `<option value="">（暂无方案）</option>`;
  }

  $("#schemeSaveBtn").addEventListener("click", () => {
    const name = $("#schemeNameInput").value.trim();
    if (!name) return alert("请先填写方案名称。");
    Storage.save("battles", name, JSON.parse(JSON.stringify(state)));
    $("#schemeNameInput").value = "";
    refreshSchemeSel();
  });
  $("#schemeLoadBtn").addEventListener("click", () => {
    const data = Storage.get("battles", $("#schemeSel").value);
    if (!data) return;
    state = data;
    renderAll();
  });
  $("#schemeDeleteBtn").addEventListener("click", () => {
    const name = $("#schemeSel").value;
    if (name && confirm(`确定删除方案「${name}」？`)) {
      Storage.remove("battles", name);
      refreshSchemeSel();
    }
  });

  // ---------- 启动 ----------

  if (!state.turns.length) state.turns.push(freshTurn("ally"));
  state.allies.forEach((u) => (u.id = u.id || newId()));
  state.enemies.forEach((u) => (u.id = u.id || newId()));
  state.turns.forEach((t) => {
    t.id = t.id || newId();
    t.plays = t.plays || [];
    t.plays.forEach((p) => {
      p.id = p.id || newId();
      p.extraFx = p.extraFx || [];
    });
  });

  fillPresetSelects();
  refreshSchemeSel();
  renderAll();
})();
