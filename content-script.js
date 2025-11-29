const scrapeState = {
  running: false,
  abortController: null,
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) {
    return;
  }

  if (message.type === "START_SCRAPE") {
    if (!isOnSupportedPage()) {
      sendResponse({ error: "请在 1688 店铺商品列表页使用采集功能。" });
      return;
    }

    if (scrapeState.running) {
      sendResponse({ error: "采集已在进行中。" });
      return;
    }

    scrapeState.running = true;
    scrapeState.abortController = new AbortController();
    runScraper(scrapeState.abortController.signal).finally(() => {
      scrapeState.running = false;
      scrapeState.abortController = null;
    });
    sendResponse({ ok: true });
  }

  if (message.type === "STOP_SCRAPE") {
    stopScraper();
    sendResponse({ ok: true });
  }
});

function isOnSupportedPage() {
  return /1688\.com/.test(location.hostname);
}

function stopScraper() {
  if (scrapeState.abortController) {
    scrapeState.abortController.abort();
  }
  notifyPopup("SCRAPE_STOPPED");
}

async function runScraper(signal) {
  try {
    await performScrape(signal);
  } catch (error) {
    if (signal?.aborted) return;
    notifyPopup("SCRAPE_ERROR", { error: error?.message ?? String(error) });
  }
}

async function performScrape(signal) {
  const allItems = [];
  const dedupe = new Set();
  let safetyCounter = 0;

  while (!signal.aborted && safetyCounter < 50) {
    safetyCounter += 1;
    await waitForCards(signal);

    const pageInfo = readPaginationInfo();
    const pageIndex = Number.isFinite(pageInfo.currentPage) ? pageInfo.currentPage : safetyCounter;

    const pageItems = collectCurrentPageItems(pageIndex);
    pageItems.forEach((item) => {
      const key = `${item.productUrl || ""}|${item.title}|${item.price}`;
      if (!dedupe.has(key)) {
        dedupe.add(key);
        allItems.push(item);
      }
    });

    notifyPopup("SCRAPE_PROGRESS", { count: allItems.length, page: pageIndex });

    if (!hasNextPage(pageInfo)) {
      break;
    }

    const moved = await goToNextPage(signal);
    if (!moved) {
      break;
    }
  }

  if (signal.aborted) return;

  const csv = convertToCsv(allItems);
  notifyPopup("SCRAPE_DONE", {
    count: allItems.length,
    csv,
    filename: buildFilename(),
  });
}

function collectCurrentPageItems(pageIndex) {
  return queryProductCards()
    .map((card) => extractCardData(card, pageIndex))
    .filter((item) => item.title);
}

function queryProductCards() {
  return Array.from(document.querySelectorAll('div[style*="width: 230px"][style*="cursor: pointer"]')).filter((card) =>
    card.querySelector("img.main-picture")
  );
}

function extractCardData(card, pageIndex) {
  const titleEl = card.querySelector("p[title]");
  const titleAttr = titleEl?.getAttribute("title");
  const title = cleanText(titleAttr || titleEl?.textContent || "");

  const imageEl = card.querySelector("img.main-picture");
  const imageUrl = absolutizeUrl(imageEl?.getAttribute("src") || "");

  const priceWrapper = card.querySelector('div[style*="align-items: baseline"]') || card;
  const priceRaw = cleanText(priceWrapper.textContent || "");
  const priceMatch = priceRaw.match(/(\d+(?:\.\d+)?)/);
  const price = priceMatch ? priceMatch[1] : "";
  const priceTag = priceRaw.includes("限时价") ? "限时价" : "";

  const salesEl = card.querySelector('span[title="累计销量"]');
  const salesText = cleanText(salesEl?.textContent || "");

  const tagEls = card.querySelectorAll('div[style*="padding: 0px 3px"] span');
  const tags = Array.from(tagEls)
    .map((el) => cleanText(el.textContent))
    .filter(Boolean);

  const productUrl = extractProductUrl(card);

  return {
    title,
    productUrl,
    imageUrl,
    price,
    rawPriceText: priceRaw,
    priceTag,
    salesText,
    tags: tags.join("|"),
    page: pageIndex,
    timestamp: new Date().toISOString(),
  };
}

