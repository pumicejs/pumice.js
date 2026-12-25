export const brand = {
  sulphur: "#f2e74b",
  sea: "#0c4a53",
  basalt: "#13201f",
  stone: "#e2e0d9",
};

// [name, light, dark, usage]
export const semantic = [
  ["bg", "#ffffff", "#0f1918", "Page background."],
  ["bg-raised", "#f5f4f1", "#172423", "Sidebars, cards, code blocks."],
  ["bg-muted", "#e9e7e1", "#22322f", "Hover and selected fills, inline code."],
  [
    "text",
    "#13201f",
    "#f3f2ee",
    "Headings and body copy on bg, bg-raised and bg-muted.",
  ],
  [
    "text-muted",
    "#4f5c5a",
    "#adb9b6",
    "Secondary copy and captions on bg, bg-raised and bg-muted.",
  ],
  [
    "border",
    "#d9d6ce",
    "#2a3b39",
    "Decorative dividers. Never the only edge of a control.",
  ],
  [
    "border-strong",
    "#7d8886",
    "#6f807d",
    "Edges of inputs and controls, 3:1 on bg and bg-raised.",
  ],
  [
    "link",
    "#0c4a53",
    "#8fd3cd",
    "Links and active navigation on bg, bg-raised and bg-muted.",
  ],
  [
    "accent",
    "#f2e74b",
    "#f2e74b",
    "The one loud fill: primary button, current item. Never text on a light ground.",
  ],
  ["on-accent", "#13201f", "#13201f", "Text and icons on accent."],
  ["focus", "#0c4a53", "#f2e74b", "Focus ring, 2px solid with a 2px offset."],
];

export const methods = [
  ["method-get", "#1f5bb5", "#8ab8f5", "GET, always beside the word."],
  ["method-post", "#1b7040", "#7fd09b", "POST, always beside the word."],
  ["method-put", "#87560a", "#eab95e", "PUT, always beside the word."],
  ["method-patch", "#6d45b5", "#c3a8f2", "PATCH, always beside the word."],
  ["method-delete", "#b53326", "#f59a8c", "DELETE, always beside the word."],
  ["method-options", "#0f6670", "#8fd3cd", "OPTIONS, always beside the word."],
  ["method-head", "#4f5c5a", "#adb9b6", "HEAD, always beside the word."],
];

export const fonts = {
  display: '"Gabarito", "Geist", system-ui, sans-serif',
  sans: '"Geist", system-ui, -apple-system, "Segoe UI", sans-serif',
  mono: '"Geist Mono", ui-monospace, "SFMono-Regular", Menlo, monospace',
};

// [name, family, size, line height, weight, letter spacing, usage]
export const type = [
  [
    "display",
    "display",
    "56px",
    1.02,
    700,
    "-0.02em",
    "One per page: landing and cover headlines.",
  ],
  ["title", "display", "36px", 1.1, 700, "-0.015em", "Page titles."],
  ["heading", "display", "24px", 1.2, 600, "-0.01em", "Section headings."],
  [
    "body",
    "sans",
    "16px",
    1.6,
    400,
    "0",
    "Running text, at most 70 characters a line.",
  ],
  [
    "label",
    "sans",
    "14px",
    1.4,
    500,
    "0",
    "Buttons, navigation, table heads. Sentence case.",
  ],
  [
    "small",
    "sans",
    "13px",
    1.5,
    400,
    "0",
    "Captions and footnotes. Nothing goes smaller.",
  ],
  [
    "code",
    "mono",
    "14px",
    1.6,
    400,
    "0",
    "Code, routes, package names and commands.",
  ],
];

export const space = [4, 8, 12, 16, 24, 32, 48, 64];

export const radius = [
  ["radius-sm", "4px", "Method tags, inline code."],
  ["radius-md", "6px", "Buttons, inputs."],
  ["radius-lg", "12px", "Cards, code blocks, dialogs."],
];

const channel = (v) =>
  v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) =>
    channel(parseInt(hex.slice(i, i + 2), 16) / 255),
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
