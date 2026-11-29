import { say, errorMessage, state } from './state.js';

let nextId = 0;
const uniqueId = (prefix) => `${prefix}-${nextId += 1}`;

/** Create an element. `on*` attributes become listeners; false/null attributes are skipped. */
export function h(tag, attrs = {}, ...kids) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) element.setAttribute(key, value);
  }
  element.append(...kids.flat());
  return element;
}

/** Labelled form control. `help` text is associated through aria-describedby. */
export function field(label, name, attrs = {}, tag = 'input', help = '') {
  const control = { id: name, name, ...attrs };
  const children = [h('label', { for: name }, label)];
  if (help) {
    control['aria-describedby'] = `${name}-help`;
    children.push(h('small', { id: `${name}-help`, class: 'field-help' }, help));
  }
  return h('div', { class: 'form-field' }, ...children, h(tag, control));
}

/** Data table with a real (visually hidden) caption and an empty state. */
export function table(caption, heads, rows) {
  const body = rows.length
    ? rows.map((row) => h('tr', {}, row.map((cell) => h('td', {}, cell))))
    : h('tr', {}, h('td', { colspan: heads.length, class: 'empty-cell' }, 'No records to display yet.'));
  return h('div', { class: 'table-wrap', role: 'region', 'aria-label': caption, tabindex: '0' },
    h('table', {},
      h('caption', { class: 'visually-hidden' }, caption),
      h('thead', {}, h('tr', {}, heads.map((label) => h('th', { scope: 'col' }, label)))),
      h('tbody', {}, body)));
}

/** Run an async action while its button is disabled and marked busy; report failures. */
export async function withBusy(button, task) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await task();
  } catch (error) {
    say(errorMessage(error), true);
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

export function form(title, fields, onSubmit, buttonText, className = '') {
  const titleId = uniqueId('form-title');
  return h('form', {
    class: `form-card ${className}`.trim(),
    'aria-labelledby': titleId,
    onsubmit: async (event) => {
      event.preventDefault();
      const target = event.target;
      await withBusy(target.querySelector('button[type="submit"]'),
        () => onSubmit(Object.fromEntries(new FormData(target)), target));
    },
  }, h('h2', { id: titleId }, title), fields,
  h('p', { class: 'form-actions' }, h('button', { type: 'submit' }, buttonText)));
}

/** Button that runs an action, then re-renders the current view. */
export const act = (label, onClick, alternate = false, describedBy = '') => h('button', {
  type: 'button',
  class: alternate ? 'alt' : '',
  'aria-label': describedBy ? `${label}: ${describedBy}` : null,
  onclick: (event) => withBusy(event.currentTarget, async () => {
    await onClick();
    await state.render({ moveFocus: true });
  }),
}, label);
