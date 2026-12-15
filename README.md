# Hviezdna noc naživo, verzia 2

Webová appka, ktorá obraz z kamery, fotku alebo video prekresľuje naživo Van Goghovými ťahmi. Rozozná oblohu, stromy, trávu,
domy, okná, ľudí či autá a každé maľuje inak. K tomu hrá tichá hudba. Všetko beží v prehliadači, obraz sa nikam neposiela.
Bez servera, kľúčov a cudzích adries.

## Zostavenie a nasadenie

```
python3 tools/build.py      # vytvorí dist/ a skontroluje veľkosti
```

Obsah priečinka `dist/` (aj so súborom `.nojekyll`) nahraj do repozitára `hviezdna-noc` a zapni GitHub Pages (Settings, Pages,
Deploy from a branch). Kamera funguje len cez https, to Pages má. Nová verzia sa ľuďom ukáže pri najbližšom načítaní; model a
hudba sa sťahujú znova, len ak sa naozaj zmenili. Po prvom použití appka funguje aj bez signálu.

Skúšanie na počítači: `python3 tools/serve.py 8200` a otvor `http://127.0.0.1:8200/`.

## Nový štýl

V `web/js/styles/vangogh.js` pridaj do `STYLES` ďalší záznam v rovnakom tvare ako `vanGogh`: `layers` (vrstvy ťahov), `impasto`,
`outline`, `aerial` a pre každú z 13 kategórií palety `day`, `night`, `alt` (päť farieb od tieňa po svetlo), smer `dir`, dĺžku `len` a
hrúbku `wid`. Použije sa ako `DEFAULT_STYLE` alebo za behu cez `engine.setStyle(...)`. Engine sa pritom nemení.

## Testy

- `python3 tests/app/shell.py` ovládanie, chýbajúce a pokazené moduly, chod bez siete, výmena verzie (s náhradami modulov)
- `python3 tests/app/run.py` celá appka z `dist/` (dá sa spustiť aj len časť: `run.py 1 2 9`)

## Čo treba overiť na iPhone

1. Stránka prežije štart rozpoznávania scény (iOS 18 aj 26). Hláška hore dôjde do konca a zmizne. Rýchlosť ukáže adresa s `?segdebug=1`.
2. Plynulosť naživo aj pri nahrávaní a či telefón po 60 s nahrávania veľmi nehreje.
3. Pri prvom ťuknutí sa telefón opýta na pohyb. Mesiac a hviezdy ostávajú pri otáčaní na mieste, horizont a svetlo na farbe sa riadia náklonom, na výšku aj na šírku.
4. Hudbu počuť aj pri stíšenom zvonení, neseká, prežije telefonát a je v uloženom videu.
5. „Uložiť do Fotiek“: fotka JPEG aj video (MP4 na iOS 26, MOV na iOS 18) skončia vo Fotkách a video tam hrá so zvukom.
6. Kamera dáva naozaj 1920 x 1080, fotka je ostrá aj pri 100 % priblížení, farby sedia cez deň, za súmraku aj v noci.
7. Okná a dvere na skutočných domoch sa čítajú správne a celé to pôsobí, akoby si stál v obraze.

## Licencie

- Model rozpoznávania scény PP-MobileSeg (PaddlePaddle): Apache-2.0
- onnxruntime-web (Microsoft): MIT, text v `web/vendor/ort/LICENSE`
- mediabunny: MPL-2.0, nezmenený súbor, text v `web/vendor/mediabunny/LICENSE`
- Písmo Yeseva One: SIL Open Font License 1.1
- Kód, scéna na úvod a hudba sú vlastné

## Dve verzie

- Verzia 2: https://filipkrupa.github.io/hviezdna-noc/
- Verzia 1: https://filipkrupa.github.io/hviezdna-noc/v1/ (zdroj v priečinku `v1/`)
