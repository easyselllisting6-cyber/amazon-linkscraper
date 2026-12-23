// popup.js - Dashboard logic & CSV generator

document.addEventListener("DOMContentLoaded", () => {
  const asinInput = document.getElementById("asinInput");
  const asinCount = document.getElementById("asinCount");
  const tldSelect = document.getElementById("tldSelect");
  const modeSelect = document.getElementById("modeSelect");
  const concurrencyInput = document.getElementById("concurrencyInput");
  let settingsInitialized = false;
  
  const statusBadge = document.getElementById("statusBadge");
  const progressText = document.getElementById("progressText");
  const progressPercent = document.getElementById("progressPercent");
  const progressBarFill = document.getElementById("progressBarFill");

  const statScraped = document.getElementById("statScraped");
  const statFailed = document.getElementById("statFailed");
  const statImages = document.getElementById("statImages");
  const csvCount = document.getElementById("csvCount");

  const startBtn = document.getElementById("startBtn");
  const stopBtn = document.getElementById("stopBtn");
  const downloadBtn = document.getElementById("downloadBtn");
  const clearBtn = document.getElementById("clearBtn");

  // Load existing state from storage
  chrome.runtime.sendMessage({ type: "GET_PROGRESS" }, (state) => {
    if (state) updateUI(state);
  });

  // Listen for live updates from background.js
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "PROGRESS_UPDATE") {
      updateUI(message.state);
    }
  });

  // Update ASIN count on input change
  asinInput.addEventListener("input", () => {
    const lines = getAsinList();
    asinCount.textContent = `${lines.length} ASINs`;
  });

  // Clamp concurrency input on blur
  concurrencyInput.addEventListener("change", () => {
    concurrencyInput.value = getConcurrency();
  });

  // Start Button Handler
  startBtn.addEventListener("click", () => {
    const asins = getAsinList();
    if (asins.length === 0) {
      alert("Please enter at least one valid ASIN.");
      return;
    }

    const tld = tldSelect.value;
    const tabMode = modeSelect.value;
    const concurrency = getConcurrency();
    concurrencyInput.value = concurrency;

    chrome.runtime.sendMessage({
      type: "START_SCRAPE",
      asins,
      tld,
      tabMode,
      concurrency
    });
  });

  // Stop Button Handler
  stopBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "STOP_SCRAPE" });
  });

  // Download CSV Handler
  downloadBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "GET_PROGRESS" }, (state) => {
      if (state && state.results && state.results.length > 0) {
        generateCSV(state.results);
      }
    });
  });

  // Clear Saved Data Handler
  clearBtn.addEventListener("click", () => {
    if (confirm("Are you sure you want to clear all extracted data?")) {
      chrome.runtime.sendMessage({ type: "CLEAR_DATA" }, () => {
        chrome.runtime.sendMessage({ type: "GET_PROGRESS" }, (state) => {
          if (state) updateUI(state);
        });
      });
    }
  });

  // Helper: Extract cleaned ASIN list from textarea
  function getAsinList() {
    const raw = asinInput.value;
    return raw
      .split("\n")
      .map(line => line.trim().toUpperCase())
      .filter(line => line.length > 0 && /^[A-Z0-9]{10}$/i.test(line));
  }

  function getConcurrency() {
    const parsed = parseInt(concurrencyInput.value, 10);
    if (Number.isNaN(parsed) || parsed < 1) return 1;
    if (parsed > 15) return 15;
    return parsed;
  }

  // Update Dashboard UI Elements
  function updateUI(state) {
    const {
      asins,
      currentIndex,
      status,
      results = [],
      failedAsins = [],
      activeCount = 0,
      tld,
      tabMode,
      concurrency
    } = state;

    if (!settingsInitialized) {
      if (tld) tldSelect.value = tld;
      if (tabMode) modeSelect.value = tabMode;
      if (concurrency) concurrencyInput.value = concurrency;
      settingsInitialized = true;
    }

    // Preserve user input if textarea is empty and asins exist in state
    if (!asinInput.value && asins && asins.length > 0) {
      asinInput.value = asins.join("\n");
      asinCount.textContent = `${asins.length} ASINs`;
    }

    const total = asins ? asins.length : 0;
    const completedCount = results.length;
    const current = Math.max(completedCount, currentIndex || 0);
    const pct = total > 0 ? Math.min(Math.round((completedCount / total) * 100), 100) : 0;

    // Status Badge
    statusBadge.textContent = (status || "idle").toUpperCase();
    statusBadge.className = `status-badge ${status || 'idle'}`;

    // Progress
    progressPercent.textContent = `${pct}%`;
    progressBarFill.style.width = `${pct}%`;

    if (status === "running") {
      const inFlight = activeCount > 0 ? activeCount : 1;
      progressText.textContent = `Processing ${inFlight} ASIN(s) (${completedCount} of ${total} done)`;
      startBtn.classList.add("hidden");
      stopBtn.classList.remove("hidden");
    } else if (status === "completed") {
      progressText.textContent = `Scrape Completed! Total: ${results.length}`;
      startBtn.classList.remove("hidden");
      stopBtn.classList.add("hidden");
    } else if (status === "stopped") {
      progressText.textContent = `Scrape Stopped at ${completedCount} of ${total} (started ${current})`;
      startBtn.classList.remove("hidden");
      stopBtn.classList.add("hidden");
    } else {
      progressText.textContent = "Ready to start";
      startBtn.classList.remove("hidden");
      stopBtn.classList.add("hidden");
    }

    // Stats
    const totalImagesExtracted = results.reduce((acc, item) => acc + (item.images ? item.images.length : 0), 0);
    statScraped.textContent = results.length;
    statFailed.textContent = failedAsins.length;
    statImages.textContent = totalImagesExtracted;

    // CSV Download Button visibility
    if (results.length > 0) {
      downloadBtn.classList.remove("hidden");
      csvCount.textContent = results.length;
    } else {
      downloadBtn.classList.add("hidden");
    }
  }

  // Generate Excel-compatible HTML Spreadsheet (.xls) and Trigger Download
  function generateCSV(data) {
    const headers = [
      "Requested_ASIN", "Scraped_ASIN", "Redirected",
      "Title", "Price", "Rating", "Review_Count", "Color", "Description",
      "Image_1", "Image_2", "Image_3", "Image_4", "Image_5", "Image_6", "Image_7", "Image_8"
    ];

    const escapeHTML = (val) => {
      if (val === null || val === undefined) return "";
      return String(val)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    };

    let tableRows = "<tr>" + headers.map(h => `<th>${escapeHTML(h)}</th>`).join("") + "</tr>\n";

    data.forEach((item) => {
      const requestedAsin = escapeHTML((item.requestedAsin || item.asin || "").trim().toUpperCase());
      const finalAsin = escapeHTML((item.asin || item.scrapedAsin || "").trim().toUpperCase());
      const isRedirected = Boolean(item.isRedirected);

      const scrapedAsinDisplay = isRedirected ? `<b><u>${finalAsin}</u></b>` : finalAsin;
      const redirectedDisplay = isRedirected ? "YES" : "NO";

      const images = item.images || [];

      const rowCells = [
        `<td>${requestedAsin}</td>`,
        `<td>${scrapedAsinDisplay}</td>`,
        `<td>${redirectedDisplay}</td>`,
        `<td>${escapeHTML(item.title || "")}</td>`,
        `<td>${escapeHTML(item.price || "")}</td>`,
        `<td>${escapeHTML(item.rating || "")}</td>`,
        `<td>${escapeHTML(item.reviewCount || "")}</td>`,
        `<td>${escapeHTML(item.color || "")}</td>`,
        `<td>${escapeHTML(item.description || "")}</td>`,
        `<td>${escapeHTML(images[0] || "")}</td>`,
        `<td>${escapeHTML(images[1] || "")}</td>`,
        `<td>${escapeHTML(images[2] || "")}</td>`,
        `<td>${escapeHTML(images[3] || "")}</td>`,
        `<td>${escapeHTML(images[4] || "")}</td>`,
        `<td>${escapeHTML(images[5] || "")}</td>`,
        `<td>${escapeHTML(images[6] || "")}</td>`,
        `<td>${escapeHTML(images[7] || "")}</td>`
      ];

      tableRows += "<tr>" + rowCells.join("") + "</tr>\n";
    });

    const excelTemplate = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta http-equiv="content-type" content="application/vnd.ms-excel; charset=UTF-8">
  <style>
    table, th, td { border: 1px solid #d4d4d4; border-collapse: collapse; }
    th { background-color: #f2f2f2; font-weight: bold; }
    td { mso-number-format: "\\@"; }
  </style>
</head>
<body>
  <table>
    ${tableRows}
  </table>
</body>
</html>`;

    const blob = new Blob([excelTemplate], { type: "application/vnd.ms-excel;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `amazon_scrape_export_${Date.now()}.xls`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
});
