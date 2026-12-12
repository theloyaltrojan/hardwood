// HTML builders for the big overlays: box score, end-of-game summary, pregame intro.
// All dynamic strings go through esc().
import { esc, crestHTML, teamVars, fmtMin, fmtClock, heightStr, pct, periodName } from './util.js';

// stats array layout: [pts,reb,ast,stl,blk,fgm,fga,tpm,tpa,ftm,fta,pf,min,tov] (tov from v3)
export const ST = { pts: 0, reb: 1, ast: 2, stl: 3, blk: 4, fgm: 5, fga: 6, tpm: 7, tpa: 8, ftm: 9, fta: 10, pf: 11, min: 12, tov: 13 };
const ZERO = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

export function statsOf(stats, id) {
  const a = stats && stats[id];
  return Array.isArray(a) ? a : ZERO;
}

// v3 keys stats by pid (bench included); v2 by body id. A roster entry is looked up by pid first.
export function statsFor(stats, p) {
  if (!p) return ZERO;
  if (p.pid != null && stats && Array.isArray(stats[p.pid])) return stats[p.pid];
  return statsOf(stats, p.id);
}

export function gameScore(a) {
  return a[ST.pts] + 0.4 * a[ST.fgm] - 0.7 * a[ST.fga] - 0.4 * (a[ST.fta] - a[ST.ftm]) +
    0.7 * a[ST.reb] + 0.7 * a[ST.ast] + a[ST.stl] + 0.7 * a[ST.blk] - 0.4 * a[ST.pf];
}

export function playerOfGame(players, stats, winnerSide) {
  let best = null, bestScore = -1e9;
  for (const p of players) {
    const a = statsFor(stats, p);
    const g = gameScore(a) + (p.side === winnerSide ? 2.5 : 0);
    if (g > bestScore) { bestScore = g; best = p; }
  }
  return best;
}

// "18 PTS · 6 REB · 4 AST" with the most notable non-zero categories.
export function statLine(a, max = 3) {
  const parts = [[a[ST.pts], 'PTS', 99]];
  const extra = [[a[ST.reb], 'REB'], [a[ST.ast], 'AST'], [a[ST.stl], 'STL'], [a[ST.blk], 'BLK']]
    .filter((x) => x[0] > 0).sort((x, y) => y[0] - x[0]);
  for (const x of extra) if (parts.length < max) parts.push(x);
  return parts.map((x) => `${x[0]} ${x[1]}`).join(' · ');
}

const COLS = [
  ['PTS', (a) => a[ST.pts], ST.pts],
  ['REB', (a) => a[ST.reb], ST.reb],
  ['AST', (a) => a[ST.ast], ST.ast],
  ['STL', (a) => a[ST.stl], ST.stl],
  ['BLK', (a) => a[ST.blk], ST.blk],
  ['FG', (a) => `${a[ST.fgm]}-${a[ST.fga]}`],
  ['3P', (a) => `${a[ST.tpm]}-${a[ST.tpa]}`],
  ['FT', (a) => `${a[ST.ftm]}-${a[ST.fta]}`],
  ['TOV', (a) => (a.length > ST.tov ? a[ST.tov] : '–')],
  ['PF', (a) => a[ST.pf]],
  ['MIN', (a) => fmtMin(a[ST.min])],
];

const PAD_ICON = '<svg class="pad" viewBox="0 0 20 12" aria-hidden="true"><path d="M5 1h10a4.5 4.5 0 0 1 4.3 5.8l-1 3.2a2 2 0 0 1-3.4.7L12.6 8H7.4l-2.3 2.7a2 2 0 0 1-3.4-.7l-1-3.2A4.5 4.5 0 0 1 5 1z"/></svg>';
export { PAD_ICON };

function seatMarks(p, meId) {
  let b = '';
  if (p.id === meId) b += '<em class="b-me">YOU</em>';
  else if (p.ctrl) b += `<em class="b-ctrl">${PAD_ICON}</em>`;
  return b;
}

