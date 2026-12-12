// Device detection → recommended graphics preset ('lite' | 'low' | 'medium' | 'high').
// Signals: ChromeOS platform, GPU renderer string, RAM (navigator.deviceMemory, capped at 8 by
// Chrome), CPU threads. The frame-rate watchdog in gfx.js still steps quality down if the guess
// was too optimistic, so this only has to land in the right neighbourhood.
//
// Testing overrides (URL): ?chromebook  → pretend to be a Chromebook; ?gfx=lite|low|medium|high.

// Software rasterisers, phone/ARM-Chromebook GPUs and older Intel iGPUs (Celeron/Pentium, "HD
// Graphics", UHD 6xx and the Mesa/ChromeOS codenames of those parts: JSL, GLK, CML, APL, KBL, ADL-N...).
// "(?<!u)hd graphics" keeps current "UHD Graphics" parts (UHD 7xx desktop, Tiger Lake UHD) out.
const WEAK_GPU = /swiftshader|llvmpipe|softpipe|software|basic render|mali|powervr|img |adreno|vivante|videocore|(?<!u)hd graphics|uhd graphics( 6\d\d|\s*\((jsl|glk|cml|apl|kbl|cfl|whl|ehl)\b)|\(adl-n\)|celeron|pentium|gemini ?lake|jasper ?lake|apollo ?lake|mediatek|immortalis/i;
// Weak-pattern exceptions: Snapdragon X laptops (Adreno X1-xx) are mid-range, not phone-class.
const NOT_WEAK_GPU = /adreno.*\bx\d/i;
// Discrete GPUs, Apple Silicon, recent Intel Iris Xe / Arc, Radeon 680M-class iGPUs. On ChromeOS
// the ANGLE-over-Mesa strings drop the "Iris" brand ("Mesa Intel(R) Xe Graphics (TGL GT2)",
// "Mesa Intel(R) Graphics (ADL GT2)"), so match those codenames too (but not ADL-N, the N100/N200 parts).
const STRONG_GPU = /nvidia|geforce|quadro|rtx|gtx|radeon (rx|pro|\d{3}m)|apple m\d|apple gpu|iris\(r\) xe|iris xe|\bxe graphics|\((tgl|adl|rpl|mtl)[ -]?gt2\)|intel\(r\) graphics \((adl|rpl|mtl)(?!-n)|intel\(r\) arc|intel arc/i;
// Strong-pattern exceptions: Ryzen "Radeon RX Vega 3..11" iGPUs (RX Vega 56/64 stay strong).
const NOT_STRONG_GPU = /vega ([1-9]|1[01])\b/i;

export function classifyGpu(gpu) {
  const weak = WEAK_GPU.test(gpu) && !NOT_WEAK_GPU.test(gpu);
  const strong = !weak && STRONG_GPU.test(gpu) && !NOT_STRONG_GPU.test(gpu);
  return { weak, strong };
}

function gpuString(renderer) {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
  } catch {
    return '';
  }
}

export function isChromeOS(nav = navigator) {
  const platform = nav.userAgentData?.platform || '';
  return /chrome ?os/i.test(platform) || /\bCrOS\b/.test(nav.userAgent || '');
}

export function detectDevice(renderer, params = new URLSearchParams(location.search)) {
  const nav = navigator;
  const chromeOS = params.has('chromebook') || isChromeOS(nav);
  const gpu = gpuString(renderer);
  const mem = Number(nav.deviceMemory) || null;          // GB, null on Safari/Firefox
  const cores = Number(nav.hardwareConcurrency) || null;
  const { weak: weakGpu, strong: strongGpu } = classifyGpu(gpu);
  const reasons = [];
  let preset;

  if (chromeOS) {
    // Even good Chromebooks are iGPU-bound at laptop resolutions: start light, allow 'low'
    // only for the top tier (Iris Xe-class GPU with 8 GB+ and 8+ threads).
    preset = strongGpu && (mem || 0) >= 8 && (cores || 0) >= 8 ? 'low' : 'lite';
    reasons.push('Chromebook');
  } else if (weakGpu || (mem && mem <= 2) || (cores && cores <= 2)) {
    preset = 'lite';
    reasons.push(weakGpu ? 'weak GPU' : 'low memory/CPU');
  } else if ((mem && mem <= 4) || (cores && cores <= 4)) {
    preset = strongGpu ? 'medium' : 'low';
    reasons.push('modest hardware');
  } else if (strongGpu) {
    preset = 'high';
    reasons.push('fast GPU');
  } else {
    preset = 'medium';
    reasons.push('integrated GPU');
  }
  return { chromeOS, gpu, mem, cores, weakGpu, strongGpu, preset, reason: reasons.join(', ') };
}
