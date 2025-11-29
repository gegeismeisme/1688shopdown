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

const uiState = {
  running: false,
  storeEligible: false,
  singleEligible: false,
  singleCollectBusy: false,
  singleSaveBusy: false,
  singleClearBusy: false,
};

startBtn?.addEventListener("click", async () => {
  await refreshActiveTabContext();
  if (!uiState.storeEligible) {
    updateStatus("无法启动采集");
    setStatusExtra("当前标签页不是 1688 店铺商品列表页，暂无法启动采集。");
    return;
  }

  setRunning(true);
  updateStatus("正在尝试启动采集...");
  setStatusExtra("");
  try {
    const tabId = await ensureActiveTabId();
    await sendMessageToTab(tabId, { type: messageTypes.START });
    updateStatus("采集中，请保持页面不要关闭。");
  } catch (error) {
    setRunning(false);
    updateStatus("启动失败");
    setStatusExtra(error?.message ?? String(error));
  }
});

stopBtn?.addEventListener("click", async () => {
  setRunning(false);
  updateStatus("正在停止采集...");
  try {
    const tabId = await ensureActiveTabId();
    await sendMessageToTab(tabId, { type: messageTypes.STOP });
  } catch (error) {
    updateStatus("停止失败");
    setStatusExtra(error?.message ?? String(error));
  }
});

singleCollectBtn?.addEventListener("click", handleSingleCollect);
singleSaveBtn?.addEventListener("click", handleSingleSave);
singleClearBtn?.addEventListener("click", handleSingleClear);

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.target !== "popup") return;
  switch (message.type) {
    case "SCRAPE_PROGRESS": {
      setRunning(true);
      const count = message.payload?.count ?? 0;
      updateStatus(`已采集 ${count} 条`);
      if (message.payload?.page) {
        setStatusExtra(`当前页：${message.payload.page}`, "runtime");
      } else {
        setStatusExtra("", "runtime");
      }
      break;
    }
    case "SCRAPE_DONE":
      setRunning(false);
      updateStatus(`采集完成，共 ${message.payload?.count ?? 0} 条。`);
      setStatusExtra("已自动触发 CSV 下载，请在浏览器下载列表查看。", "runtime");
      break;
    case "SCRAPE_ERROR":
      setRunning(false);
      updateStatus("采集出错");
      setStatusExtra(message.payload?.error ?? "未知错误", "runtime");
      break;
    case "SCRAPE_STOPPED":
      setRunning(false);
      updateStatus("采集已停止");
      setStatusExtra("", "runtime");
      break;
    default:
      break;
  }
});

refreshActiveTabContext().catch((error) => {
  console.warn("refresh active tab context failed:", error);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    refreshActiveTabContext();
  }
});

initSingleCollector().catch((error) => {
  console.error("init single collector failed:", error);
  setSingleStatus(error?.message ?? "单品功能初始化失败", { appendEligibilityHint: false });
});

function setRunning(running) {
  uiState.running = running;
  applyButtonStates();
  if (!running) {
    refreshActiveTabContext();
  }
}

function applyButtonStates() {
  if (startBtn) {
    startBtn.disabled = uiState.running || !uiState.storeEligible;
  }
  if (stopBtn) {
    stopBtn.disabled = !uiState.running;
  }
  if (singleCollectBtn) {
    singleCollectBtn.disabled = uiState.singleCollectBusy || !uiState.singleEligible;
  }
  if (singleSaveBtn) {
    singleSaveBtn.disabled = uiState.singleSaveBusy || singleState.rows.length === 0;
  }
  if (singleClearBtn) {
    singleClearBtn.disabled = uiState.singleClearBusy || singleState.rows.length === 0;
  }
}

function updateStatus(text) {
  if (statusText) {
    statusText.textContent = text;
  }
}

function setStatusExtra(text, source = "manual") {
  if (!statusExtra) return;
  statusExtra.textContent = text;
  statusExtra.dataset.source = source;
}

async function ensureActiveTabId() {
  const tab = await getActiveTab();
  if (!tab?.id) {
    throw new Error("未找到活动标签页");
  }
  return tab.id;
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0] ?? null;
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

async function refreshActiveTabContext() {
  try {
    const tab = await getActiveTab();
    const url = tab?.url || "";
    uiState.storeEligible = isStoreListUrl(url);
    uiState.singleEligible = isSingleProductUrl(url);
  } catch (error) {
    uiState.storeEligible = false;
    uiState.singleEligible = false;
    console.warn("failed to read active tab url", error);
  }
  applyButtonStates();
  updateStoreEligibilityHint();
}