// Play-by-play rows (newest first). Entry: {q, c, side, text, tag}.
export function pbpHTML(list, teamFor, quarters = 4) {
  if (!list || !list.length) return '<div class="pbp-empty">No plays yet</div>';
  return `<ol class="pbp">${list.slice().reverse().map((e) => {
    const t = e.side === 0 || e.side === 1 ? teamFor(e.side) : null;
    return `<li${t ? ` style="${teamVars(t)}"` : ''}><span class="pbp-t">${esc(periodName(e.q || 1, quarters))} ${esc(fmtClock(e.c))}</span>`
      + `<i class="pbp-chip${t ? '' : ' n'}">${esc(t ? t.short : '·')}</i><span class="pbp-x">${esc(e.text)}</span>${e.tag ? `<b>${esc(e.tag)}</b>` : ''}</li>`;
  }).join('')}</ol>`;
}

export function boxScoreHTML({ players, stats, teamFor, snap, meId, quarters = 4, bench = [], pbp = null }) {
  const all = [...players];
  const onFloor = new Set(all.map((p) => (p.pid != null ? `p${p.pid}` : `i${p.id}`)));
  for (const b of bench || []) if (b && !onFloor.has(`p${b.pid}`)) all.push({ ...b, id: `b${b.pid}`, benched: true });
  const leaders = {};
  for (const [, , idx] of COLS) {
    if (idx == null) continue;
    let m = 0;
    for (const p of all) m = Math.max(m, statsFor(stats, p)[idx]);
    leaders[idx] = m;
  }
  const score = snap ? snap.s : [0, 0];
  const t0 = teamFor(0), t1 = teamFor(1);
  const clock = snap ? `${periodName(snap.q, quarters)} · ${snap.ph === 'final' ? 'FINAL' : fmtClock(snap.c)}` : '';

  const table = (side) => {
    const t = teamFor(side);
    const list = all.filter((p) => p.side === side).sort((a, b) => (a.benched ? 1 : 0) - (b.benched ? 1 : 0) || (a.slot ?? 0) - (b.slot ?? 0));
    const tot = new Array(14).fill(0);
    const rows = list.map((p) => {
      const a = statsFor(stats, p);
      a.forEach((v, i) => { tot[i] += +v || 0; });
      const cells = COLS.map(([, f, idx]) => {
        const lead = idx != null && leaders[idx] > 0 && a[idx] === leaders[idx];
        return `<td${lead ? ' class="lead"' : ''}>${esc(f(a))}</td>`;
      }).join('');
      const cls = [p.human ? 'human' : '', p.id === meId ? 'me' : '', p.benched ? 'bench' : ''].join(' ');
      return `<tr class="${cls}"><td class="pl"><span class="num">${esc(p.number ?? '')}</span><span class="nm">${esc(p.name)}</span><span class="role">${esc(p.role ?? '')}</span>${seatMarks(p, meId)}</td>${cells}</tr>`;
    }).join('');
    const totCells = COLS.map(([, f]) => `<td>${esc(f(tot))}</td>`).join('');
    return `<section class="bx-team" style="${teamVars(t)}">
      <header class="bx-th">${crestHTML(t, 'sm')}<div class="bx-tn"><small>${esc(t.city)}</small><b>${esc(t.name)}</b></div>
        <div class="bx-pct"><span>FG <b>${pct(tot[ST.fgm], tot[ST.fga])}</b></span><span>3P <b>${pct(tot[ST.tpm], tot[ST.tpa])}</b></span><span>FT <b>${pct(tot[ST.ftm], tot[ST.fta])}</b></span></div></header>
      <table><thead><tr><th class="pl">Player</th>${COLS.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows || `<tr><td class="pl empty" colspan="${COLS.length + 1}">Waiting for roster…</td></tr>`}</tbody>
      <tfoot><tr><td class="pl">Team totals</td>${totCells}</tr></tfoot></table>
    </section>`;
  };

  return `<div class="bx-top">
      <div class="bx-sc" style="${teamVars(t0)}">${crestHTML(t0, 'sm')}<b>${esc(t0.short)}</b><span>${score[0]}</span></div>
      <div class="bx-clock">${esc(clock)}</div>
      <div class="bx-sc r" style="${teamVars(t1)}"><span>${score[1]}</span><b>${esc(t1.short)}</b>${crestHTML(t1, 'sm')}</div>
    </div>
    <div class="bx-body"><div class="bx-tables">${table(0)}${table(1)}</div>
    ${pbp ? `<aside class="bx-pbp"><h4>Play-by-play</h4>${pbpHTML(pbp, teamFor, quarters)}</aside>` : ''}</div>
    <div class="bx-foot">Release <kbd>Tab</kbd> to close</div>`;
}

