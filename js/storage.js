// localStorage 持久化：当前方案自动保存 + 角色 / 敌人 / 完整方案预设
"use strict";

const Storage = {
  PREFIX: "dmgcalc_",

  _key(kind) {
    return Storage.PREFIX + kind; // state / chars / enemies / schemes
  },

  _read(kind, fallback) {
    try {
      const raw = localStorage.getItem(Storage._key(kind));
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },

  _write(kind, value) {
    try {
      localStorage.setItem(Storage._key(kind), JSON.stringify(value));
    } catch {
      /* 隐私模式下不可用，忽略 */
    }
  },

  // ---- 当前方案（自动保存） ----
  loadState(fallback) {
    return Storage._read("state", fallback);
  },
  saveState(state) {
    Storage._write("state", state);
  },

  // ---- 任意键读写（排轴 / 卡牌库等） ----
  read(kind, fallback) {
    return Storage._read(kind, fallback);
  },
  write(kind, value) {
    Storage._write(kind, value);
  },

  // ---- 预设列表：[{ name, data }] ----
  list(kind) {
    return Storage._read(kind, []);
  },
  save(kind, name, data) {
    const list = Storage.list(kind);
    const item = list.find((i) => i.name === name);
    if (item) item.data = data;
    else list.push({ name, data });
    Storage._write(kind, list);
  },
  get(kind, name) {
    const item = Storage.list(kind).find((i) => i.name === name);
    return item ? item.data : null;
  },
  remove(kind, name) {
    Storage._write(
      kind,
      Storage.list(kind).filter((i) => i.name !== name)
    );
  },
};
