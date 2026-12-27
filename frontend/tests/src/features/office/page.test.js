import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { settle } from '../../../support/helpers.cjs';
import { installOffice } from '../../../../src/features/office/page.js';

const { JSDOM } = createRequire(import.meta.url)('../../../support/dom.cjs');

function fixture(load) {
  const { window: w } = new JSDOM('<main id="main"></main>'), d = w.document, state = { refreshed: 0, view: 'office', reloads: 0 };
  const app = { context: () => ({ view: state.view }), refreshAfterDialog: () => { state.refreshed++; } };
  // jsdom can't reload a page, so the test counts how often it is asked to
  const windowObject = { location: { reload: () => { state.reloads++; } } };
  const office = installOffice({ runtime: {}, getApp: () => app, load, windowObject, documentObject: d });
  assert.equal(windowObject.OneloopOffice, office);
  return { d, state, office, show() { d.getElementById('main').innerHTML = office.render('p1'); office.mount(); } };
}

test('the office’s code comes when somebody first opens an office', async () => {
  let loads = 0, made;
  const page = { render: id => `<p>${id}</p>`, topbar: () => '<h1>Office</h1><button></button>', beforeRender() {}, mount: () => { page.mounted = true; }, walking: () => true, modalHtml: id => `dialog ${id}`, isWide: () => true, mountDialog() {} };
  const t = fixture(async () => { loads++; return { createOfficePage: options => { made = options; return page; } }; });
  assert.deepEqual([loads, t.office.topbar(), t.office.walking(), t.office.modalHtml('open'), t.office.isWide('open')], [0, '<h1>Office</h1>', false, '', false]);
  t.show(); t.show();
  assert.match(t.d.body.textContent, /Opening the office…/);
  await settle();
  assert.deepEqual([loads, t.state.refreshed], [1, 1]);
  assert.ok(made.runtime && made.getApp && made.windowObject);
  t.show();
  assert.equal(t.d.getElementById('main').innerHTML, '<p>p1</p>');
  assert.deepEqual([page.mounted, t.office.walking(), t.office.modalHtml('open')], [true, true, 'dialog open']);
});

test('somebody who has gone to another page stays there when the code comes', async () => {
  const t = fixture(async () => ({ createOfficePage: () => ({}) }));
  t.show(); t.state.view = 'board'; await settle();
  assert.equal(t.state.refreshed, 0);
});

test('code that doesn’t load leaves a way to try again', async () => {
  const t = fixture(async () => { throw new Error('offline'); });
  t.show(); await settle(); t.show();
  assert.match(t.d.body.textContent, /Could not load this page/);
  t.d.querySelector('[data-office-reload]').click();
  assert.equal(t.state.reloads, 1);
});
