#!/usr/bin/env node
'use strict';

// Lightweight static audit. Requires Node.js 18 or newer; no dependencies.
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const RAW = new Set(['script', 'style']);
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ASSETS = 100;
const decode = (s = '') => s.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, x => {
  const v = x.slice(1, -1).toLowerCase();
  if (v[0] === '#') { const n = v[1] === 'x' ? parseInt(v.slice(2), 16) : Number(v.slice(1)); return n <= 0x10ffff ? String.fromCodePoint(n) : x; }
  return { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'" }[v] || x;
});
function parseHTML(html) {
  const root = { tag:'#document', attrs:{}, children:[], text:'', parent:null };
  let stack = [root];
  const items = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z][\w:-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>|[^<]+|</g;
  let m;
  while ((m = items.exec(html))) {
    const token = m[0], current = stack.at(-1);
    if (token.startsWith('<!')) continue;
    if (token.startsWith('</')) {
      const tag = token.slice(2).match(/^[\w:-]+/)[0].toLowerCase();
      const i = stack.findLastIndex(n => n.tag === tag); if (i > 0) stack.length = i;
      continue;
    }
    if (!/^<[a-z]/i.test(token)) { current.text += decode(token); continue; }
    const tag = token.match(/^<([\w:-]+)/)[1].toLowerCase();
    const attrs = {};
    const attr = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    const rest = token.slice(tag.length + 1, -1); let a;
    while ((a = attr.exec(rest))) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
    const n = { tag, attrs, children:[], text:'', parent:current };
    current.children.push(n);
    if (RAW.has(tag)) {
      const end = new RegExp(`</${tag}\\s*>`, 'ig'); end.lastIndex = items.lastIndex;
      const match = end.exec(html); n.text = html.slice(items.lastIndex, match?.index ?? html.length);
      items.lastIndex = match ? end.lastIndex : html.length;
    } else if (!VOID.has(tag) && !token.endsWith('/>')) stack.push(n);
  }
  return root;
}
const flatten = n => n.children.flatMap(c => [c, ...flatten(c)]);
const content = n => [n.text, ...n.children.map(content)].join(' ').trim();
const has = (n, name) => Object.hasOwn(n.attrs, name);
const label = n => `<${n.tag}${n.attrs.id ? ` id="${n.attrs.id}"` : ''}>`;
const kb = n => `${(n / 1024).toFixed(1)} КБ`;

async function load(url, root) {
  if (url.protocol === 'file:') {
    const name = fileURLToPath(url);
    const safe = await fs.realpath(name);
    const realRoot = await fs.realpath(root);
    const rel = path.relative(realRoot, safe);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Файл вне проверяемой папки');
    const stat = await fs.stat(safe);
    if (stat.size > MAX_BYTES) throw Error(`Файл больше ${kb(MAX_BYTES)}`);
    return { bytes:await fs.readFile(safe), url };
  }
  if (!['https:', 'http:'].includes(url.protocol)) throw Error('Неподдерживаемый протокол');
  const response = await fetch(url, { signal:AbortSignal.timeout(12000), redirect:'follow' });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw Error('Слишком большой ответ');
  const chunks=[]; let size=0;
  for await (const chunk of response.body) { size += chunk.length; if(size>MAX_BYTES) throw Error('Слишком большой ответ'); chunks.push(Buffer.from(chunk)); }
  return { bytes:Buffer.concat(chunks), url:new URL(response.url) };
}

