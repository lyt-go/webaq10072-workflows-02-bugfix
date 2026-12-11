// 允许的强调标记；其余标记按普通正文处理（保留文字、去掉标签与属性）。
const allowed = new Set(['P', 'EM', 'STRONG', 'BR']);

function copyContent(node) {
  if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.data);
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return document.createDocumentFragment();
  }
  const result = allowed.has(node.nodeName) ? document.createElement(node.nodeName.toLowerCase()) : document.createDocumentFragment();
  for (const child of node.childNodes) result.append(copyContent(child));
  return result;
}

/** 把一段简报正文清洗成只含 P / EM / STRONG / BR 的 DOM 片段。 */
export function sanitizeBulletin(text) {
  const input = document.createElement('template');
  input.innerHTML = typeof text === 'string' ? text : '';
  return copyContent(input.content);
}

export function renderBulletin(article, text) {
  article.replaceChildren(sanitizeBulletin(text));
}
