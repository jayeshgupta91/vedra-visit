/**
 * @file features/visit/safetySigns.spec.ts
 * @module web/features/visit
 *
 * The sign beside each safety rule (ADR-074): a red ring only when the line forbids something, a
 * blue disc only when it demands something, and the neutral mark otherwise. Also the sizes chosen
 * for one to ten rules.
 */
import { describe, expect, it } from 'vitest';
import { CONFIG_REGISTRY } from '@entrygate/shared';
import { noticeCells, noticeLayout, signOf, signShapes } from './safetySigns';

const sign = (line: string) => {
  const found = signOf(line);
  return found.kind === 'number' ? 'number' : `${found.kind} ${found.icon}`;
};

describe('signOf', () => {
  it.each([
    ['Smoking is not allowed.', 'prohibited smoking'],
    ['No smoking', 'prohibited smoking'],
    ['Non-smoking zone', 'prohibited smoking'],
    ['Tobacco-free campus', 'prohibited chewing'],
    ['Pan masala, gutkha and tobacco are not allowed.', 'prohibited chewing'],
    ['Mobile phones are not allowed.', 'prohibited mobile'],
    ["Don't use your phone on the shop floor", 'prohibited mobile'],
    ['Photography is strictly prohibited', 'prohibited camera'],
    ['No weapons or knives', 'prohibited weapon'],
    ['Alcohol is banned', 'prohibited alcohol'],
    ['Do not bring food inside', 'prohibited food'],
    ['Do not touch machines or equipment.', 'prohibited touch'],
    ['Unauthorised persons keep out', 'prohibited entry'],
    ['No entry to restricted areas', 'prohibited entry'],
    ['मशीनों को न छुएँ', 'prohibited touch'],
    ['प्रतिबंधित क्षेत्र में प्रवेश न करें', 'prohibited entry'],
    ['Phones are allowed, but no photography', 'prohibited camera'],
    // The sign is for what is forbidden, never for the thing that is allowed.
    ['Mobile phones are allowed, photography is not', 'prohibited camera'],
    ['धूम्रपान वर्जित है', 'prohibited smoking'],
    ['पान मसाला, गुटखा और तंबाकू मना है।', 'prohibited chewing'],
    ['मोबाइल फ़ोन का प्रयोग न करें', 'prohibited mobile'],
    ['कैमरा लाना मना है', 'prohibited camera'],
    ['शराब पीकर प्रवेश निषेध', 'prohibited alcohol'],
  ])('forbids: %s', (line, expected) => expect(sign(line)).toBe(expected));

  it.each([
    ['Wear a safety helmet at all times', 'required helmet'],
    ['No helmet, no entry', 'required helmet'],
    ['No entry without safety shoes', 'required shoes'],
    ['Do not remove your mask', 'required mask'],
    ['Carry your ID card', 'required idCard'],
    ['No entry without a photo ID', 'required idCard'],
    ['Return this pass at the gate', 'required idCard'],
    ['हेलमेट पहनना अनिवार्य है', 'required helmet'],
    ['बिना पहचान पत्र प्रवेश निषेध', 'required idCard'],
    ['Stay with your host and keep out of restricted areas.', 'required escort'],
    ['No entry without an escort', 'required escort'],
    ['अपने होस्ट के साथ रहें', 'required escort'],
  ])('demands: %s', (line, expected) => expect(sign(line)).toBe(expected));

  // A wrong sign says the opposite of the text, so anything doubtful gets none.
  it.each([
    'Mobile phones are allowed in the lobby.',
    'Keep your phone on silent',
    'Do not forget your mobile phone',
    'No entry without giving your mobile number at the desk',
    'Mobile deposit is not required',
    'Smoking area is behind the canteen',
    'Emergency phone numbers are at the gate',
    'Please remove footwear',
    'Footwear is not allowed inside',
    'Helmets are not required in the office',
    'Do not pass under a suspended load',
    'Drinking water is available',
    'PAN card is not needed',
    'No escort is required',
    'Tell your host when you leave',
    'Restricted area ahead',
    'मोबाइल फोन की अनुमति है',
    'मशीन के पास न जाएँ',
    'पानी बर्बाद न करें',
  ])('gives no sign to: %s', (line) => expect(sign(line)).toBe('number'));

  it.each([
    'In an emergency, follow the alarm and go to the assembly point.',
    'Fire exit is on the left',
    'आपातकाल में असेंबली पॉइंट पर जाएँ',
  ])('shows the emergency sign: %s', (line) => expect(sign(line)).toBe('emergency assembly'));

  it('keeps the escort sign when the Hindi rule goes on to forbid a place', () => {
    expect(sign('अपने होस्ट के साथ रहें, प्रतिबंधित क्षेत्र में न जाएँ।')).toBe('required escort');
  });

  // The list an organisation starts with must not look half finished.
  it('has a sign for every one of the ten default rules', () => {
    const value = CONFIG_REGISTRY.find((d) => d.key === 'badge.instructions')?.default;
    const rules = String(value).split('\n');
    expect(rules).toHaveLength(10);
    expect(rules.map(sign)).toEqual([
      'prohibited smoking',
      'prohibited chewing',
      'prohibited mobile',
      'prohibited camera',
      'prohibited weapon',
      'prohibited touch',
      'required helmet',
      'required idCard',
      'required escort',
      'emergency assembly',
    ]);
    expect(noticeLayout(rules)).toMatchObject({ stacked: true, columns: 5 });
  });

  it('draws the red ring only for a prohibition', () => {
    const red = (line: string) => signShapes(signOf(line)).some((s) => s.stroke === '#c81e1e');
    expect(red('No smoking')).toBe(true);
    expect(red('Wear a helmet')).toBe(false);
    expect(red('Follow your host')).toBe(false);
  });
});

describe('noticeLayout', () => {
  const rules = (count: number, length = 40) =>
    Array.from({ length: count }, () => 'word '.repeat(length / 5).trim());

  it('makes a board of signs while the texts are short, two columns of cards otherwise', () => {
    expect([1, 2, 3, 4, 6, 8, 10].map((n) => noticeLayout(rules(n)).columns)).toEqual([
      1, 2, 3, 4, 3, 4, 5,
    ]);
    expect(noticeLayout(rules(10)).stacked).toBe(true);
    expect(noticeLayout(rules(10, 100))).toMatchObject({ stacked: false, columns: 2 });
  });

  it('gets smaller as the rules get more and longer', () => {
    const few = noticeLayout(rules(3));
    const many = noticeLayout(rules(10, 100));
    expect(many.signMm).toBeLessThan(few.signMm);
    expect(many.pt).toBeLessThan(few.pt);
    expect(many.pt).toBeGreaterThanOrEqual(10);
  });

  it('centres a short last row of the board and widens the odd card of two columns', () => {
    const board = noticeCells(5, { columns: 3, stacked: true });
    expect(board.map((c) => c.start)).toEqual([1, 3, 5, 2, 4]);
    const cards = noticeCells(3, { columns: 2, stacked: false });
    expect(cards.at(-1)).toEqual({ row: 1, start: 1, span: 4 });
  });
});
