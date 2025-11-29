const startBtn = document.querySelector("#btn-start");
const stopBtn = document.querySelector("#btn-stop");
const statusText = document.querySelector("#status-text");
const statusExtra = document.querySelector("#status-extra");

const messageTypes = {
  START: "START_SCRAPE",
  STOP: "STOP_SCRAPE",
};

startBtn?.addEventListener("click", async () => {
  toggleButtons(true);
  updateStatus("正在尝试启动采集…");
  try {
    const tabId = await getActiveTabId();
    if (!tabId) {
      throw new Error("未找到活动标签页。");
    }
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
  updateStatus("正在停止采集…");
  try {
    const tabId = await getActiveTabId();
    if (!tabId) {
      throw new Error("未找到活动标签页。");
    }
    await sendMessageToTab(tabId, { type: messageTypes.STOP });
  } catch (error) {
    updateStatus("停止失败");
    statusExtra.textContent = error?.message ?? String(error);
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.target !== "popup") return;
  switch (message.type) {
    case "SCRAPE_PROGRESS":
      updateStatus(`已采集 ${message.payload?.count ?? 0} 条`);
      if (message.payload?.page) {
        statusExtra.textContent = `当前页：${message.payload.page}`;
      }
      break;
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

function toggleButtons(running) {
  if (!startBtn || !stopBtn) return;
  startBtn.disabled = running;
  stopBtn.disabled = !running;
}

function updateStatus(text) {
  statusText.textContent = text;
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
