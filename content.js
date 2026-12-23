(async function () {
  console.log("[Amazon Scraper] Content script loaded.");

  // Helper for random delay
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const getRandomJitter = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

  // Step A: Soft-Captcha Check & Bypass
  const captchaForm = document.querySelector('form[action*="/errors_page/validateCaptcha"]');
  if (captchaForm) {
    console.log("[Amazon Scraper] Captcha page detected. Attempting bypass...");
    const submitBtn = captchaForm.querySelector('button[type="submit"]') || 
                      captchaForm.querySelector('input[type="submit"]') || 
                      captchaForm.querySelector('button');
    if (submitBtn) {
      const waitTime = getRandomJitter(500, 1200);
      await delay(waitTime);
      submitBtn.click();
      return; // Execution halts, page will reload
    }
  }

  // Step B: Humanization (Random Jitter Delay & Scroll Simulation)
  const initialJitter = getRandomJitter(2500, 5500);
  console.log(`[Amazon Scraper] Waiting ${initialJitter}ms for jitter delay...`);
  await delay(initialJitter);

  // Scroll simulation to trigger lazy loaded elements
  console.log("[Amazon Scraper] Simulating human scroll...");
  window.scrollBy({ top: 900, behavior: 'smooth' });
  await delay(600);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  await delay(500);

  // Step C: Data Extraction
  function extractData() {
    // 1. ASIN Detection
    let asin = "";
    const asinInput = document.querySelector('#ASIN') || document.querySelector('input[name="ASIN"]');
    if (asinInput && asinInput.value && /^[A-Z0-9]{10}$/i.test(asinInput.value.trim())) {
      asin = asinInput.value.trim().toUpperCase();
    } else {
      const inputByName = document.querySelector('input[name="ASIN"]');
      if (inputByName && inputByName.value && /^[A-Z0-9]{10}$/i.test(inputByName.value.trim())) {
        asin = inputByName.value.trim().toUpperCase();
      }
    }

    if (!asin) {
      const pathMatch = window.location.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
      if (pathMatch) {
        asin = pathMatch[1].toUpperCase();
      } else {
        const canonicalLink = document.querySelector('link[rel="canonical"]');
        if (canonicalLink) {
          const canonicalHref = canonicalLink.getAttribute('href') || canonicalLink.href || '';
          const canonicalMatch = canonicalHref.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
          if (canonicalMatch) {
            asin = canonicalMatch[1].toUpperCase();
          }
        }
      }
    }

    // 2. Title
    const titleEl = document.querySelector('#productTitle');
    const title = titleEl ? titleEl.textContent.trim() : "";

    // 3. Price
    let price = "";
    const priceSelectors = [
      '#corePrice_desktop .a-price .a-offscreen',
      '.apexPriceToPay .a-offscreen',
      '#corePrice_feature_div .a-price .a-offscreen',
      '.a-price .a-offscreen',
      '#priceblock_ourprice',
      '#priceblock_dealprice',
      '#corePrice_desktop .a-price-whole'
    ];
    for (const sel of priceSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim()) {
        price = el.textContent.trim();
        break;
      }
    }

    // 4. Rating
    let rating = "";
    const ratingEl = document.querySelector('#acrPopover') || 
                     document.querySelector('.reviewCountTextLinkedHistogram') || 
                     document.querySelector('[data-hook="rating-out-of-text"]');
    if (ratingEl) {
      const match = ratingEl.textContent.match(/([0-9.]+(?:\s*out\s*of\s*5)?)/i);
      if (match) {
        rating = match[1].replace(/out of 5/i, '').trim();
      } else {
        rating = ratingEl.textContent.trim();
      }
    }

    // 5. Review Count
    let reviewCount = "";
    const reviewEl = document.querySelector('#acrCustomerReviewText') || 
                      document.querySelector('[data-hook="total-review-count"]');
    if (reviewEl) {
      const match = reviewEl.textContent.match(/([0-9,.]+)/);
      if (match) reviewCount = match[1].replace(/,/g, '');
    }

    // 6. Color
    let color = "";
    const colorEl = document.querySelector('#inline-twister-expanded-dimension-text-color_name') ||
                    document.querySelector('#variation_color_name .selection') ||
                    document.querySelector('.po-color .a-span9') ||
                    document.querySelector('#twister .selection');
    if (colorEl) color = colorEl.textContent.trim();

    // 7. Bullet Points (Description)
    const bulletEls = document.querySelectorAll('#feature-bullets ul li span.a-list-item');
    const bulletTexts = [];
    bulletEls.forEach((el) => {
      const txt = el.textContent.replace(/\s+/g, ' ').trim();
      if (txt && !txt.toLowerCase().includes('make sure this fits')) {
        bulletTexts.push(txt);
      }
    });
    const description = bulletTexts.join(' | ');

    // 8. Primary Product Images Extraction
    const imageUrls = new Set();

    // Helper: strip Amazon sizing parameters to obtain clean base URL
    const cleanImageUrl = (url) => {
      if (!url) return '';
      // Strip dynamic sizing parameters (e.g., replace /\._[A-Za-z0-9_,-]+_\./ with .)
      return url.replace(/\._[A-Za-z0-9_,-]+_\./g, '.');
    };

    // Helper: detect if an element or URL corresponds to a video thumbnail
    const isVideoThumbnail = (item, mediaEl, url) => {
      if (item) {
        if (
          item.classList.contains('video') ||
          item.classList.contains('video-item') ||
          item.getAttribute('data-type') === 'video' ||
          item.getAttribute('data-video-url') ||
          item.querySelector('.video-container, .vse-video-thumbnail, .a-icon-video, [data-video-id], video, .play-button, .video-icon, .vse-player-container')
        ) {
          return true;
        }
      }

      if (mediaEl) {
        if (
          mediaEl.classList.contains('video') ||
          mediaEl.getAttribute('data-type') === 'video' ||
          (mediaEl.getAttribute('aria-label') && /video/i.test(mediaEl.getAttribute('aria-label')))
        ) {
          return true;
        }
      }

      if (url) {
        const lowerUrl = url.toLowerCase();
        if (
          lowerUrl.includes('play-icon') ||
          lowerUrl.includes('play-button') ||
          lowerUrl.includes('vse-') ||
          lowerUrl.includes('/vse/') ||
          lowerUrl.includes('video-thumbnail') ||
          lowerUrl.includes('videothumb') ||
          lowerUrl.includes('sprite') ||
          lowerUrl.includes('video') ||
          /\.(mp4|webm|m3u8|avi|mov)($|\?)/i.test(url)
        ) {
          return true;
        }
      }

      return false;
    };

    // Target the main image gallery list: ul.desktop-media-mainView li.image.item
    let galleryItems = document.querySelectorAll('ul.desktop-media-mainView li.image.item');

    // Fallback for non-apparel pages if desktop-media-mainView is not present (without querying #altImages)
    if (galleryItems.length === 0) {
      galleryItems = document.querySelectorAll('#main-image-container li.image, #main-image-container .image.item');
    }

    galleryItems.forEach((li) => {
      // Filter out video thumbnails / video list items
      if (isVideoThumbnail(li, null, null)) {
        return;
      }

      // Inside those elements, look for img or div tags containing the class .media-block-image-tag
      const mediaEl = li.querySelector('img.media-block-image-tag, div.media-block-image-tag') ||
                      li.querySelector('.media-block-image-tag') ||
                      li.querySelector('img');

      if (!mediaEl || isVideoThumbnail(li, mediaEl, null)) {
        return;
      }

      let highResUrl = '';

      // Check data-old-hires attribute first
      const oldHires = mediaEl.getAttribute('data-old-hires');
      if (oldHires && oldHires.trim().length > 0) {
        highResUrl = oldHires.trim();
      } else {
        // If missing, parse data-a-dynamic-image JSON attribute and grab the first URL key
        const dynamicImageAttr = mediaEl.getAttribute('data-a-dynamic-image');
        if (dynamicImageAttr) {
          try {
            const dynamicImages = JSON.parse(dynamicImageAttr);
            const keys = Object.keys(dynamicImages);
            if (keys.length > 0) {
              highResUrl = keys[0];
            }
          } catch (e) {
            console.warn("[Amazon Scraper] Failed to parse data-a-dynamic-image attribute:", e);
          }
        }
      }

      // If mediaEl is a div, also check if it contains a child img with attributes
      if (!highResUrl && mediaEl.tagName.toLowerCase() !== 'img') {
        const childImg = mediaEl.querySelector('img');
        if (childImg) {
          const childOldHires = childImg.getAttribute('data-old-hires');
          if (childOldHires && childOldHires.trim().length > 0) {
            highResUrl = childOldHires.trim();
          } else {
            const childDyn = childImg.getAttribute('data-a-dynamic-image');
            if (childDyn) {
              try {
                const parsed = JSON.parse(childDyn);
                const keys = Object.keys(parsed);
                if (keys.length > 0) {
                  highResUrl = keys[0];
                }
              } catch (e) {}
            }
          }
          if (!highResUrl && childImg.src) {
            highResUrl = childImg.src;
          }
        }
      }

      // Fallback to src if available on mediaEl
      if (!highResUrl && mediaEl.getAttribute('src')) {
        highResUrl = mediaEl.getAttribute('src');
      }

      if (highResUrl) {
        if (highResUrl.startsWith('//')) {
          highResUrl = 'https:' + highResUrl;
        }

        // Filter out video thumbnails by URL
        if (!isVideoThumbnail(li, mediaEl, highResUrl)) {
          // Strip sizing parameters (e.g., replace /\._[A-Za-z0-9_,-]+_\./ with .)
          const cleanUrl = cleanImageUrl(highResUrl);
          if (cleanUrl && cleanUrl.startsWith('http')) {
            imageUrls.add(cleanUrl);
          }
        }
      }
    });

    const cleanImagesArray = Array.from(imageUrls);

    return {
      asin,
      title,
      price,
      rating,
      reviewCount,
      color,
      description,
      images: cleanImagesArray
    };
  }

  const payload = extractData();
  console.log("[Amazon Scraper] Extraction complete:", payload);

  // Send message to background script
  chrome.runtime.sendMessage({
    type: "SCRAPE_RESULT",
    data: payload
  });
})();
