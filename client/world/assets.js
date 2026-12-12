// Loads every Blender-built asset. Each one is optional: a missing/broken file yields null and a
// single console warning so the rest of the game still runs.
//
// Animation packs (ANIM §11, X-CLI-1): anims.json and anims_core.glb load with the player, before the
// lobby closes. anims_ext.glb is fetched later through loadExtPack() (main.js decides when: medium/
// high before tip-off, low at tip-off, Lite 15 s after tip-off). Without anims.json the Motion Deck
// runs on player.glb's v2 clips through its alias table, and no pack is requested.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { warnOnce } from './util.js';

const loader = new GLTFLoader();

function loadGLB(name, file = `${name}.glb`) {
  return new Promise((resolve) => {
    loader.load(`/models/${file}`, resolve, undefined, (err) => {
      warnOnce('asset:' + name, `models/${file} failed to load — continuing without it`, err?.message || err);
      resolve(null);
    });
  });
}

async function loadJSON(name, valid, opts) {
  try {
    const r = await fetch(`/models/${name}`, opts);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const why = valid(j);
    if (why) throw new Error(why);
    return j;
  } catch (err) {
    warnOnce('asset:' + name, `models/${name} failed to load — continuing without it`, err?.message || err);
    return null;
  }
}

const isArray = (j) => (Array.isArray(j) ? null : 'not an array');
const isAnimMeta = (j) => (j && typeof j === 'object' && j.clips && typeof j.clips === 'object' ? null : 'no clips table');
// Pack file names come from anims.json (packs.core / packs.ext); only plain names under /models/.
const packFile = (meta, key) => {
  const f = meta && meta.packs && meta.packs[key];
  return typeof f === 'string' && /^[\w.-]+\.glb$/.test(f) ? f : `anims_${key}.glb`;
};

async function loadAnimCore() {
  const anims = await loadJSON('anims.json', isAnimMeta, { cache: 'no-cache' });
  if (!anims) return { anims: null, animsCore: null };
  const animsCore = await loadGLB('anims_core', packFile(anims, 'core'));
  return { anims, animsCore };
}

export async function loadAssets(onProgress) {
  const jobs = {
    player: loadGLB('player'),
    playerLod: loadGLB('player_lod'),
    animPacks: loadAnimCore(),
    court: loadGLB('court'),
    arena: loadGLB('arena'),
    crowd: loadGLB('crowd'),
    spots: loadJSON('crowd_spots.json', isArray),
    hoop: loadGLB('hoop'),
    ball: loadGLB('ball'),
  };
  const keys = Object.keys(jobs);
  let done = 0;
  const out = {};
  await Promise.all(keys.map(async (k) => {
    out[k] = await jobs[k];
    done++;
    if (onProgress) onProgress(done / keys.length, k);
  }));
  out.anims = out.animPacks.anims;
  out.animsCore = out.animPacks.animsCore;
  delete out.animPacks;
  return out;
}

// anims_ext.glb, once per page. lowPriority (Lite) asks the browser to fetch it behind everything else.
let extPromise = null;
export function loadExtPack(meta, lowPriority = false) {
  if (!meta) return Promise.resolve(null);
  if (extPromise) return extPromise;
  const file = packFile(meta, 'ext');
  extPromise = (async () => {
    try {
      const r = await fetch(`/models/${file}`, lowPriority ? { priority: 'low' } : {});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = await r.arrayBuffer();
      return await new Promise((resolve, reject) => loader.parse(buf, '/models/', resolve, reject));
    } catch (err) {
      warnOnce('asset:anims_ext', `models/${file} failed to load — continuing with the core pack`, err?.message || err);
      return null;
    }
  })();
  return extPromise;
}
