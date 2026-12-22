window.renderRepositoryDashboard = function (container, admin) {
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const number = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
  const date = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const dayMs = 86400000;
  function metrics(items) {
    const list = element('dl', undefined, 'dashboard-metrics');
    for (const [label, value] of items) {
      const item = element('div');
      item.append(
        element('dt', label),
        element('dd', Number.isFinite(value) ? number.format(value) : '—'),
      );
      list.append(item);
    }
    container.append(list);
  }
  function graph(grid, title, rows, series, unit) {
    const points = rows
      .map((row) => ({ ...row, time: Date.parse(row.day + 'T00:00:00Z') }))
      .filter((row) => Number.isFinite(row.time) && series.some((s) => Number.isFinite(row[s.key])))
      .sort((a, b) => a.time - b.time);
    const panel = element('section', undefined, 'dashboard-chart');
    panel.append(element('h3', title));
    grid.append(panel);
    if (!points.length) {
      panel.append(element('p', 'No observations recorded yet.'));
      return;
    }
    const first = points[0],
      last = points.at(-1);
    const scale = unit === 'Coins' ? 1000 : 1;
    const values = points
      .flatMap((row) => series.map((s) => row[s.key]).filter(Number.isFinite))
      .map((v) => v / scale);
    const min = Math.min(0, ...values),
      max = Math.max(1, ...values);
    const x = (t) =>
      first.time === last.time ? 223 : 70 + ((t - first.time) / (last.time - first.time)) * 310;
    const y = (value) => 130 - ((value / scale - min) / (max - min)) * 104;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const mark = (name, attrs, text) => {
      const shape = document.createElementNS(svg.namespaceURI, name);
      for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
      if (text !== undefined) shape.textContent = text;
      svg.append(shape);
      return shape;
    };
    svg.setAttribute('viewBox', '0 0 404 166');
    svg.setAttribute('role', 'img');
    svg.setAttribute(
      'aria-label',
      title + ', ' + unit.toLowerCase() + ', ' + first.day + ' to ' + last.day,
    );
    const axis = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
    for (const fraction of [0, 0.5, 1]) {
      const tick = min + fraction * (max - min);
      if (unit !== 'Coins' && !Number.isInteger(tick)) continue;
      const pos = 130 - fraction * 104;
      mark('line', { x1: 70, y1: pos, x2: 380, y2: pos, class: 'dashboard-gridline' });
      mark('text', { x: 63, y: pos + 4, 'text-anchor': 'end' }, axis.format(tick));
    }
    mark('text', { x: 10, y: 15 }, unit);
    mark(
      'text',
      { x: x(first.time), y: 154, 'text-anchor': points.length === 1 ? 'middle' : 'start' },
      date.format(first.time),
    );
    if (points.length > 1)
      mark('text', { x: x(last.time), y: 154, 'text-anchor': 'end' }, date.format(last.time));
    const legend = element('ul', undefined, 'dashboard-legend');
    series.forEach((s, i) => {
      let previous = null;
      const css = 'dashboard-series-' + i;
      for (const row of points) {
        const value = row[s.key];
        if (!Number.isFinite(value)) {
          previous = null;
          continue;
        }
        if (previous && row.time - previous.time === dayMs)
          mark('line', {
            x1: x(previous.time),
            y1: y(previous[s.key]),
            x2: x(row.time),
            y2: y(value),
            class: css,
            'stroke-width': 2.5,
            'stroke-dasharray': i ? '5 3' : 'none',
          });
        mark('circle', { cx: x(row.time), cy: y(value), r: 2.8, class: css });
        previous = row;
      }
      const samples = points.filter((row) => Number.isFinite(row[s.key]));
      if (!samples.length) return;
      const end = samples.at(-1)[s.key] / scale,
        change = end - samples[0][s.key] / scale;
      const summary =
        s.label +
        ' · ' +
        number.format(end) +
        (samples.length > 1
          ? ' (' + (change > 0 ? '+' : '') + number.format(change) + ' over period)'
          : '');
      legend.append(element('li', summary, css));
    });
    const details = element('details'),
      table = element('table');
    details.append(element('summary', 'View daily values'));
    const head = element('thead'),
      header = element('tr');
    for (const label of ['Date (UTC)', ...series.map((s) => s.label)])
      header.append(element('th', label));
    head.append(header);
    table.append(head);
    const body = element('tbody');
    for (const row of points) {
      const tr = element('tr');
      tr.append(element('th', row.day));
      for (const s of series)
        tr.append(
          element('td', Number.isFinite(row[s.key]) ? number.format(row[s.key] / scale) : '—'),
        );
      body.append(tr);
    }
    table.append(body);
    details.append(table);
    panel.append(legend, svg, details);
  }
  const grid = () => {
    const g = element('div', undefined, 'dashboard-charts');
    container.append(g);
    return g;
  };
  container.append(element('h2', 'Repository activity'));
  metrics([
    ['Members', admin.members],
    ['Active in 7 days', admin.active_7_days],
    ['Visits', admin.visits],
    ['Chat messages', admin.messages],
    ['Catalogue files', admin.files],
    ['Folders', admin.folders],
    ['Files added in 7 days', admin.new_files],
  ]);
  const usage = grid();
  graph(
    usage,
    'Daily active members',
    admin.days || [],
    [{ key: 'active', label: 'Active members' }],
    'Members',
  );
  const economy = admin.economy;
  if (!economy) return;
  if (Array.isArray(economy.transactions_per_day)) {
    graph(
      usage,
      'Daily transactions',
      economy.transactions_per_day,
      [{ key: 'postings', label: 'Posted transactions' }],
      'Transactions',
    );
    usage.lastChild.append(
      element(
        'p',
        'Counts completed operations and posted journals. Tracking began ' +
          economy.transactions_since.slice(0, 10) +
          ' UTC. The first and current day may be partial.',
      ),
    );
  }
  container.append(
    element('h2', 'Coin economy'),
    element(
      'p',
      'Balances are recorded on days with dashboard data. Gaps indicate days without a snapshot.',
    ),
  );
  const coins = (v) => (Number.isFinite(v) ? v / 1000 : null);
  metrics([
    ['Coins in reserve', coins(economy.reserve_millis)],
    ['Coins outside reserve', coins(economy.outside_millis)],
    ['Mean member balance', coins(economy.mean_millis)],
    ['Median member balance', coins(economy.median_millis)],
    ['Members with balances', economy.members],
  ]);
  const charts = grid(),
    history = economy.history || [];
  graph(
    charts,
    'Reserve and circulation',
    history,
    [
      { key: 'reserve_millis', label: 'Reserve' },
      { key: 'outside_millis', label: 'Outside reserve' },
    ],
    'Coins',
  );
  graph(
    charts,
    'Member balance distribution',
    history,
    [
      { key: 'mean_millis', label: 'Mean' },
      { key: 'median_millis', label: 'Median' },
    ],
    'Coins',
  );
  graph(
    charts,
    'Members with balances',
    history,
    [{ key: 'members', label: 'Members' }],
    'Members',
  );
};
