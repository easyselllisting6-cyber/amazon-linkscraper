// background.js - Concurrent Queue Manager and Silent Window Controller (Manifest V3)

const ASIN_TIMEOUT_MS = 18000;
const BETWEEN_ASIN_DELAY_MS = 1000;
const MAX_CONCURRENCY = 15;

// In-memory worker tracking: tabId -> { asin, index, timeoutId, runId }
const activeWorkers = new Map();
let currentRunId = 0;
let stateQueue = Promise.resolve();

// Serialize read-modify-write operations on chrome.storage.local
function withStateLock(fn) {
  const next = stateQueue.then(() => fn(), () => fn());
  stateQueue = next.catch(() => {});
  return next;
}

function clampConcurrency(value) {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1) return 1;
  if (parsed > MAX_CONCURRENCY) return MAX_CONCURRENCY;
  return parsed;
}

// Initialize Default Storage State
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({
    asins: [],
    currentIndex: 0,
    tld: "amazon.com",
    tabMode: "silentWindow",
    concurrency: 1,
    status: "idle", // 'idle' | 'running' | 'completed' | 'stopped'
    results: [],
    failedAsins: [],
    activeTabIds: [],
    activeWindowId: null
  });
});

// Helper: Get Current State from Local Storage
function getState() {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      [
        "asins",
        "currentIndex",
        "tld",
        "tabMode",
        "concurrency",
        "status",
        "results",
        "failedAsins",
        "activeTabIds",
        "activeWindowId"
      ],
      (state) => {
        resolve({
          ...state,
          activeCount: activeWorkers.size
        });
      }
    );
  });
}

