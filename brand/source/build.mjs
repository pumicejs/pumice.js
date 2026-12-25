// Writes every logo, icon, social card and token file in brand/, and the README banners in
// .github/, from geometry.mjs and palette.mjs.
//   node brand/source/build.mjs
// PNGs are rendered with a local Chrome (set CHROME to use another build). The social cards load
// Gabarito and Geist Mono from Google Fonts, so they need a connection.
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  BASELINE,
  DESCENDER,
  JOIN_FILL,
  P_BOX,
  P_STEM,
  WORD_BOX,
  letters,
  markPath,
  rect,
} from "./geometry.mjs";
import {
  brand,
  fonts,
  methods,
  radius,
  semantic,
  space,
  type,
} from "./palette.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const chrome =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temp = mkdtempSync(join(tmpdir(), "pumice-brand-"));

const write = (path, content) => {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
};

const svg = ({ x, y, width, height }, body, title = "pumice") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" role="img" aria-label="${title}">${body}</svg>\n`;

const word = letters();
const mark = markPath();
const smallMark = markPath({ small: true });

// ---- Logos: tight bounds, no padding -------------------------------------------------------
const wordmark = (ink, dot = ink) =>
  svg(
    WORD_BOX,
    `<path fill="${ink}" d="${mark}${word.body}"/><path fill="${dot}" d="${word.dot}"/>`,
  );

write("logo/pumice-wordmark-on-light.svg", wordmark(brand.basalt, brand.sea));
write("logo/pumice-wordmark-on-dark.svg", wordmark(brand.stone, brand.sulphur));
write("logo/pumice-wordmark-on-sulphur.svg", wordmark(brand.basalt));
write("logo/pumice-wordmark-black.svg", wordmark("#000000"));
write("logo/pumice-wordmark-white.svg", wordmark("#ffffff"));

for (const [name, ink] of Object.entries({
  basalt: brand.basalt,
  stone: brand.stone,
  black: "#000000",
  white: "#ffffff",
})) {
  write(
    `logo/pumice-mark-${name}.svg`,
    svg(P_BOX, `<path fill="${ink}" d="${mark}"/>`),
  );
  write(
    `logo/pumice-mark-small-${name}.svg`,
    svg(P_BOX, `<path fill="${ink}" d="${smallMark}"/>`),
  );
}

// ---- The waterline: the word floats on the baseline, only the p goes under -----------------
/** `box` is in logo units. The sea covers everything below the baseline; the stem is redrawn on it. */
const floating = (
  box,
  { sky, sea, ink, dot, under },
  { markOnly = false } = {},
) => {
  const p = `<path fill="${ink}" d="${mark}${JOIN_FILL}${markOnly ? "" : word.body}"/>`;
  return (
    `<path fill="${sky}" d="${rect(box.x, box.y, box.width, box.height)}"/>` +
    p +
    (markOnly ? "" : `<path fill="${dot}" d="${word.dot}"/>`) +
    `<path fill="${sea}" d="${rect(box.x, BASELINE, box.width, box.y + box.height - BASELINE)}"/>` +
    `<path fill="${under}" d="${rect(P_STEM.x, BASELINE, P_STEM.width, DESCENDER - BASELINE)}"/>`
  );
};

const schemes = {
  sulphur: {
    sky: brand.sulphur,
    sea: brand.sea,
    ink: brand.basalt,
    dot: brand.basalt,
    under: brand.sulphur,
  },
  stone: {
    sky: brand.stone,
    sea: brand.sea,
    ink: brand.basalt,
    dot: brand.sea,
    under: brand.stone,
  },
  sea: {
    sky: brand.sea,
    sea: brand.basalt,
    ink: brand.stone,
    dot: brand.sulphur,
    under: brand.sulphur,
  },
};

const bannerBox = { x: -48, y: -66, width: 720, height: 190 };
for (const [name, scheme] of Object.entries(schemes)) {
  write(
    `banner/pumice-banner-${name}.svg`,
    svg(bannerBox, floating(bannerBox, scheme)),
  );
}
// The READMEs of pumicejs/client and pumicejs/docs load theirs from here by URL, so these paths
// can't change on their own.
for (const [file, scheme] of [
  ["banner", schemes.sulphur],
  ["banner-client", schemes.stone],
  ["banner-docs", schemes.sea],
]) {
  write(`../.github/${file}.svg`, svg(bannerBox, floating(bannerBox, scheme)));
}

// ---- Icons ---------------------------------------------------------------------------------
const square = (size) => ({
  x: P_BOX.x + P_BOX.width / 2 - size / 2,
  y: P_BOX.y + P_BOX.height / 2 - size / 2,
  width: size,
  height: size,
});
const iconBox = square(140);
const appIcon = floating(iconBox, schemes.sulphur, { markOnly: true });
write("icon/app-icon.svg", svg(iconBox, appIcon));

// Under 32px: one flat tile, the simplified mark, tighter crop.
const favBox = square(128);
write(
  "icon/favicon.svg",
  svg(
    favBox,
    `<rect x="${favBox.x}" y="${favBox.y}" width="${favBox.width}" height="${favBox.height}" rx="28" fill="${brand.sulphur}"/>` +
      `<path fill="${brand.basalt}" d="${smallMark}"/>`,
  ),
);

