const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const http = require('node:http');
const { audit, contrast } = require('./audit');

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'portfolio-audit-test-'));
  const files = {
    'index.html': '<!doctype html><html><head><title>Тест</title><link rel="stylesheet" href="style.css"></head><body><h1>Тест</h1><h3>Подзаголовок</h3><p class="bad">Плохой контраст</p><img src="logo.svg"><input aria-describedby="missing"><a href="http://example.com" target="_blank">Ссылка</a><script src="main.js"></script></body></html>',
    'style.css': '.bad { color: #aaa; background: #fff; }',
    'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    'main.js': 'console.log("test");'
  };
  const check = r => {
    assert.equal(r.title, 'Тест');
    assert.equal(r.metrics.resourceReferences, 3);
    assert.equal(r.metrics.measuredResources, 3);
    assert(r.metrics.knownBytes > r.metrics.htmlBytes);
    for (const phrase of ['meta description', 'Нет alt', 'Open Graph', 'html lang', 'Пропуск уровня', 'отсутствующий id', 'без связанной метки', 'контраст', 'noopener', 'HTTP-ссылка']) {
      assert(r.issues.some(i => i.message.includes(phrase)), phrase);
    }
    assert(r.metrics.contrast.problems.some(p => p.sample.includes('Плохой контраст')));
  };
  let server;
  try {
    for (const [name, data] of Object.entries(files)) await fs.writeFile(path.join(dir, name), data);
    check(await audit(dir));
    check(await audit(path.join(dir, 'index.html')));
    assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
    server = http.createServer((req, res) => {
      const name = req.url === '/' ? 'index.html' : req.url.slice(1);
      if (!Object.hasOwn(files, name)) return res.writeHead(404).end();
      res.end(files[name]);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    check(await audit(`http://127.0.0.1:${server.address().port}/`));
    console.log('OK: folder, HTML, URL, SEO, accessibility, performance, security, contrast');
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const name of Object.keys(files)) await fs.unlink(path.join(dir, name)).catch(() => {});
    await fs.rmdir(dir).catch(() => {});
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
