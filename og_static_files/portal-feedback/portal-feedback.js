(async () => {
  const script = document.currentScript;
  if (!(script instanceof HTMLScriptElement)) return;
  const configuredWebsiteId = script.dataset.websiteId;
  if (!configuredWebsiteId) return;
  const apiUrl = new URL('/__portal-feedback/api', window.location.origin).toString();
  const templateUrl = new URL('./portal-feedback.html', script.src);
  const sessionKey = `portal-feedback:${configuredWebsiteId}:${window.location.host}`;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const fragmentToken = params.get('portal_feedback');
  let token = fragmentToken;

  if (fragmentToken) {
    try {
      sessionStorage.setItem(sessionKey, fragmentToken);
    } catch {
      // The current page can still use the one-time token when storage is disabled.
    }
    const restoredHash = params.get('return_hash');
    history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}${restoredHash ? `#${restoredHash}` : ''}`
    );
  } else {
    try {
      token = sessionStorage.getItem(sessionKey);
    } catch {
      token = null;
    }
  }
  if (!token) return;

  let widgetMarkup;
  try {
    const response = await fetch(templateUrl, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`Feedback interface request failed (${response.status}).`);
    widgetMarkup = await response.text();
  } catch (error) {
    console.error('Portal feedback interface could not be loaded.', error);
    return;
  }

  const request = async (method, body) => {
    const response = await fetch(apiUrl, {
      method,
      mode: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Portal-Feedback-Page': window.location.href,
        'X-Portal-Feedback-Website-ID': configuredWebsiteId,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || 'The feedback request could not be completed.');
    return result;
  };

  const host = document.createElement('div');
  host.setAttribute('data-portal-feedback', '');
  document.documentElement.append(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = widgetMarkup;
  const stylesheet = root.querySelector('[data-portal-feedback-style]');
  if (!(stylesheet instanceof HTMLLinkElement)) {
    host.remove();
    console.error('Portal feedback interface is missing its stylesheet link.');
    return;
  }
  stylesheet.href = new URL('./portal-feedback.css', script.src).toString();
  try {
    await new Promise((resolve, reject) => {
      stylesheet.addEventListener('load', resolve, { once: true });
      stylesheet.addEventListener(
        'error',
        () => reject(new Error('Feedback styles could not be loaded.')),
        { once: true }
      );
    });
  } catch (error) {
    host.remove();
    console.error('Portal feedback styles could not be loaded.', error);
    return;
  }
  const dynamicStylesheet = stylesheet.sheet;
  if (!dynamicStylesheet) {
    host.remove();
    console.error('Portal feedback stylesheet is unavailable.');
    return;
  }

  const $ = (selector) => root.querySelector(selector);
  const dock = $('.dock');
  const listSection = $('.side');
  const listElement = $('.list');
  const filter = $('.filters select');
  const composer = $('.composer');
  const titleInput = $('.title-input');
  const bodyInput = $('.body-input');
  const saveButton = $('.save');
  const errorMessage = $('.error');
  const selectionBox = $('.selection');
  selectionBox.dataset.portalFeedbackSelectionPosition = 'true';
  let actorRole = 'client';
  let items = [];
  let selectedLocation = null;
  let selectionMode = null;
  let pointerStart = null;
  let activeKind = 'comment';
  let pageMarkers = [];

  const pageUrl = () =>
    `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const currentPageKey = () =>
    `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const bound = (value) => Math.min(1, Math.max(0, value));

  function setDynamicRule(selector, declarations) {
    for (let index = dynamicStylesheet.cssRules.length - 1; index >= 0; index -= 1) {
      const rule = dynamicStylesheet.cssRules[index];
      if ('selectorText' in rule && rule.selectorText === selector)
        dynamicStylesheet.deleteRule(index);
    }
    dynamicStylesheet.insertRule(
      `${selector} { ${declarations} }`,
      dynamicStylesheet.cssRules.length
    );
  }

  function clearDynamicRules(prefix) {
    for (let index = dynamicStylesheet.cssRules.length - 1; index >= 0; index -= 1) {
      const rule = dynamicStylesheet.cssRules[index];
      if ('selectorText' in rule && rule.selectorText.startsWith(prefix))
        dynamicStylesheet.deleteRule(index);
    }
  }

  function positionDock(left, top) {
    dock.classList.add('moved');
    setDynamicRule('.dock.moved', `left: ${left}px; top: ${top}px; right: auto; bottom: auto;`);
  }

  function chooseAnchor(x, y) {
    let element = document.elementFromPoint(x, y);
    while (element && (element === host || element === document.documentElement))
      element = element.parentElement;
    if (!element) element = document.body;
    const semantic = element.closest(
      'a,button,input,textarea,select,h1,h2,h3,h4,p,li,section,article,main,nav,header,footer'
    );
    return semantic && semantic !== document.body ? semantic : element;
  }

  function makeSelector(element) {
    if (element.id) return `#${CSS.escape(element.id)}`;
    const parts = [];
    let current = element;
    while (current && current !== document.documentElement && parts.length < 7) {
      let part = current.localName;
      if (!part) break;
      if (current.parentElement) {
        const siblings = Array.from(current.parentElement.children).filter(
          (child) => child.localName === current.localName
        );
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
      parts.unshift(part);
      if (current.parentElement?.id) {
        parts.unshift(`#${CSS.escape(current.parentElement.id)}`);
        break;
      }
      current = current.parentElement;
    }
    return parts.join(' > ') || 'body';
  }

  function locateGeometry(anchor, startX, startY, endX = startX, endY = startY) {
    const rect = anchor.getBoundingClientRect();
    const width = Math.max(rect.width, 1);
    const height = Math.max(rect.height, 1);
    const left = Math.min(startX, endX);
    const top = Math.min(startY, endY);
    const right = Math.max(startX, endX);
    const bottom = Math.max(startY, endY);
    const clippedLeft = Math.max(rect.left, left);
    const clippedTop = Math.max(rect.top, top);
    const clippedRight = Math.min(rect.right, right);
    const clippedBottom = Math.min(rect.bottom, bottom);
    const point = startX === endX && startY === endY;
    return {
      pageUrl: pageUrl(),
      targetSelector: makeSelector(anchor),
      targetX: bound(((point ? startX : clippedLeft) - rect.left) / width),
      targetY: bound(((point ? startY : clippedTop) - rect.top) / height),
      targetWidth: point ? 0 : bound(Math.max(0, clippedRight - clippedLeft) / width),
      targetHeight: point ? 0 : bound(Math.max(0, clippedBottom - clippedTop) / height),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  }

  function clearMarkers() {
    pageMarkers.forEach((marker) => marker.remove());
    pageMarkers = [];
    clearDynamicRules('[data-portal-feedback-marker-position=');
  }

  function renderMarkers() {
    clearMarkers();
    const visibleItems = items.filter((item) => item.pageUrl === currentPageKey());
    visibleItems.forEach((item, index) => {
      let anchor;
      try {
        anchor = item.targetSelector ? document.querySelector(item.targetSelector) : document.body;
      } catch {
        anchor = null;
      }
      anchor = anchor || document.body;
      const rect = anchor.getBoundingClientRect();
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = item.targetWidth || item.targetHeight ? 'highlight' : 'marker';
      marker.dataset.portalFeedbackMarkerPosition = String(index);
      marker.title = item.title;
      marker.setAttribute('aria-label', `Feedback ${index + 1}: ${item.title}`);
      if (marker.classList.contains('highlight')) {
        setDynamicRule(
          `[data-portal-feedback-marker-position="${index}"]`,
          `left: ${rect.left + item.targetX * rect.width}px; top: ${rect.top + item.targetY * rect.height}px; width: ${Math.max(14, item.targetWidth * rect.width)}px; height: ${Math.max(14, item.targetHeight * rect.height)}px;`
        );
      } else {
        marker.innerHTML = `<span>${index + 1}</span>`;
        setDynamicRule(
          `[data-portal-feedback-marker-position="${index}"]`,
          `left: ${rect.left + item.targetX * rect.width}px; top: ${rect.top + item.targetY * rect.height}px;`
        );
      }
      if (marker.classList.contains('marker'))
        marker.addEventListener('click', () => showList(item.id));
      host.shadowRoot.append(marker);
      pageMarkers.push(marker);
    });
  }

  function navigateTo(item) {
    const target = new URL(item.pageUrl || '/', window.location.href);
    if (target.origin !== window.location.origin) return;
    if (target.pathname + target.search + target.hash !== currentPageKey()) {
      window.location.assign(target.href);
      return;
    }
    let anchor;
    try {
      anchor = item.targetSelector ? document.querySelector(item.targetSelector) : document.body;
    } catch {
      anchor = null;
    }
    anchor?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    renderMarkers();
  }

  function createItemCard(item, number) {
    const card = document.createElement('article');
    card.className = 'item';
    const heading = document.createElement('h3');
    heading.textContent = item.title;
    const meta = document.createElement('p');
    meta.className = 'meta';
    meta.textContent = `${item.kind === 'recommendation' ? 'Recommendation' : 'Comment'} · ${item.authorName} · ${item.status.replaceAll('_', ' ')}`;
    const body = document.createElement('p');
    body.className = 'body';
    body.textContent = item.body;
    const locate = document.createElement('button');
    locate.type = 'button';
    locate.textContent = 'View on page';
    locate.addEventListener('click', () => navigateTo(item));
    card.append(heading, meta, body, locate);

    item.replies?.forEach((reply) => {
      const replyElement = document.createElement('p');
      replyElement.className = 'reply';
      replyElement.textContent = `${reply.authorName}: ${reply.body}`;
      card.append(replyElement);
    });

    if (item.kind === 'recommendation' && actorRole === 'client' && item.status === 'pending') {
      const responseForm = document.createElement('form');
      responseForm.className = 'reply-form';
      const responseMessage = document.createElement('textarea');
      responseMessage.maxLength = 2000;
      responseMessage.placeholder = 'Optional note';
      responseMessage.setAttribute('aria-label', 'Optional response message');
      const choices = document.createElement('div');
      choices.className = 'composer-actions';
      [
        ['approved', 'Approve'],
        ['details_requested', 'Ask a question'],
        ['rejected', 'Decline'],
      ].forEach(([value, label]) => {
        const button = document.createElement('button');
        button.type = 'submit';
        button.value = value;
        button.textContent = label;
        choices.append(button);
      });
      responseForm.append(responseMessage, choices);
      responseForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submitter = event.submitter;
        if (!(submitter instanceof HTMLButtonElement)) return;
        submitter.disabled = true;
        try {
          await request('POST', {
            action: 'recommendation-response',
            recommendationId: item.id,
            response: submitter.value,
            message: responseMessage.value,
          });
          await refreshItems();
        } catch (error) {
          showError(error);
          submitter.disabled = false;
        }
      });
      card.append(responseForm);
    } else if (item.kind === 'comment') {
      const replyForm = document.createElement('form');
      replyForm.className = 'reply-form';
      const replyInput = document.createElement('textarea');
      replyInput.maxLength = 2000;
      replyInput.placeholder = actorRole === 'admin' ? 'Reply to this comment' : 'Add a reply';
      replyInput.setAttribute('aria-label', 'Reply to comment');
      const send = document.createElement('button');
      send.type = 'submit';
      send.textContent = 'Reply';
      replyForm.append(replyInput, send);
      replyForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!replyInput.value.trim()) return;
        send.disabled = true;
        try {
          await request('POST', { action: 'reply', commentId: item.id, body: replyInput.value });
          await refreshItems();
        } catch (error) {
          showError(error);
          send.disabled = false;
        }
      });
      card.append(replyForm);
    }
    card.dataset.number = String(number);
    return card;
  }

  function renderList() {
    listElement.replaceChildren();
    const selectedFilter = filter.value;
    const visible = items.filter(
      (item) => selectedFilter === 'all' || item.kind === selectedFilter
    );
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No feedback items in this filter.';
      listElement.append(empty);
      return;
    }
    visible.forEach((item, index) => listElement.append(createItemCard(item, index + 1)));
  }

  async function refreshItems() {
    const result = await request('GET');
    if (result.website.id !== configuredWebsiteId)
      throw new Error('This feedback session was opened for a different connected website.');
    actorRole = result.role;
    items = result.items;
    $('.site-title').textContent = `${result.website.name} · feedback`;
    $('.new-recommendation').hidden = actorRole !== 'admin';
    $('.toggle-list').textContent = `Feedback (${items.length})`;
    renderList();
    renderMarkers();
  }

  function showList(itemId) {
    listSection.classList.add('open');
    if (!itemId) return;
    const item = items.find((entry) => entry.id === itemId);
    if (item) {
      filter.value = item.kind;
      renderList();
      navigateTo(item);
    }
    const index = items
      .filter((entry) => filter.value === 'all' || entry.kind === filter.value)
      .findIndex((entry) => entry.id === itemId);
    const card = listElement.querySelector(`[data-number="${index + 1}"]`);
    card?.scrollIntoView({ block: 'nearest' });
  }

  function showError(error) {
    errorMessage.textContent =
      error instanceof Error ? error.message : 'Feedback could not be saved.';
  }

  function startComposer(kind) {
    activeKind = kind;
    selectedLocation = null;
    selectionMode = null;
    saveButton.disabled = true;
    titleInput.value = '';
    bodyInput.value = '';
    errorMessage.textContent = '';
    $('.composer-title').textContent =
      kind === 'recommendation' ? 'New recommendation' : 'New comment';
    composer.classList.add('open');
  }

  function beginSelection(mode) {
    if (!titleInput.value.trim() || !bodyInput.value.trim()) {
      errorMessage.textContent = 'Add a title and details before choosing a location.';
      return;
    }
    selectionMode = mode;
    pointerStart = null;
    selectionBox.classList.remove('active');
    errorMessage.textContent =
      mode === 'pin'
        ? 'Click the page where this item belongs.'
        : 'Drag across the page area you want to highlight.';
  }

  function updateSelectionBox(x, y) {
    if (!pointerStart) return;
    const left = Math.min(pointerStart.x, x);
    const top = Math.min(pointerStart.y, y);
    setDynamicRule(
      '[data-portal-feedback-selection-position="true"]',
      `left: ${left}px; top: ${top}px; width: ${Math.abs(x - pointerStart.x)}px; height: ${Math.abs(y - pointerStart.y)}px;`
    );
    selectionBox.classList.add('active');
  }

  function finishSelection(startX, startY, endX, endY) {
    const centerX = (startX + endX) / 2;
    const centerY = (startY + endY) / 2;
    const anchor = chooseAnchor(centerX, centerY);
    selectedLocation = locateGeometry(anchor, startX, startY, endX, endY);
    selectionMode = null;
    pointerStart = null;
    selectionBox.classList.remove('active');
    saveButton.disabled = false;
    errorMessage.textContent = 'Location selected. Save to post this feedback.';
  }

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!selectionMode || event.composedPath().includes(host)) return;
      event.preventDefault();
      event.stopPropagation();
      if (selectionMode === 'pin') {
        finishSelection(event.clientX, event.clientY, event.clientX, event.clientY);
      } else {
        pointerStart = { x: event.clientX, y: event.clientY };
        updateSelectionBox(event.clientX, event.clientY);
      }
    },
    true
  );
  document.addEventListener(
    'pointermove',
    (event) => {
      if (selectionMode === 'area' && pointerStart)
        updateSelectionBox(event.clientX, event.clientY);
    },
    true
  );
  document.addEventListener(
    'pointerup',
    (event) => {
      if (selectionMode === 'area' && pointerStart) {
        finishSelection(pointerStart.x, pointerStart.y, event.clientX, event.clientY);
      }
    },
    true
  );

  $('.toggle-list').addEventListener('click', () => listSection.classList.toggle('open'));
  $('.close-list').addEventListener('click', () => listSection.classList.remove('open'));
  $('.new-comment').addEventListener('click', () => startComposer('comment'));
  $('.new-recommendation').addEventListener('click', () => startComposer('recommendation'));
  $('.pin-mode').addEventListener('click', () => beginSelection('pin'));
  $('.area-mode').addEventListener('click', () => beginSelection('area'));
  $('.cancel').addEventListener('click', () => {
    composer.classList.remove('open');
    selectionMode = null;
    selectionBox.classList.remove('active');
  });
  filter.addEventListener('change', renderList);
  saveButton.addEventListener('click', async () => {
    if (!selectedLocation) return;
    saveButton.disabled = true;
    errorMessage.textContent = 'Saving feedback…';
    try {
      await request('POST', {
        action: 'create',
        kind: activeKind,
        title: titleInput.value.trim(),
        body: bodyInput.value.trim(),
        ...selectedLocation,
      });
      composer.classList.remove('open');
      await refreshItems();
      listSection.classList.add('open');
      errorMessage.textContent = '';
    } catch (error) {
      showError(error);
      saveButton.disabled = false;
    }
  });

  $('.exit').addEventListener('click', () => {
    try {
      sessionStorage.removeItem(sessionKey);
    } catch {
      // The access token still expires server-side if storage is unavailable.
    }
    host.remove();
  });

  const savedPosition = (() => {
    try {
      return JSON.parse(localStorage.getItem(`${sessionKey}:position`) || 'null');
    } catch {
      return null;
    }
  })();
  if (savedPosition && Number.isFinite(savedPosition.left) && Number.isFinite(savedPosition.top)) {
    positionDock(
      Math.max(0, Math.min(window.innerWidth - 40, savedPosition.left)),
      Math.max(0, Math.min(window.innerHeight - 40, savedPosition.top))
    );
  }
  let dragState = null;
  $('.drag').addEventListener('pointerdown', (event) => {
    if (event.target instanceof HTMLButtonElement) return;
    const rect = dock.getBoundingClientRect();
    dragState = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    $('.drag').setPointerCapture(event.pointerId);
  });
  $('.drag').addEventListener('pointermove', (event) => {
    if (!dragState) return;
    const left = Math.max(
      0,
      Math.min(window.innerWidth - dock.offsetWidth, event.clientX - dragState.x)
    );
    const top = Math.max(0, Math.min(window.innerHeight - 48, event.clientY - dragState.y));
    positionDock(left, top);
  });
  $('.drag').addEventListener('pointerup', () => {
    if (!dragState) return;
    dragState = null;
    try {
      const rect = dock.getBoundingClientRect();
      localStorage.setItem(
        `${sessionKey}:position`,
        JSON.stringify({ left: rect.left, top: rect.top })
      );
    } catch {
      // Position persistence is optional; the panel remains movable for this session.
    }
  });

  request('GET')
    .then((result) => {
      actorRole = result.role;
      if (result.website.id !== configuredWebsiteId)
        throw new Error('This feedback session was opened for a different connected website.');
      items = result.items;
      $('.site-title').textContent = `${result.website.name} · feedback`;
      $('.new-recommendation').hidden = actorRole !== 'admin';
      $('.toggle-list').textContent = `Feedback (${items.length})`;
      renderList();
      renderMarkers();
      window.addEventListener('scroll', renderMarkers, { passive: true });
      window.addEventListener('resize', () => {
        if (dock.classList.contains('moved')) {
          const rect = dock.getBoundingClientRect();
          const left = Math.max(0, Math.min(window.innerWidth - dock.offsetWidth, rect.left));
          const top = Math.max(0, Math.min(window.innerHeight - 48, rect.top));
          positionDock(left, top);
        }
        renderMarkers();
      });
      window.addEventListener('popstate', () => refreshItems().catch(showError));
      window.addEventListener('hashchange', () => refreshItems().catch(showError));
      document.addEventListener(
        'click',
        (event) => {
          const link = event.composedPath().find((element) => element instanceof HTMLAnchorElement);
          if (!(link instanceof HTMLAnchorElement) || link.target === '_blank') return;
          const destination = new URL(link.href, window.location.href);
          if (destination.origin !== window.location.origin) return;
          const previousPage = currentPageKey();
          window.setTimeout(() => {
            if (host.isConnected && currentPageKey() !== previousPage)
              refreshItems().catch(showError);
          }, 300);
        },
        true
      );
    })
    .catch((error) => {
      host.remove();
      try {
        sessionStorage.removeItem(sessionKey);
      } catch {
        // Expired access is also enforced server-side.
      }
      console.error('Portal feedback session could not be started.', error);
    });
})();