// Clear all active worker timeouts and close open worker tabs/window
async function cleanupActiveResources(state) {
  for (const [, worker] of activeWorkers.entries()) {
    if (worker.timeoutId) clearTimeout(worker.timeoutId);
  }
  activeWorkers.clear();

  if (state && state.activeWindowId) {
    await chrome.windows.remove(state.activeWindowId).catch(() => {});
  } else if (state && Array.isArray(state.activeTabIds)) {
    for (const tabId of state.activeTabIds) {
      await chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

// Start Queue Scraping Execution
async function startScrape(asinsList, tldSetting, modeSetting, concurrencySetting) {
  const concurrency = clampConcurrency(concurrencySetting);
  const tld = tldSetting || "amazon.com";
  const tabMode = modeSetting || "silentWindow";

  let runId;
  let initialBatch = [];

  await withStateLock(async () => {
    const prevState = await getState();
    currentRunId += 1;
    runId = currentRunId;

    await cleanupActiveResources(prevState);

    const workerCount = Math.min(concurrency, asinsList.length);
    for (let i = 0; i < workerCount; i++) {
      initialBatch.push({ index: i, asin: asinsList[i].trim() });
    }

    await chrome.storage.local.set({
      asins: asinsList,
      currentIndex: workerCount,
      tld,
      tabMode,
      concurrency,
      status: asinsList.length > 0 ? "running" : "completed",
      results: [],
      failedAsins: [],
      activeTabIds: [],
      activeWindowId: null
    });
  });

  broadcastProgress();

  if (initialBatch.length === 0) {
    return;
  }

  let windowId = null;
  const createdTabIds = [];

  for (let i = 0; i < initialBatch.length; i++) {
    if (runId !== currentRunId) return;

    const item = initialBatch[i];
    const targetUrl = `https://www.${tld}/dp/${item.asin}`;

    try {
      let tabId = null;

      if (tabMode === "silentWindow" || tabMode === "newTab") {
        if (windowId === null) {
          const win = await chrome.windows.create({
            url: targetUrl,
            focused: false,
            state: "minimized"
          });
          if (win && win.tabs && win.tabs.length > 0) {
            windowId = win.id;
            tabId = win.tabs[0].id;
            await chrome.storage.local.set({ activeWindowId: windowId });
          }
        } else {
          const tab = await chrome.tabs.create({
            windowId,
            url: targetUrl,
            active: false
          });
          tabId = tab ? tab.id : null;
        }
      } else {
        const tab = await chrome.tabs.create({
          url: targetUrl,
          active: false
        });
        tabId = tab ? tab.id : null;
      }

      if (runId !== currentRunId) {
        if (tabId) chrome.tabs.remove(tabId).catch(() => {});
        return;
      }

      if (tabId !== null) {
        createdTabIds.push(tabId);
        registerWorker(tabId, item.asin, item.index, runId);
      } else {
        await recordFailureAndContinue(null, item.asin, runId);
      }
    } catch (err) {
      console.error(`[Queue Manager] Failed to open tab for ASIN ${item.asin}:`, err);
      await recordFailureAndContinue(null, item.asin, runId);
    }
  }

  if (runId === currentRunId && createdTabIds.length > 0) {
    await withStateLock(async () => {
      await chrome.storage.local.set({ activeTabIds: createdTabIds });
    });
    broadcastProgress();
  }
}

// Register a tab as an active worker with its own safety timeout
function registerWorker(tabId, asin, index, runId) {
  const timeoutId = setTimeout(() => {
    handleAsinTimeout(tabId, asin, runId);
  }, ASIN_TIMEOUT_MS);

  activeWorkers.set(tabId, { asin, index, timeoutId, runId });
  console.log(`[Queue Manager] Worker tab ${tabId} assigned ASIN #${index + 1}: ${asin}`);
}

// Navigate an existing worker tab to the next ASIN, or close it if queue is empty
async function assignNextOrCloseTab(tabId, nextItem, runId) {
  if (runId !== currentRunId) return;

  if (nextItem) {
    const state = await getState();
    if (state.status !== "running" || runId !== currentRunId) return;

    const targetUrl = `https://www.${state.tld}/dp/${nextItem.asin}`;
    registerWorker(tabId, nextItem.asin, nextItem.index, runId);
    broadcastProgress();

    try {
      await chrome.tabs.update(tabId, { url: targetUrl });
    } catch (err) {
      console.warn(`[Queue Manager] Failed to update tab ${tabId}:`, err);
      const worker = activeWorkers.get(tabId);
      if (worker) {
        clearTimeout(worker.timeoutId);
        activeWorkers.delete(tabId);
      }
      await recordFailureAndContinue(null, nextItem.asin, runId);
    }
  } else {
    if (tabId !== null) {
      chrome.tabs.remove(tabId).catch(() => {});
    }
    await checkQueueCompletion(runId);
  }
}

// Check if all ASINs are dispatched and all active workers have finished
async function checkQueueCompletion(runId) {
  let completed = false;
  let windowToClose = null;

  await withStateLock(async () => {
    if (runId !== currentRunId) return;
    const state = await getState();
    if (
      state.status === "running" &&
      state.currentIndex >= state.asins.length &&
      activeWorkers.size === 0
    ) {
      windowToClose = state.activeWindowId;
      await chrome.storage.local.set({
        status: "completed",
        activeTabIds: [],
        activeWindowId: null
      });
      completed = true;
    }
  });

  if (completed) {
    console.log("[Queue Manager] All ASINs processed successfully.");
    if (windowToClose) {
      chrome.windows.remove(windowToClose).catch(() => {});
    }
    broadcastProgress();
  }
}

// Stop Queue Execution
async function stopScrape() {
  await withStateLock(async () => {
    currentRunId += 1;
    const state = await getState();
    await cleanupActiveResources(state);

    await chrome.storage.local.set({
      status: "stopped",
      activeTabIds: [],
      activeWindowId: null
    });
  });

  broadcastProgress();
}

// Record a failed ASIN and claim the next ASIN for the tab (if tabId is provided)
async function recordFailureAndContinue(tabId, asin, runId) {
  let nextItem = null;

  await withStateLock(async () => {
    if (runId !== currentRunId) return;
    const state = await getState();
    if (state.status !== "running") return;

    const formattedAsin = (asin || "").trim().toUpperCase();
    const failedItem = {
      requestedAsin: formattedAsin,
      asin: formattedAsin,
      isRedirected: false,
      title: "FAILED / TIMEOUT OR 404",
      price: "",
      rating: "",
      reviewCount: "",
      color: "",
      description: "Failed to scrape product page within timeout threshold.",
      images: []
    };

    const updatedResults = [...state.results, failedItem];
    const updatedFailed = [...state.failedAsins, formattedAsin];

    let nextIndex = state.currentIndex;
    if (tabId !== null && nextIndex < state.asins.length) {
      nextItem = {
        index: nextIndex,
        asin: state.asins[nextIndex].trim()
      };
      nextIndex += 1;
    }

    await chrome.storage.local.set({
      results: updatedResults,
      failedAsins: updatedFailed,
      currentIndex: nextIndex
    });
  });

  broadcastProgress();

  if (tabId !== null) {
    await assignNextOrCloseTab(tabId, nextItem, runId);
  } else {
    await checkQueueCompletion(runId);
  }
}

// Timeout Handler for Stuck or 404 Pages
async function handleAsinTimeout(tabId, asin, runId) {
  if (runId !== currentRunId) return;
  const worker = activeWorkers.get(tabId);
  if (!worker || worker.runId !== runId) return;

  activeWorkers.delete(tabId);
  console.warn(`[Queue Manager] Timeout reaching ASIN: ${asin} (tab ${tabId})`);
  await recordFailureAndContinue(tabId, asin, runId);
}

// Handle unexpected manual closure of a worker tab
chrome.tabs.onRemoved.addListener((tabId) => {
  const worker = activeWorkers.get(tabId);
  if (!worker) return;

  if (worker.timeoutId) clearTimeout(worker.timeoutId);
  activeWorkers.delete(tabId);

  console.warn(`[Queue Manager] Worker tab ${tabId} closed while scraping ${worker.asin}`);
  recordFailureAndContinue(null, worker.asin, worker.runId);
});

// Listen for Payload Messages from content.js and popup.js
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "SCRAPE_RESULT") {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    if (tabId === null || !activeWorkers.has(tabId)) {
      // Ignore results from non-worker tabs (e.g., manual Amazon browsing)
      sendResponse({ status: "ignored" });
      return true;
    }

    const worker = activeWorkers.get(tabId);
    const { asin: workerAsin, timeoutId, runId: workerRunId } = worker;
    if (timeoutId) clearTimeout(timeoutId);
    activeWorkers.delete(tabId);

    (async () => {
      let nextItem = null;

      await withStateLock(async () => {
        if (workerRunId !== currentRunId) return;
        const state = await getState();
        if (state.status !== "running") return;

        const payload = message.data || {};
        const requestedAsin = workerAsin.trim().toUpperCase();
        const scrapedAsin = (payload.asin || requestedAsin).trim().toUpperCase();

        payload.requestedAsin = requestedAsin;
        payload.asin = scrapedAsin;
        payload.isRedirected = scrapedAsin !== requestedAsin;

        if (payload.isRedirected) {
          console.log(`Redirect detected: ${requestedAsin} -> ${scrapedAsin}`);
        }

        console.log(`[Queue Manager] Received data for ASIN ${payload.asin} (tab ${tabId}):`, payload);

        const updatedResults = [...state.results, payload];

        let nextIndex = state.currentIndex;
        if (nextIndex < state.asins.length) {
          nextItem = {
            index: nextIndex,
            asin: state.asins[nextIndex].trim()
          };
          nextIndex += 1;
        }

        await chrome.storage.local.set({
          results: updatedResults,
          currentIndex: nextIndex
        });
      });

      broadcastProgress();

      if (workerRunId !== currentRunId) return;

      if (nextItem) {
        setTimeout(() => {
          assignNextOrCloseTab(tabId, nextItem, workerRunId);
        }, BETWEEN_ASIN_DELAY_MS);
      } else {
        await assignNextOrCloseTab(tabId, null, workerRunId);
      }
    })();

    sendResponse({ status: "acknowledged" });
    return true;
  }

  if (message.type === "START_SCRAPE") {
    startScrape(message.asins, message.tld, message.tabMode, message.concurrency);
    sendResponse({ status: "started" });
    return true;
  }

  if (message.type === "STOP_SCRAPE") {
    stopScrape();
    sendResponse({ status: "stopped" });
    return true;
  }

  if (message.type === "CLEAR_DATA") {
    withStateLock(async () => {
      await chrome.storage.local.set({
        results: [],
        failedAsins: [],
        asins: [],
        currentIndex: 0,
        status: "idle"
      });
    }).then(() => {
      broadcastProgress();
    });
    sendResponse({ status: "cleared" });
    return true;
  }

  if (message.type === "GET_PROGRESS") {
    getState().then((state) => sendResponse(state));
    return true;
  }
});

// Broadcast Progress Updates to Popup if Open
function broadcastProgress() {
  getState().then((state) => {
    chrome.runtime
      .sendMessage({
        type: "PROGRESS_UPDATE",
        state
      })
      .catch(() => {
        // Catch when popup is closed (normal behavior)
      });
  });
}
