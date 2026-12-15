# Hviezdna noc naživo

Živý obraz z kamery prekresľovaný ťahmi štetca v štýle Van Goghovej Hviezdnej noci.
Bez knižníc, servera a kľúčov. Kamera vyžaduje https.

## Nasadenie zadarmo (Cloudflare Pages)

1. dash.cloudflare.com → Workers & Pages → Create application → Get started → Drag and drop your files
2. Zadaj názov projektu a potiahni tam zip `hviezdna-noc-web.zip`
3. Deploy site. Adresa bude `nazov-projektu.pages.dev`

Vlastná doména: v projekte záložka Custom domains → Set up a domain. Certifikát https sa vytvorí sám.

Ak chceš nasadzovať cez GitHub, založ projekt rovno cez Git. Nahrávaný projekt sa na Git neskôr prepnúť nedá.

## Súbory

- `index.html` – celá appka (vzhľad, engine, ovládanie)
- `manifest.webmanifest`, `sw.js`, `icon-*.png` – pridanie na plochu a chod bez signálu
- `og.jpg` – náhľad pri zdieľaní odkazu. Po nasadení zmeň v `index.html` `og.jpg` na celú adresu, napr. `https://tvojadomena.sk/og.jpg`
- `_headers` – hlavičky pre Cloudflare a Netlify

## Nový štýl

V `index.html` je objekt `STYLES`. Skopíruj `hviezdnaNoc`, zmeň farby a ťahy a prepni riadok `const S=`.

- `cool`, `warm`, `green` – päť odtieňov od tieňa po svetlo pre chladné, teplé a zelené miesta
- `night` – ako veľmi sa hladké plochy menia na nočnú oblohu (0 = vôbec)
- `outline` – sila tmavých kontúr
- `impasto` – hrúbka farby
- `layers` – vrstvy ťahov: dĺžka, šírka, počet

## Ako to maľuje

1. Z obrazu sa zistí smer hrán (štruktúrny tenzor) a pokojné plochy
2. Do pokojných plôch sa vložia víry, hviezdy a mesiac, okolo skutočných svetiel vzniknú žiary
3. Tisíce zakrivených ťahov v štyroch vrstvách si berú farbu zo scény a prekladajú ju do palety
4. Z výšky farby sa vypočíta nasvietenie reliéfu
5. Pohyb kamery sa sleduje, aby ťahy držali na scéne
