// @ts-check

/**
 * The office page's place in the app. Its code comes when somebody first goes
 * to an office, so nobody else loads it: until then the page says that it
 * opens, or why it can't.
 */

/** @param {Omit<Parameters<typeof import('./controller.js').createOfficePage>[0], 'windowObject'> & {windowObject?:any,load?:() => Promise<Pick<typeof import('./controller.js'), 'createOfficePage'>>}} options */
export function installOffice({ load = () => import('./controller.js'), windowObject = window, ...options }) {
  /** @type {ReturnType<typeof import('./controller.js').createOfficePage>|null} */
  let page = null;
  let loading = false, failed = false;

  async function start() {
    if (loading) return;
    loading = true; failed = false;
    try { page = (await load()).createOfficePage({ windowObject, ...options }); } catch { failed = true; }
    loading = false;
    const app = options.getApp();
    if (app?.context().view === 'office') app.refreshAfterDialog();
  }

  const office = Object.freeze({
    /** The page's markup. @param {string} projectId */
    render(projectId) {
      if (page) return page.render(projectId);
      if (!failed) void start();
      return failed
        ? '<section class="page-error"><h2>Could not load this page</h2><p>Check your connection, then reload.</p><div class="error-actions"><button type="button" class="btn primary" data-office-reload>Reload</button></div></section>'
        : '<div class="office-host"><p class="office-opening" role="status">Opening the office…</p></div>';
    },
    topbar: () => page?.topbar() ?? '<h1>Office</h1>',
    beforeRender() { page?.beforeRender(); },
    mount() {
      page?.mount();
      // the browser may hold on to a module that failed to load, so only a new page loads it again
      (options.documentObject ?? document).querySelector('[data-office-reload]')?.addEventListener('click', () => windowObject.location.reload());
    },
    /** Whether somebody walks inside, which a render of the page would stop. */
    walking: () => !!page?.walking(),
    /** The body of a dialog of the office. @param {string} id */
    modalHtml: id => page?.modalHtml(id) ?? '',
    isWide: (/** @type {string} */ id) => !!page?.isWide(id),
    mountDialog() { page?.mountDialog(); },
  });
  windowObject.OneloopOffice = office;
  return office;
}
