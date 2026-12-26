/**
 * @file features/visit/safetySigns.ts
 * @module web/features/visit
 *
 * What the safety notice of the visitor pass is made of (ADR-074): the sign that goes with each
 * rule, the drawing of those signs as SVG path data, and the sizes for the number of rules. One
 * source for both outputs: SafetyNotice.tsx draws the paths as `<svg>`, badgePdf.ts draws them on
 * its canvas with `Path2D`, so print and PDF cannot show different signs.
 * The admin types free text (English or Hindi), so a sign is only ever a support: the text is
 * always printed, and a line that is not clearly understood gets a neutral numbered mark.
 */

/** The pictograms. */
export type SignIcon =
  | 'smoking'
  | 'chewing'
  | 'alcohol'
  | 'mobile'
  | 'camera'
  | 'weapon'
  | 'food'
  | 'helmet'
  | 'shoes'
  | 'idCard'
  | 'mask'
  | 'touch'
  | 'escort'
  | 'entry'
  | 'assembly';

/**
 * `prohibited` = red ring with a slash, `required` = blue disc, `emergency` = green square,
 * `number` = no pictogram.
 */
export type RuleSign =
  { kind: 'prohibited' | 'required' | 'emergency'; icon: SignIcon } | { kind: 'number' };

/*
 * The word lists are matched against the words of a line joined by single spaces, with a space at
 * both ends, so " x " is a whole word in any script (`\b` does not work with Devanagari). The Hindi
 * words are written without nukta: it is removed from the line first (फ़ोन = फोन).
 */
const words = (list: string) => new RegExp(` (?:${list}) `);

const PROHIBITABLE: readonly (readonly [SignIcon, RegExp])[] = [
  ['smoking', words('smok[a-z]*|cigarettes?|cigars?|bee?dis?|vap(?:e|es|ing)|ध[ूु]म्रपान|सिगरेट|बीडी')],
  [
    'chewing',
    // "PAN card" is an identity document, not pan masala.
    words(
      'paan|pan(?! card| number| no| details)|pan ?masala|gutk?h?a|tobacco|chew[a-z]*|spit[a-z]*' +
        '|पान|पान ?मसाला|गुटखा|गुटका|गुटखे|तंबाकू|तम्बाकू|थूकना|थूकें|थूके',
    ),
  ],
  ['mobile', words('mobiles?|smart ?phones?|cell ?phones?|phones?|मोबाइल|मोबाईल|फोन')],
  [
    'camera',
    // "Photo ID" asks for an identity card; it is not about taking photos.
    words(
      'cameras?|photos?(?! id| identity| card| pass)|photograph(?:s|y|ing)?|videos?' +
        '|videograph[a-z]*|filming|recording|selfies?|कैमरा|कैमरे|फोटो(?! पहचान| आईडी)' +
        '|फोटोग्राफी|वीडियो|विडियो|रिकॉर्डिंग',
    ),
  ],
  ['weapon', words('weapons?|fire ?arms?|guns?|knife|knives|ammunition|हथियार|शस्त्र|अस्त्र|चाकू|बंदूक')],
  ['alcohol', words('alcohol[a-z]*|liquor|drunk|intoxica[a-z]*|शराब|मदिरा|नशा|नशे|नशीले|नशीली')],
  ['food', words('foods?|food ?stuffs?|eatables?|eat|eating|snacks?|tiffin|भोजन|खाद्य|खाना|खाने')],
  ['touch', words('touch[a-z]*|छूना|छूने|छुए|छुएं|छुएँ|छूएं|छूएँ')],
];

