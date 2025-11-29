const startBtn = document.querySelector("#btn-start");
const stopBtn = document.querySelector("#btn-stop");
const statusText = document.querySelector("#status-text");
const statusExtra = document.querySelector("#status-extra");
const singleCollectBtn = document.querySelector("#btn-single-collect");
const singleSaveBtn = document.querySelector("#btn-single-save");
const singleClearBtn = document.querySelector("#btn-single-clear");
const singleStatusEl = document.querySelector("#single-status");
const singlePreview = document.querySelector("#single-preview");

const messageTypes = {
  START: "START_SCRAPE",
  STOP: "STOP_SCRAPE",
  COLLECT_SINGLE: "COLLECT_SINGLE_PRODUCT",
};

const SINGLE_STORAGE_KEY = "singleProductRows";
const SINGLE_PRODUCT_FIELDS = [
  "productId",
  "title",
  "priceText",
  "minOrderText",
  "supplyAbility",
  "companyName",
  "companyLocation",
  "attributesText",
  "skuText",
  "productUrl",
  "timestamp",
];

const singleState = {
  rows: [],
};

startBtn?.addEventListener("click", async () => {
  toggleButtons(true);
  updateStatus("正在尝试启动采集...");
  statusExtra.textContent = "";
  try {
    const tabId = await ensureActiveTabId();
    await sendMessageToTab(tabId, { type: messageTypes.START });
    updateStatus("采集中，请保持页面不要关闭。");
  } catch (error) {
    toggleButtons(false);
    updateStatus("启动失败");
    statusExtra.textContent = error?.message ?? String(error);
  }
});

stopBtn?.addEventListener("click", async () => {
  toggleButtons(false);
  updateStatus("正在停止采集...");
  try {
    const tabId = await ensureActiveTabId();
    await sendMessageToTab(tabId, { type: messageTypes.STOP });
  } catch (error) {
    updateStatus("停止失败");
    statusExtra.textContent = error?.message ?? String(error);
  }
});

singleCollectBtn?.addEventListener("click", handleSingleCollect);
singleSaveBtn?.addEventListener("click", handleSingleSave);
singleClearBtn?.addEventListener("click", handleSingleClear);

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.target !== "popup") return;
  switch (message.type) {
    case "SCRAPE_PROGRESS": {
      const count = message.payload?.count ?? 0;
      updateStatus(`已采集 ${count} 条`);
      if (message.payload?.page) {
        statusExtra.textContent = `当前页：${message.payload.page}`;
      }
      break;
    }
    case "SCRAPE_DONE":
      toggleButtons(false);
      updateStatus(`采集完成，共 ${message.payload?.count ?? 0} 条。`);
      statusExtra.textContent = "已自动触发 CSV 下载，请在浏览器下载列表查看。";
      break;
    case "SCRAPE_ERROR":
      toggleButtons(false);
      updateStatus("采集出错");
      statusExtra.textContent = message.payload?.error ?? "未知错误";
      break;
    case "SCRAPE_STOPPED":
      toggleButtons(false);
      updateStatus("采集已停止");
      statusExtra.textContent = "";
      break;
    default:
      break;
  }
});

initSingleCollector().catch((error) => {
  console.error("init single collector failed:", error);
  setSingleStatus(error?.message ?? "单品功能初始化失败");
});

function toggleButtons(running) {
  if (!startBtn || !stopBtn) return;
  startBtn.disabled = running;
  stopBtn.disabled = !running;
}

function updateStatus(text) {
  if (statusText) {
    statusText.textContent = text;
  }
}

async function ensureActiveTabId() {
  const tabId = await getActiveTabId();
  if (!tabId) {
    throw new Error("未找到活动标签页");
  }
  return tabId;
}

async function getActiveTabId() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0]?.id;
}

function sendMessageToTab(tabId, payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (response?.error) {
        reject(new Error(response.error));
        return;
      }
      resolve(response);
    });
  });
}

async function initSingleCollector() {
  await hydrateSingleRowsFromStorage();
  refreshSinglePreview();
}

async function hydrateSingleRowsFromStorage() {
  try {
    const stored = await storageGet(SINGLE_STORAGE_KEY);
    const list = Array.isArray(stored?.[SINGLE_STORAGE_KEY]) ? stored[SINGLE_STORAGE_KEY] : [];
    singleState.rows = list.map(normalizeSingleRow);
  } catch (error) {
    console.error("load single rows failed", error);
    setSingleStatus("读取历史单品数据失败");
    singleState.rows = [];
  }
}

