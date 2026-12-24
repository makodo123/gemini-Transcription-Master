import colors from 'tailwindcss/colors';
import plugin from 'tailwindcss/plugin';

/**
 * 深色模式：元件照樣寫 bg-slate-50、text-indigo-600，實際顏色由 CSS 變數決定，跟著系統設定切換，
 * 不用每個元件都寫兩套。左邊是元件用的名稱，右邊是 [淺色, 深色]。
 * 同一個名稱在文字和底色需要不同的深色（按鈕底色要深、文字連結要亮），所以分開列。
 */
const { slate, indigo, amber, red, green } = colors;
const BACKGROUND = {
  surface: ['#ffffff', slate[800]],
  'slate-50': [slate[50], slate[900]], 'slate-100': [slate[100], slate[700]], 'slate-200': [slate[200], slate[700]],
  'slate-300': [slate[300], slate[600]], 'slate-400': [slate[400], slate[500]], 'slate-500': [slate[500], slate[400]],
  'slate-600': [slate[600], slate[300]], 'slate-700': [slate[700], slate[200]], 'slate-800': [slate[800], slate[100]], 'slate-900': [slate[900], slate[50]],
  'indigo-50': [indigo[50], '#272a5c'], 'indigo-100': [indigo[100], '#33377a'], 'indigo-200': [indigo[200], indigo[800]], 'indigo-300': [indigo[300], indigo[600]],
  'amber-50': [amber[50], '#3d2a10'], 'amber-100': [amber[100], '#57400f'], 'amber-200': [amber[200], amber[800]], 'amber-300': [amber[300], amber[700]],
  'red-50': [red[50], '#4a1d24'],
};
const TEXT = {
  'indigo-600': [indigo[600], indigo[300]], 'indigo-700': [indigo[700], indigo[300]], 'indigo-800': [indigo[800], indigo[200]], 'indigo-900': [indigo[900], indigo[100]],
  'amber-600': [amber[600], amber[400]], 'amber-700': [amber[700], amber[400]], 'amber-800': [amber[800], amber[300]], 'amber-900': [amber[900], amber[200]],
  'red-600': [red[600], red[400]], 'red-700': [red[700], red[300]],
  'green-500': [green[500], green[400]], 'green-600': [green[600], green[400]],
};

const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' ');
const variables = theme => Object.fromEntries([['c', BACKGROUND], ['t', TEXT]].flatMap(([prefix, set]) =>
  Object.entries(set).map(([name, pair]) => [`--${prefix}-${name}`, channels(pair[theme])])));
/** { 'slate-50': … } → { slate: { 50: 'rgb(var(--c-slate-50) / <alpha-value>)' } } */
const palette = (prefix, set) => Object.keys(set).reduce((result, name) => {
  const value = `rgb(var(--${prefix}-${name}) / <alpha-value>)`;
  const [hue, shade] = name.split('-');
  return { ...result, [hue]: shade ? { ...result[hue], [shade]: value } : value };
}, {});

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './index.tsx', './App.tsx', './components/**/*.tsx', './utils/speakerColors.ts'],
  theme: {
    extend: {
      colors: palette('c', BACKGROUND),
      textColor: palette('t', TEXT),
    },
  },
  plugins: [
    plugin(({ addBase, addVariant }) => {
      addBase({
        ':root': { ...variables(0), colorScheme: 'light dark' },
        '@media (prefers-color-scheme: dark)': { ':root': variables(1) },
      });
      // 觸控為主的裝置（手機、平板）
      addVariant('touch', '@media (pointer: coarse)');
    }),
  ],
};
