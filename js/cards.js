// 卡牌编辑页：效果（Buff）库 + 卡牌库，输入即时写入 localStorage
"use strict";

(() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  const buffListEl = $("#buffList");
  const cardListEl = $("#cardList");

  const newId = () => `x${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  let buffs = Storage.read("buffs", []);
  let cards = Storage.read("cards", []);

  const saveBuffs = () => Storage.write("buffs", buffs);
  const saveCards = () => Storage.write("cards", cards);

  // ---------- 渲染 ----------

  function statOptions(sel) {
    return STAT_DEFS.map((d) => `<option value="${d.key}" ${d.key === sel ? "selected" : ""}>${d.label}</option>`).join("");
  }

  function buffRowHTML(b) {
    return `
      <div class="card lib-row" data-bid="${b.id}">
        <input type="text" class="lib-name" data-field="name" value="${esc(b.name)}" />
        <select data-field="stat">${statOptions(b.stat)}</select>
        <span class="lib-num"><input type="number" data-field="value" value="${b.value}" step="1" />%</span>
        <span class="lib-num">持续 <input type="number" data-field="duration" value="${b.duration}" min="1" /> 回合</span>
        <button class="del" data-act="del-buff" title="删除">×</button>
      </div>`;
  }

  function cardRowHTML(c) {
    const buffOpts = (sel) =>
      buffs.map((b) => `<option value="${b.id}" ${b.id === sel ? "selected" : ""}>${esc(b.name)}</option>`).join("");
    return `
      <div class="card lib-card" data-cid="${c.id}">
        <div class="lib-row">
          <input type="text" class="lib-name" data-field="name" value="${esc(c.name)}" />
          <select data-field="side">
            <option value="ally" ${c.side === "ally" ? "selected" : ""}>我方卡</option>
            <option value="enemy" ${c.side === "enemy" ? "selected" : ""}>敌方卡</option>
          </select>
          <select data-field="kind">
            ${Object.entries(CARD_KINDS).map(([k, v]) => `<option value="${k}" ${c.kind === k ? "selected" : ""}>${v}</option>`).join("")}
          </select>
          <span class="lib-num">倍率 <input type="number" data-field="multiplier" value="${c.multiplier}" step="5" />%</span>
          <button class="del" data-act="del-card" title="删除">×</button>
        </div>
        <div class="effects">
          ${(c.effects || [])
            .map(
              (fx, i) => `
          <div class="fx-row">
            <span class="fx-tag">附带效果</span>
            <select data-fx="${i}" data-field="buffId">${buffOpts(fx.buffId)}</select>
            <span>→</span>
            <select data-fx="${i}" data-field="scope">
              ${Object.entries(SCOPES).map(([k, v]) => `<option value="${k}" ${fx.scope === k ? "selected" : ""}>${v}</option>`).join("")}
            </select>
            <button class="del" data-act="del-fx" data-fx="${i}" title="移除效果">×</button>
          </div>`
            )
            .join("")}
          <button class="mini-btn" data-act="add-fx" ${buffs.length ? "" : "disabled"}>＋ 附带效果</button>
        </div>
      </div>`;
  }

  function renderAll() {
    buffListEl.innerHTML = buffs.length ? buffs.map(buffRowHTML).join("") : `<p class="hint">（暂无效果，点击下方按钮新建）</p>`;
    cardListEl.innerHTML = cards.length ? cards.map(cardRowHTML).join("") : `<p class="hint">（暂无卡牌，点击下方按钮新建）</p>`;
    saveBuffs();
    saveCards();
  }

  // ---------- 输入（即时保存，不重渲染，保证连续输入） ----------

  buffListEl.addEventListener("input", (e) => {
    const row = e.target.closest("[data-bid]");
    const b = buffs.find((x) => x.id === row?.dataset.bid);
    if (!b) return;
    b[e.target.dataset.field] = e.target.type === "number" ? Number(e.target.value) || 0 : e.target.value;
    saveBuffs();
  });

  cardListEl.addEventListener("input", (e) => {
    const cardEl = e.target.closest("[data-cid]");
    const c = cards.find((x) => x.id === cardEl?.dataset.cid);
    if (!c) return;
    if (e.target.dataset.fx !== undefined) {
      const fx = c.effects[Number(e.target.dataset.fx)];
      if (fx) fx[e.target.dataset.field] = e.target.value;
    } else {
      c[e.target.dataset.field] = e.target.type === "number" ? Number(e.target.value) || 0 : e.target.value;
    }
    saveCards();
  });

  // ---------- 点击（删除 / 新增效果行） ----------

  document.querySelector("main").addEventListener("click", (e) => {
    const act = e.target.dataset?.act;
    if (!act) return;

    if (act === "del-buff") {
      const id = e.target.closest("[data-bid]").dataset.bid;
      buffs = buffs.filter((b) => b.id !== id);
      cards.forEach((c) => (c.effects = (c.effects || []).filter((fx) => fx.buffId !== id)));
    } else if (act === "del-card") {
      const id = e.target.closest("[data-cid]").dataset.cid;
      cards = cards.filter((c) => c.id !== id);
    } else if (act === "del-fx") {
      const c = cards.find((x) => x.id === e.target.closest("[data-cid]").dataset.cid);
      c.effects.splice(Number(e.target.dataset.fx), 1);
    } else if (act === "add-fx") {
      const c = cards.find((x) => x.id === e.target.closest("[data-cid]").dataset.cid);
      if (!buffs.length) return;
      (c.effects = c.effects || []).push({ buffId: buffs[0].id, scope: "target" });
    }
    renderAll();
  });

  $("#addBuffBtn").addEventListener("click", () => {
    buffs.push({ id: newId(), name: "新效果", stat: "trauma", value: 0, duration: 2 });
    renderAll();
  });

  $("#addCardBtn").addEventListener("click", () => {
    cards.push({ id: newId(), name: "新卡牌", side: "ally", kind: "skill", multiplier: 200, effects: [] });
    renderAll();
  });

  // ---------- 启动：补全字段 ----------

  buffs.forEach((b) => {
    b.id = b.id || newId();
    b.duration = b.duration || 2;
  });
  cards.forEach((c) => {
    c.id = c.id || newId();
    c.effects = c.effects || [];
    c.multiplier = c.multiplier || 200;
  });

  renderAll();
})();
