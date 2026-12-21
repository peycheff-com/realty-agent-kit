(async () => {
  const root = document.querySelector('main');
  const lang = navigator.language.startsWith('ru') ? 'ru' : 'en';
  document.documentElement.lang = lang;
  try {
    const [active] = await chrome.tabs.query({ currentWindow: true, active: true });
    const url = new URL(active.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname === 'realty.peycheff.com') {
      throw new Error('Open a public property page.');
    }
    const target = { tabId: active.id };
    // Access to an additional portal lasts for the active tab only.
    await chrome.scripting.executeScript({ target, files: ['lib/parser.js', 'lib/area-names.js', 'lib/areas.js', 'lib/reading.js'] });
    const [reply] = await chrome.scripting.executeScript({ target, func: () => globalThis.RealtyReading.read() });
    if (!reply?.result) throw new Error('No property details.');
    const shadow = root.attachShadow({ mode: 'closed' });
    globalThis.RealtyReading.showFacts(globalThis.RealtyReading.mount(shadow), reply.result);
  } catch {
    root.className = 'message';
    root.textContent = lang === 'ru' ? 'Откройте объявление о продаже квартиры.' : 'Open an apartment listing.';
    const home = document.createElement('a');
    home.href = 'https://realty.peycheff.com/' + lang + '/';
    home.target = '_blank';
    home.rel = 'noopener noreferrer';
    home.textContent = 'Peycheff Realty';
    const ari = document.createElement('a');
    ari.href = 'https://realty.peycheff.com/' + lang + '/principal/';
    ari.target = '_blank';
    ari.rel = 'noopener noreferrer';
    ari.className = 'secondary';
    ari.textContent = lang === 'ru' ? 'Спросить Ари (личный канал)' : 'Ask Ari (Back-Channel)';
    root.append(home, ari);
  }
})();
