// Original play-by-play commentary lines, spoken through Sfx.announce() when the announcer is on.
// Lines are drawn from shuffle-bags (no immediate repeats) and throttled by priority.

const LINES = {
  tip: [
    "We're underway!",
    'Here we go, the ball is up.',
    'Tip-off, and we are live.',
    "Ball's in the air. Let's play some basketball!",
    'And we are off and running.',
    'The opening tip is up, and this one has begun.',
  ],
  dunk: [
    '{name} throws it down!',
    'Oh, {name} hammers it home!',
    'Thunder from {name}!',
    '{name} rises up and flushes it!',
    'Big-time slam by {name}!',
    'Nobody was stopping that one. {name} with the jam!',
    '{name} goes up strong and finishes with authority!',
    'The rim is still shaking after that one from {name}!',
    "That's a poster! {name}!",
    '{name} with the two-hand flush!',
    'Clear the lane, {name} is coming through!',
    '{name} takes flight and brings the house down!',
  ],
  alleyoop: [
    '{from} lobs it up, {name} slams it home!',
    'Alley-oop! {from} to {name}, what a connection!',
    'Up top for {name}! Beautiful lob from {from}!',
    '{from} threw it to the sky and {name} went and got it!',
    'Air mail, delivered! {name} on the finish!',
    'Lights out! {from} and {name} hook up on the oop!',
    'Perfect timing! {name} catches it above the rim!',
  ],
  three: [
    '{name} from downtown, got it!',
    'Bang! {name} buries the three!',
    '{name} lets it fly, count it!',
    'From deep! {name} connects!',
    '{name} knocks down the triple!',
    'Splash from {name}!',
    'Three more for the {team}, courtesy of {name}!',
    'Way beyond the arc, and {name} drills it!',
    '{name} from the parking lot! Yes!',
    'Catch, rise, fire, and {name} cashes in from three.',
    'That one is wet! {name} from long range!',
  ],
  swish: [
    'Nothing but the bottom of the net from {name}!',
    "Pure. Didn't even touch the rim.",
    '{name} with a perfect swish!',
    'All net from {name}!',
    'Only the twine on that one. {name}!',
  ],
  layup: [
    '{name} lays it in.',
    'Easy two for {name}.',
    '{name} drives and finishes.',
    'Nice take to the rim by {name}.',
    '{name} kisses it off the glass.',
    '{name} gets all the way to the cup.',
    'Smooth finish by {name}.',
    '{name} slices through the lane and scores.',
    'Soft touch from {name} around the basket.',
  ],
  jumper: [
    '{name} pulls up, good!',
    '{name} with the mid-range jumper.',
    'Elbow jumper from {name}, money.',
    '{name} rises and hits.',
    'Smooth stroke from {name}.',
    '{name} knocks it down from the wing.',
    '{name} creates a little space and buries it.',
    'Pull-up, splash. {name} makes it look easy.',
  ],
  andOne: [
    'And one! {name} scores through the contact!',
    'He gets the bucket and the foul!',
    '{name} got hit, and it still goes! Free throw coming.',
    'Strong finish plus the whistle! {name} heads to the line.',
    'Count it, and the foul! {name} with the old-fashioned three-point play chance!',
  ],
  block: [
    'Rejected by {name}!',
    '{name} says not in my house!',
    'Get that out of here! {name} with the block!',
    '{name} swats it away!',
    'Denied at the summit by {name}!',
    'What a block from {name}!',
    '{name} pins it on the glass!',
    '{name} sends it right back where it came from!',
    'No easy buckets tonight. {name} with the rejection!',
  ],
  steal: [
    '{name} picks his pocket!',
    'Stolen by {name}!',
    '{name} with the quick hands!',
    'Turnover forced by {name}!',
    'Ripped away by {name}!',
    '{name} pokes it loose and takes it!',
    "{name} wanted that one more. He's got it!",
  ],
  pick: [
    '{name} jumps the passing lane!',
    'Intercepted by {name}!',
    '{name} saw that pass coming a mile away.',
    'Picked off! {name} reads it perfectly.',
    'Bad pass, and {name} says thank you.',
  ],
  ankle: [
    'Oh! {by} just broke {name} down!',
    '{by} sends {name} to the floor!',
    'Somebody help {name} up! {by} with the shake!',
    '{name} is down! What a move by {by}!',
    '{by} had {name} on skates!',
    'Crossed up! {name} never had a chance against {by}.',
    "{by} left {name} sitting on the hardwood!",
    'Ankle check! {by} with a filthy handle!',
  ],
  buzzer: [
    "That's the end of the {period}. {lead}",
    'The horn sounds, and the {period} is in the books. {lead}',
    "And that'll do it for the {period}. {lead}",
    'Time expires in the {period}. {lead}',
  ],
  final: [
    "That's the ballgame! The {team} win it, {a} to {b}!",
    'Final horn! The {team} take this one, {a} to {b}.',
    "It's over! The {city} {team} come out on top!",
    'And the {team} close it out. Final score, {a} to {b}.',
    'Ballgame! What a night for the {team}.',
  ],
  run: [
    'The {team} are on a {n} to nothing run!',
    "That's {n} straight points for the {team}.",
    'The {team} are rolling, {n} unanswered.',
    'Somebody call time out, the {team} have scored {n} in a row!',
  ],
  leadChange: [
    'Lead change! The {team} are back in front.',
    'And the {team} take the lead!',
    'We have a new leader. The {team} go ahead.',
  ],
  tie: [
    'All tied up at {a}!',
    "We're knotted at {a}.",
    'And this one is even again, {a} apiece.',
  ],
  hot: [
    '{name} is heating up!',
    "{name} can't miss right now!",
    'Somebody has to guard {name}!',
    '{name} is in a zone!',
    "That's {n} straight buckets for {name}!",
  ],
  foul: [
    'Whistle. Foul on {name}.',
    '{name} gets called for the foul.',
    "That's a foul on {name}.",
    'Hand check, and the whistle goes against {name}.',
  ],
  shootingFoul: [
    '{name} is fouled on the shot. He will shoot {fts}.',
    'Contact on the shot, {name} heads to the stripe for {fts}.',
    'They hacked {name}. {fts} free throws coming up.',
  ],
  ftMake: [
    '{name} knocks down the free throw.',
    'Good from the line.',
    'Nothing but net at the stripe.',
  ],
  ftMiss: [
    'Off the iron from the line.',
    '{name} leaves that one short.',
    "That free throw won't fall.",
  ],
  turnover: [
    'Turnover. {team} ball.',
    'Coughed it up. The {team} will take over.',
    'Careless with the ball, and the {team} get it back.',
  ],
  shotClock: [
    'Shot clock violation! Great defense.',
    'They ran out of time. Shot clock violation.',
  ],
  offReb: [
    '{name} crashes the glass!',
    'Second chance, thanks to {name} on the offensive board!',
    '{name} with the hustle rebound!',
    '{name} keeps it alive!',
  ],
  perfect: [
    'Perfect release from {name}.',
    "Textbook form. That's how you shoot it.",
  ],
};