export function summaryHTML({ players, stats, teamFor, score, winner }) {
  const all = [...players];
  const pog = playerOfGame(all, stats, winner);
  const t0 = teamFor(0), t1 = teamFor(1);
  const w = teamFor(winner);
  let pogHTML = '';
  if (pog) {
    const a = statsFor(stats, pog);
    const pt = teamFor(pog.side);
    const big = [['PTS', a[ST.pts]], ['REB', a[ST.reb]], ['AST', a[ST.ast]], ['STL', a[ST.stl]], ['BLK', a[ST.blk]]]
      .map(([k, v]) => `<div><b>${v}</b><small>${k}</small></div>`).join('');
    pogHTML = `<div class="fs-pog" style="${teamVars(pt)}">
      <div class="fs-pog-tag">Player of the game</div>
      <div class="fs-pog-main"><div class="fs-num">${esc(pog.number ?? '')}</div>
        <div class="fs-who"><b>${esc(pog.name)}</b><small>${esc(pt.full)} · ${esc(pog.role ?? '')}</small></div></div>
      <div class="fs-big">${big}</div>
      <div class="fs-shoot">FG ${a[ST.fgm]}-${a[ST.fga]} · 3P ${a[ST.tpm]}-${a[ST.tpa]} · FT ${a[ST.ftm]}-${a[ST.fta]}</div>
    </div>`;
  }
  const leader = (side, idx, label) => {
    let best = null, v = -1;
    for (const p of all) if (p.side === side) { const x = statsFor(stats, p)[idx]; if (x > v) { v = x; best = p; } }
    return best ? `<li><span>${label}</span><b>${esc(best.name)}</b><em>${v}</em></li>` : '';
  };
  const leaders = (side) => {
    const t = teamFor(side);
    return `<div class="fs-lead" style="${teamVars(t)}"><h4>${crestHTML(t, 'xs')}${esc(t.name)}</h4><ul>
      ${leader(side, ST.pts, 'PTS')}${leader(side, ST.reb, 'REB')}${leader(side, ST.ast, 'AST')}</ul></div>`;
  };
  return `<div class="fs-label">Final</div>
    <div class="fs-score">
      <div class="fs-t ${winner === 0 ? 'win' : ''}" style="${teamVars(t0)}">${crestHTML(t0)}<div><small>${esc(t0.city)}</small><b>${esc(t0.name)}</b></div><span>${score[0]}</span></div>
      <div class="fs-dash"></div>
      <div class="fs-t r ${winner === 1 ? 'win' : ''}" style="${teamVars(t1)}"><span>${score[1]}</span><div><small>${esc(t1.city)}</small><b>${esc(t1.name)}</b></div>${crestHTML(t1)}</div>
    </div>
    <div class="fs-win" style="${teamVars(w)}">${esc(w.full)} win</div>
    ${pogHTML}
    <div class="fs-leaders">${leaders(0)}${leaders(1)}</div>
    <div class="fs-next">Next game in <b class="fs-cd">–</b></div>`;
}

const RATE_KEYS = [['three', '3PT'], ['mid', 'MID'], ['close', 'INS'], ['dunk', 'DNK'], ['speed', 'SPD'], ['def', 'DEF'], ['reb', 'REB']];

