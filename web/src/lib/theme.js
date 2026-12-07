// The site is dark only. The inline <head> script of each page sets data-theme="dark" before paint;
// these two helpers remain for code that asks which theme is on (the chart, the landing's shader).
const listeners = new Set();

export const theme = () => document.documentElement.dataset.theme || 'dark';
export function onTheme(fn) { listeners.add(fn); return () => listeners.delete(fn); }
