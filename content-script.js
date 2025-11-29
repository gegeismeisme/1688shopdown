const scrapeState = {
  running: false,
  abortController: null,
};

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

  if (message.type === "COLLECT_SINGLE_PRODUCT") {
    try {
      const data = collectSingleProductRow();
      sendResponse({ ok: true, data });
    } catch (error) {
      sendResponse({ error: error?.message ?? String(error) });
    }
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

function collectSingleProductRow() {
  if (!isOnSupportedPage()) {
    throw new Error("请在 1688 页面使用采集功能");
  }
  if (!isOnSingleProductPage()) {
    throw new Error("请在 1688 单品详情页使用单品采集");
  }

  const detail = extractSingleProductDetail();
  const normalized = {};
  SINGLE_PRODUCT_FIELDS.forEach((key) => {
    normalized[key] = detail[key] ?? "";
  });
  return {
    fields: normalized,
    lineText: SINGLE_PRODUCT_FIELDS.map((key) => escapeSingleValue(normalized[key])).join("\t"),
    headers: SINGLE_PRODUCT_FIELDS.slice(),
  };
}

function isOnSingleProductPage() {
  return /detail\.1688\.com/.test(location.hostname) || /offer\/\d+/i.test(location.href);
}

function extractSingleProductDetail() {
  const timestamp = new Date().toISOString();
  const productUrl = location.href.split("#")[0];
  const productId = extractOfferId();
  const title = pickTextContent([
    "#mod-detail-title h1",
    ".mod-detail-title h1",
    ".d-title h1",
    "h1.d-title",
    ".title-text",
    "h1",
  ]);
  if (!title) {
    throw new Error("未能识别商品标题");
  }

  const priceText = pickTextContent([
    "#mod-detail-price",
    ".mod-detail-price",
    ".price-original-sku",
    ".obj-price",
    ".mod-detail-purchasing",
  ]).replace(/\s*收藏\s*$/, "");

  const minOrderText = searchKeywordsInContainers(["#mod-detail-purchasing", ".mod-detail-purchasing"], ["起批", "起订"]);

  const supplyAbility = searchKeywordsInContainers(
    ["#mod-detail-purchasing", ".mod-detail-purchasing", "#mod-detail-service"],
    ["供货", "发货", "现货", "生产", "周期"]
  );

  const companyName = pickTextContent([".company-name", ".company-name a", ".company-name-text", ".company-info .name"]);
  const companyLocation = pickTextContent([".company-address", ".company-info .address", ".company-base-info .address"]) ||
    searchKeywordsInContainers([".company-info", ".company-base-info"], ["所在地", "地址"]);

  const attributesText = extractAttributePairsText();
  const skuText = extractSkuSummary();

  return {
    productId,
    title,
    priceText,
    minOrderText,
    supplyAbility,
    companyName,
    companyLocation,
    attributesText,
    skuText,
    productUrl,
    timestamp,
  };
}

function pickTextContent(selectors) {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    const text = cleanText(el?.textContent || "");
    if (text) {
      return text;
    }
  }
  return "";
}

function searchKeywordsInContainers(selectors, keywords) {
  const lowerKeywords = keywords.map((kw) => kw.toLowerCase());
  for (const selector of selectors) {
    const container = document.querySelector(selector);
    if (!container) continue;
    const text = cleanText(container.textContent || "");
    if (!text) continue;
    const lowerText = text.toLowerCase();
    const matchedKeyword = lowerKeywords.find((kw) => lowerText.includes(kw));
    if (matchedKeyword) {
      return text;
    }
  }
  return "";
}

function extractAttributePairsText() {
  const container =
    document.querySelector("#mod-detail-attributes") ||
    document.querySelector(".mod-detail-attributes") ||
    document.querySelector('[data-module-id="detail-attributes"]');
  if (!container) {
    return "";
  }

  const rows = [];
  const tableRows = container.querySelectorAll("tr");
  if (tableRows.length) {
    tableRows.forEach((tr) => {
      const cells = Array.from(tr.querySelectorAll("th,td"));
      for (let i = 0; i < cells.length; i += 2) {
        const key = cleanText(cells[i]?.textContent || "");
        const value = cleanText(cells[i + 1]?.textContent || "");
        if (key || value) {
          rows.push(key ? `${key}:${value}` : value);
        }
      }
    });
  } else {
    const dlItems = container.querySelectorAll("dl");
    dlItems.forEach((dl) => {
      const key = cleanText(dl.querySelector("dt")?.textContent || "");
      const value = cleanText(dl.querySelector("dd")?.textContent || "");
      if (key || value) {
        rows.push(key ? `${key}:${value}` : value);
      }
    });
  }

  return rows.join(" | ");
}

function extractSkuSummary() {
  const container = document.querySelector("#mod-detail-spec") || document.querySelector(".mod-detail-spec") || document.querySelector(".obj-sku");
  if (!container) {
    return "";
  }
  const groups = [];
  const dlItems = container.querySelectorAll("dl");
  if (dlItems.length) {
    dlItems.forEach((dl) => {
      const name = cleanText(dl.querySelector("dt")?.textContent || "");
      const options = Array.from(dl.querySelectorAll("dd li, dd a, dd span"))
        .map((el) => cleanText(el.textContent || ""))
        .filter(Boolean);
      if (name || options.length) {
        groups.push(name ? `${name}:${options.join("/")}` : options.join("/"));
      }
    });
  } else {
    const sections = container.querySelectorAll("div");
    sections.forEach((section) => {
      const heading = cleanText(section.querySelector("strong, b, label")?.textContent || "");
      const options = Array.from(section.querySelectorAll("li, span, a"))
        .map((el) => cleanText(el.textContent || ""))
        .filter(Boolean);
      if (heading || options.length) {
        groups.push(heading ? `${heading}:${options.join("/")}` : options.join("/"));
      }
    });
  }
  return groups.join(" | ");
}

function extractOfferId() {
  const urlMatch = location.href.match(/offer\/(\d+)/i);
  if (urlMatch) {
    return urlMatch[1];
  }
  const metaOffer = document.querySelector('meta[name="b2c_auction"]')?.getAttribute("content");
  if (metaOffer) {
    return metaOffer;
  }
  const dataOffer = document.querySelector("[data-offer-id]")?.getAttribute("data-offer-id");
  if (dataOffer) {
    return dataOffer;
  }
  return "";
}

function escapeSingleValue(value) {
  return cleanText(String(value ?? "").replace(/\t/g, " ").replace(/\r?\n/g, " "));
}
