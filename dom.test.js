'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

/** Just enough of the DOM for the view helpers: elements record attributes, listeners and children. */
function fakeDocument(regions = {}) {
  const make = (tag) => ({
    tag, attributes: {}, listeners: {}, children: [], disabled: false,
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(type, handler) { this.listeners[type] = handler; },
    append(...kids) { this.children.push(...kids); },
    focus() { this.focused = true; },
  });
  return { createElement: make, getElementById: (id) => regions[id] };
}

async function load(t, regions) {
  const original = globalThis.document;
  globalThis.document = fakeDocument(regions);
  t.after(() => { globalThis.document = original; });
  return { dom: await import('./public/js/dom.js'), state: await import('./public/js/state.js') };
}

test('h builds elements, wires on* listeners and skips empty attributes', async (t) => {
  const { dom } = await load(t);
  const onclick = () => {};
  const el = dom.h('button', { type: 'button', onclick, hidden: false, title: null, 'aria-label': 'Go' }, 'Go', ['a', 'b']);
  assert.equal(el.tag, 'button');
  assert.deepEqual(el.attributes, { type: 'button', 'aria-label': 'Go' });
  assert.equal(el.listeners.click, onclick);
  assert.deepEqual(el.children, ['Go', 'a', 'b']);
});

test('field associates its label and help text with the control', async (t) => {
  const { dom } = await load(t);
  const wrapper = dom.field('Email', 'email', { type: 'email' }, 'input', 'Work address');
  const [label, help, control] = wrapper.children;
  assert.equal(label.attributes.for, 'email');
  assert.equal(help.attributes.id, 'email-help');
  assert.equal(control.attributes['aria-describedby'], 'email-help');
  assert.equal(control.attributes.id, 'email');
  const bare = dom.field('Name', 'name');
  assert.equal(bare.children.length, 2);
  assert.equal(bare.children[1].attributes['aria-describedby'], undefined);
});

test('table has a caption, column headers and an empty state', async (t) => {
  const { dom } = await load(t);
  const filled = dom.table('Offers', ['ID', 'Role'], [['1', 'SDE']]);
  const [caption, thead, tbody] = filled.children[0].children;
  assert.equal(caption.children[0], 'Offers');
  assert.equal(thead.children[0].children.every((th) => th.attributes.scope === 'col'), true);
  assert.equal(tbody.children[0].children[1].children[0], 'SDE');
  const empty = dom.table('Offers', ['ID', 'Role'], []);
  const cell = empty.children[0].children[2].children[0].children[0];
  assert.equal(cell.attributes.colspan, '2');
  assert.match(cell.children[0], /No records/);
});

test('withBusy disables the button during the task and reports failures', async (t) => {
  const regions = { status: { textContent: '' }, alert: { textContent: '' } };
  const { dom } = await load(t, regions);
  const button = dom.h('button');
  let duringTask;
  await dom.withBusy(button, async () => { duringTask = [button.disabled, button.attributes['aria-busy']]; });
  assert.deepEqual(duringTask, [true, 'true']);
  assert.equal(button.disabled, false);
  assert.equal(button.attributes['aria-busy'], undefined);

  await dom.withBusy(button, async () => { throw new Error('Nope.'); });
  assert.equal(regions.alert.textContent, 'Nope.', 'failures go to the assertive region');
  assert.equal(button.disabled, false, 'button is restored after a failure');
});

test('action buttons move focus to the updated view after rendering', async (t) => {
  const { dom, state: stateModule } = await load(t);
  let renderOptions;
  stateModule.state.render = async (options) => { renderOptions = options; };
  const button = dom.act('Verify', async () => {});

  await button.listeners.click({ currentTarget: button });

  assert.deepEqual(renderOptions, { moveFocus: true });
});

test('say routes success to the polite region and failure to the alert region', async (t) => {
  const regions = { status: { textContent: 'old' }, alert: { textContent: 'old' } };
  const { state } = await load(t, regions);
  state.say('Saved.');
  assert.deepEqual([regions.status.textContent, regions.alert.textContent], ['Saved.', '']);
  state.say('Failed.', true);
  assert.deepEqual([regions.alert.textContent, regions.status.textContent], ['Failed.', '']);
  assert.equal(state.errorMessage(new Error('x')), 'x');
  assert.equal(state.errorMessage('str'), 'The request could not be completed.');
});
