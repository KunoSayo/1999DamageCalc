// 主逻辑：多行对比、乘区卡片（逐属性开关）、指针拖拽（行内 / 跨行）、预设管理
"use strict";

(() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const fmt = (n) => Math.round(n).toLocaleString("zh-CN");

  // ---------- 默认数据 ----------

  const DEFAULT_CHARACTER = { name: "角色", atk: 1200, pen: 0, critRate: 50, critDmg: 180 };
  const DEFAULT_ENEMY = { name: "敌人", def: 650, dmgReduce: 0, critDef: 0 };

  // 乘区条目模板（添加到乘区卡片内，之后可自由改名与改数值）
  const ENTRY_TEMPLATES = [
    { id: "counter", name: "属性克制", kind: "percent", value: 30 },
    { id: "skill", name: "技能倍率", kind: "rate", value: 200 },
    { id: "trauma", name: "创伤加成", kind: "add", value: 30 },
    { id: "dmgReduce", name: "受创减免", kind: "add", value: -20 },
    { id: "spell", name: "术法威力", kind: "percent", value: 0 },
    { id: "ultPower", name: "仪式威力", kind: "percent", value: 0 },
    { id: "generic", name: "通用增伤", kind: "add", value: 0 },
    { id: "custom", name: "自定义乘区", kind: "fixed", value: 1 },
  ];

  let state = null;
  let idSeq = 0;
  const newId = () => `c${Date.now().toString(36)}_${idSeq++}`;

  const freshEntry = (tpl) => ({ id: newId(), name: tpl.name, kind: tpl.kind, value: tpl.value, enabled: true });

  // 条目预览：增伤区条目显示加减百分比，其余显示独立倍率
  const entryPreview = (entry) =>
    entry.kind === "add"
      ? `${entry.value >= 0 ? "+" : "−"}${Math.abs(entry.value)}%`
      : `×${cardMultiplier(entry).toFixed(2)}`;

  const freshEntries = () => [freshEntry(ENTRY_TEMPLATES[0]), freshEntry(ENTRY_TEMPLATES[1])];

  const freshRow = () => ({
    id: newId(),
    character: { ...DEFAULT_CHARACTER },
    enemy: { ...DEFAULT_ENEMY },
    entries: freshEntries(),
  });

  // ---------- 渲染 ----------

  const rowsEl = $("#rows");

  function fieldHTML(side, rowId, key, label, value, unit = "") {
    return `
      <div class="field">
        <label>${label}</label>
        ${unit === "@text"
          ? `<input type="text" data-row="${rowId}" data-side="${side}" data-field="${key}" value="${esc(value)}" />`
          : `<input type="number" data-row="${rowId}" data-side="${side}" data-field="${key}" value="${value}" />${unit ? `<span class="unit">${unit}</span>` : ""}`}
      </div>`;
  }

  function miniPresetHTML(kind) {
    return `
      <div class="mini-preset">
        <select data-mini-select="${kind}"></select>
        <button data-miniact="save" data-mini="${kind}" title="以当前名称保存">存</button>
        <button data-miniact="load" data-mini="${kind}" title="载入选中预设">取</button>
        <button data-miniact="delete" data-mini="${kind}" title="删除选中预设">删</button>
      </div>`;
  }

  function entryHTML(rowId, entry) {
    const unit = entry.kind === "fixed" ? "" : "%";
    return `
      <div class="entry ${entry.enabled ? "" : "disabled"}" data-entry-id="${entry.id}">
        <label class="switch" title="是否生效">
          <input type="checkbox" data-act="toggle" ${entry.enabled ? "checked" : ""} />
          <span class="track"></span>
        </label>
        <span class="drag" title="拖动移动">⠿</span>
        <input type="text" class="e-name" data-act="name" value="${esc(entry.name)}" />
        <input type="number" class="e-value" data-act="value" value="${entry.value}" step="1" /><span class="unit">${unit}</span>
        <span class="preview">${entryPreview(entry)}</span>
        <button class="del" data-act="del" title="移除">×</button>
      </div>`;
  }

  function addMenuHTML(rowId) {
    return `
      <details class="add-menu">
        <summary>＋ 添加乘区</summary>
        <div class="menu-list">
          ${ENTRY_TEMPLATES.map(
            (t) => `<button data-act="add" data-tpl="${t.id}" data-row="${rowId}">${esc(t.name)}<small>默认 ${t.value}${t.kind === "fixed" ? "" : "%"}，可改</small></button>`
          ).join("")}
        </div>
      </details>`;
  }

  function rowHTML(row, idx) {
    const c = row.character;
    const e = row.enemy;
    const r = calcDamage({ character: c, enemy: e, cards: row.entries });
    return `
      <div class="calc-row card" data-row-id="${row.id}">
        <div class="row-head">
          <span class="row-title">对比行 ${idx + 1}</span>
          <button data-act="copy-row" data-row="${row.id}">复制行</button>
          <button data-act="del-row" data-row="${row.id}" class="danger">删除行</button>
        </div>
        <div class="row-body">
          <div class="card side-card card-char">
            <h3>角色</h3>
            ${fieldHTML("character", row.id, "name", "名称", c.name, "@text")}
            ${fieldHTML("character", row.id, "atk", "攻击力", c.atk)}
            ${fieldHTML("character", row.id, "pen", "穿透率", c.pen, "%")}
            ${fieldHTML("character", row.id, "critRate", "暴击率", c.critRate, "%")}
            ${fieldHTML("character", row.id, "critDmg", "暴击创伤", c.critDmg, "%")}
            ${miniPresetHTML("char")}
          </div>
          <span class="operator">×</span>
          <div class="card mult-card">
            <h3>乘区卡片</h3>
            <div class="entries">
              ${row.entries.map((entry) => entryHTML(row.id, entry)).join("")}
            </div>
            ${addMenuHTML(row.id)}
          </div>
          <span class="operator">×</span>
          <div class="card side-card card-enemy">
            <h3>敌人</h3>
            ${fieldHTML("enemy", row.id, "name", "名称", e.name, "@text")}
            ${fieldHTML("enemy", row.id, "def", "防御力", e.def)}
            ${fieldHTML("enemy", row.id, "dmgReduce", "受创减免", e.dmgReduce, "%")}
            ${fieldHTML("enemy", row.id, "critDef", "暴击防御", e.critDef, "%")}
            ${miniPresetHTML("enemy")}
          </div>
          <span class="operator">=</span>
          <div class="card row-result">
            ${resultHTML(r)}
          </div>
        </div>
      </div>`;
  }

  function refreshMiniSelects() {
    rowsEl.querySelectorAll("select[data-mini-select]").forEach((sel) => {
      const names = Storage.list(sel.dataset.miniSelect === "char" ? "chars" : "enemies").map((i) => i.name);
      sel.innerHTML = names.length ? names.map((n) => `<option>${esc(n)}</option>`).join("") : `<option value="">（无预设）</option>`;
    });
  }

  function renderAll() {
    rowsEl.innerHTML = state.rows.map((row, i) => rowHTML(row, i)).join("");
    refreshMiniSelects();
    refreshSchemeSelect();
    Storage.saveState(state);
  }

  // ---------- 输入事件（事件委托） ----------

  function findRow(id) {
    return state.rows.find((r) => r.id === id);
  }

  // 输入时只做局部更新（预览 + 本行结果），不重建 DOM，保证连续输入（如先敲负号）不被打断
  rowsEl.addEventListener("input", (e) => {
    const t = e.target;
    const rowEl = t.closest(".calc-row");
    if (!rowEl) return;
    const row = findRow(rowEl.dataset.rowId);
    if (!row) return;

    if (t.dataset.side && t.dataset.field) {
      const { side, field } = t.dataset;
      row[side][field] = t.type === "number" ? Number(t.value) || 0 : t.value;
    } else if (t.dataset.act) {
      const entryEl = t.closest(".entry");
      const entry = row.entries.find((en) => en.id === entryEl?.dataset.entryId);
      if (!entry) return;
      if (t.dataset.act === "name") {
        entry.name = t.value;
      } else if (t.dataset.act === "value") {
        entry.value = Number(t.value) || 0;
        const pv = entryEl.querySelector(".preview");
        if (pv) pv.textContent = entryPreview(entry);
      } else if (t.dataset.act === "toggle") {
        entry.enabled = t.checked;
        entryEl.classList.toggle("disabled", !entry.enabled);
      }
    }
    updateRowResult(row, rowEl);
    Storage.saveState(state);
  });

  function resultHTML(r) {
    return `
      <div class="stat crit">
        <div class="label">暴击 (×${r.critMult.toFixed(2)})</div>
        <div class="num">${fmt(r.crit)}</div>
      </div>
      <div class="stat expected">
        <div class="label">期望</div>
        <div class="num">${fmt(r.expected)}</div>
      </div>
      <div class="stat">
        <div class="label">不暴击</div>
        <div class="num">${fmt(r.nonCrit)}</div>
      </div>
      <div class="breakdown">攻防项 <b>${fmt(r.base)}</b>${r.floored ? "（10%下限）" : ""}${r.steps
        .map((s) => ` ×${s.name}<b>(${s.mult.toFixed(2)})</b>`)
        .join("")}</div>`;
  }

  function updateRowResult(row, rowEl) {
    const el = rowEl.querySelector(".row-result");
    if (el) el.innerHTML = resultHTML(calcDamage({ character: row.character, enemy: row.enemy, cards: row.entries }));
  }

  rowsEl.addEventListener("click", (e) => {
    const t = e.target;
    const act = t.dataset?.act;
    if (!act) return;

    // 添加乘区条目
    if (act === "add") {
      const row = findRow(t.dataset.row);
      const tpl = ENTRY_TEMPLATES.find((tp) => tp.id === t.dataset.tpl);
      if (row) row.entries.push(freshEntry(tpl));
      t.closest(".add-menu")?.removeAttribute("open");
      renderAll();
      return;
    }

    const rowEl = t.closest(".calc-row");
    if (!rowEl) return;
    const row = findRow(rowEl.dataset.rowId);
    if (!row) return;

    if (act === "del") {
      const entryId = t.closest(".entry")?.dataset.entryId;
      row.entries = row.entries.filter((en) => en.id !== entryId);
      renderAll();
    } else if (act === "copy-row") {
      const copy = JSON.parse(JSON.stringify(row));
      copy.id = newId();
      copy.entries = copy.entries.map((en) => ({ ...en, id: newId() }));
      state.rows.splice(state.rows.indexOf(row) + 1, 0, copy);
      renderAll();
    } else if (act === "del-row") {
      if (state.rows.length <= 1) return alert("至少保留一行。");
      if (confirm("确定删除这一行？")) {
        state.rows = state.rows.filter((r) => r.id !== row.id);
        renderAll();
      }
    }
  });

  // ---------- 行内迷你预设（角色 / 敌人） ----------

  rowsEl.addEventListener("click", (e) => {
    const t = e.target;
    if (!t.dataset?.miniact) return;
    const kind = t.dataset.mini; // char / enemy
    const storeKind = kind === "char" ? "chars" : "enemies";
    const rowEl = t.closest(".calc-row");
    const row = findRow(rowEl.dataset.rowId);
    if (!row) return;
    const obj = kind === "char" ? row.character : row.enemy;
    const defaults = kind === "char" ? DEFAULT_CHARACTER : DEFAULT_ENEMY;
    const sel = t.parentElement.querySelector("select");

    if (t.dataset.miniact === "save") {
      const name = obj.name.trim();
      if (!name) return alert("请先填写名称再保存。");
      Storage.save(storeKind, name, { ...obj });
    } else if (t.dataset.miniact === "load") {
      const data = Storage.get(storeKind, sel.value);
      if (!data) return;
      Object.assign(obj, defaults, data);
    } else if (t.dataset.miniact === "delete") {
      if (sel.value && confirm(`确定删除预设「${sel.value}」？`)) Storage.remove(storeKind, sel.value);
    }
    renderAll();
  });

  // ---------- 指针拖拽：乘区条目行内排序 / 跨行移动 ----------

  let drag = null; // { rowId, entryId, el, ghost, started }

  function dropTarget(x, y) {
    // 找到指针所在的乘区卡片及其条目插入位置
    for (const entriesEl of rowsEl.querySelectorAll(".entries")) {
      const r = entriesEl.getBoundingClientRect();
      if (x < r.left - 12 || x > r.right + 12 || y < r.top - 12 || y > r.bottom + 12) continue;
      const entryEls = [...entriesEl.querySelectorAll(".entry")];
      let index = entryEls.length;
      for (let i = 0; i < entryEls.length; i++) {
        const er = entryEls[i].getBoundingClientRect();
        if (y < er.top + er.height / 2) {
          index = i;
          break;
        }
      }
      const rowId = entriesEl.closest(".calc-row").dataset.rowId;
      return { entriesEl, rowId, index };
    }
    return null;
  }

  function showIndicator(target) {
    rowsEl.querySelectorAll(".drop-indicator").forEach((el) => el.remove());
    const entryEls = [...target.entriesEl.querySelectorAll(".entry")];
    const ind = document.createElement("div");
    ind.className = "drop-indicator";
    if (target.index < entryEls.length) target.entriesEl.insertBefore(ind, entryEls[target.index]);
    else target.entriesEl.appendChild(ind);
  }

  function onDragStart(e, el, rowId, entryId) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    drag = { rowId, entryId, el, ghost: null, started: false };

    const startX = e.clientX;
    const startY = e.clientY;

    const onMove = (ev) => {
      if (!drag) return;
      if (!drag.started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        drag.started = true;
        drag.ghost = el.cloneNode(true);
        drag.ghost.classList.add("drag-ghost");
        drag.ghost.style.width = `${el.getBoundingClientRect().width}px`;
        document.body.appendChild(drag.ghost);
      }
      drag.ghost.style.left = `${ev.clientX}px`;
      drag.ghost.style.top = `${ev.clientY}px`;
      const target = dropTarget(ev.clientX, ev.clientY);
      drag.target = target;
      if (target) showIndicator(target);
      else rowsEl.querySelectorAll(".drop-indicator").forEach((el2) => el2.remove());
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!drag) return;
      const { rowId, entryId, ghost, started, target } = drag;
      drag = null;
      if (ghost) ghost.remove();

      if (!started || !target) return renderAll(); // 点击或无效释放：恢复原状
      const fromRow = findRow(rowId);
      const fromIdx = fromRow.entries.findIndex((en) => en.id === entryId);
      const [entry] = fromRow.entries.splice(fromIdx, 1);
      const toRow = findRow(target.rowId);
      const movedWithin = toRow.id === rowId;
      let insertAt = target.index;
      if (movedWithin && fromIdx < target.index) insertAt -= 1;
      toRow.entries.splice(insertAt, 0, entry);
      renderAll();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  rowsEl.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(".entry .drag");
    if (!handle) return;
    const entryEl = handle.closest(".entry");
    const rowEl = handle.closest(".calc-row");
    if (!entryEl || !rowEl) return;
    onDragStart(e, entryEl, rowEl.dataset.rowId, entryEl.dataset.entryId);
  });

  // ---------- 完整方案预设 ----------

  function refreshSchemeSelect() {
    const names = Storage.list("schemes").map((i) => i.name);
    $("#schemePresetSelect").innerHTML = names.length
      ? names.map((n) => `<option>${esc(n)}</option>`).join("")
      : `<option value="">（暂无方案）</option>`;
  }

  document.querySelectorAll("[data-preset='scheme']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.act;
      if (act === "save") {
        const name = $("#schemeNameInput").value.trim();
        if (!name) return alert("请先填写方案名称。");
        Storage.save("schemes", name, JSON.parse(JSON.stringify(state)));
        $("#schemeNameInput").value = "";
      } else if (act === "load") {
        const name = $("#schemePresetSelect").value;
        const data = Storage.get("schemes", name);
        if (!data) return;
        state = data;
      } else if (act === "delete") {
        const name = $("#schemePresetSelect").value;
        if (name && confirm(`确定删除方案「${name}」？`)) Storage.remove("schemes", name);
      }
      renderAll();
    });
  });

  $("#addRowBtn").addEventListener("click", () => {
    state.rows.push(freshRow());
    renderAll();
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  });

  // ---------- 启动 ----------

  state = Storage.loadState(null);
  const valid = state && Array.isArray(state.rows) && state.rows.length > 0 && state.rows.every((r) => r.character && r.enemy && Array.isArray(r.entries));
  if (!valid) state = { rows: [freshRow(), freshRow()] };
  // 兼容旧数据：补全缺失字段
  state.rows.forEach((row) => {
    row.id = row.id || newId();
    row.character = { ...DEFAULT_CHARACTER, ...row.character };
    row.enemy = { ...DEFAULT_ENEMY, ...row.enemy };
    row.entries.forEach((en) => {
      en.id = en.id || newId();
      en.enabled = en.enabled !== false;
      // 迁移旧数据：增伤类条目由独立乘区改为合并进增伤项
      if (en.kind === "percent" && ["创伤加成", "通用增伤", "受创减免"].includes(en.name)) {
        en.kind = "add";
        if (en.name === "受创减免" && en.value > 0) en.value = -en.value;
      }
    });
  });

  renderAll();
})();
