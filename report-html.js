// Generates a standalone HTML report from a Node.js audit.
const { audit, report } = require('./audit');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const escape = value => String(value ?? '').replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const size = bytes => bytes === null ? '—' : (bytes / 1024).toFixed(1) + ' КБ';

// Do not publish machine-specific local paths in a report.
function publicReport(raw) {
  const r = structuredClone(raw);
  if (!r.target.startsWith('file:')) return r;
  const root = path.dirname(fileURLToPath(r.target));
  const originalTarget = r.target;
  const relative = url => url.startsWith('file:') ? path.relative(root, fileURLToPath(url)).replaceAll('\\', '/') : url;
  const replacements = [[originalTarget, relative(originalTarget)], ...r.assets.map(a => [a.url, relative(a.url)])].sort((a,b) => b[0].length-a[0].length);
  const clean = value => replacements.reduce((s,[url,replacement]) => s.split(url).join(replacement), value);
  r.target = 'Локальная копия портфолио / ' + relative(originalTarget);
  r.assets = r.assets.map(a => ({...a, url: relative(a.url), status: a.status === 'OK' ? 'OK' : clean(a.status).split(root).join('.') }));
  r.issues = r.issues.map(i => ({ ...i, message: clean(i.message).split(root).join('.') }));
  return r;
}

function html(r) {
  const categories = ['SEO', 'Доступность', 'Производительность', 'Безопасность'];
  const errors = r.issues.filter(i => i.level === 'error').length;
  const warnings = r.issues.length - errors;
  const cards = categories.map(category => {
    const items = r.issues.filter(i => i.category === category);
    return `<section class="card"><div class="card-title"><h2>${escape(category)}</h2><span class="${items.length ? 'warn' : 'ok'}">${items.length ? items.length + ' замеч.' : 'Без замечаний'}</span></div>${items.length ? `<ul>${items.map(i => `<li><strong class="${i.level === 'error' ? 'error' : 'warn'}">${i.level === 'error' ? 'Ошибка' : 'Совет'}</strong> ${escape(i.message)}</li>`).join('')}</ul>` : '<p class="muted">В пределах выполненных проверок проблем не обнаружено.</p>'}</section>`;
  }).join('');
  const rows = r.assets.map(a => `<tr><td>${escape(a.url)}</td><td>${escape(a.type)}</td><td>${escape(size(a.bytes))}</td><td>${escape(a.status)}</td></tr>`).join('');
  return `<!doctype html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Отчёт статического аудита портфолио на Node.js"><title>Аудит портфолио</title><style>
  *{box-sizing:border-box}body{background:#e7e9df;color:#30372c;margin:0;font:15px/1.55 Arial,sans-serif}header{background:#343e2b;color:#f5f6ef;border-bottom:4px solid #a79a6d;padding:19px 24px}header strong{letter-spacing:.12em}main{max-width:960px;margin:36px auto;padding:0 18px}h1{font-size:32px;line-height:1.15;margin:0 0 8px}h2{font-size:19px;margin:0}.muted{color:#616b5b}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0}.metric,.card{border:1px solid #aeb3a1;background:#fafaf4;border-radius:4px;padding:18px}.metric strong{display:block;font-size:26px;color:#3d4c34}.metric span{font-size:13px;color:#616b5b}.sections{display:grid;grid-template-columns:1fr 1fr;gap:12px}.card-title{display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #d5d8cb;padding-bottom:10px}.card-title span{font-size:12px;font-weight:bold}.ok{color:#375b30}.warn{color:#855514}.error{color:#a43b31}li{margin-bottom:7px}ul{padding-left:20px}.full{margin-top:16px}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;margin-top:12px;text-align:left}th,td{padding:9px;border-bottom:1px solid #d5d8cb;overflow-wrap:anywhere}td:first-child{max-width:400px}th{background:#e7eade}code{overflow-wrap:anywhere;background:#e7eade;padding:3px 5px}a{color:#3f5934}footer{padding:20px 0;color:#616b5b;font-size:13px}@media(max-width:650px){.metrics{grid-template-columns:repeat(2,1fr)}.sections{grid-template-columns:1fr}main{margin-top:24px}.card{padding:14px}.card-title{align-items:flex-start}}
  </style></head><body><header><strong>PORTFOLIO AUDIT</strong> · Node.js</header><main><h1>Аудит портфолио</h1><p class="muted">${escape(r.title || 'Без названия')} · ${escape(r.target)}</p><div class="metrics"><div class="metric"><strong>${errors}</strong><span>Ошибок</span></div><div class="metric"><strong>${warnings}</strong><span>Рекомендаций</span></div><div class="metric"><strong>${size(r.metrics.knownBytes)}</strong><span>Объём файлов</span></div><div class="metric"><strong>${r.metrics.estimatedRequests}</strong><span>Оценка запросов</span></div></div><div class="sections">${cards}</div><section class="card full"><h2>Производительность и ресурсы</h2><p>HTML: ${size(r.metrics.htmlBytes)}. Измерено файлов: ${r.metrics.measuredResources} из ${r.metrics.resourceReferences}. Контраст: ${r.metrics.contrast.checked} проверено, ${r.metrics.contrast.skipped} не оценено.</p><div class="scroll"><table><thead><tr><th>Ресурс</th><th>Тип</th><th>Размер</th><th>Статус</th></tr></thead><tbody>${rows}</tbody></table></div></section><section class="card full"><h2>Как запустить инструмент</h2><p><code>node audit.js &lt;папка или URL&gt;</code></p><p><code>node report-html.js &lt;папка или URL&gt;</code> — сформировать HTML-отчёт.</p><p><code>npm test</code> — автоматические проверки.</p><p>Готовый отчёт получен из локальных исходников портфолио. GitHub Pages отображает результат, а анализ выполняет Node.js в терминале.</p></section><section class="card full"><h2>Ограничения</h2><ul>${r.limits.map(v=>`<li>${escape(v)}</li>`).join('')}</ul></section><footer>Учебный проект · <a href="report.txt">Текстовый отчёт</a> · <a href="https://github.com/pischalev-dotcom/portfolio-audit">Репозиторий</a></footer></main></body></html>`;
}

async function main() {
  const target = process.argv[2];
  if (!target) throw Error('Использование: node report-html.js <папка или URL>');
  const r = publicReport(await audit(target));
  await fs.writeFile(path.join(__dirname, 'index.html'), html(r), 'utf8');
  await fs.writeFile(path.join(__dirname, 'report.txt'), report(r), 'utf8');
  console.log('Готово: index.html, report.txt');
}
main().catch(e=>{ console.error(e.message); process.exitCode = 1; });
