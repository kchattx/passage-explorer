const allowed = new Set('a abbr article aside b blockquote br caption cite code dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i kbd li main mark nav ol p pre q s samp section small span strong sub summary sup table tbody td th thead tfoot tr u ul var'.split(' '));
const discarded = new Set('title script style iframe object embed template noscript svg math'.split(' '));
const blocksSelector = 'p,li,blockquote,pre,h1,h2,h3,h4,h5,h6,td,th,dt,dd,div,section,article,main,header,footer,aside,nav,figcaption,caption,summary';
const cleanText = text => text.replace(/\s+/g, ' ').trim();

export function documentPage(html) {
  // Template contents stay inert while we build a separate, allowlisted tree.
  const template = document.createElement('template');
  template.innerHTML = html;
  const body = document.createElement('body');
  function appendChildren(source, target) {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) target.append(child.textContent);
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.localName;
      if (discarded.has(tag) || child.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
      if (!allowed.has(tag)) {
        appendChildren(child, target);
        continue;
      }
      const copy = document.createElement(tag);
      if (tag === 'details') copy.open = true;
      target.append(copy);
      appendChildren(child, copy);
    }
  }
  appendChildren(template.content, body);
  // Wrap loose text in containers so mixed HTML (e.g. a div and nested p) is indexed.
  for (const container of [body, ...body.querySelectorAll(blocksSelector + ',figure,details')]) {
    if (container !== body && container.matches(blocksSelector) && !container.querySelector(blocksSelector)) continue;
    let paragraph;
    for (const child of [...container.childNodes]) {
      if (child.nodeType === Node.ELEMENT_NODE &&
          (child.matches(blocksSelector) || child.querySelector(blocksSelector) || child.matches('ul,ol,dl,table,tbody,thead,tfoot,tr,hr,figure,details'))) {
        paragraph = undefined;
        continue;
      }
      if (!paragraph) {
        paragraph = document.createElement('span');
        paragraph.dataset.loose = '';
        container.insertBefore(paragraph, child);
      }
      paragraph.append(child);
    }
  }
  const blocks = [];
  let heading = '';
  for (const element of body.querySelectorAll(blocksSelector + ',[data-loose]')) {
    if (element.querySelector(blocksSelector + ',[data-loose]')) continue;
    const text = cleanText(element.textContent);
    if (!text) continue;
    const key = String(blocks.length);
    element.dataset.block = key;
    blocks.push({ key, heading, text });
    if (element.matches('h1,h2,h3,h4,h5,h6')) heading = text;
  }
  const page = '<!doctype html><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<style>body{margin:0 auto;padding:50px clamp(20px,6vw,75px);max-width:810px;color:#202838;background:white;font:17px/1.65 Georgia,serif;overflow-wrap:anywhere}h1,h2,h3,h4{font-family:system-ui;line-height:1.25}table{border-collapse:collapse}td,th{border:1px solid #cbd2dc;padding:5px 9px}pre{white-space:pre-wrap}::highlight(pinned){background:#ffdf85;color:#202838}[data-jump]{background:#e5ecff;outline:3px solid #e5ecff}</style>' +
    body.outerHTML;
  return { page, blocks };
}
