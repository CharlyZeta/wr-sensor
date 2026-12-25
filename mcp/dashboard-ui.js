/**
 * Everything the dashboard needs to render without network or client-side code (FIX-0014):
 * escaping, stylesheet, icons and charts. The page carries no <script>.
 */

const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
const escapeHtml = value => String(value).replace(/[&<>"'`]/g, char => HTML_ENTITIES[char]);

// Escapes every string (object keys included) of the data read from the project, so a new
// field in the template cannot be forgotten.
function escapeData(value) {
  if (typeof value === 'string') return escapeHtml(value);
  if (Array.isArray(value)) return value.map(escapeData);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [escapeHtml(key), escapeData(item)]));
  }
  return value;
}

// ---------------------------------------------------------------------------
// Icons: 24x24 strokes
// ---------------------------------------------------------------------------
const ICONS = {
  activity: '<path d="M2 12h4l3-8 6 16 3-8h4"/>',
  'bar-chart': '<path d="M5 20v-6M12 20V4M19 20V10"/>',
  'bar-chart-2': '<path d="M5 20V10M12 20v-6M19 20V4"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4M9 13v2M15 13v2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M10 10h4v4h-4zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  'file-text': '<path d="M6 2h8l5 5v15H6zM14 2v5h5M9 12h7M9 16h7"/>',
  github: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-5 4-12 5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M4 19l6-5 3 2 4-4 4 4"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  'list-checks': '<path d="M3 6l2 2 3-4M3 16l2 2 3-4M12 6h9M12 17h9"/>',
  'pie-chart': '<path d="M12 3a9 9 0 1 0 9 9h-9zM16 3.500a9 9 0 0 1 4.500 4.500H16z"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>',
  'shield-check': '<path d="M12 2l8 3v6c0 5-3 9-8 11-5-2-8-6-8-11V5zM8 12l3 3 5-6"/>',
  split: '<path d="M12 21v-8L4 5M12 13l8-8M4 10V5h5M15 5h5v5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  terminal: '<path d="M4 6l6 6-6 6M12 19h8"/>',
  'trending-up': '<path d="M2 17l7-7 4 4 8-8M15 6h6v6"/>',
  wrench: '<path d="M20 6a5 5 0 0 1-7 6l-7 8-3-3 8-7a5 5 0 0 1 6-7l-3 3 3 3z"/>'
};