const REQUIRABLE: readonly (readonly [SignIcon, RegExp])[] = [
  ['helmet', words('helmets?|hard ?hats?|हेलमेट|हेल्मेट')],
  ['shoes', words('shoes?|footwear|boots?|जूता|जूते')],
  ['mask', words('masks?|मास्क')],
  [
    'idCard',
    // A bare "pass" is a verb ("do not pass under loads") and पास also means "near".
    words(
      'id|identity|identification|id ?card|i ?card|badges?|(?:visitor|gate|entry|this|your|the) pass' +
        '|पहचान|आईडी|बैज|(?:विजिटर|आगंतुक|गेट|प्रवेश) पास',
    ),
  ],
];

/** An order to stay with someone, even when the same sentence goes on to forbid a place. */
const STAY_WITH = words('stay with|साथ रहें|साथ रहे');
/**
 * "Stay with your host" is something to do, whether it is said as "stay with" or "not without".
 * A bare "host" or "escort" is not enough: "tell your host when you leave" is another rule.
 */
const ESCORT = words(
  'accompanied|accompanying|escort[a-z]*|with(?: your| the| a| an)? host' +
    '|(?:होस्ट|मेजबान) के साथ|एस्कॉर्ट',
);
/** Assembly point, alarm, evacuation: the green signs of an emergency. */
const EMERGENCY = words(
  'assembly|evacuat[a-z]*|alarm|fire exit|emergency exit' +
    '|(?:in|case of)(?: an| a| the)? (?:emergency|fire)|आपातकाल|आपात|असेंबली|निकास',
);
/** Places a visitor may not go; only with a word that keeps them out. */
const RESTRICTED = words('restricted|unauthori[sz]ed|no entry beyond|प्रतिबंधित क्षेत्र|अनधिकृत');
const KEEP_OUT = words('keep out|stay out|keep away|stay away');
const NEGATION = words(
  "no|not|never|non|cannot|cant|dont|donot|[a-z]+n't|prohibit[a-z]*|ban|banned|forbidden" +
    '|disallowed|नही|नहीं|न|ना|मना|मनाही|वर्जित|निषेध|निषिद्ध|निषेधित|प्रतिबंध|प्रतिबंधित|प्रतिबन्धित',
);
/** "Not required", "no need": says something need not be done, so it is neither sign. */
const WAIVED = words(
  '(?:no|not) (?:need|needed|required|necessary|compulsory|mandatory)' +
    '|(?:जरूरी|आवश्यक|अनिवार्य|जरूरत|आवश्यकता) (?:नही|नहीं)',
);
/** "Do not forget your phone" is about the thing, not against it. */
const REMINDER = words('forget[a-z]*|leave|lose|unattended|भूले|भूलें|भूलिए|भूलना|छोडें|छोडे');
/** A "no" that means "you must have it": entry without the thing, or taking it off. */
const WITHOUT = words('without|no entry|बिना|प्रवेश (?:निषेध|वर्जित|नही|नहीं|मना)');
const TAKE_OFF = words('remov[a-z]*|take off|उतारें|उतारे|उतारना|हटाएं|हटाएँ|हटाए');
/** A permission ("shoes are allowed") is not an order, unless it is "only with". */
const PERMISSION = words('allowed|permitted|optional|अनुमति');
const ONLY = words('only|केवल|सिर्फ');

/** Splits a line where its meaning can turn, so a "not" in one half does not mark the other. */
function clauses(line: string): string[] {
  const text = line
    .toLowerCase()
    .normalize('NFD')
    .replace(/\u093c/g, '')
    .replace(/’/g, "'")
    .replace(/\bi\.\s?d\b\.?/g, 'id')
    .replace(/[-‐]/g, ' ');
  return (
    text
      .split(/[.;!?।|–—]+| (?:but|however|although|though|whereas|while|लेकिन|परंतु|परन्तु|किंतु|मगर) /)
      // "Phones are allowed, photography is not": the comma after a permission ends it.
      .flatMap((part) => part.split(/(?<=(?:allowed|permitted|अनुमति है)[^,]{0,30}),/))
      .map((part) => ` ${(part.match(/[\p{L}\p{M}\p{N}']+/gu) ?? []).join(' ')} `)
  );
}

