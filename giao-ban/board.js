/* Giao ban board — draws what GET /api/board returns.
 *
 * Read only: the one request this page ever makes is that GET, to its own
 * server. Text that comes from an item, a bot or a machine is always put in
 * the page with textContent, never as HTML. */
(function () {
  'use strict';

  const PAGE_POLL_MS = 10000; // how often the visible page asks its own server
  const VISIBLE = 3;          // cards a column shows before '+N việc nữa'

  const STATUSES = [
    { id: 'planned', label: 'Sắp làm' },
    { id: 'in_progress', label: 'Đang làm' },
    { id: 'waiting', label: 'Đang đợi' },
    { id: 'needs_you', label: 'Cần bạn' },
    { id: 'done', label: 'Xong 24 giờ' },
  ];
  const LABELS = Object.fromEntries(STATUSES.map((s) => [s.id, s.label]));
  // What needs the owner first, what is finished last: the items inside a
  // bot's column, and the status columns of a phone, which are below each other.
  const OWNER_FIRST = ['needs_you', 'in_progress', 'waiting', 'planned', 'done'];
  const phone = matchMedia('(max-width: 640px)'); // the phone width of board.css
  const REASONS = {
    timeout: 'hết thời gian chờ',
    failed: 'Orca báo lỗi',
    'bad-output': 'câu trả lời không đọc được',
  };
  const WEEKDAYS = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const HUES = 8; // [data-hue] rules in board.css

  let snapshot = null;  // the last answer of the board's server
  let lost = false;     // the last request to that server failed
  let view = location.hash === '#bot' ? 'bot' : 'status';
  let drawn = '';       // what the columns show now
  const expanded = new Set(); // columns opened with '+N việc nữa'

  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const two = (n) => String(n).padStart(2, '0');

  /** '14:03:25' for a time of today, '25/12 14:03' for another day. */
  function clock(ms) {
    const d = new Date(ms);
    const time = two(d.getHours()) + ':' + two(d.getMinutes());
    if (d.toDateString() === new Date().toDateString()) return time + ':' + two(d.getSeconds());
    return two(d.getDate()) + '/' + two(d.getMonth() + 1) + ' ' + time;
  }

  /**
   * How each bot is shown, by bot key: its name (with the machine when two
   * bots share a name) and the colour of its letter (by its place in the list,
   * so the first bots all differ).
   */
  function botFaces(bots) {
    const seen = {};
    bots.forEach((bot) => { seen[bot.name] = (seen[bot.name] || 0) + 1; });
    const faces = {};
    bots.forEach((bot, index) => {
      faces[bot.key] = {
        label: seen[bot.name] > 1 ? bot.name + ' (' + (bot.machine || 'máy này') + ')' : bot.name,
        letter: (Array.from(bot.name.trim())[0] || '?').toUpperCase(),
        hue: String(index % HUES),
      };
    });
    return faces;
  }

  function avatar(face) {
    const node = el('span', 'avatar', face.letter);
    node.dataset.hue = face.hue;
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  /** One work item. `foot` is the last row: who and where, or the status. */
  function card(item, old, foot) {
    const node = el('article', old ? 'card old' : 'card');
    node.dataset.item = item.id;
    node.appendChild(el('h3', '', item.title));
    if (item.line) node.appendChild(el('p', 'line', item.line));
    const who = el('p', 'who');
    foot.forEach((part) => who.appendChild(part));
    if (old) who.appendChild(el('span', 'old-word', 'dữ liệu cũ'));
    node.appendChild(who);
    return node;
  }

  /** `text · project`, the project only when it is known. */
  function withProject(text, item) {
    return el('span', '', item.project ? text + ' · ' + item.project : text);
  }

  /**
   * A column. `cards` is [{ node, keep }]: a card with `keep` is always
   * shown, of the others the first VISIBLE; the rest waits behind a button.
   */
  function column(opts) {
    const node = el('section', 'col');
    node.dataset.col = opts.id;
    if (opts.status) node.dataset.status = opts.status;

    const head = el('header');
    head.appendChild(opts.mark);
    const title = el('h2', '', opts.title);
    if (opts.subtitle) title.appendChild(el('small', '', opts.subtitle));
    head.appendChild(title);
    if (opts.count !== null) head.appendChild(el('span', 'count', String(opts.count)));
    node.appendChild(head);

    if (opts.note) node.appendChild(el('p', opts.note.warn ? 'note warn' : 'note', opts.note.text));

    const list = el('div', 'cards');
    const extra = [];
    let shown = 0;
    opts.cards.forEach((entry) => {
      if (!entry.keep && ++shown > VISIBLE) extra.push(entry.node);
      list.appendChild(entry.node);
    });
    node.appendChild(list);

    if (extra.length > 0) {
      const more = el('button', 'more');
      more.type = 'button';
      const sync = () => {
        const open = expanded.has(opts.id);
        extra.forEach((cardNode) => { cardNode.hidden = !open; });
        more.textContent = open ? 'Thu gọn' : '+' + extra.length + ' việc nữa';
        more.setAttribute('aria-expanded', String(open));
      };
      more.addEventListener('click', () => {
        if (!expanded.delete(opts.id)) expanded.add(opts.id);
        sync();
      });
      sync();
      node.appendChild(more);
    }
    return node;
  }

  function statusColumns(bots, faces) {
    // The columns are put in the page in the order they are seen, so the
    // keyboard and a screen reader go through them in that order too.
    const statuses = phone.matches
      ? STATUSES.slice().sort((a, b) => OWNER_FIRST.indexOf(a.id) - OWNER_FIRST.indexOf(b.id))
      : STATUSES;
    return statuses.map((status) => {
      const found = [];
      bots.forEach((bot) => bot.items.forEach((item) => {
        if (item.status === status.id) found.push({ item, bot });
      }));
      found.sort((a, b) => b.item.at - a.item.at);
      const mark = el('span', 'dot');
      return column({
        id: 'status:' + status.id,
        status: status.id,
        mark,
        title: status.label,
        count: found.length,
        note: found.length === 0 ? { text: 'Không có việc' } : null,
        cards: found.map(({ item, bot }) => ({
          node: card(item, bot.stale, [avatar(faces[bot.key]), withProject(faces[bot.key].label, item)]),
          keep: status.id === 'needs_you',
        })),
      });
    });
  }

  /** What to say under a bot's name; a bot that was not read never looks like one without work. */
  function botNote(bot) {
    const reason = bot.error ? ' (' + REASONS[bot.error] + ')' : '';
    if (bot.readAt === null) {
      return bot.error ? { warn: true, text: 'Chưa đọc được lần nào' + reason } : { text: 'Đang đọc…' };
    }
    if (bot.stale) {
      return { warn: true, text: 'Chưa đọc được' + reason + '. Dữ liệu cũ, đọc lúc ' + clock(bot.readAt) };
    }
    return bot.items.length === 0 ? { text: 'Không có việc' } : null;
  }

  function botColumns(bots, faces) {
    return bots.map((bot) => {
      const items = bot.items.slice().sort((a, b) =>
        OWNER_FIRST.indexOf(a.status) - OWNER_FIRST.indexOf(b.status) || b.at - a.at);
      return column({
        id: 'bot:' + bot.key,
        mark: avatar(faces[bot.key]),
        title: faces[bot.key].label,
        subtitle: bot.machine ? 'máy ' + bot.machine : '',
        // A number only for a bot that was read this time: no '0' for an unread bot.
        count: bot.readAt === null || bot.stale ? null : items.filter((item) => item.status !== 'done').length,
        note: botNote(bot),
        cards: items.map((item) => {
          const dot = el('span', 'dot');
          dot.dataset.status = item.status;
          return {
            node: card(item, bot.stale, [dot, withProject(LABELS[item.status], item)]),
            keep: item.status === 'needs_you',
          };
        }),
      });
    });
  }

  /** The line that says what could not be read. Empty when all is well. */
  function problemText() {
    if (!snapshot) return lost ? 'Chưa kết nối được với bảng. Trang tự thử lại.' : '';
    if (lost) {
      return 'Mất kết nối với bảng trên máy Mac. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Trang tự thử lại.';
    }
    const every = Math.round(snapshot.pollMs / 1000) + ' giây';
    if (snapshot.state === 'never') {
      return 'Chưa đọc được Orca; có thể Orca chưa chạy. Bảng tự thử lại sau mỗi ' + every + '.';
    }
    if (snapshot.state === 'old') {
      return 'Không đọc được Orca. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Bảng tự thử lại sau mỗi ' + every + '.';
    }
    const parts = [];
    const faces = botFaces(snapshot.bots);
    const notRead = snapshot.bots.filter((bot) => bot.stale);
    if (notRead.length > 0) {
      parts.push('Chưa đọc được ' + notRead.length + ' bot: ' +
        notRead.map((bot) => faces[bot.key].label).join(', ') + '. Việc của các bot này là dữ liệu cũ.');
    }
    if (snapshot.roster.error) parts.push('Chưa đọc được danh sách bot; bot mới chưa hiện.');
    if (snapshot.away.length > 0) parts.push('Máy không kết nối được: ' + snapshot.away.join(', ') + '.');
    if (snapshot.unknownStatus > 0) {
      parts.push(snapshot.unknownStatus + ' việc có trạng thái bảng chưa biết nên không hiện.');
    }
    return parts.join(' ');
  }

  function draw() {
    const today = new Date();
    $('today').textContent = WEEKDAYS[today.getDay()] + ' ' + two(today.getDate()) + '/' + two(today.getMonth() + 1);
    $('view-status').setAttribute('aria-pressed', String(view === 'status'));
    $('view-bot').setAttribute('aria-pressed', String(view === 'bot'));

    const problem = problemText();
    $('strip').dataset.state = lost ? 'lost' : !snapshot ? 'ok' : problem && snapshot.state === 'ok' ? 'partial' : snapshot.state;
    $('read-at').textContent = snapshot && snapshot.lastGoodAt !== null ? clock(snapshot.lastGoodAt) : 'chưa có';
    if ($('problem').textContent !== problem) $('problem').textContent = problem; // announced only when it changes

    if (!snapshot) return;
    // Rebuild the columns only when what they show has changed. The time of a
    // read is shown for a bot that was not read; for the others only whether
    // they were read at all matters.
    const next = JSON.stringify([view, phone.matches, snapshot.bots.map((bot) =>
      [bot.key, bot.name, bot.machine, bot.error, bot.stale ? bot.readAt : bot.readAt !== null, bot.items])]);
    if (next === drawn) return;
    drawn = next;
    const faces = botFaces(snapshot.bots);
    const columns = view === 'bot' ? botColumns(snapshot.bots, faces) : statusColumns(snapshot.bots, faces);
    // One step, with no layout in between: the board stays where it was scrolled to.
    $('board').replaceChildren(...columns);
  }

  function setView(next) {
    view = next;
    history.replaceState(null, '', next === 'bot' ? '#bot' : location.pathname);
    draw();
    $('board').scrollLeft = 0; // other columns: start at the first
  }
  $('view-status').addEventListener('click', () => setView('status'));
  $('view-bot').addEventListener('click', () => setView('bot'));
  phone.addEventListener('change', draw); // a phone turned on its side, a window made narrow

  // Ask the server again and again, one request at a time, only while the page is visible.
  let busy = false;
  let timer = null;
  async function poll() {
    if (busy || document.hidden) return;
    busy = true;
    clearTimeout(timer);
    try {
      const res = await fetch('/api/board', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      snapshot = await res.json();
      lost = false;
    } catch (_) {
      lost = true;
    }
    busy = false;
    draw();
    timer = setTimeout(poll, PAGE_POLL_MS);
  }
  document.addEventListener('visibilitychange', poll);
  draw();
  poll();
})();
