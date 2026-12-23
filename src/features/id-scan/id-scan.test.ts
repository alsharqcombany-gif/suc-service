import assert from "node:assert/strict";
import { test } from "node:test";
import { ARABIC_DIGIT_TEMPLATES } from "./arabic-digit-templates";
import { classifyShape, readArabicDigitLines, SHAPE_SIZE } from "./arabic-digits";
import { straightenCard, stretchContrast } from "./card-image";
import { agreedIdNumber, findIdNumbers, hasValidCheckDigit, toWesternDigits } from "./number";
import { CARD_RATIO, checkCardPhoto, type GrayImage, type PhotoProblem } from "./quality";

// Made-up numbers with a valid check digit.
const IQAMA = "2000000006", NATIONAL = "1000000008";

test("ID numbers need 10 digits, a first digit of 1 or 2, and a valid check digit", () => {
  assert.ok(hasValidCheckDigit(IQAMA) && hasValidCheckDigit(NATIONAL));
  assert.deepEqual(findIdNumbers(`NAME\n${IQAMA}\n2028/11/30`), [IQAMA]);
  assert.deepEqual(findIdNumbers("2000 000 006"), [IQAMA]);
  assert.deepEqual(findIdNumbers("٢٠٠٠٠٠٠٠٠٦"), [IQAMA]);
  for (const wrong of ["2000000016", "3000000004", "200000000", "20000000060", "7000000005", ""]) assert.deepEqual(findIdNumbers(wrong), [], wrong);
  assert.equal(toWesternDigits("٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹"), "0123456789 0123456789");
});

test("one misread digit is always refused", () => {
  for (let at = 1; at < 10; at += 1) for (let digit = 0; digit < 10; digit += 1) {
    if (String(digit) === IQAMA[at]) continue;
    assert.equal(agreedIdNumber([IQAMA.slice(0, at) + digit + IQAMA.slice(at + 1)]), null);
  }
});

test("readings that disagree give no number", () => {
  assert.equal(agreedIdNumber([IQAMA, "", IQAMA]), IQAMA);
  assert.equal(agreedIdNumber([IQAMA, NATIONAL]), null);
  assert.equal(agreedIdNumber(["", "SAUDI ARABIA"]), null);
});

type Options = Partial<{ card: number; ink: number; fill: number; shiftX: number; shiftY: number; skew: number; blur: number; print: boolean; glare: boolean }>;

/** A drawn card on a table: rows of small upright strokes stand for its print. */
function photo({ card = 200, ink = 40, fill = 0.85, shiftX = 0, shiftY = 0, skew = 0, blur = 0, print = true, glare = false }: Options = {}): GrayImage {
  const width = 900, height = Math.round(width / CARD_RATIO);
  const cardWidth = width * fill, cardHeight = cardWidth / CARD_RATIO;
  let data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const u = x - width / 2 - shiftX - skew * (y - height / 2) * -1, v = y - height / 2 - shiftY - skew * (x - width / 2);
    let value = Math.round(card * 0.4);
    if (Math.abs(u) < cardWidth / 2 && Math.abs(v) < cardHeight / 2) {
      value = card;
      const row = Math.floor((v + cardHeight / 2) / 50), inRow = (v + cardHeight / 2) % 50, column = Math.floor(u + cardWidth / 2) % 14;
      if (print && row > 0 && row < 9 && inRow < 22 && Math.abs(u) < cardWidth * 0.4 && (column < 4 || inRow < 4)) value = ink;
      if (glare && Math.hypot(u, v) < 130) value = 255;
    }
    data[y * width + x] = value;
  }
  for (let pass = 0; pass < blur; pass += 1) {
    const next = data.slice();
    for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) sum += data[(y + dy) * width + x + dx];
      next[y * width + x] = sum / 9;
    }
    data = next;
  }
  return { data, width, height };
}

test("a clear, complete, well-lit card is accepted and located", () => {
  for (const options of [{}, { fill: 0.76 }, { fill: 0.93 }, { shiftX: 30, shiftY: -15 }, { skew: 0.04 }, { card: 120, ink: 25 }] satisfies Options[]) {
    const { problems, card } = checkCardPhoto(photo(options));
    assert.deepEqual(problems, [], JSON.stringify(options));
    assert.ok(card);
  }
  const { card } = checkCardPhoto(photo());
  assert.ok(Math.abs(card!.topLeft.x - 67) < 6 && Math.abs(card!.bottomRight.x - 832) < 6);
});

test("each kind of bad photo is refused with its own reason", () => {
  const cases: [PhotoProblem, Options][] = [
    ["dark", { card: 60, ink: 8 }], ["overexposed", { card: 255, ink: 120 }], ["glare", { glare: true }], ["blurry", { blur: 14 }],
    ["edges", { shiftX: 150 }], ["edges", { shiftY: 110 }], ["edges", { fill: 1.2 }], ["tooFar", { fill: 0.62 }], ["unreadable", { print: false }],
  ];
  for (const [problem, options] of cases) assert.ok(checkCardPhoto(photo(options)).problems.includes(problem), `${problem}: ${JSON.stringify(checkCardPhoto(photo(options)).problems)}`);
});

test("a clear photo stays accepted when no number can be read from it", () => {
  const image = photo();
  const { problems, card } = checkCardPhoto(image);
  const straight = straightenCard(image, card!);
  assert.deepEqual(problems, []);
  assert.equal(agreedIdNumber([readArabicDigitLines(straight), readArabicDigitLines(stretchContrast(straight))]), null);
});

test("Arabic digit samples cover every digit and unlike shapes are refused", () => {
  assert.deepEqual([...new Set(ARABIC_DIGIT_TEMPLATES.map(([label]) => label))].sort(), ["/", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  for (const [, text] of ARABIC_DIGIT_TEMPLATES) assert.equal(atob(text).length, SHAPE_SIZE);
  assert.equal(classifyShape(new Float32Array(SHAPE_SIZE).fill(1), [{ label: "1", shape: new Float32Array(SHAPE_SIZE) }]), "?");
});