function prohibition(clause: string): SignIcon | null {
  if (REMINDER.test(clause) || WAIVED.test(clause)) return null;
  // A contact number is not a mobile phone.
  const text = clause.replace(/ (?:mobile|phone|मोबाइल|फोन) (?:numbers?|no|नंबर) /g, ' ');
  // "Tobacco free campus" forbids without saying "no".
  const negated = NEGATION.test(text);
  for (const [icon, topic] of PROHIBITABLE) {
    const found = topic.exec(text);
    if (!found) continue;
    if (negated || text.slice(found.index + found[0].length - 1).startsWith(' free ')) return icon;
  }
  return null;
}

function requirement(clause: string): SignIcon | null {
  if (WAIVED.test(clause)) return null;
  const negated = NEGATION.test(clause);
  const applies = negated
    ? WITHOUT.test(clause) || TAKE_OFF.test(clause)
    : !TAKE_OFF.test(clause) && (ONLY.test(clause) || !PERMISSION.test(clause));
  if (!applies) return null;
  return REQUIRABLE.find(([, topic]) => topic.test(clause))?.[0] ?? null;
}

/** "Stay with your host" and "do not go without your escort" ask for the same thing. */
function escort(clause: string): boolean {
  if (WAIVED.test(clause)) return false;
  if (STAY_WITH.test(clause)) return true;
  if (!ESCORT.test(clause)) return false;
  return !NEGATION.test(clause) || WITHOUT.test(clause) || / leave /.test(clause);
}

/**
 * The sign for a rule. A red ring needs both a known thing and a word that forbids it, so "Mobile
 * phones are allowed in the lobby" gets the neutral mark.
 *
 * @param line - One instruction, English or Hindi.
 */
export function signOf(line: string): RuleSign {
  const parts = clauses(line);
  // Forbidding a thing comes first, then what must be done; places last, so that "stay with your
  // host and keep out of restricted areas" shows the escort.
  for (const part of parts) {
    const icon = prohibition(part);
    if (icon) return { kind: 'prohibited', icon };
  }
  for (const part of parts) {
    if (escort(part)) return { kind: 'required', icon: 'escort' };
    const icon = requirement(part);
    if (icon) return { kind: 'required', icon };
  }
  if (parts.some((part) => EMERGENCY.test(part) && !NEGATION.test(part))) {
    return { kind: 'emergency', icon: 'assembly' };
  }
  const keptOut = parts.some(
    (part) => RESTRICTED.test(part) && (NEGATION.test(part) || KEEP_OUT.test(part)),
  );
  return keptOut ? { kind: 'prohibited', icon: 'entry' } : { kind: 'number' };
}

/* ---- The drawings ---- */

/** Dark blue of the notice: its header and the numbered mark. */
export const NOTICE_NAVY = '#102a5c';
/** The brand blue: the stripe under the header and the "must do" discs. */
export const NOTICE_BLUE = '#1d4ed8';
/** Deep enough to print as a dark grey ring on a black-and-white printer. */
const SIGN_RED = '#c81e1e';
const INK = '#111111';
const WHITE = '#ffffff';
/** Safety green of emergency signs; square, so it differs from the blue discs without colour. */
const SIGN_GREEN = '#0f7a48';

/** One path of a drawing, in the units of its view box. */
export interface Shape {
  d: string;
  fill?: string;
  stroke?: string;
  width?: number;
  /** Places a 24-unit pictogram inside the sign. */
  at?: { x: number; y: number; scale: number };
}

/** A pictogram part on a 24 x 24 grid: stroked (width 2) or filled. */
interface Part {
  d: string;
  fill?: boolean;
  width?: number;
}