function extractProductUrl(card) {
  const dataHref = card.getAttribute("data-href") || card.dataset?.href;
  if (dataHref) return absolutizeUrl(dataHref);

  const anchor = card.querySelector("a[href]");
  if (anchor?.href) return absolutizeUrl(anchor.href);

  const onclick = card.getAttribute("onclick");
  if (onclick) {
    const match = onclick.match(/https?:\/\/[^\s'"]+/);
    if (match) return absolutizeUrl(match[0]);
  }

  return "";
}

async function waitForCards(signal) {
  const timeout = 15000;
  const pollInterval = 400;
  const start = Date.now();

  while (!signal.aborted) {
    if (queryProductCards().length > 0) {
      return;
    }
    if (Date.now() - start > timeout) {
      throw new Error("等待商品列表超时，请确认页面是否已加载完成。");
    }
    await wait(pollInterval);
  }
}

function readPaginationInfo() {
  const container = findPaginationContainer();
  if (!container) {
    return { currentPage: NaN, totalPages: NaN };
  }

  const ratioMatch = container.textContent.match(/(\d+)\s*\/\s*(\d+)/);
  const currentFromRatio = ratioMatch ? Number(ratioMatch[1]) : NaN;
  const totalFromRatio = ratioMatch ? Number(ratioMatch[2]) : NaN;

  if (Number.isFinite(currentFromRatio) && Number.isFinite(totalFromRatio)) {
    return { currentPage: currentFromRatio, totalPages: totalFromRatio };
  }

  const activeBox = Array.from(container.querySelectorAll("div")).find((div) => {
    const style = div.getAttribute("style") || "";
    return style.includes("background: rgb(255, 64, 0)");
  });
  const currentPage = activeBox ? Number(activeBox.textContent.trim()) : NaN;

  const pageNumbers = Array.from(container.querySelectorAll("div"))
    .map((div) => Number(div.textContent.trim()))
    .filter((num) => Number.isFinite(num));
  const totalPages = pageNumbers.length ? Math.max(...pageNumbers) : NaN;

  return { currentPage, totalPages };
}

function findPaginationContainer() {
  const navButton = Array.from(document.querySelectorAll("button")).find((btn) => /上一页|下一页/.test(btn.textContent || ""));
  return navButton?.parentElement || null;
}

function hasNextPage(pageInfo) {
  if (Number.isFinite(pageInfo.currentPage) && Number.isFinite(pageInfo.totalPages)) {
    return pageInfo.currentPage < pageInfo.totalPages;
  }
  const nextButton = findNextButton();
  return !!nextButton && !isButtonDisabled(nextButton);
}

function findNextButton() {
  return Array.from(document.querySelectorAll("button")).find((btn) => /下一页/.test(btn.textContent || ""));
}

async function goToNextPage(signal) {
  const nextButton = findNextButton();
  if (!nextButton || isButtonDisabled(nextButton)) {
    return false;
  }

  const previousSignature = capturePageSignature();
  nextButton.click();

  const changed = await waitForPageChange(previousSignature, signal);
  return changed;
}

function isButtonDisabled(button) {
  if (!button) return true;
  if (button.disabled) return true;
  const style = window.getComputedStyle(button);
  if (style.pointerEvents === "none") return true;
  if (style.cursor === "not-allowed") return true;
  if (style.color === "rgb(204, 204, 204)") return true;
  return false;
}

function capturePageSignature() {
  const firstCard = queryProductCards()[0];
  return firstCard ? cleanText(firstCard.textContent).slice(0, 100) : `${Date.now()}`;
}

async function waitForPageChange(previousSignature, signal) {
  const timeout = 15000;
  const start = Date.now();
  while (!signal.aborted) {
    const signature = capturePageSignature();
    if (signature && signature !== previousSignature) {
      await wait(600);
      return true;
    }
    if (Date.now() - start > timeout) {
      return false;
    }
    await wait(400);
  }
  return false;
}

function convertToCsv(rows) {
  const headers = ["title", "productUrl", "imageUrl", "price", "rawPriceText", "priceTag", "salesText", "tags", "page", "timestamp"];
  const lines = [headers.join(",")];

  rows.forEach((row) => {
    const line = headers
      .map((key) => escapeCsvValue(row[key] ?? ""))
      .join(",");
    lines.push(line);
  });

  return lines.join("\r\n");
}

function escapeCsvValue(value) {
  const text = String(value ?? "").replace(/\r?\n/g, " ").trim();
  if (/[",]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildFilename() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `1688-products-${timestamp}.csv`;
}

function cleanText(text) {
  return (text || "").replace(/\s+/g, " ").trim();
}

function absolutizeUrl(url) {
  if (!url) return "";
  if (url.startsWith("//")) {
    return `https:${url}`;
  }
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
}

function notifyPopup(type, payload) {
  chrome.runtime.sendMessage({
    from: "content-script",
    target: "popup",
    type,
    payload,
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
