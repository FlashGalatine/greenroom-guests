// RENDER_ONLY=release. Exercise the served files in an extracted build, including
// a mixed map simulating an overlay left behind at the last numbered-only release.
export async function verifyReleaseRender({ browser, startExtra, newPage, slot, check }) {
  console.log('\n[R26] Coordinated release and mixed-reader refusal');
  const { api, prod, ws } = await startExtra({});
  const seats = ['commentator', 'commentator', 'commentator', 'winner'].map((role, i) => ({
    role, seat: i === 3 ? 1 : i + 1, label: 'Guest-' + i, streamID: 'roomcam' + i,
  }));
  const numbered = { label: 'Manual', streamID: 'numbered1' };
  const cfg = {
    enabled: true, room: 'offline-room', directoryAutoAdd: false, alwaysOnDirector: 'director-min',
    slots: [slot(1, numbered), slot(2), slot(3), slot(4)], roleSlots: seats,
    directory: [...seats, numbered].map((s) => ({ vdoLabel: s.label, role: s.role, displayName: 'Name ' + s.label })),
  };
  prod.doAction('VDO Push', { payload: JSON.stringify(cfg) });
  const errors = [], pages = [];
  const page = async () => {
    const p = await newPage(browser, { width: 1200, height: 900 }, api.base + '/mock/vdo-director.html?fixed=1');
    p.on('pageerror', (e) => errors.push(e.message));
    p.setDefaultTimeout(10000);
    pages.push(p);
    return p;
  };
  try {
    const dock = await page();
    await dock.addInitScript(() => {
      window.copied = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => window.copied.push(s) } });
    });
    const probes = [];
    let stale = '', missing = false;
    await dock.route('**/greenroom-overlay/*', async (route) => {
      const r = route.request(), u = new URL(r.url());
      if (r.resourceType() !== 'fetch') return route.continue();
      probes.push({ path: u.pathname, query: u.search, referer: r.headers().referer });
      if (stale && u.pathname.endsWith('/' + stale)) {
        if (missing) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ contentType: 'text/plain', body: '/* numbered-only reader */' });
      }
      return route.continue();
    });
    await dock.goto(api.base + '/greenroom-control/control.html?sbport=' + ws + '&sbpass=synthetic');
    const buttons = dock.locator('#roleSlots button[data-url]');
    await buttons.first().waitFor();
    const copy = async (index) => {
      await dock.evaluate(() => { window.copied.length = 0; });
      await buttons.nth(index).click();
      await dock.waitForFunction(() => window.copied.length || document.querySelector('#readerStatus')?.hidden === false);
      return dock.evaluate(() => window.copied[0]);
    };
    const readers = ['vdoninja-guest.html', 'nameplate.html', 'nameplate-shared.js', 'panel-client-sb.js', 'vdo-url.js'];
    for (const file of readers) {
      stale = file;
      for (const absent of [false, true]) {
        missing = absent;
        const start = probes.length;
        const copied = await copy(file === 'nameplate.html' ? 1 : 0);
        check('GRN-252: refuses role copy with ' + (absent ? 'missing ' : 'mismatched ') + file,
          !copied && probes.slice(start).some((r) => r.path.endsWith('/' + file)));
      }
    }
    stale = '';
    const cameraAddress = await copy(0), plateAddress = await copy(1);
    check('GRN-252: a corrected map can be rechecked without reloading the dock',
      cameraAddress === await buttons.nth(0).getAttribute('data-url') && plateAddress === await buttons.nth(1).getAttribute('data-url'));
    check('GRN-252: the probe sends neither the socket password nor a referrer',
      probes.length >= readers.length * 2 && probes.every((r) => !r.referer && (!r.query || r.query === '?sbport=' + ws)));
    const camera = await page(), plate = await page();
    for (const seat of [...seats, numbered]) {
      const query = (seat.role ? 'role=' + seat.role + '&seat=' + seat.seat : 'slot=1') + '&sbport=' + ws;
      for (const [p, file] of [[camera, 'vdoninja-guest'], [plate, 'nameplate']]) {
        await p.goto(api.base + '/greenroom-overlay/' + file + '.html?' + query);
        await p.waitForFunction(({ label, stream, video }) => {
          const frame = document.querySelector('#frame'), el = document.querySelector('.np-plate');
          return el && !el.hidden && el.querySelector('.np-name')?.textContent === 'Name ' + label &&
            (video ? frame && new URL(frame.src).searchParams.get('view') === stream : !frame);
        }, { label: seat.label, stream: seat.streamID, video: p === camera });
      }
      check('GRN-252: camera and both plates agree for ' + (seat.role ? seat.role + ' ' + seat.seat : 'numbered slot 1'), true);
    }
    check('GRN-252: no release reader script errors', errors.length === 0, errors.join(', '));
  } finally {
    await Promise.all(pages.map((p) => p.close()));
  }
}