const circle = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** Our own drawings: no icon library and no picture files. */
const PICTOGRAMS: Record<SignIcon, readonly Part[]> = {
  smoking: [
    { d: 'M2 15h13v4H2z M16.5 15H19v4h-2.5z M20.5 15H22v4h-1.5z', fill: true },
    { d: 'M17.5 12c0-3-4-2.200-4-4.800S15.500 5 15.500 3.500', width: 1.7 },
    { d: 'M21 12c0-3.500-2.500-3.800-3-7', width: 1.7 },
  ],
  // A leaf (paan, tobacco); it lies across the slash, so it stays readable under it.
  chewing: [
    { d: 'M5 19C3 9 10 2.500 21.500 2.500C22 14 15 21 5 19z', fill: true },
    { d: 'M2 22l3.500-3.500', width: 2.4 },
  ],
  // A bottle leaning across the slash, so both can be seen.
  alcohol: [
    {
      d: 'M19.400 2.200l2.400 2.400l-4.600 4.600l-.9 4.100l-8.500 8.500l-5.600-5.600l8.500-8.500l4.100-.9z',
      fill: true,
    },
  ],
  mobile: [
    { d: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z' },
    { d: 'M10.500 5h3 M12 18.500h.01', width: 2.2 },
  ],
  camera: [
    {
      d: 'M2.500 7.500h4.700L9 4.500h6l1.800 3h4.700v12.500h-19z' + circle(12, 13.3, 3.8),
    },
  ],
  weapon: [
    { d: 'M2 5h19v2h1v4h-9l-1 2h-2l-2 8H3.500L6 11H3V8L2 7z', fill: true },
    { d: 'M14 11c0 3-1.500 4-4.500 4', width: 1.6 },
  ],
  food: [
    { d: 'M5 2.500V8a3 3 0 0 0 6 0V2.500 M8 2.500v19', width: 2 },
    { d: 'M19 2.500c-3 1.500-4.500 5-4.500 11H19z', fill: true },
    { d: 'M18 13v8.500', width: 2 },
  ],
  helmet: [
    { d: 'M4 16v-1.500a8 8 0 0 1 5.500-7.600V5h5v1.900a8 8 0 0 1 5.500 7.600V16z', fill: true },
    { d: 'M2.500 19h19', width: 2.8 },
  ],
  shoes: [
    { d: 'M5 3h7l.5 9 6.500 2.500c2 .8 3 2.200 3 4V19H5z', fill: true },
    { d: 'M5 21.500h17', width: 2 },
  ],
  idCard: [
    { d: 'M5 6h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', width: 1.8 },
    { d: 'M9.500 6V2.500h5V6', width: 1.8 },
    { d: circle(12, 11.7, 2.6) + 'M7.500 19c0-5 9-5 9 0z', fill: true },
  ],
  mask: [
    { d: 'M6 8c2.500 0 4-2 6-2s3.500 2 6 2v6c-1.500 3-3.800 4.500-6 4.500S7.500 17 6 14z' },
    { d: 'M9 11h6 M9 14h6', width: 1.6 },
    { d: 'M6 9C1 8 1 13.500 6 13.500 M18 9c5-1 5 4.500 0 4.500', width: 1.6 },
  ],
  // An open hand.
  touch: [
    { d: 'M8.500 13V5.500 M11.700 12V3.500 M14.900 12V4.500 M18 13V7', width: 2.5 },
    {
      d: 'M7.300 11.500h11.900v4a6.500 6.500 0 0 1-6.500 6.500h-.4c-2.300 0-3.800-1-5-2.800L3.300 13.800c-.7-1.300 1-2.600 2.100-1.500l1.9 2z',
      fill: true,
    },
  ],
  // The visitor and the person who goes with them.
  escort: [
    { d: circle(7.5, 6.2, 3) + circle(17, 7.4, 2.6), fill: true },
    {
      d: 'M3 21v-6.500a4.500 4.500 0 0 1 9 0V21z M13.800 21v-6a3.700 3.700 0 0 1 7.400 0v6z',
      fill: true,
    },
  ],
  // A person walking: "no entry" for people on foot.
  entry: [
    { d: circle(13.5, 3.8, 2.3), fill: true },
    {
      d: 'M12.500 8.500L11 14 M12.500 8.500l3 3.500l3.500 1 M12.500 8.500L8.500 10.500L7.500 14 M11 14l3.500 3.500l1 4.500 M11 14l-1.500 4.500L6.500 22',
      width: 2.4,
    },
  ],
  // Arrows from all sides to a group: the assembly point.
  assembly: [
    { d: circle(12, 9.6, 2.2) + 'M8.500 17v-1.500a3.500 3.500 0 0 1 7 0V17z', fill: true },
    {
      d: 'M2.500 2.500l4 4 M6.500 3v3.500H3 M21.500 2.500l-4 4 M17.500 3v3.500H21 M2.500 21.500l4-4 M3 17.500h3.500V21 M21.500 21.500l-4-4 M21 17.500h-3.500V21',
      width: 1.9,
    },
  ],
};

/** The view box of a rule's sign. */
export const SIGN_BOX = 48;

/** The pictogram in the middle of its sign; a square sign leaves more room than a ring. */
const pictogram = (icon: SignIcon, color: string, scale = 1.18): Shape[] => {
  const at = { x: (SIGN_BOX - 24 * scale) / 2, y: (SIGN_BOX - 24 * scale) / 2, scale };
  return PICTOGRAMS[icon].map((p) =>
    p.fill ? { d: p.d, fill: color, at } : { d: p.d, stroke: color, width: p.width ?? 2, at },
  );
};

const SLASH = 'M9.800 9.800L38.200 38.200';

/**
 * The paths of a sign, back to front, in a {@link SIGN_BOX} view box. The numbered mark's digit is
 * text, which the caller writes in the middle.
 *
 * @param sign - From {@link signOf}.
 */
export function signShapes(sign: RuleSign): Shape[] {
  if (sign.kind === 'number') {
    // A rounded square: unlike any safety sign, also without colour.
    return [
      {
        d: 'M13 3h22a10 10 0 0 1 10 10v22a10 10 0 0 1-10 10H13A10 10 0 0 1 3 35V13A10 10 0 0 1 13 3z',
        fill: '#e8eefb',
        stroke: NOTICE_NAVY,
        width: 2.5,
      },
    ];
  }
  if (sign.kind === 'emergency') {
    return [
      {
        d: 'M7 .5h34a6.500 6.500 0 0 1 6.500 6.500v34a6.500 6.500 0 0 1-6.500 6.500H7A6.500 6.500 0 0 1 .5 41V7A6.500 6.500 0 0 1 7 .5z',
        fill: SIGN_GREEN,
      },
      ...pictogram(sign.icon, WHITE, 1.6),
    ];
  }
  if (sign.kind === 'required') {
    return [{ d: circle(24, 24, 23.5), fill: NOTICE_BLUE }, ...pictogram(sign.icon, WHITE)];
  }
  return [
    { d: circle(24, 24, 23.5), fill: WHITE },
    ...pictogram(sign.icon, INK),
    // The white edge keeps the slash apart from the black drawing when there is no colour.
    { d: SLASH, stroke: WHITE, width: 6.4 },
    { d: SLASH, stroke: SIGN_RED, width: 4.2 },
    { d: circle(24, 24, 21.5), stroke: SIGN_RED, width: 4.8 },
  ];
}

/** The warning shield of the header, on a 24 x 24 grid. */
export const SHIELD_SHAPES: readonly Shape[] = [
  {
    d: 'M12 1.500l9 3.200v6.300c0 5.800-3.800 9.800-9 11.500c-5.200-1.700-9-5.700-9-11.500V4.700z',
    fill: WHITE,
  },
  { d: 'M12 7v6', stroke: NOTICE_NAVY, width: 2.8 },
  { d: 'M12 16.800h.01', stroke: NOTICE_NAVY, width: 3 },
];

/* ---- Sizes ---- */

/** The sizes of the notice on the lower half of a sheet, in mm and points. */
export interface NoticeLayout {
  columns: number;
  /** A board of signs, each above its text; otherwise two columns of sign-beside-text cards. */
  stacked: boolean;
  signMm: number;
  pt: number;
  headMm: number;
  titlePt: number;
  /** Space around and between the cards, and inside them. */
  padMm: number;
  gapMm: number;
  cardPadMm: number;
  /** Line height of the rules. */
  line: number;
  /** Lines kept free for a text on the board, so that all signs of a row stand level. */
  textLines: number;
}

/** A4 width inside the page margins. */
export const NOTICE_WIDTH_MM = 202;
/** Between a sign and its text. */
export const NOTICE_SIGN_GAP_MM = 2.5;

/*
 * The height the notice may take. Below a usual pass an A4 sheet has 132 mm (the PDF 137 mm) and
 * US Letter 115 mm. A board may use most of A4, because in less room its signs shrink (badge.css);
 * cards with the sign beside the text are mostly text and cannot, so they are kept to Letter.
 */
const BOARD_MAX_HEIGHT_MM = 124;
const CARDS_MAX_HEIGHT_MM = 112;

const PT_MM = 25.4 / 72;
/** Average width of a letter in ems: on the wide side, so the estimate does not come out short. */
const CHAR_EM = 0.53;

/** `[sign mm, text pt]`, largest first. */
type Size = readonly [number, number];

/** How the board is cut for a number of rules, and its sizes. */
function board(count: number): { columns: number; sizes: readonly Size[] } {
  if (count === 1)
    return {
      columns: 1,
      sizes: [
        [44, 24],
        [38, 20],
      ],
    };
  if (count === 2)
    return {
      columns: 2,
      sizes: [
        [42, 20],
        [36, 17],
        [32, 15],
      ],
    };
  if (count === 3)
    return {
      columns: 3,
      sizes: [
        [38, 17],
        [34, 15],
        [30, 13],
      ],
    };
  if (count === 4)
    return {
      columns: 4,
      sizes: [
        [36, 14],
        [32, 13],
        [28, 12],
      ],
    };
  if (count <= 6)
    return {
      columns: 3,
      sizes: [
        [32, 13],
        [28, 12],
        [25, 11],
      ],
    };
  if (count <= 8)
    return {
      columns: 4,
      sizes: [
        [29, 12],
        [26, 11],
        [23, 10.5],
      ],
    };
  return {
    columns: 5,
    sizes: [
      [26, 10.5],
      [24, 10],
      [22, 9.5],
    ],
  };
}

/** Two columns of cards; a notice with more rows of cards starts further down the list. */
const CARD_SIZES: readonly Size[] = [
  [24, 16],
  [21, 15],
  [18, 14],
  [15, 13],
  [13.5, 12],
  [12.5, 11],
  [11, 10],
];

/** Lines a text needs at `perRow` characters each, broken between words as the browser does. */
function linesOf(text: string, perRow: number): number {
  let rows = 1;
  let used = 0;
  for (const word of text.split(/\s+/)) {
    const next = used ? used + 1 + word.length : word.length;
    if (next <= perRow) {
      used = next;
      continue;
    }
    if (used) rows++;
    rows += Math.ceil(word.length / perRow) - 1;
    used = word.length % perRow || perRow;
  }
  return rows;
}

/** Where one card goes, in half columns, so that a short last row can stand in the middle. */
export interface NoticeCell {
  row: number;
  /** First half column, from 1. */
  start: number;
  /** Width in half columns. */
  span: number;
}

/**
 * The places of the cards.
 *
 * @param count - Number of rules.
 * @param layout - From {@link noticeLayout}.
 */
export function noticeCells(
  count: number,
  { columns, stacked }: Pick<NoticeLayout, 'columns' | 'stacked'>,
): NoticeCell[] {
  const rest = count % columns;
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns);
    const column = i % columns;
    const inShortRow = rest > 0 && i >= count - rest;
    // An odd last card of the two columns takes the whole row.
    if (inShortRow && !stacked) return { row, start: 1, span: 2 * columns };
    const shift = inShortRow ? columns - rest : 0;
    return { row, start: shift + 2 * column + 1, span: 2 };
  });
}

