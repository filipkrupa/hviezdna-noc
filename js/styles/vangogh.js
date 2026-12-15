// Van Gogh style table. A style is pure data: the engine packs `cats` into a palette texture and two vec4[13] tables,
// so a second style is a second entry in STYLES and needs no engine change. Schema: CONTRACT.md 5.3.
// Ramps run dark -> light (5 stops). `alt` is blended in by the scene cue named in `altCue`.
import { DIR } from '../contract.js';
const r = s => s.split(' ').map(h => '#' + h);
const cat = (day, night, alt, altCue, dir, len, wid, keepHue, outline, relief, move, maxLayer) =>
  ({ day: r(day), night: r(night), alt: r(alt || day), altCue, dir, len, wid, keepHue, outline, relief, move, maxLayer });

export const STYLES = {
  vanGogh: {
    name: 'Van Gogh',
    // stroke half-width / length in view units, n = strokes per unit of view area
    layers: [{ len: .125, wid: .0240, n: 1500 }, { len: .074, wid: .0125, n: 5200 }, { len: .036, wid: .0066, n: 9500 }, { len: .022, wid: .0042, n: 13000 }],
    impasto: .75, outline: .5, aerial: .3, farTint: '#8fa6cf',
    cats: {
      // Wheatfield with Cypresses by day, The Starry Night by night
      SKY: cat('16306b 2757a6 3f86c9 7fc0d8 d9efe6', '0a0f2e 1a2f74 2c60b0 7cb4cc eaeecb', '5a2f5c b0503c e8873a f6c04a fdeeb0', 'warm', DIR.SKY, 1.7, 1.3, .05, 0, 1, 1, 2),
      CLOUD: cat('55648f 8794c2 b3bfdb dfe5e4 f9f4e2', '16245c 2c4f9c 5f93c4 a9cfd6 f1f0c8', '6a3a5c c0604a ee9a52 f8cf7a fff0c4', 'warm', DIR.CURL, 1.5, 1.5, .1, 0, 1.3, .8, 2),
      // Cypresses, Olive Trees
      TREE: cat('0b1d16 153b2a 2f6a3a 6f9a3c c9d26a', '04100f 0b241f 16413a 2f6a57 7fae86', '1f2f2a 3f5a47 7c9a78 b8c9a0 e6ecc8', 'bright', DIR.FLAME, 1, .9, .15, .6, 1.2, .7, 3),
      GRASS: cat('17361d 2f6b2b 5c9e33 a8c93f e8ec8a', '07201c 12403a 1f6a55 4f9a6a a8cf8c', '6b4a12 b07a18 e0a81f f4cf3d fdf0a0', 'warm', DIR.BLADE, .45, .8, .1, .2, 1, .8, 3),
      EARTH: cat('3a2416 7a4a22 b9803a dcae62 f3dfa6', '0d1230 22306a 3c5596 6f8fb8 b9cfd0', '27264f 4a4f8c 7a86b8 aab6cf dfe6e0', 'none', DIR.LEVEL, .9, 1, .2, .3, 1, 0, 3),
      ROAD: cat('2c2a4a 5d5a80 9a8db0 cdb3bd ecdcd6', '0b1034 1f2a6a 3f4f9c 7d7db4 bfa39c', '5a3a34 a0704a cf9f72 e4c09a f4e0c4', 'warm', DIR.LEVEL, .7, 1.1, .15, .5, .8, 0, 2),
      // The Yellow House, The Church at Auvers
      BUILDING: cat('3b2b4f 8a5a3a d49a3c f2cf62 fbf1c0', '0a0f2e 1c2a5e 34508c 5f7fae aebfca', '1f2f66 4a68ac 8fa9d0 cfdbe0 f6f3e2', 'bright', DIR.PLUMB, .85, 1, .7, .9, 1, 0, 3),
      WINDOW: cat('0a1226 12264a 1f4a6a 4f8a94 cfe6d8', '7a3a10 c9701a f2a81f fcd648 fff6b8', '', 'none', DIR.PLUMB, .5, .7, .1, 1, .9, 0, 3),
      DOOR: cat('0f2418 1d4a36 2f7a55 6fae7a d0e2b0', '06101c 10263a 1c4450 3f6f6a 8fb09a', '2a160c 5a3018 8f5a2a c08a4a e8c890', 'warm', DIR.PLUMB, .55, .7, .3, 1, 1, 0, 3),
      PERSON: cat('2a1c3a 7a4630 c98a52 edc48c fbeed0', '0d1230 2f2f5a 6a5a7a b08f8a ecd9b0', '', 'none', DIR.TENSOR, .5, .6, .75, .6, 1, 0, 3),
      VEHICLE: cat('141a33 3a4a6a 7f93a8 c9d3d0 f7f4e6', '0a0f2e 1f2a5a 4a5a8a 8f9fb8 e6e2c8', '', 'none', DIR.TENSOR, .6, .7, .85, .8, 1.1, 0, 3),
      WATER: cat('0c2a4a 17558a 2f8fb8 7fcfd0 e2f4e0', '050a26 0f1f5c 1f4a94 3f86b0 f4d35a', '', 'none', DIR.LEVEL, .6, .8, .15, .2, .9, 1, 3),
      OTHER: cat('0a0f2e 1a2f74 2c60b0 7cb4cc eaeecb', '0a0f2e 1a2f74 2c60b0 7cb4cc eaeecb', '1d1424 6b3b28 c27c2e f0bd42 fcf0ba', 'warm', DIR.TENSOR, 1, 1, .5, .5, 1, 0, 3),
    },
  },
};
export const DEFAULT_STYLE = STYLES.vanGogh;
