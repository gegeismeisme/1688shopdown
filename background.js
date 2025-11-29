chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.from !== "content-script") {
    return;
  }

  if (message.type === "SCRAPE_DONE") {
    handleCsvDownload(message.payload);
  }
});

function handleCsvDownload(payload) {
  const csv = payload?.csv;
  if (!csv) return;

  const filename = payload?.filename || buildDefaultFilename();
  const dataUrl = `data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + csv)}`;

  chrome.downloads.download(
    {
      url: dataUrl,
      filename,
      saveAs: true,
    },
    () => void chrome.runtime.lastError
  );
}

function buildDefaultFilename() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `1688-products-${timestamp}.csv`;
}