function icon(name, className) {
  if (!ICONS[name]) throw new Error(`Unknown dashboard icon: ${name}`);
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

// ---------------------------------------------------------------------------
// Charts. Labels arrive already escaped (escapeData).
// ---------------------------------------------------------------------------
const PALETTE = ['#06B6D4', '#F59E0B', '#10B981', '#8B5CF6', '#EF4444'];
const toNumber = value => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

function donut(entries, { colors = PALETTE, legend = false } = {}) {
  const slices = entries.map(([label, value], index) => ({ label, value: toNumber(value), color: colors[index % colors.length] }));
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  let offset = 0;
  // pathLength makes the circumference 100, so every arc is a percentage.
  const arcs = slices.filter(slice => slice.value > 0).map(slice => {
    const size = (slice.value / total) * 100;
    const arc = `<circle cx="60" cy="60" r="46" pathLength="100" fill="none" stroke="${slice.color}" stroke-width="18" stroke-dasharray="${size.toFixed(2)} ${(100 - size).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"><title>${slice.label}: ${slice.value}</title></circle>`;
    offset += size;
    return arc;
  }).join('');
  const key = legend
    ? `<div class="legend">${slices.map(slice => `<span><svg viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" fill="${slice.color}"/></svg>${slice.label}</span>`).join('')}</div>`
    : '';
  return `<div class="chart" data-values="${slices.map(slice => slice.value).join(',')}"><svg class="donut" viewBox="0 0 120 120" role="img" aria-label="${slices.map(slice => `${slice.label}: ${slice.value}`).join(', ')}"><circle cx="60" cy="60" r="46" fill="none" stroke="#1F2937" stroke-width="18"/><g transform="rotate(-90 60 60)">${arcs}</g></svg>${key}</div>`;
}

function bars(entries, color) {
  const rows = entries.map(([label, value]) => [label, toNumber(value)]);
  const max = Math.max(1, ...rows.map(([, value]) => value));
  return `<div class="chart" data-values="${rows.map(([, value]) => value).join(',')}">${rows.map(([label, value]) => `<div class="bar-row"><span class="bar-label" title="${label}">${label}</span><span class="bar-track"><span style="width:${((value / max) * 100).toFixed(1)}%;background:${color}"></span></span><span class="bar-value">${value}</span></div>`).join('')}</div>`;
}

// ---------------------------------------------------------------------------
// Stylesheet: only the utility classes the template uses (a test checks none is missing).
// ---------------------------------------------------------------------------
const COLORS = {
  black: '0 0 0', white: '255 255 255',
  'gray-200': '229 231 235', 'gray-300': '209 213 219', 'gray-400': '156 163 175', 'gray-500': '107 114 128',
  'gray-600': '75 85 99', 'gray-700': '55 65 81', 'gray-800': '31 41 55',
  sddDark: '11 15 23', sddCard: '17 24 39', sddBorder: '31 41 55',
  sddCyan: '6 182 212', sddEmerald: '16 185 129', sddAmber: '245 158 11', sddPurple: '139 92 246'
};
const selector = name => `.${name.replace(/[^\w-]/g, char => `\\${char}`)}`;
const rule = (name, body, suffix = '') => `${selector(name)}${suffix}{${body}}`;
const color = spec => {
  const [name, alpha] = spec.split('/');
  return `rgb(${COLORS[name]}${alpha ? ` / ${alpha}%` : ''})`;
};
const rem = step => `${Number(step) * 0.25}rem`;
const each = (list, build) => list.split(' ').map(build).join('\n');

const STATIC = {
  flex: 'display:flex', grid: 'display:grid', 'flex-1': 'flex:1 1 0%', 'flex-col': 'flex-direction:column', 'flex-wrap': 'flex-wrap:wrap',
  'items-center': 'align-items:center', 'items-start': 'align-items:flex-start', 'items-end': 'align-items:flex-end',
  'justify-between': 'justify-content:space-between', 'justify-center': 'justify-content:center', 'justify-end': 'justify-content:flex-end',
  'grid-cols-1': 'grid-template-columns:repeat(1,minmax(0,1fr))', 'grid-cols-2': 'grid-template-columns:repeat(2,minmax(0,1fr))', 'col-span-2': 'grid-column:span 2/span 2',
  'w-full': 'width:100%', 'max-w-7xl': 'max-width:80rem', 'mx-auto': 'margin-left:auto;margin-right:auto',
  'min-h-screen': 'min-height:100vh', 'min-h-[180px]': 'min-height:180px', 'min-h-[200px]': 'min-height:200px',
  sticky: 'position:sticky', 'top-0': 'top:0', 'z-50': 'z-index:50', 'overflow-hidden': 'overflow:hidden',
  border: 'border-width:1px', 'border-b': 'border-bottom-width:1px', 'border-t': 'border-top-width:1px',
  rounded: 'border-radius:.25rem', 'rounded-md': 'border-radius:.375rem', 'rounded-lg': 'border-radius:.5rem', 'rounded-xl': 'border-radius:.75rem',
  'rounded-full': 'border-radius:9999px', 'rounded-t': 'border-top-left-radius:.25rem;border-top-right-radius:.25rem',
  'text-[8px]': 'font-size:8px', 'text-[10px]': 'font-size:10px', 'text-[11px]': 'font-size:11px',
  'text-xs': 'font-size:.75rem;line-height:1rem', 'text-sm': 'font-size:.875rem;line-height:1.25rem', 'text-base': 'font-size:1rem;line-height:1.5rem',
  'text-lg': 'font-size:1.125rem;line-height:1.75rem', 'text-xl': 'font-size:1.25rem;line-height:1.75rem', 'text-3xl': 'font-size:1.875rem;line-height:2.25rem',
  'text-center': 'text-align:center', uppercase: 'text-transform:uppercase', 'tracking-tight': 'letter-spacing:-.025em', 'tracking-wider': 'letter-spacing:.05em',
  'font-medium': 'font-weight:500', 'font-semibold': 'font-weight:600', 'font-bold': 'font-weight:700', 'font-extrabold': 'font-weight:800', 'font-black': 'font-weight:900',
  'font-mono': 'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
  'line-clamp-1': 'overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1',
  'line-clamp-2': 'overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2',
  'backdrop-blur': 'backdrop-filter:blur(8px)', transition: 'transition:color .15s,background-color .15s,border-color .15s',
  'animate-pulse': 'animation:pulse 2s cubic-bezier(.4,0,.6,1) infinite',
  'bg-gradient-to-r': 'background-image:linear-gradient(to right,rgb(6 182 212),rgb(16 185 129))',
  'bg-gradient-to-br': 'background-image:linear-gradient(to bottom right,rgb(6 182 212),rgb(16 185 129))',
  'shadow-lg': 'box-shadow:0 10px 15px -3px rgb(6 182 212 / 20%),0 4px 6px -4px rgb(6 182 212 / 20%)'
};

const SPACING = { p: ['padding'], px: ['padding-left', 'padding-right'], py: ['padding-top', 'padding-bottom'], pt: ['padding-top'], mt: ['margin-top'], mb: ['margin-bottom'], ml: ['margin-left'], mr: ['margin-right'], gap: ['gap'], w: ['width'], h: ['height'] };

const CSS = [
  '*,::before,::after{box-sizing:border-box;border:0 solid #1F2937}',
  'html{line-height:1.5;-webkit-text-size-adjust:100%}',
  'body,h1,h2,h3,h4,p,ul{margin:0;padding:0}h1,h2,h3,h4{font-size:inherit;font-weight:inherit}ul{list-style:none}a{color:inherit;text-decoration:none}',
  'img,svg{display:block;max-width:100%}img{height:auto}svg{flex-shrink:0}code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:1em}',
  'body{background-color:#0B0F17;color:#F3F4F6;font-family:system-ui,-apple-system,sans-serif;overflow-wrap:anywhere}',
  '.glass-card{background:rgba(17,24,39,.75);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.08)}.glass-card:hover{border-color:rgba(6,182,212,.4)}',
  '.neon-text-cyan{text-shadow:0 0 12px rgba(6,182,212,.5)}.neon-text-emerald{text-shadow:0 0 12px rgba(16,185,129,.5)}',
  '.custom-scrollbar::-webkit-scrollbar{width:6px;height:6px}.custom-scrollbar::-webkit-scrollbar-thumb{background:#374151;border-radius:4px}',
  '.chart{width:100%}.donut{width:150px;height:150px;margin:0 auto}',
  '.legend{display:flex;flex-wrap:wrap;justify-content:center;gap:.25rem .75rem;margin-top:.75rem;font-size:10px;color:#9CA3AF}.legend span{display:flex;align-items:center;gap:.3rem}.legend svg{width:10px;height:10px}',
  '.bar-row{display:flex;align-items:center;gap:.5rem;font-size:10px;color:#9CA3AF;padding:.2rem 0}.bar-label{width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar-track{flex:1;height:.6rem;background:#1F2937;border-radius:3px;overflow:hidden}.bar-track span{display:block;height:100%}.bar-value{min-width:1.5rem;text-align:right;color:#F3F4F6}',
  '@keyframes pulse{50%{opacity:.5}}@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}',
  ...Object.entries(STATIC).map(([name, body]) => rule(name, body)),
  each('p-2 p-3 p-4 p-5 p-6 px-2 px-2.5 px-3 px-6 py-0.5 py-1 py-1.5 py-4 py-6 py-8 pt-2 pt-3 mt-0.5 mt-1 mt-2 mt-3 mt-4 mb-1 mb-2 mb-3 mb-4 ml-1.5 mr-1 mr-2 gap-1 gap-1.5 gap-2 gap-3 gap-4 gap-6 w-2 w-4 w-5 w-9 h-1.5 h-2 h-4 h-5 h-9 h-16', name => {
    const [kind, step] = name.split('-');
    return rule(name, SPACING[kind].map(property => `${property}:${rem(step)}`).join(';'));
  }),
  each('space-x-3 space-x-4 space-y-1 space-y-2 space-y-3 space-y-4 space-y-6 space-y-8', name => {
    const [, axis, step] = name.split('-');
    return rule(name, `margin-${axis === 'x' ? 'left' : 'top'}:${rem(step)}`, '>*+*');
  }),
  each('bg-black/30 bg-black/40 bg-gray-600 bg-gray-700 bg-gray-800 bg-sddAmber bg-sddAmber/20 bg-sddCard bg-sddCard/60 bg-sddCard/80 bg-sddCyan bg-sddCyan/5 bg-sddCyan/10 bg-sddCyan/20 bg-sddDark/80 bg-sddDark/90 bg-sddEmerald bg-sddEmerald/20 bg-sddEmerald/70 bg-sddPurple bg-sddPurple/5 bg-sddPurple/20', name => rule(name, `background-color:${color(name.slice(3))}`)),
  each('border-gray-700 border-sddAmber/30 border-sddBorder border-sddBorder/60 border-sddBorder/80 border-sddCyan/20 border-sddCyan/30 border-sddEmerald/30 border-sddPurple/30', name => rule(name, `border-color:${color(name.slice(7))}`)),
  each('text-black text-white text-gray-200 text-gray-300 text-gray-400 text-gray-500 text-gray-600 text-sddAmber text-sddCyan text-sddEmerald text-sddPurple', name => rule(name, `color:${color(name.slice(5))}`)),
  rule('hover:bg-gray-700', `background-color:${color('gray-700')}`, ':hover'),
  rule('hover:border-sddCyan/50', `border-color:${color('sddCyan/50')}`, ':hover'),
  rule('hover:text-gray-300', `color:${color('gray-300')}`, ':hover'),
  ...[['sm', 640, [2, 4]], ['md', 768, [2, 3]], ['lg', 1024, [3, 4]]].map(([prefix, width, columns]) =>
    `@media (min-width:${width}px){${columns.map(count => rule(`${prefix}:grid-cols-${count}`, `grid-template-columns:repeat(${count},minmax(0,1fr))`)).join('')}}`)
].join('\n');

module.exports = { escapeHtml, escapeData, icon, donut, bars, CSS };
