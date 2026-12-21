(() => {
  const ui = globalThis.RealtyReading;
  let page = location.href;
  let dismissed = false;
  let container;
  let signature;
  let main;
  let expanded = false;
  let timer;

  function remove() {
    container?.remove();
    container = undefined;
    expanded = false;
    signature = undefined;
  }

  function update() {
    if (location.href !== page) {
      page = location.href;
      dismissed = false;
      remove();
    }
    if (dismissed || document.hidden) return;
    if (/\/(?:auth|login|account|private|messages|inbox|settings|checkout|profile)(?:[/.]|$)/i.test(location.pathname)) {
      remove();
      return;
    }
    const data = ui.read();
    if (data.rental || !data.rawPriceAmount || !data.areaSqm) {
      remove();
      return;
    }
    const next = JSON.stringify(data);
    if (container?.isConnected && signature === next) return;
    remove();
    signature = next;
    container = document.createElement('div');
    container.id = 'peycheff-xray-host';
    const shadow = container.attachShadow({ mode: 'closed' });
    main = ui.mount(shadow);
    for (const [name, value] of Object.entries({
      position: 'fixed', bottom: 'max(14px, env(safe-area-inset-bottom))',
      left: '14px', 'z-index': '2147483000', 'max-width': 'calc(100vw - 28px)',
      contain: 'layout style',
    })) container.style.setProperty(name, value, 'important');
    document.documentElement.append(container);

    function close(refocus = true) {
      expanded = false;
      const inspect = ui.badge(main, data, () => {
        expanded = true;
        ui.showFacts(main, data, close);
      }, () => { dismissed = true; remove(); });
      if (refocus) inspect.focus({ preventScroll: true });
    }
    shadow.addEventListener('keydown', event => {
      if (expanded && event.isTrusted && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    });
    close(false);
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(update, 360);
  }
  // Remove a stale figure immediately on History API navigation. Observe
  // only page changes, never the isolated surface or its own render.
  window.navigation?.addEventListener('currententrychange', () => { remove(); schedule(); });
  addEventListener('pageshow', schedule);
  document.addEventListener('visibilitychange', schedule);
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  update();
})();