function fill(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? '')).replace(/\s+/g, ' ').trim();
}

export class Commentary {
  constructor(sfx, onLine) {
    this.sfx = sfx;
    this.onLine = onLine;
    this.bags = {};
    this.last = -1e9;
    this.lastPrio = -1;
  }

  pick(cat) {
    const src = LINES[cat];
    if (!src || !src.length) return null;
    let bag = this.bags[cat];
    if (!bag || !bag.length) {
      bag = src.slice();
      for (let i = bag.length - 1; i > 0; i--) {
        const j = (Math.random() * (i + 1)) | 0;
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      // avoid repeating the previous bag's last line
      if (bag.length > 1 && bag[bag.length - 1] === this.bags['_last_' + cat]) bag.unshift(bag.pop());
      this.bags[cat] = bag;
    }
    const line = bag.pop();
    this.bags['_last_' + cat] = line;
    return line;
  }

  get enabled() { return !!(this.sfx && this.sfx.announcer); }

  // prio: 0 filler (often skipped) · 1 routine · 2 notable · 3 highlight (may interrupt) · 4-5 period/game end
  say(cat, vars = {}, prio = 1) {
    if (!this.enabled || typeof this.sfx.announce !== 'function') return null;
    const now = performance.now();
    const gap = now - this.last;
    if (prio <= 0 && (gap < 6000 || Math.random() < 0.5)) return null;
    const interrupt = prio >= 3 && (gap > 900 || prio > this.lastPrio);
    if (gap < 2600 && !interrupt) return null;
    const tpl = this.pick(cat);
    if (!tpl) return null;
    const text = fill(tpl, vars);
    const spoken = this.sfx.announce(text, { interrupt });
    if (!spoken) return null;
    this.last = now;
    this.lastPrio = prio;
    if (this.onLine) this.onLine(text);
    return text;
  }
}

export const COMMENTARY_CATEGORIES = Object.keys(LINES);