/** Columns and spacing, before a size is chosen. */
type Frame = Omit<NoticeLayout, 'signMm' | 'pt' | 'textLines'>;

/** The height the notice comes to at a size, and the lines of its longest text. */
function measure(lines: readonly string[], frame: Frame, [sign, pt]: Size) {
  const { columns, stacked, gapMm, padMm, cardPadMm } = frame;
  const cells = noticeCells(lines.length, frame);
  const column = (NOTICE_WIDTH_MM - 2 * padMm - (columns - 1) * gapMm) / columns;
  let textLines = 1;
  let tallest = 0;
  lines.forEach((line, i) => {
    const whole = (cells[i]?.span ?? 2) > 2;
    const width =
      (whole ? NOTICE_WIDTH_MM - 2 * padMm : column) -
      2 * cardPadMm -
      (stacked ? 0 : sign + NOTICE_SIGN_GAP_MM);
    const rows = linesOf(line, Math.max(1, Math.floor(width / (pt * PT_MM * CHAR_EM))));
    const text = rows * pt * PT_MM * frame.line;
    textLines = Math.max(textLines, rows);
    tallest = Math.max(
      tallest,
      2 * cardPadMm + (stacked ? sign + NOTICE_SIGN_GAP_MM + text : Math.max(sign, text)),
    );
  });
  const gridRows = Math.ceil(lines.length / columns);
  const height = frame.headMm + 2 * padMm + gridRows * tallest + (gridRows - 1) * gapMm;
  return { height, textLines };
}

