export const cardStyles = `
:root {
  color-scheme: light dark;
  font: var(--font-text-sm-size, 14px)/1.5 var(--font-sans, system-ui, sans-serif);
  --card-text: var(--color-text-primary, light-dark(#171717, #ececec));
  --card-secondary: var(--color-text-secondary, light-dark(#525252, #b4b4b4));
  --card-surface: var(--color-background-secondary, light-dark(#f5f5f5, #303030));
  --card-border: var(--color-border-primary, light-dark(#d4d4d4, #515151));
}
* { box-sizing: border-box; }
body { margin: 0; color: var(--card-text); background: transparent; }
section { padding: 16px; text-align: start; }
h2 { font-size: var(--font-heading-sm-size, 17px); font-weight: 650; }
h2, p, dl, dd { margin: 0; }
p + p, h2 + p { margin-block-start: 6px; }
button, input, textarea { font: inherit; color: inherit; }
button, input, textarea {
  min-height: 44px; border: 1px solid var(--card-border);
  border-radius: var(--border-radius-md, 10px); padding: 8px 12px;
  background: var(--color-background-primary, light-dark(#ffffff, #212121));
}
button { font-weight: 600; cursor: pointer; }
button.primary {
  background: var(--color-background-inverse, light-dark(#171717, #ececec));
  color: var(--color-text-inverse, light-dark(#ffffff, #171717));
  border-color: transparent;
}
button:disabled { opacity: .55; cursor: default; }
:focus-visible { outline: 2px solid var(--color-ring-primary, var(--card-text)); outline-offset: 2px; }
[role=status], .secondary { color: var(--card-secondary); }
[role=status]:not(:empty) { margin-block-start: 10px; }
[hidden] { display: none !important; }
`;

export const cardLanguage = `
function selectCardLanguage(element, requested, fallback) {
  const preferred = (typeof requested === "string" && requested) || document.documentElement?.lang || fallback;
  const base = preferred.toLowerCase().split("-")[0];
  const language = base === "iw" ? "he" : ["ru", "he", "en"].includes(base) ? base : "en";
  element.lang = language;
  element.dir = language === "he" ? "rtl" : "ltr";
  return language;
}
`;