function makeColor(value) {
  if (!value) return null;
  const s = value.trim().toLowerCase();
  const names = { black:'#000', white:'#fff', red:'#f00', green:'#008000', blue:'#00f', gray:'#808080', grey:'#808080', yellow:'#ff0', navy:'#000080', silver:'#c0c0c0', teal:'#008080', purple:'#800080' };
  const v = names[s] || s;
  if (/^#[\da-f]{3}$/.test(v)) return [...v.slice(1)].map(c=>parseInt(c+c,16));
  if (/^#[\da-f]{6}$/.test(v)) return v.slice(1).match(/../g).map(c=>parseInt(c,16));
  const m = v.match(/^rgb\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)\s*\)$/);
  return m && m.slice(1).every(c=>Number(c)<=255) ? m.slice(1).map(Number) : null;
}
function contrast(a,b) {
  const lum = rgb => rgb.map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[0.2126,0.7152,0.0722][i],0);
  const vals = [lum(a),lum(b)].sort((x,y)=>y-x);
  return (vals[0]+0.05)/(vals[1]+0.05);
}
function simpleMatch(n, selector) {
  if (!n || n.tag==='#document') return false;
  const m = selector.match(/^([a-z][\w-]*|\*)?((?:[.#][\w-]+)*)$/i);
  if(!m || (!m[1]&&!m[2])) return false;
  if(m[1]&&m[1]!=='*'&&m[1].toLowerCase()!==n.tag) return false;
  return [...m[2].matchAll(/([.#])([\w-]+)/g)].every(x=>x[1]==='#'?n.attrs.id===x[2]:(n.attrs.class||'').split(/\s+/).includes(x[2]));
}
function declarations(s) {
  const out={}; for(const part of s.split(';')) {const at=part.indexOf(':'); if(at>0) out[part.slice(0,at).trim().toLowerCase()]=part.slice(at+1).trim().replace(/\s*!important\s*$/i,'');} return out;
}
function auditContrast(nodes, css) {
  // Only static simple selectors, solid opaque colours, and inline declarations.
  const rules=[];
  for(const block of css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    if(block[1].includes('@')) continue;
    for(const sel of block[1].trim().split(',')) {
      const selector=sel.trim(); if(!/^([a-z][\w-]*|\*)?([.#][\w-]+)*$/i.test(selector)) continue;
      const specificity=(selector.match(/#/g)||[]).length*100+(selector.match(/\./g)||[]).length*10+(/^[a-z]/i.test(selector)?1:0);
      rules.push({ selector, specificity, values:declarations(block[2]) });
    }
  }
  const computed=new Map(), problems=[]; let checked=0, skipped=0;
  for(const n of nodes) {
    const inherited=computed.get(n.parent)||{ fg:[0,0,0],bg:[255,255,255] };
    const own={};
    for(const r of rules.filter(r=>simpleMatch(n,r.selector)).sort((a,b)=>a.specificity-b.specificity)) Object.assign(own,r.values);
    Object.assign(own,declarations(n.attrs.style||''));
    const fg=own.color?makeColor(own.color):inherited.fg;
    const bgValue=own['background-color']||own.background;
    const bg=bgValue && bgValue!=='transparent'?makeColor(bgValue):inherited.bg;
    const uncertain=!!(own['background-image']&&own['background-image']!=='none')||!!(own.opacity&&Number(own.opacity)!==1)||inherited.uncertain;
    const hidden=inherited.hidden||own.display==='none'||own.visibility==='hidden'||has(n,'hidden')||['head','script','style','template'].includes(n.tag);
    computed.set(n,{fg,bg,uncertain,hidden});
    if(!n.text.trim()||hidden) continue;
    if(!fg||!bg||uncertain) {skipped++;continue;}
    checked++;
    const ratio=contrast(fg,bg);
    // Conservative 4.5:1 threshold (normal text). Large text may be judged separately.
    if(ratio<4.5) problems.push({element:label(n),sample:n.text.trim().slice(0,60),ratio:Number(ratio.toFixed(2))});
  }
  return {checked,skipped,problems};
}

async function audit(input) {
  let initial,root;
  if(/^https?:\/\//i.test(input)) initial=new URL(input);
  else {const target=path.resolve(input); const st=await fs.stat(target); root=st.isDirectory()?target:path.dirname(target); initial=pathToFileURL(st.isDirectory()?path.join(target,'index.html'):target);}
  const page=await load(initial,root), html=page.bytes.toString('utf8'), nodes=flatten(parseHTML(html));
  const issues=[]; const add=(category,level,message)=>issues.push({category,level,message});
  const byTag=tag=>nodes.filter(n=>n.tag===tag);
  const meta=(key,value)=>byTag('meta').find(n=>(n.attrs[key]||'').toLowerCase()===value)?.attrs.content?.trim();
  const title=byTag('title').map(content).find(Boolean);
  if(!title) add('SEO','error','Нет непустого <title>.');
  else if(title.length>65) add('SEO','warning','Длинный title: проверьте читаемость в результатах поиска.');
  const desc=meta('name','description'); if(!desc) add('SEO','warning','Нет meta description.'); else if(desc.length>160) add('SEO','warning','Описание длиннее 160 символов: может обрезаться в выдаче.');
  const h1=byTag('h1'); if(h1.length!==1) add('SEO','warning',`Ожидается один основной h1, найдено ${h1.length}.`); else if(!content(h1[0])) add('SEO','error','Пустой h1.');
  for(const img of byTag('img')) if(!has(img,'alt')) add('SEO','warning',`Нет alt у изображения ${img.attrs.src||label(img)}.`);
  for(const prop of ['og:title','og:description','og:type','og:image','og:url']) if(!meta('property',prop)) add('SEO','warning',`Нет Open Graph ${prop}.`);
  const lang=byTag('html')[0]?.attrs.lang; if(!lang?.trim()) add('Доступность','error','Нет языка документа (html lang).');
  let last=0;
  for(const n of nodes.filter(n=>/^h[1-6]$/.test(n.tag))) {const level=Number(n.tag[1]); if(level>last+1) add('Доступность','warning',`Пропуск уровня заголовка перед ${label(n)}: ${content(n).slice(0,50)}.`); last=level;}
  const ids=new Set(nodes.map(n=>n.attrs.id).filter(Boolean));
  const labels=byTag('label');
  for(const n of nodes) {
    for(const key of ['aria-labelledby','aria-describedby','aria-controls']) if(has(n,key)) for(const id of n.attrs[key].split(/\s+/).filter(Boolean)) if(!ids.has(id)) add('Доступность','error',`${label(n)}: ${key} ссылается на отсутствующий id "${id}".`);
    const name=n.attrs['aria-label']?.trim()||n.attrs['aria-labelledby']?.split(/\s+/).some(id=>ids.has(id));
    if(['input','textarea','select'].includes(n.tag)&&!['hidden','submit','reset','button','image'].includes(n.attrs.type)) {
      let parent=n.parent, nested=false; while(parent){if(parent.tag==='label'){nested=true;break;}parent=parent.parent;}
      if(!name&&!nested&&!labels.some(l=>l.attrs.for&&l.attrs.for===n.attrs.id)) add('Доступность','warning',`${label(n)}: поле формы без связанной метки.`);
    }
    if((n.tag==='button'||(n.tag==='a'&&has(n,'href')))&&!content(n)&&!name&&!n.children.some(c=>c.tag==='img'&&c.attrs.alt)) add('Доступность','warning',`${label(n)}: отсутствует доступное имя.`);
  }
  const urls=new Map();
  let base=page.url; const baseHref=byTag('base')[0]?.attrs.href; try{if(baseHref)base=new URL(baseHref,base);}catch{}
  const track=(ref,type,from=base)=>{
    if(!ref||/^(data:|blob:|#|javascript:|mailto:|tel:)/i.test(ref))return;
    try{const u=new URL(ref,from);if(!['file:','http:','https:'].includes(u.protocol))return;u.hash='';const key=u.href; if(!urls.has(key))urls.set(key,{url:u,type});}catch{add('Производительность','warning',`Некорректный URL ресурса: ${ref}`);}
  };
  for(const n of nodes){
    if(n.tag==='link'&&/(^|\s)(stylesheet|icon|preload|modulepreload)(\s|$)/i.test(n.attrs.rel||'')) track(n.attrs.href,/(^|\s)stylesheet(\s|$)/i.test(n.attrs.rel)?'css':'asset');
    if(['img','script','source','audio','video','iframe','input','embed','track'].includes(n.tag)) track(n.attrs.src,n.tag);
    if(n.tag==='video')track(n.attrs.poster,'img');
    if(n.attrs.srcset&&!n.attrs.srcset.includes('data:')) for(const x of n.attrs.srcset.split(','))track(x.trim().split(/\s+/)[0],'srcset');
    if(n.tag==='a'&&n.attrs.target?.toLowerCase()==='_blank'&&!/(^|\s)(noopener|noreferrer)(\s|$)/i.test(n.attrs.rel||''))add('Безопасность','warning',`Ссылка ${n.attrs.href||label(n)}: target=_blank без rel=noopener/noreferrer.`);
    for(const key of ['href','src','action','poster']) if(/^http:\/\//i.test(n.attrs[key]||''))add('Безопасность','warning',`Незащищённая HTTP-ссылка: ${n.attrs[key]}.`);
  }
  let css=byTag('style').map(n=>n.text).join('\n');
  const cssRefs=(source,from)=>{for(const m of source.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/gi))track(m[1]??m[2]??m[3],'css-asset',from);};
  cssRefs(css,base);
  const assets=[]; let total=page.bytes.length;
  for(const [key, item] of urls) {
    if(assets.length>=MAX_ASSETS){add('Производительность','warning',`Проверка ресурсов ограничена ${MAX_ASSETS} файлами.`);break;}
    const row={url:key,type:item.type,bytes:null}; assets.push(row);
    if(page.url.protocol==='file:'?item.url.protocol!=='file:':item.url.origin!==page.url.origin){row.status='внешний ресурс (размер не проверен)';continue;}
    try{const data=await load(item.url,root);row.bytes=data.bytes.length;row.status='OK';total+=row.bytes;
      if(row.bytes>500*1024) add('Производительность','warning',`Крупный ресурс (${kb(row.bytes)}): ${key}`);
      if(item.type==='css'){const source=data.bytes.toString('utf8');css+='\n'+source;cssRefs(source,data.url);}
    }catch(e){row.status=e.message;add('Производительность','warning',`Не удалось загрузить ${key}: ${e.message}`);}
  }
  if(total>2*1024*1024)add('Производительность','warning',`Размер проверенных файлов ${kb(total)} — рассмотрите оптимизацию.`);
  if(urls.size>50)add('Производительность','warning',`Обнаружено ${urls.size} уникальных ссылок на ресурсы.`);
  const c=auditContrast(nodes,css);
  for(const p of c.problems)add('Доступность','warning',`Возможный недостаточный контраст ${p.ratio}:1 у ${p.element} («${p.sample}»).`);
  return {target:page.url.href,title:title||null,lang:lang||null,metrics:{htmlBytes:page.bytes.length,knownBytes:total,resourceReferences:urls.size,estimatedRequests:1+urls.size,measuredResources:assets.filter(a=>a.bytes!==null).length,contrast:c},assets,issues,limits:['Статическая проверка одного HTML-документа, без выполнения JS.','Число запросов — оценка по уникальным ссылкам; кеш, динамические запросы и выбор srcset не моделируются.','Контраст — приблизительная оценка простых непрозрачных цветов и селекторов; сложные стили и большие шрифты требуют проверки в браузере.','Внешние ресурсы учитываются в количестве, но их размер не загружается.','Результаты SEO — рекомендации, а не гарантия позиции в выдаче.']};
}
function report(r){
  const lines=[`АУДИТ ПОРТФОЛИО — ${r.target}`,`Title: ${r.title||'не указан'} | lang: ${r.lang||'не указан'}`];
  for(const cat of ['SEO','Доступность','Производительность','Безопасность']){
    const subset=r.issues.filter(i=>i.category===cat);lines.push(`\n${cat}: ${subset.length?`${subset.length} замечаний`:'замечаний не найдено'}`);for(const i of subset)lines.push(`  [${i.level==='error'?'ОШИБКА':'СОВЕТ'}] ${i.message}`);
  }
  lines.push(`\nHTML: ${kb(r.metrics.htmlBytes)}`,`Проверенный объём: ${kb(r.metrics.knownBytes)}`,`Уникальных ссылок на ресурсы: ${r.metrics.resourceReferences}`,`Оценка числа запросов с HTML: ${r.metrics.estimatedRequests}`,`Размер измерен у ${r.metrics.measuredResources} ресурсов.`, `Контраст: ${r.metrics.contrast.checked} проверено, ${r.metrics.contrast.skipped} не оценено.`,'\nРесурсы:');
  for(const a of r.assets)lines.push(`  ${a.bytes===null?'—':kb(a.bytes)} ${a.url} (${a.status})`);
  lines.push(`\nИтого: ошибок ${r.issues.filter(i=>i.level==='error').length}, рекомендаций ${r.issues.filter(i=>i.level==='warning').length}.`,'\nОграничения:',...r.limits.map(x=>'  - '+x));return lines.join('\n');
}
if(require.main===module){
  const args=process.argv.slice(2); const target=args.find(a=>!a.startsWith('--'));
  if(!target||args.includes('--help')){console.log('Использование: node audit.js <папка|HTML-файл|URL> [--json]');process.exitCode=target?0:1;}
  else audit(target).then(r=>console.log(args.includes('--json')?JSON.stringify(r,null,2):report(r))).catch(e=>{console.error('Ошибка аудита:',e.message);process.exitCode=1;});
}
module.exports={audit,parseHTML,contrast,report};