// ---- PNG rendering -------------------------------------------------------------------------
const render = (html, path, width, height) => {
  const page = join(temp, "page.html");
  writeFileSync(page, html);
  mkdirSync(dirname(join(root, path)), { recursive: true });
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      `--user-data-dir=${join(temp, "profile")}`,
      "--force-device-scale-factor=1",
      "--default-background-color=00000000",
      "--virtual-time-budget=8000",
      `--window-size=${width},${height}`,
      `--screenshot=${join(root, path)}`,
      `file://${page}`,
    ],
    { stdio: "ignore" },
  );
};
const page = (body, head = "") =>
  `<!doctype html><meta charset="utf-8">${head}<style>*{margin:0;box-sizing:border-box}body{overflow:hidden}svg{display:block}</style>${body}`;

const pngFromSvg = (file, path, width, height = width) => {
  const source = readFileSync(join(root, file), "utf8").replace(
    "<svg ",
    `<svg width="${width}" height="${height}" `,
  );
  render(page(source), path, width, height);
};

pngFromSvg("icon/app-icon.svg", "icon/app-icon-1024.png", 1024);
pngFromSvg("icon/app-icon.svg", "icon/app-icon-512.png", 512);
pngFromSvg("icon/app-icon.svg", "icon/app-icon-192.png", 192);
pngFromSvg("icon/app-icon.svg", "icon/apple-touch-icon.png", 180);
for (const size of [48, 32, 16])
  pngFromSvg("icon/favicon.svg", `icon/favicon-${size}.png`, size);

const ratio = WORD_BOX.width / WORD_BOX.height;
for (const name of ["on-light", "on-dark", "black", "white"]) {
  pngFromSvg(
    `logo/pumice-wordmark-${name}.svg`,
    `logo/png/pumice-wordmark-${name}.png`,
    1600,
    Math.round(1600 / ratio),
  );
}

// favicon.ico: a directory of the PNGs, which every current browser reads.
{
  const images = [16, 32, 48].map((size) => ({
    size,
    data: readFileSync(join(root, `icon/favicon-${size}.png`)),
  }));
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const entry = 6 + i * 16;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  write(
    "icon/favicon.ico",
    Buffer.concat([header, ...images.map((image) => image.data)]),
  );
}

// ---- Social cards, 1280 × 640 (GitHub's social preview size) --------------------------------
const cards = [
  [
    "pumice-js",
    schemes.sulphur,
    "Typed APIs from a folder of files",
    "npm install pumice.js",
  ],
  [
    "client",
    schemes.stone,
    "A typed client from your running API",
    "npm install @pumicejs/client",
  ],
  [
    "docs",
    schemes.sea,
    "HTML, OpenAPI, Markdown and MCP docs",
    "npm install @pumicejs/docs",
  ],
];
const scale = (1280 - 2 * 88) / WORD_BOX.width; // the word fills the card between 88px margins
const cardBox = {
  x: 16 - 88 / scale,
  y: BASELINE - 384 / scale,
  width: 1280 / scale,
  height: 640 / scale,
};
const fontLink =
  '<link href="https://fonts.googleapis.com/css2?family=Gabarito:wght@600;700&family=Geist+Mono:wght@400;500&display=block" rel="stylesheet">';
for (const [name, scheme, line, command] of cards) {
  render(
    page(
      `<div style="position:relative;width:1280px;height:640px">` +
        svg(cardBox, floating(cardBox, scheme)).replace(
          "<svg ",
          '<svg width="1280" height="640" ',
        ) +
        `<div style="position:absolute;left:180px;right:88px;top:438px;color:${brand.stone}">` +
        `<p style="font:700 52px/1.1 Gabarito;letter-spacing:-.01em">${line}</p>` +
        `<p style="font:500 28px/1.3 'Geist Mono';margin-top:18px;color:${brand.sulphur}">${command}</p></div></div>`,
      fontLink,
    ),
    `social/${name}.png`,
    1280,
    640,
  );
}

// ---- Tokens --------------------------------------------------------------------------------
const block = (rows, column) =>
  rows.map((row) => `  --pumice-${row[0]}: ${row[column]};`).join("\n");
const all = [...semantic, ...methods];
write(
  "tokens/pumice.css",
  `/* Generated by brand/source/build.mjs. Edit palette.mjs, not this file. */
:root {
${Object.entries(brand)
  .map(([name, value]) => `  --pumice-${name}: ${value};`)
  .join("\n")}

${block(all, 1)}

  --pumice-font-display: ${fonts.display};
  --pumice-font-sans: ${fonts.sans};
  --pumice-font-mono: ${fonts.mono};

${space.map((px) => `  --pumice-space-${px}: ${px}px;`).join("\n")}

${radius.map(([name, value]) => `  --pumice-${name}: ${value};`).join("\n")}
}

html.dark,
[data-theme="dark"] {
${block(all, 2)}
}
`,
);
write(
  "tokens/tokens.json",
  JSON.stringify(
    {
      brand,
      themes: {
        light: Object.fromEntries(all.map(([name, light]) => [name, light])),
        dark: Object.fromEntries(all.map(([name, , dark]) => [name, dark])),
      },
      fonts,
      type: Object.fromEntries(
        type.map(
          ([name, family, fontSize, lineHeight, fontWeight, letterSpacing]) => [
            name,
            { family, fontSize, lineHeight, fontWeight, letterSpacing },
          ],
        ),
      ),
      space: Object.fromEntries(space.map((px) => [px, `${px}px`])),
      radius: Object.fromEntries(
        radius.map(([name, value]) => [name.replace("radius-", ""), value]),
      ),
    },
    null,
    2,
  ) + "\n",
);

rmSync(temp, { recursive: true, force: true });
