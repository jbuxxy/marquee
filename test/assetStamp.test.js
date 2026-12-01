const test = require('node:test');
const assert = require('node:assert/strict');
const { stampHtml, buildId } = require('../server/lib/assetStamp');

test('script and style links carry a hash of the file, not a hand-set number', () => {
  const html = stampHtml('<head><link href="css/layout.css?v=3"><script src="js/core/prepaint.js"></script><link href="https://cdn.example/x.css"></head>');
  assert.match(html, /href="css\/layout\.css\?v=[\w-]{10}"/);
  assert.doesNotMatch(html, /layout\.css\?v=3"/);
  assert.match(html, /src="js\/core\/prepaint\.js\?v=[\w-]{10}"/);
  assert.match(html, /href="https:\/\/cdn\.example\/x\.css"/, 'outside links are left alone');
  assert.ok(html.includes(`<meta name="mq-build" content="${buildId()}">`));
});

test('a link to a missing file is left as it is', () => {
  assert.match(stampHtml('<script src="js/nope.js?v=2"></script>'), /js\/nope\.js\?v=2"/);
});