function updateStoreEligibilityHint() {
  if (!statusExtra || uiState.running) return;
  const source = statusExtra.dataset?.source;
  if (uiState.storeEligible) {
    if (source === "store-hint") {
      setStatusExtra("", "manual");
    }
    return;
  }
  if (!statusExtra.textContent || source === "store-hint") {
    setStatusExtra("当前标签页不是 1688 店铺商品列表页，暂无法启动采集。", "store-hint");
  }
}

function isStoreListUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    const hostOk = /^shop[0-9a-z]+\.1688\.com$/i.test(url.hostname);
    const path = url.pathname.toLowerCase();
    return hostOk && path.includes("offerlist");
  } catch {
    return false;
  }
}

function isSingleProductUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    const offerMatch = /offer\/\d+/i.test(url.pathname);
    const hostMatch = /\.1688\.com$/i.test(url.hostname);
    return hostMatch && (offerMatch || /detail\.1688\.com$/i.test(url.hostname));
  } catch {
    return /offer\/\d+/i.test(rawUrl);
  }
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
    setSingleStatus("读取历史单品数据失败", { appendEligibilityHint: false });
    singleState.rows = [];
  }
}

async function handleSingleCollect() {
  if (!singleCollectBtn) return;
  await refreshActiveTabContext();
  if (!uiState.singleEligible) {
    setSingleStatus("当前标签页不是单品详情页，无法采集。", { appendEligibilityHint: false });
    return;
  }

  uiState.singleCollectBusy = true;
  applyButtonStates();
  setSingleStatus("正在采集当前单品...", { appendEligibilityHint: false });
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
    setSingleStatus(error?.message ?? String(error), { appendEligibilityHint: false });
  } finally {
    uiState.singleCollectBusy = false;
    applyButtonStates();
  }
}

async function handleSingleSave() {
  if (!singleSaveBtn) return;
  if (!singleState.rows.length) {
    setSingleStatus("暂无单品数据可保存", { appendEligibilityHint: false });
    return;
  }

  uiState.singleSaveBusy = true;
  applyButtonStates();
  setSingleStatus("正在生成 CSV 文件...", { appendEligibilityHint: false });
  try {
    const lines = [
      SINGLE_PRODUCT_FIELDS.join(","),
      ...singleState.rows.map((row) => row.lineText || buildSingleRowLine(row.fields)),
    ];
    const filename = buildSingleFilename();
    await downloadTextFile(lines.join("\r\n"), filename);
    setSingleStatus(`已保存 ${singleState.rows.length} 条到 ${filename}`, { appendEligibilityHint: false });
  } catch (error) {
    setSingleStatus(`保存失败：${error?.message ?? String(error)}`, { appendEligibilityHint: false });
  } finally {
    uiState.singleSaveBusy = false;
    applyButtonStates();
  }
}

async function handleSingleClear() {
  if (!singleClearBtn) return;
  if (!singleState.rows.length) {
    setSingleStatus("暂无单品数据", { appendEligibilityHint: false });
    return;
  }
  const confirmed = window.confirm("确定要清空所有暂存的单品数据吗？");
  if (!confirmed) {
    return;
  }

  uiState.singleClearBusy = true;
  applyButtonStates();
  try {
    singleState.rows = [];
    await persistSingleRows();
    refreshSinglePreview("已清空暂存的单品数据");
  } catch (error) {
    setSingleStatus(`清空失败：${error?.message ?? String(error)}`, { appendEligibilityHint: false });
  } finally {
    uiState.singleClearBusy = false;
    applyButtonStates();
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
    singlePreview.value = lines.length ? [SINGLE_PRODUCT_FIELDS.join(","), ...lines].join("\r\n") : "";
  }
  setSingleStatus(message ?? `暂存 ${singleState.rows.length} 条单品数据`, { appendEligibilityHint: true });
  applyButtonStates();
}

function setSingleStatus(text, { appendEligibilityHint = false } = {}) {
  if (!singleStatusEl) return;
  const hint = appendEligibilityHint && !uiState.singleEligible ? "（当前标签页不是单品详情页）" : "";
  singleStatusEl.textContent = `${text}${hint}`;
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
  return SINGLE_PRODUCT_FIELDS.map((key) => escapeCsvValue(fields[key])).join(",");
}

function escapeCsvValue(value) {
  const text = String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\t/g, " ")
    .trim();
  if (!text) {
    return "";
  }
  if (/[",]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildSingleFilename() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `1688-single-products-${timestamp}.csv`;
}

function generateSingleRowId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function downloadTextFile(text, filename) {
  return new Promise((resolve, reject) => {
    const blob = new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" });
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