function card(p, t, i) {
  const r = p.ratings || {};
  const ovr = Number.isFinite(r.ovr) ? Math.round(r.ovr) : '–';
  const bars = RATE_KEYS.map(([k, label]) => {
    const v = Number.isFinite(r[k]) ? Math.round(r[k]) : 0;
    return `<div class="ic-r"><span>${label}</span><i><u style="transform:scaleX(${Math.max(0, Math.min(1, v / 99))})"></u></i><b>${v || '–'}</b></div>`;
  }).join('');
  const h = Number.isFinite(p.height) ? `${heightStr(p.height)} · ${p.height.toFixed(2)} m` : '';
  return `<div class="ic ${p.human ? 'human' : ''}" style="${teamVars(t)};--i:${i}">
    <div class="ic-top"><div class="ic-num">${esc(p.number ?? '')}</div><div class="ic-ovr"><b>${ovr}</b><small>OVR</small></div></div>
    <div class="ic-name"><small>${esc(p.role ?? '')}${p.human ? ' · <em>PLAYER</em>' : ''}</small><b>${esc(p.name)}</b><span>${esc(h)}</span></div>
    <div class="ic-rates">${bars}</div>
  </div>`;
}

export function introHTML({ home, away, teamFor }) {
  const th = teamFor(0), ta = teamFor(1);
  const avg = (list) => {
    const v = (list || []).map((p) => p.ratings?.ovr).filter(Number.isFinite);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  const row = (list, t, off, label) => `<div class="in-row" style="${teamVars(t)}">
      <div class="in-team" style="--i:${off}">${crestHTML(t, 'lg')}<div><small>${label}</small><b>${esc(t.city)}</b><b class="nm">${esc(t.name)}</b>${avg(list) != null ? `<em>Team OVR ${avg(list)}</em>` : ''}</div></div>
      <div class="in-cards">${(list || []).slice(0, 5).map((p, i) => card(p, t, off + i + 1)).join('')}</div>
    </div>`;
  return `<div class="in-head"><span>Starting lineups</span><b>${esc(ta.short)} <i>at</i> ${esc(th.short)}</b></div>
    ${row(away, ta, 0, 'Visitors')}${row(home, th, 6, 'Home')}`;
}

// Presentation panel (P), HUD part (CAM §10, CA-7): Release meter per shot family, Release Report
// mode, Screen Clutter preset, Gas gauge. Buttons carry data-act / data-v; hud.js handles the clicks.
// o = {hud: pres.hud, clutter: [preset names], feedback: [[value, label, sub]], gasUI: bool}
const METER_FAMILIES = [['jumper', 'Jumpers'], ['finish', 'Finishes'], ['ft', 'Free throws']];
const CLUTTER_LABEL = { full: ['Full', 'Banners on'], competitive: ['Competitive', 'Number + pos'], cinematic: ['Cinematic', 'Bare screen'] };
export function presentationPanelHTML(o) {
  const h = o.hud || {};
  const m = h.meter || {};
  const btn = (act, v, on, label, sub = '') => `<button type="button" data-act="${act}" data-v="${esc(v)}" class="${on ? 'on' : ''}" aria-pressed="${on}"><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
  return `<div class="ps">
    <header><h3>Presentation</h3><button type="button" class="ps-x" data-act="close" aria-label="Close">P</button></header>
    <section><h4>Shooting</h4>
      <div class="ps-row"><span>Release meter <em>A hidden meter widens the Pocket 10%</em></span>
        <div class="ps-seg ps-chips">${METER_FAMILIES.map(([k, l]) => btn('meter', k, m[k] !== 'off', l, m[k] !== 'off' ? 'Shown' : 'Hidden')).join('')}</div></div>
      <div class="ps-row"><span>Release Report</span>
        <div class="ps-seg">${(o.feedback || []).map(([v, l, sub]) => btn('feedback', v, h.feedback === v, l, sub)).join('')}</div></div>
    </section>
    <section><h4>Screen</h4>
      <div class="ps-row"><span>Screen clutter</span>
        <div class="ps-seg">${(o.clutter || []).map((k) => btn('clutter', k, h.clutter === k, (CLUTTER_LABEL[k] || [k])[0], (CLUTTER_LABEL[k] || [])[1] || '')).join('')}</div></div>
      <div class="ps-row"><span>Gas and Burst gauge</span>
        <div class="ps-seg">${btn('gasui', 'toggle', !!o.gasUI, o.gasUI ? 'On' : 'Off', 'Under your feet')}</div></div>
    </section>
  </div>`;
}
