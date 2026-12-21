export const fixtures = [
  {
    id: 'imot-bg',
    portal: 'imot.bg',
    url: 'https://www.imot.bg/pcgi/imot.cgi?act=5&adv=1a1728394051',
    teardownUrl: 'https://www.imot.bg/pcgi/imot.cgi?act=3&slink=search-results',
    html: `<!doctype html>
<html lang="bg">
<head>
  <meta charset="utf-8">
  <title>Продава 3-СТАЕН, град София, Лозенец, 361 828 лв. | imot.bg</title>
</head>
<body>
  <main id="app">
    <h1>Продава 3-СТАЕН апартамент, град София, Лозенец</h1>
    <div class="price-box">361 828 лв.</div>
    <div class="area-size">82 кв.м</div>
    <p>qa@example.invalid. Сградата е въведена в експлоатация с Акт 16 и поддържани общи части.</p>
  </main>
</body>
</html>`
  },
  {
    id: 'spitogatos-gr',
    portal: 'spitogatos.gr',
    searchUrl: 'https://www.spitogatos.gr/en/for_sale-homes/athens',
    url: 'https://www.spitogatos.gr/en/property/112948573',
    secondUrl: 'https://www.spitogatos.gr/en/property/112999999',
    searchHtml: `<!doctype html><html lang="el"><head><meta charset="utf-8"><title>Spitogatos Search Results, Athens</title></head><body><main id="app"><h1>Browse properties in Athens</h1><p>Select a listing card to inspect details.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Apartment, 88 τ.μ. in Kolonaki, Athens</h1>
      <div class="price">245.000 €</div>
      <div class="specs">Area: 88 τ.μ. | Registry: ΗΤΚ ready (Electronic Building ID)</div>
      <p>Renovated bright residence in Athens Kolonaki with completed ΗΤΚ ready for notary transfer.</p>
    `,
    secondListingInnerHtml: `
      <h1>Apartment, 95 τ.μ. in Glyfada, Athens</h1>
      <div class="price">310.000 €</div>
      <div class="specs">Area: 95 τ.μ.</div>
      <p>Spacious apartment in Glyfada with αυθαίρετα semi-open balcony enclosure requiring legalization.</p>
    `
  },
  {
    id: 'idealista-com',
    portal: 'idealista.com',
    searchUrl: 'https://www.idealista.com/venta-viviendas/madrid-madrid/',
    url: 'https://www.idealista.com/inmueble/104829311/',
    searchHtml: `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Idealista, Viviendas en Madrid</title></head><body><main id="app"><h1>Resultados en Madrid</h1><p>Selecciona un anuncio.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Piso en venta en Salamanca, Madrid</h1>
      <div class="price">420.000 €</div>
      <div class="specs">92 m², Planta 3ª</div>
      <p>Nota Simple disponible. Atención: vivienda ocupada sin posesión (okupas), sin visitas interiores.</p>
    `
  },
  {
    id: 'seloger-com',
    portal: 'seloger.com',
    searchUrl: 'https://www.seloger.com/list.htm?projects=2&places=AD08FR31096',
    url: 'https://www.seloger.com/annonces/achat/appartement/paris-11eme-75/219481023.htm',
    searchHtml: `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>SeLoger, Achat Paris</title></head><body><main id="app"><h1>Recherche Paris</h1><p>Choisissez une annonce.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Appartement 3 pièces 64 m², Paris 11ème</h1>
      <div class="price">590 000 €</div>
      <div class="specs">Surface : 64 m² | DPE : F (Passoire thermique)</div>
      <p>Bel appartement haussmannien proche Marais. Classe énergie : F, travaux d'isolation à prévoir.</p>
    `
  },
  {
    id:'immobiliare-it',
    portal:'immobiliare.it',
    searchUrl:'https://www.immobiliare.it/vendita-case/milano/',
    url:'https://www.immobiliare.it/annunci/109999977/',
    searchHtml:'<!doctype html><html lang="it"><head><meta charset="utf-8"><title>Milano</title></head><body><main id="app"><h1>Vendita case</h1></main></body></html>',
    listingInnerHtml:'<h1>Appartamento, Milano, Duomo</h1><div class="price">€ 650.000</div><div>60 m²</div>'
  },
  {
    id: 'rightmove-co-uk',
    portal: 'rightmove.co.uk',
    searchUrl: 'https://www.rightmove.co.uk/property-for-sale/London.html',
    url: 'https://www.rightmove.co.uk/properties/148293011',
    searchHtml: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rightmove, Properties in London</title></head><body><main id="app"><h1>Properties for sale in London</h1><p>Pick a property to view details.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>2 bedroom flat for sale in Canary Wharf, London E14</h1>
      <div class="price">£485,000</div>
      <div class="specs">820 sq ft, Leasehold (82 years remaining)</div>
      <p>Modern riverside flat in London E14. Tenure: Leasehold with annual service charge and ground rent.</p>
    `
  },
  {
    id: '4zida-rs',
    portal: '4zida.rs',
    searchUrl: 'https://www.4zida.rs/prodaja-stanova/beograd',
    url: 'https://www.4zida.rs/prodaja-stanova/beograd/vracar/65a1b2c3d4e5',
    searchHtml: `<!doctype html><html lang="sr"><head><meta charset="utf-8"><title>4zida, Prodaja stanova Beograd</title></head><body><main id="app"><h1>Pretraga stanova Beograd</h1><p>Izaberite oglas.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Trosoban stan, Beograd, Vračar, 76 m²</h1>
      <div class="price">24.591.000 RSD</div>
      <p>Stan na Vračaru, Beograd, površina 76 m². Napomena: neuknjiženo, predato za ozakonjenje.</p>
    `
  }
];
