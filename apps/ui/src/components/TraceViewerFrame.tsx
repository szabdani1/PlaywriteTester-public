// Playwright's trace viewer embedded in a page, themed like the app.
import { useCallback, useEffect, useRef } from 'react';
import { savePref } from '../lib/prefs.ts';
import { currentTheme, useAppTheme } from '../lib/theme.ts';

/**
 * Playwright's own trace viewer (served by the daemon from the installed
 * playwright-core at /trace-viewer/), embedded and restyled to match the app.
 *
 * The viewer is same-origin, so we can reach into its document: it is built on
 * VS Code theme variables (--vscode-*), which we point at the app's tokens, and
 * it keeps its dark/light choice in localStorage.theme, which we set to ours.
 */
export function TraceViewerFrame({ traceUrl }: { traceUrl: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const theme = useAppTheme();

  // The viewer reads its theme setting on startup; set it before the frame loads.
  setViewerThemeSetting(currentTheme());

  const apply = useCallback(() => {
    const doc = ref.current?.contentDocument;
    if (doc?.head) applyAppTheme(doc);
  }, []);

  // Restyle live when the app theme is toggled.
  useEffect(() => {
    setViewerThemeSetting(theme);
    apply();
  }, [theme, apply]);

  return (
    <iframe
      ref={ref}
      className="trace-frame"
      title="Playwright trace viewer"
      src={`/trace-viewer/index.html?trace=${encodeURIComponent(traceUrl)}`}
      onLoad={apply}
    />
  );
}

/** The viewer reads its theme from localStorage.theme (same origin as the app). */
function setViewerThemeSetting(theme: 'dark' | 'light') {
  savePref('theme', theme === 'dark' ? 'dark-mode' : 'light-mode');
}

/** Maps the viewer's VS Code theme variables onto the app's design tokens. */
const VARIABLES: Record<string, string> = {
  '--vscode-font-family': 'var(--pwt-font-sans)',
  '--vscode-editor-font-family': 'var(--pwt-font-mono)',
  '--vscode-editor-background': '--bg',
  '--vscode-sideBar-background': '--bg-elev',
  '--vscode-panel-background': '--bg-elev',
  '--vscode-editorWidget-background': '--surface',
  '--vscode-menu-background': '--surface',
  '--vscode-tab-activeBackground': '--surface-2',
  '--vscode-tab-inactiveBackground': '--bg-elev',
  '--vscode-tab-activeForeground': '--text',
  '--vscode-tab-inactiveForeground': '--text-muted',
  '--vscode-panelTitle-activeForeground': '--text',
  '--vscode-panelTitle-inactiveForeground': '--text-muted',
  '--vscode-panelTitle-activeBorder': '--accent',
  '--vscode-panel-border': '--border',
  '--vscode-editorGroup-border': '--border',
  '--vscode-sideBarSectionHeader-border': '--border',
  '--vscode-menu-separatorBackground': '--border',
  '--vscode-widget-border': '--border',
  '--vscode-foreground': '--text',
  '--vscode-editor-foreground': '--text',
  '--vscode-sideBarTitle-foreground': '--text',
  '--vscode-descriptionForeground': '--text-muted',
  '--vscode-disabledForeground': '--text-faint',
  '--vscode-editorCodeLens-foreground': '--text-faint',
  '--vscode-focusBorder': '--accent',
  '--vscode-textLink-foreground': '--accent-text',
  '--vscode-textLink-activeForeground': '--accent-hover',
  '--vscode-list-activeSelectionBackground': '--accent-soft',
  '--vscode-list-activeSelectionForeground': '--text',
  '--vscode-list-inactiveSelectionBackground': '--surface-2',
  '--vscode-list-inactiveSelectionForeground': '--text',
  '--vscode-list-hoverBackground': '--surface-2',
  '--vscode-list-focusOutline': '--accent',
  '--vscode-list-errorForeground': '--err',
  '--vscode-list-warningForeground': '--warn',
  '--vscode-toolbar-hoverBackground': '--surface-3',
  '--vscode-input-background': '--bg',
  '--vscode-input-foreground': '--text',
  '--vscode-input-border': '--border-strong',
  '--vscode-input-placeholderForeground': '--text-faint',
  '--vscode-button-background': '--accent',
  '--vscode-button-foreground': '--on-accent',
  '--vscode-button-hoverBackground': '--accent-hover',
  '--vscode-badge-background': '--surface-3',
  '--vscode-badge-foreground': '--text',
  '--vscode-errorForeground': '--err',
  '--vscode-inputValidation-errorBackground': '--err-soft',
  '--vscode-inputValidation-errorBorder': '--err',
  '--vscode-inputValidation-warningBackground': '--warn-soft',
  '--vscode-inputValidation-infoBackground': '--info-soft',
  '--vscode-charts-red': '--err',
  '--vscode-charts-green': '--ok',
  '--vscode-charts-blue': '--info',
  '--vscode-charts-yellow': '--warn',
  '--vscode-charts-orange': '--warn',
  '--vscode-charts-purple': '--accent-text',
  '--vscode-testing-iconPassed': '--ok',
  '--vscode-testing-iconFailed': '--err',
  '--vscode-scrollbarSlider-background': '--border-strong',
  '--vscode-scrollbarSlider-hoverBackground': '--text-faint',
  '--vscode-scrollbar-shadow': 'transparent',
  '--vscode-statusBar-background': '--bg-elev',
  '--vscode-statusBar-foreground': '--text-muted',
};

function applyAppTheme(doc: Document) {
  const tokens = getComputedStyle(document.documentElement);
  const value = (v: string) => (v.startsWith('--') ? tokens.getPropertyValue(v).trim() : v);
  const declarations = Object.entries(VARIABLES)
    .map(([name, v]) => `${name}: ${value(v)};`)
    .join('\n  ');

  const mode = currentTheme() === 'dark' ? 'dark-mode' : 'light-mode';
  doc.documentElement.classList.remove('dark-mode', 'light-mode');
  doc.documentElement.classList.add(mode);

  let style = doc.getElementById('pwt-theme') as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = 'pwt-theme';
  }
  // Appended last and with a stronger selector, so it wins over the viewer's own :root.dark-mode rules.
  style.textContent = `${fontFaces()}
:root:root:root {
  --pwt-font-sans: ${tokens.getPropertyValue('--font-sans')};
  --pwt-font-mono: ${tokens.getPropertyValue('--font-mono')};
  ${declarations}
  color-scheme: ${currentTheme()};
}
body { background: ${value('--bg')}; }
::selection { background: ${value('--accent-soft')}; }`;
  doc.head.appendChild(style);
}

/** The app's @font-face rules (Inter, JetBrains Mono), so the viewer can use the same fonts. */
function fontFaces(): string {
  const rules: string[] = [];
  for (const sheet of document.styleSheets) {
    let cssRules: CSSRuleList;
    try {
      cssRules = sheet.cssRules;
    } catch {
      continue; // cross-origin sheet
    }
    for (const rule of cssRules) if (rule instanceof CSSFontFaceRule) rules.push(rule.cssText);
  }
  return rules.join('\n');
}
