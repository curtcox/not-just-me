/**
 * A tiny DOM builder. Text always goes in as text nodes, never as HTML, so names and purposes that
 * custodians type cannot inject markup.
 */

/**
 * @param {string} tag e.g. 'p', 'button.primary', 'input#name'
 * @param {Record<string, any> | null} [attrs] attributes; `on*` functions become listeners
 * @param {...(Node | string | number | null | undefined | false | any[])} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
  const [name, ...rest] = tag.split(/(?=[.#])/);
  const el = document.createElement(name);
  for (const part of rest) {
    if (part.startsWith('.')) el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  const add = (child) => {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) child.forEach(add);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  };
  children.forEach(add);
  return el;
}

/** Replaces the contents of the main element. */
export function show(...children) {
  const main = document.querySelector('main');
  main.replaceChildren(...children.flat().filter(Boolean));
  main.querySelector('h1, h2')?.focus?.();
}

/** Display name with an explicit role for a software agent. */
export function custodianName({ name, role }) {
  return role === 'agent' ? `${name} (software agent)` : name;
}

/** A status line for errors and progress, announced to screen readers. */
export function notice(text, kind = 'info') {
  const el = document.querySelector('#notice');
  el.textContent = text || '';
  el.dataset.kind = kind;
}