/**
 * Chooses the cut and the sizes for the number and length of the rules. A board of large signs
 * where the texts are short enough for it (the usual case, up to ten rules), otherwise two columns
 * of cards. Print (CSS) and PDF (canvas) both use the result.
 *
 * @param lines - The instructions.
 */
export function noticeLayout(lines: readonly string[]): NoticeLayout {
  const count = Math.max(1, lines.length);
  const { columns, sizes } = board(count);
  const many = count > 6;
  const boardFrame: Frame = {
    columns,
    stacked: true,
    headMm: many ? 13 : 17,
    titlePt: many ? 16 : 19,
    padMm: many ? 3 : 4,
    gapMm: many ? 2 : 3,
    cardPadMm: many ? 1.5 : 3,
    line: many ? 1.25 : 1.3,
  };
  for (const size of sizes) {
    const { height, textLines } = measure(lines, boardFrame, size);
    // Four lines is still a caption under a sign; more is reading matter and goes into cards.
    if (height <= BOARD_MAX_HEIGHT_MM && (count <= 3 || textLines <= 4)) {
      return { ...boardFrame, signMm: size[0], pt: size[1], textLines };
    }
  }

  const rows = Math.ceil(count / 2);
  const dense = rows >= 4;
  const frame: Frame = {
    columns: 2,
    stacked: false,
    headMm: dense ? 12 : 17,
    titlePt: dense ? 15 : 19,
    padMm: dense ? 3 : 4,
    gapMm: dense ? 1.5 : 3,
    cardPadMm: dense ? 1.5 : 3,
    line: dense ? 1.25 : 1.3,
  };
  const choices = CARD_SIZES.slice(Math.max(0, rows - 2));
  // The smallest size is the last resort: ten very long rules in another script.
  const [signMm, pt] = choices.find(
    (size) => measure(lines, frame, size).height <= CARDS_MAX_HEIGHT_MM,
  ) ??
    choices[choices.length - 1] ?? [11, 10];
  return { ...frame, signMm, pt, textLines: 1 };
}