async function handleSingleCollect() {
  if (!singleCollectBtn) return;
  singleCollectBtn.disabled = true;
  setSingleStatus("正在采集当前单品...");
  try {
    const tabId = await ensureActiveTabId();
    const response = await sendMessageToTab(tabId, { type: messageTypes.COLLECT_SINGLE });
    const payload = response?.data;
    if (!payload?.fields) {
      throw new Error("未能读取到单品详情数据");
    }
    const normalized = normalizeSingleRow(payload);
    const existingIndex = findRowIndex(normalized);
    if (existingIndex >= 0) {
      singleState.rows[existingIndex] = normalized;
    } else {
      singleState.rows.push(normalized);
    }
    await persistSingleRows();
    const latestTitle = normalized.fields.title || normalized.fields.productId || "";
    refreshSinglePreview(`已暂存 ${singleState.rows.length} 条，最新：${latestTitle}`);
  } catch (error) {
    setSingleStatus(error?.message ?? String(error));
  } finally {
    singleCollectBtn.disabled = false;
  }
}

async function handleSingleSave() {
  if (!singleSaveBtn) return;
  if (!singleState.rows.length) {
    setSingleStatus("暂无单品数据可保存");
    return;
  }
  singleSaveBtn.disabled = true;
  setSingleStatus("正在生成文本...");
  try {
    const lines = [
      SINGLE_PRODUCT_FIELDS.join("\t"),
      ...singleState.rows.map((row) => row.lineText || buildSingleRowLine(row.fields)),
    ];
    const filename = buildSingleFilename();
    await downloadTextFile(lines.join("\r\n"), filename);
    setSingleStatus(`已保存 ${singleState.rows.length} 条到 ${filename}`);
  } catch (error) {
    setSingleStatus(`保存失败：${error?.message ?? String(error)}`);
  } finally {
    singleSaveBtn.disabled = false;
  }
}

async function handleSingleClear() {
  if (!singleClearBtn) return;
  if (!singleState.rows.length) {
    setSingleStatus("暂无单品数据");
    return;
  }
  const confirmed = window.confirm("确定要清空所有暂存的单品数据吗？");
  if (!confirmed) {
    return;
  }
  singleClearBtn.disabled = true;
  try {
    singleState.rows = [];
    await persistSingleRows();
    refreshSinglePreview("已清空暂存的单品数据");
  } catch (error) {
    setSingleStatus(`清空失败：${error?.message ?? String(error)}`);
  } finally {
    singleClearBtn.disabled = false;
  }
}

async function persistSingleRows() {
  const serializable = singleState.rows.map((item) => ({
    id: item.id,
    fields: item.fields,
    lineText: item.lineText,
  }));
  await storageSet({ [SINGLE_STORAGE_KEY]: serializable });
}

function refreshSinglePreview(message) {
  if (singlePreview) {
    const lines = singleState.rows.map((row) => row.lineText || buildSingleRowLine(row.fields));
    singlePreview.value = lines.length ? [SINGLE_PRODUCT_FIELDS.join("\t"), ...lines].join("\r\n") : "";
  }
  setSingleStatus(message ?? `暂存 ${singleState.rows.length} 条单品数据`);
}

function setSingleStatus(text) {
  if (singleStatusEl) {
    singleStatusEl.textContent = text;
  }
}

function normalizeSingleRow(raw) {
  const source = raw?.fields ?? raw ?? {};
  const fields = {};
  SINGLE_PRODUCT_FIELDS.forEach((key) => {
    fields[key] = source[key] ?? "";
  });
  return {
    id: raw?.id || fields.productId || fields.productUrl || generateSingleRowId(),
    fields,
    lineText: buildSingleRowLine(fields),
  };
}

function findRowIndex(row) {
  return singleState.rows.findIndex((item) => {
    const sameId = row.fields.productId && item.fields.productId === row.fields.productId;
    const sameUrl = row.fields.productUrl && item.fields.productUrl === row.fields.productUrl;
    const sameRowId = item.id && item.id === row.id;
    return Boolean(sameId || sameUrl || sameRowId);
  });
}

function buildSingleRowLine(fields) {
  return SINGLE_PRODUCT_FIELDS.map((key) => escapeSingleCell(fields[key])).join("\t");
}

function escapeSingleCell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\t/g, " ")
    .trim();
}

function buildSingleFilename() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `1688-single-products-${timestamp}.txt`;
}

function generateSingleRowId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function downloadTextFile(text, filename) {
  return new Promise((resolve, reject) => {
    const blob = new Blob(["\uFEFF" + text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    chrome.downloads.download(
      {
        url,
        saveAs: true,
        filename,
      },
      (downloadId) => {
        URL.revokeObjectURL(url);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(downloadId);
      }
    );
  });
}

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (items) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(items);
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}
