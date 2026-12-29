/* Giao ban board — draws what GET /api/board returns and, for the card that
 * is open, what GET /api/item, GET /api/worker and, for an attached .md file,
 * GET /api/file return.
 *
 * Those four GETs and two POSTs, to its own server, are the only requests this
 * page ever makes. One POST says that the owner has seen a report, the other
 * what they choose for a question, and both can take that back; nothing else
 * can be changed here. Text that comes from an item, a bot, a machine or a
 * worker's log is always put in the page as text, never as HTML; an http or
 * https address in it becomes a link, the number of another card a button that
 * opens it, and nothing else can be pressed. Markdown is shown in such a text
 * (headings, lists, tables, bold, code, a link with its words), as elements
 * made here. An attached file is a link to this server; an .md file is read
 * through that link and shown like any other text of a card.
 *
 * A card may come with the runs of a tool on another machine. The server
 * reads those; this page never asks that machine anything. */
(function () {
  'use strict';

  const PAGE_POLL_MS = 10000; // how often the visible page asks its own server

  // The columns by status, in this order at every size, and how many cards each shows before '+N việc nữa'.
  const COLUMNS = [
    { kind: 'in_progress', visible: 3 },
    { kind: 'somebody', visible: 5 },
    { kind: 'day', visible: 5 },
    { kind: 'planned', visible: 3 },
    { kind: 'done', visible: 3 },
  ];
  // The counts of a row by bot and by project, and the order of the works in it.
  const COUNTS = [
    ['needs_you', 'Cần bạn'], ['in_progress', 'Đang làm'], ['somebody', 'Đợi người'],
    ['day', 'Đợi ngày'], ['planned', 'Sắp làm'], ['done', 'Xong'],
  ];
  // A report has no count of its own there: how many there are stands beside the nearest date.
  const KIND_ORDER = ['needs_you', 'report', ...COUNTS.slice(1).map(([kind]) => kind)];
  // 'waiting' is what the history of an item says; an item that waits now is one of the two after it.
  const LABELS = {
    planned: 'Sắp làm', in_progress: 'Đang làm', waiting: 'Đang đợi', somebody: 'Đợi người khác', day: 'Đợi đến ngày',
    needs_you: 'Cần bạn', report: 'Báo cáo chưa xem', done: 'Xong 24 giờ',
  };
  const NO_PROJECT = 'Chưa có project';
  const phone = matchMedia('(max-width: 640px)'); // the phone width of board.css
  const REASONS = {
    timeout: 'hết thời gian chờ',
    failed: 'Orca báo lỗi',
    'bad-output': 'câu trả lời không đọc được',
  };
  const WEEKDAYS = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const HUES = 10; // [data-hue] rules in board.css

  let snapshot = null;  // the last answer of the board's server
  let lost = false;     // the last request to that server failed
  const VIEWS = ['status', 'bot', 'project']; // the first is the one without a '#…' in the address
  const viewOfAddress = () => VIEWS.find((name) => location.hash === '#' + name) || VIEWS[0];
  let view = viewOfAddress();
  let drawn = '';       // what the board shows now
  const expanded = new Set(); // what is open: rows, columns with '+N việc nữa', finished work. Nothing, when the page is opened
  try { localStorage.removeItem('giao-ban.rows'); } catch (_) { /* what an older version of this page kept there; no storage, nothing kept */ }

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

  /**
   * An item's number as people say it: '#54' on this Mac, and with the mark of
   * its machine on another one ('M127'), where the numbers are counted apart.
   * '' when Orca gave none.
   */
  function numberOf(item, bot) {
    return item.number === null ? '' : bot.mark + item.number;
  }

  /** 'cut' puts '…' where a text is too long for its place; the whole of it is in `title`. */
  function cut(tag, className, text) {
    const node = el(tag, className ? className + ' cut' : 'cut', text);
    node.title = text;
    return node;
  }

  function dot(kind) {
    const node = el('span', kind === 'day' || kind === 'report' ? 'dot ring' : 'dot');
    node.dataset.status = kind;
    return node;
  }

  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const dayMonth = (ms) => new Date(ms).getDate() + '/' + (new Date(ms).getMonth() + 1);

  /**
   * The label of a moment and of a due date: 'Hôm nay 17:00', 'Mai 9:00', '30/12 10:00 hạn 10/1'.
   * A due date on the day of the moment itself is not said again. null without either.
   */
  function dateLabel(next, due) {
    if (!next && !due) return null;
    const node = el('span', 'when');
    if (next) {
      const d = new Date(next.at);
      const today = new Date();
      const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
      const soon = sameDay(d, today) ? 'Hôm nay' : sameDay(d, tomorrow) ? 'Mai' : '';
      node.append((soon || dayMonth(next.at)) + (next.hasHour ? ' ' + d.getHours() + ':' + two(d.getMinutes()) : ''));
      if (soon) node.classList.add('soon');
    }
    if (due && !(next && sameDay(next.at, due.at))) node.append(next ? ' ' : '', el('i', '', 'hạn ' + dayMonth(due.at)));
    return node;
  }

  /** Which column an item stands in: its status, and for a waiting one what it waits for. A report is told from what must be answered. */
  const kindOf = (item) => (item.status === 'waiting' ? item.waitsFor || 'somebody' : item.report ? 'report' : item.status);

  /** The nearer next date first, those without one last, then the newest change. */
  const byDate = (a, b) => {
    const [first, second] = [a, b].map(({ item }) => (item.next ? item.next.at : Infinity));
    return first === second ? b.item.at - a.item.at : first - second;
  };
  const byChange = (a, b) => b.item.at - a.item.at;
  /** The lines of a row: what needs the owner first, what is finished last. */
  const inRow = (a, b) =>
    KIND_ORDER.indexOf(kindOf(a.item)) - KIND_ORDER.indexOf(kindOf(b.item)) ||
    (a.item.status === 'waiting' ? byDate(a, b) : byChange(a, b));

  /**
   * One work item. Its title is a button that opens what is inside the item; the whole card can
   * be clicked for it (board.css). The number is no part of that button: it can be selected and
   * copied. `zone` tells the two cards of one item apart: at the top ('owner') and in the board.
   */
  function shell(item, bot, className, zone) {
    const node = el('article', 'card' + (className ? ' ' + className : '') + (bot.stale ? ' old' : ''));
    node.dataset.item = item.id;
    node.dataset.bot = bot.key;
    node.dataset.zone = zone;
    const title = el('h3');
    const opener = el('button', 'open', item.title);
    opener.type = 'button';
    opener.setAttribute('aria-haspopup', 'dialog');
    title.appendChild(opener);
    const number = numberOf(item, bot);
    return { node, title, opener, number: number ? [el('span', 'num', number)] : [], old: bot.stale ? [el('span', 'old-word', 'dữ liệu cũ')] : [] };
  }

  /** What was answered here, while the bot is about to fetch it. */
  const underWay = (item) => (item.answered && !item.answered.missed ? item.answered : null);
  const answeredWords = ({ labels, at }) =>
    'Bạn chọn: ' + labels.map(plainWords).join('; ') + ', lúc ' + when(at) + '. Bot nhận trong khoảng 5 phút.';
  const lineOf = (item) => (underWay(item) ? answeredWords(item.answered) : item.line);
  const twoLines = (item) => (lineOf(item) ? [el('p', underWay(item) ? 'line' : 'line two', lineOf(item))] : []);
  const seenWords = (item) => 'Đã xem ' + when(item.at);
  const labelOf = (item) => { if (item.seen) return [el('span', 'when', seenWords(item))]; const label = dateLabel(item.next, item.due); return label ? [label] : []; };

  /** `text · project`, the project only when it is known. */
  const withProject = (text, item) => (item.project ? text + ' · ' + item.project : text);

  /** A card of a column. */
  function card({ item, bot }, faces) {
    const { node, title, number, old } = shell(item, bot, '', 'board');
    const who = el('p', 'who');
    who.append(avatar(faces[bot.key]), cut('span', '', withProject(faces[bot.key].label, item)), ...number);
    node.append(...labelOf(item), title, ...twoLines(item), who, ...old);
    return node;
  }

  /** What needs the owner, on top in every view: what they must answer or do, then the reports they only have to see. */
  function ownerStrip(bots, faces) {
    const asks = everyCard(bots).filter(({ item }) => kindOf(item) === 'needs_you').sort(byDate);
    const reports = everyCard(bots).filter(({ item }) => kindOf(item) === 'report').sort(byChange);
    const none = el('p', 'owner none', 'Không có việc nào cần bạn.');
    return [
      // Before any bot was read there is nothing to say about it.
      ...(asks.length > 0 ? [ownerGroup('needs_you', asks, faces)] : bots.some((bot) => bot.readAt !== null) ? [none] : []),
      ...(reports.length > 0 ? [ownerGroup('report', reports, faces)] : []),
    ];
  }

  function ownerGroup(kind, asks, faces) {
    const box = el('section', kind === 'report' ? 'owner reports' : 'owner');
    const head = el('h2');
    head.append(dot(kind), LABELS[kind] + ' ', el('span', 'count', String(asks.length)));
    const list = el('div', asks.length === 1 ? 'asks one' : 'asks');
    asks.forEach(({ item, bot }) => {
      const { node, title, number, old } = shell(item, bot, '', 'owner');
      const words = el('div');
      words.append(title, ...(item.ask ? askNodes({ bot: bot.key, id: item.id }, item) : twoLines(item)));
      const who = el('span', 'who');
      who.append(avatar(faces[bot.key]), cut('span', '', faces[bot.key].label));
      const side = el('div', 'side');
      side.append(...labelOf(item), who, ...number, ...old, ...(item.report ? [markButton({ bot: bot.key, id: item.id }, item.title, true, 'seen')] : []));
      node.append(words, side);
      list.appendChild(node);
    });
    box.append(head, list);
    return box;
  }

  const everyCard = (bots) => bots.flatMap((bot) => bot.items.map((item) => ({ item, bot })));

  /** A button that shows and hides `nodes`. `key` stays open in this page, also when the board is drawn again. */
  function moreButton(key, nodes, closed, opened) {
    const more = el('button', 'more');
    more.type = 'button';
    more.dataset.fold = key;
    const sync = () => {
      const open = expanded.has(key);
      nodes.forEach((node) => { node.hidden = !open; });
      more.textContent = open ? opened : closed;
      more.setAttribute('aria-expanded', String(open));
    };
    more.addEventListener('click', () => {
      if (!expanded.delete(key)) expanded.add(key);
      sync();
    });
    sync();
    return more;
  }

  /** By status: a column each. What needs the owner has none, it stands above them. */
  function statusColumns(bots, faces) {
    const node = el('div', 'cols');
    COLUMNS.forEach(({ kind, visible }) => {
      const found = everyCard(bots).filter(({ item }) => kindOf(item) === kind).sort(kind === 'done' ? byChange : byDate);
      const col = el('section', 'col');
      col.dataset.col = 'status:' + kind;
      const head = el('header');
      head.append(dot(kind), el('h2', '', LABELS[kind]), el('span', 'count', String(found.length)));
      const list = el('div', 'cards');
      const cards = found.map((one) => card(one, faces));
      list.append(...cards);
      col.append(head, found.length > 0 ? list : el('p', 'note', 'Không có việc'));
      const extra = cards.slice(visible);
      if (extra.length > 0) col.appendChild(moreButton(col.dataset.col, extra, '+' + extra.length + ' việc nữa', 'Thu gọn'));
      node.appendChild(col);
    });
    return node;
  }

  /** What to say on a bot's row that was not read; a bot that was not read never looks like one without work. */
  function botNote(bot) {
    const reason = bot.error ? ' (' + REASONS[bot.error] + ')' : '';
    if (bot.readAt === null) {
      return bot.error ? { warn: true, text: 'Chưa đọc được lần nào' + reason } : { text: 'Đang đọc…' };
    }
    if (bot.stale) {
      return { warn: true, text: 'Chưa đọc được' + reason + '. Dữ liệu cũ, đọc lúc ' + clock(bot.readAt) };
    }
    return null;
  }

  // ---- by bot and by project: a table, each bot or project a row that opens and closes ----

  const projectId = (item) => (item.belongsTo === null ? 'no-project' : 'project:' + item.belongsTo);

  /** A row that opens and closes `inside`, the part below it. Closed when the page is opened. */
  function foldRow(id, words, inside) {
    const node = el('section', 'group');
    node.dataset.col = id;
    const row = el('button', 'row');
    row.type = 'button';
    row.dataset.fold = id;
    row.append(...words);
    row.addEventListener('click', () => {
      if (!expanded.delete(id)) expanded.add(id);
      syncFolds();
    });
    const title = el('h2');
    title.appendChild(row);
    inside.classList.add('inside');
    node.append(title, inside);
    return node;
  }

  /** Show every row as open or closed as it is now, and the arrow above them. */
  function syncFolds(root = $('board')) {
    root.querySelectorAll('.row').forEach((row) => {
      const open = expanded.has(row.dataset.fold);
      row.setAttribute('aria-expanded', String(open));
      row.closest('.group').querySelector('.inside').hidden = !open;
    });
    const all = root.querySelector('.all');
    if (all) all.setAttribute('aria-expanded', String(workRows(root).every((row) => expanded.has(row.dataset.fold))));
  }

  /** The rows with work left, without the last one. */
  const workRows = (root) => [...root.querySelectorAll('.group:not(.last) .row')];

  /** The arrow opens the rows with work left; when all of them are open it closes every row, the last one too. */
  function toggleAll() {
    const rows = workRows($('board'));
    const open = rows.some((row) => !expanded.has(row.dataset.fold));
    if (open) rows.forEach((row) => expanded.add(row.dataset.fold));
    else document.querySelectorAll('#board .row').forEach((row) => expanded.delete(row.dataset.fold));
    syncFolds();
  }

  /** `node`, or while it is folded away the outermost button that shows it: what the keyboard can stand on. */
  function reachable(node) {
    let shut;
    while ((shut = node.closest('#board [hidden]'))) {
      node = shut.matches('.inside') ? shut.closest('.group').querySelector('.row') : shut.closest('.inside, .col').querySelector('.more');
    }
    return node;
  }

  /** One work as a line below its row. `side` is what the row does not say: the project, or the bot. */
  function workLine({ item, bot }, side) {
    const { node, title, opener, number, old } = shell(item, bot, 'work', 'board');
    opener.title = item.title;
    opener.replaceChildren(el('span', 'cut', item.title)); // a button is cut as one piece, in the middle of a letter; its text gets the '…'
    const words = el('div', 'words');
    words.append(title, ...old);
    const who = el('span', 'who');
    who.append(...side);
    node.append(dot(kindOf(item)), words, cut('span', 'line', lineOf(item) || ''), labelOf(item)[0] || el('span', 'when-none'), who,
      number[0] || el('span', 'num-none'));
    return node;
  }

  /** What a row says about its work with the earliest moment, a next date or a due date. */
  function nearest(left) {
    const found = left.flatMap((one) => {
      const { next, due } = one.item;
      const at = Math.min(next ? next.at : Infinity, due ? due.at : Infinity);
      if (at === Infinity) return [];
      // On one and the same day the next date is said: it may have an hour.
      const byNext = next && (next.at === at || sameDay(next.at, due.at));
      return [{ ...one, at, label: byNext ? [next, null] : [null, due] }];
    }).sort((a, b) => a.at - b.at || byChange(a, b))[0];
    return found ? [dateLabel(...found.label), cut('span', '', found.item.title)] : [];
  }

  /**
   * The table. `groups` is [{ id, name, title, mark, note, unread, cards: [{ item, bot }], side }],
   * in the order the server gives. The groups without work left stand together in one last row. A
   * group that could not be read (`unread`) is never one of them, and has no counts: those it had
   * are old too.
   */
  function rowList(groups, opts) {
    const node = el('div', 'list');
    const [live, over] = [[], []];
    groups.forEach((group) => (group.unread || group.cards.some(({ item }) => item.status !== 'done') ? live : over).push(group));
    // The column of the numbers is as wide as the longest one, so that all lines are alike.
    const longest = Math.max(0, ...groups.flatMap((group) => group.cards.map(({ item, bot }) => numberOf(item, bot).length)));
    node.style.setProperty('--num', Math.max(44, Math.min(longest, 14) * 10) + 'px');

    if (live.length > 0) {
      const head = el('div', 'head');
      const all = el('button', 'all');
      all.type = 'button';
      all.dataset.fold = 'all';
      all.title = 'Mở hoặc thu gọn tất cả các dòng';
      all.setAttribute('aria-label', all.title);
      all.addEventListener('click', toggleAll);
      head.append(all, el('span', 'x', opts.head), el('span', 'x', 'Việc gần hạn nhất'), ...COUNTS.map(([kind, label]) => {
        const cell = el('span', 'k');
        cell.append(dot(kind), label);
        return cell;
      }));
      node.appendChild(head);
    } else {
      node.appendChild(el('p', 'note', opts.nothing));
    }

    live.forEach((group) => {
      const cards = group.cards.sort(inRow);
      const left = cards.filter(({ item }) => item.status !== 'done');
      const done = cards.filter(({ item }) => item.status === 'done');
      const name = el('span', 'name');
      name.append(...group.mark, cut('span', '', group.name));
      name.lastChild.title = group.title;
      const next = el('span', 'next');
      next.append(...(group.note ? [el('span', group.note.warn ? 'note warn' : 'note', group.note.text)] : nearest(left)));
      const reports = cards.filter(({ item }) => item.report).length;
      if (reports > 0 && !group.unread) {
        const said = el('span', 'n-reports');
        said.append(dot('report'), reports + ' báo cáo');
        next.append(said);
      }
      const counts = COUNTS.map(([kind, label]) => {
        const n = cards.filter(({ item }) => kindOf(item) === kind).length;
        const cell = el('span', 'n');
        cell.dataset.status = kind;
        if (group.unread) return cell;
        if (n > 0) cell.append(String(n), el('span', 'said', ' ' + label));
        else {
          cell.classList.add('zero');
          cell.append('–');
          cell.setAttribute('aria-hidden', 'true');
        }
        return cell;
      });

      const works = el('div', 'works');
      works.append(...left.map((one) => workLine(one, group.side(one))));
      if (done.length > 0) {
        const finished = el('div', 'dones');
        finished.append(...done.map((one) => workLine(one, group.side(one))));
        works.append(finished, moreButton('done:' + group.id, [finished], done.length + ' việc xong trong 24 giờ', 'Thu gọn việc đã xong'));
      }
      if (cards.length === 0) works.appendChild(el('p', 'note', 'Chưa có gì để hiện.')); // not read: another group without cards is in the last row
      node.appendChild(foldRow(group.id, [name, next, ...counts], works));
    });

    if (over.length > 0) {
      const works = el('div', 'works');
      over.forEach((group) => {
        works.append(el('h3', 'of', group.name), ...(group.cards.length > 0
          ? group.cards.sort(inRow).map((one) => workLine(one, group.side(one))) : [el('p', 'note', 'Không có việc')]));
      });
      const last = foldRow(opts.lastId, [cut('span', 'name', opts.last + over.map((group) => group.name).join(', '))], works);
      last.classList.add('last');
      node.appendChild(last);
    }
    syncFolds(node);
    return node;
  }

  /** One row per bot; the project is on the line of the work. */
  function botList(bots, faces) {
    return rowList(bots.map((bot) => ({
      id: 'bot:' + bot.key,
      name: faces[bot.key].label,
      title: faces[bot.key].label + (bot.machine ? ', máy ' + bot.machine : ''),
      mark: [avatar(faces[bot.key])],
      note: botNote(bot),
      unread: bot.readAt === null || bot.stale,
      cards: bot.items.map((item) => ({ item, bot })),
      side: ({ item }) => [cut('span', '', item.belongsTo === null ? NO_PROJECT : item.belongsTo)],
    })), { head: 'Bot', nothing: 'Không có bot nào còn việc.', lastId: 'bots-finished', last: 'Không còn việc: ' });
  }

  /**
   * One row per project: the projects of the owner's table first, then the others by name,
   * last the works without a project. Every work of the board stands in exactly one project,
   * and a project without works has no row. The bot is on the line of the work.
   */
  function projectList(bots, faces) {
    const side = ({ bot }) => [avatar(faces[bot.key]), cut('span', '', faces[bot.key].label)];
    const group = (id, name) => ({ id, name, title: name, mark: [], cards: [], side });
    const found = new Map(snapshot.projects.names.map((name) => ['project:' + name, group('project:' + name, name)]));
    const none = group('no-project', NO_PROJECT);
    everyCard(bots).forEach((one) => {
      const id = projectId(one.item);
      if (one.item.belongsTo !== null && !found.has(id)) found.set(id, group(id, one.item.belongsTo));
      (one.item.belongsTo === null ? none : found.get(id)).cards.push(one);
    });
    return rowList([...found.values(), none].filter(({ cards }) => cards.length > 0),
      { head: 'Project', nothing: 'Không có project nào còn việc.', lastId: 'projects-finished', last: 'Đã xong hết: ' });
  }

  /** The line that says what could not be read. Empty when all is well. */
  function problemText() {
    if (!snapshot) return lost ? 'Chưa kết nối được với bảng. Trang tự thử lại.' : '';
    if (lost) {
      return 'Mất kết nối với bảng trên máy Mac. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Trang tự thử lại.';
    }
    // The table of projects, said in the view by project only: the names of its sections come from it.
    const table = view !== 'project' || !snapshot.projects.unread ? ''
      : snapshot.projects.unread === 'last' ? ' Không đọc được bảng project, đang dùng bản trước.'
        : ' Không đọc được bảng project, chưa có bản nào dùng được.';
    const marks = snapshot.seenProblem === null ? ''
      : snapshot.seenProblem === 'unreadable' ? ' Không đọc được tệp ghi các báo cáo đã xem: chưa lưu được “Đã xem” cho tới khi tệp dùng lại được.'
        : ' Không ghi được tệp các báo cáo đã xem.';
    const answers = snapshot.answersProblem === null ? ''
      : snapshot.answersProblem === 'unreadable' ? ' Không đọc được tệp ghi các câu trả lời: chưa trả lời được trên bảng cho tới khi tệp dùng lại được.'
        : ' Không ghi được tệp các câu trả lời.';
    const every = Math.round(snapshot.pollMs / 1000) + ' giây';
    if (snapshot.state === 'never') {
      return 'Chưa đọc được Orca; có thể Orca chưa chạy. Bảng tự thử lại sau mỗi ' + every + '.' + table + marks + answers;
    }
    if (snapshot.state === 'old') {
      return 'Không đọc được Orca. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Bảng tự thử lại sau mỗi ' + every + '.' + table + marks + answers;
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
    if (table) parts.push(table.trim());
    if (marks) parts.push(marks.trim());
    if (answers) parts.push(answers.trim());
    return parts.join(' ');
  }

  function draw() {
    syncToast();
    const today = new Date();
    $('today').textContent = WEEKDAYS[today.getDay()] + ' ' + two(today.getDate()) + '/' + two(today.getMonth() + 1);
    VIEWS.forEach((name) => $('view-' + name).setAttribute('aria-pressed', String(view === name)));

    const problem = problemText();
    $('strip').dataset.state = lost ? 'lost' : !snapshot ? 'ok' : problem && snapshot.state === 'ok' ? 'partial' : snapshot.state;
    $('read-at').textContent = snapshot && snapshot.lastGoodAt !== null ? clock(snapshot.lastGoodAt) : 'chưa có';
    if ($('problem').textContent !== problem) $('problem').textContent = problem; // announced only when it changes

    if (!snapshot) return drawDetail();
    // Rebuild the board only when what it shows has changed. The time of a
    // read is shown for a bot that was not read; for the others only whether
    // they were read at all matters. 'Hôm nay' and 'Mai' change with the day.
    const next = JSON.stringify([today.toDateString(), view, [...saving], snapshot.projects.names, snapshot.bots.map((bot) =>
      [bot.key, bot.name, bot.machine, bot.mark, bot.error, bot.stale ? bot.readAt : bot.readAt !== null, bot.items])]);
    if (next !== drawn) {
      drawn = next;
      const faces = botFaces(snapshot.bots);
      const show = { status: statusColumns, bot: botList, project: projectList }[view];
      const nodes = [...ownerStrip(snapshot.bots, faces), show(snapshot.bots, faces)];
      // The card the keyboard is on is built again with the others: the focus goes to its new one.
      const focused = document.activeElement && document.activeElement.closest('#board .card');
      const pressed = focused && document.activeElement.dataset.press; // on one of its buttons
      const fold = document.activeElement && document.activeElement.dataset.fold; // or a button that opens and closes
      const picked = pickedNumber(); // and a number that is selected is selected again in its new card
      // One step, with no layout in between: the page stays where it was scrolled to. WebKit
      // can go to the top all the same when this happens twice in a row, so it is told the place again.
      const top = scrollY;
      $('board').replaceChildren(...nodes);
      if (scrollY !== top) scrollTo(0, top);
      const again = focused && cardOf({ bot: focused.dataset.bot, id: focused.dataset.item, zone: focused.dataset.zone });
      const button = pressed && again && again.querySelector('[data-press="' + pressed + '"]');
      if (button) button.focus({ preventScroll: true });
      else if (again) reachable(again.querySelector('.open')).focus({ preventScroll: true });
      const folder = fold && [...document.querySelectorAll('#board [data-fold]')].find((node) => node.dataset.fold === fold);
      if (folder) reachable(folder).focus({ preventScroll: true });
      const numbered = picked && cardOf(picked);
      const number = numbered && numbered.querySelector('.num');
      if (number && number.textContent === picked.text) getSelection().selectAllChildren(number);
      markOpenCard();
    }
    drawDetail();
  }

  function showView(next) {
    if (next === view) return;
    view = next;
    draw();
  }

  /**
   * The reader picks a tab: a step in the browser's history, so Back goes to the tab before.
   * An open card is always a step of its own on top of its tab. Back closes it first, and the
   * tab stays: so its step becomes the one of the new tab, and the card a new one above it.
   */
  function setView(next) {
    if (next === view) return;
    const address = next === VIEWS[0] ? location.pathname : '#' + next;
    if (open) history.replaceState({}, '', address);
    history.pushState(open ? { detail: refOf({ detail: open }) } : {}, '', address);
    showView(next);
  }
  VIEWS.forEach((name) => $('view-' + name).addEventListener('click', () => setView(name)));

  // ---- what can be pressed: "Đã xem" on a report, an answer to a question, and the way back ----
  //
  // A press asks the server, and the card moves only when the server has it on
  // its disk: the answer is the board as it is then. The presses go one after
  // the other, and an answer of GET /api/board that was asked for before a
  // press ended is thrown away (`marks`), so that nothing goes back in time.

  const MARK_WAIT_MS = 8000;
  const UNDO_MS = 10000;     // how long 'Hoàn tác' is there
  const QUIET_MS = 500;      // so long after a card has moved, another press on the same place is the second half of a double one

  const saving = new Map();  // the cards that are being saved, as refKey gives them, and what was pressed
  let marks = 0;             // how many presses have ended
  let queue = Promise.resolve();
  let toast = null;          // { act, failed, place } of the last press that ended
  let toastTimer = null;
  let press = null;          // where the last press was, and until when a second one there counts as the same
  let movedUntil = 0;        // on a phone the buttons of the open card move when the message goes: until when a press on one may be meant for another

  const refKey = (ref) => JSON.stringify([ref.bot, ref.id]);

  function itemOf(ref) {
    const bot = snapshot && snapshot.bots.find((one) => one.key === ref.bot);
    return (bot && bot.items.find((one) => one.id === ref.id)) || null;
  }

  const quoted = (title) => '“' + title + '”';

  /**
   * What a press does. `door` and `body` go to the server, `key` tells it from
   * other presses on the same card. `holds`: the card is as this press wants
   * it; `lasts`: what it did is still so, and `back` can undo it. `said` and
   * `unsaid` are the words for it, `group` is where its card stands.
   */
  const seeing = (ref, title, want) => ({
    ref, door: '/api/mark', body: { seen: want }, key: 'seen', group: '.owner.reports',
    holds: (item) => (want ? !!item.seen : item.report),
    lasts: (item) => !!item.seen && item.seen.undo,
    said: (want ? 'Đã xem ' : 'Đã đánh dấu chưa xem ') + quoted(title) + '.',
    unsaid: (want ? '“Đã xem” cho ' : 'việc đánh dấu chưa xem cho ') + quoted(title),
    back: want ? () => seeing(ref, title, false) : null,
  });

  /** One choice for each question of `ask`; null takes the answer back. */
  function answering(ref, title, ask, choices) {
    const lasts = (item) => !!underWay(item) && item.answered.ask === ask.id;
    const labels = choices && choices.map(([n], place) => plainWords(ask.questions[place].options[n].label)).join('; ');
    return {
      ref, door: '/api/answer', body: { ask: ask.id, choices }, key: JSON.stringify(choices), group: '.owner:not(.reports)',
      holds: (item) => (choices ? lasts(item) && JSON.stringify(item.answered.choices) === JSON.stringify(choices) : !!item.ask && item.ask.id === ask.id),
      lasts,
      said: choices ? 'Bạn chọn: ' + labels + ', cho ' + quoted(title) + '.' : 'Đã hoàn tác câu trả lời cho ' + quoted(title) + '.',
      unsaid: (choices ? 'câu trả lời cho ' : 'việc hoàn tác câu trả lời cho ') + quoted(title),
      back: choices ? () => answering(ref, title, ask, null) : null,
    };
  }

  /** The button of a report. `want`: true for "Đã xem", false for the way back. */
  function markButton(ref, title, want, className) {
    const busy = saving.has(refKey(ref));
    const words = busy ? 'Đang lưu…' : want ? 'Đã xem' : 'Đánh dấu chưa xem';
    const button = el('button', className, words);
    button.type = 'button';
    button.setAttribute('aria-label', words + ': ' + title);
    button.dataset.press = 'seen';
    if (busy) button.setAttribute('aria-disabled', 'true'); // not `disabled`: the keyboard would lose its place
    button.addEventListener('click', () => start(seeing(ref, title, want)));
    return button;
  }

  // ---- a question that can be answered here: only one for which the server gives `ask` ----

  /** A text without its marks: bold and code are only shown where a text is read. */
  const plainWords = (text) => seenIn(pieces(text));

  /** A choice: its words, whether the bot would take it, its hint. No link in it: it is pressed as a whole. */
  function choiceWords(option, recommended) {
    const node = el('span', 'choice-words');
    const name = node.appendChild(el('span', 'name'));
    showPieces(name, pieces(option.label), false);
    if (recommended) node.append(' ', el('span', 'pick', '(bot đề xuất)'));
    if (option.detail) showPieces(node.appendChild(el('span', 'sub')), pieces(option.detail), false);
    return node;
  }

  /** The buttons of the one question of a card. */
  function choiceButtons(ref, item) {
    const [question] = item.ask.questions;
    const box = el('div', 'choices');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', plainWords(question.prompt));
    const busy = saving.get(refKey(ref));
    question.options.forEach((option, n) => {
      const act = answering(ref, item.title, item.ask, [[n]]);
      const button = el('button', 'choice');
      button.type = 'button';
      button.dataset.press = button.dataset.focus = 'choice:' + n;
      button.append(choiceWords(option, n === question.recommended));
      if (busy) button.setAttribute('aria-disabled', 'true');
      if (busy === act.key) button.append(el('span', 'sub', 'Đang lưu…'));
      button.addEventListener('click', () => start(act));
      box.appendChild(button);
    });
    return box;
  }

  /** The bot did not fetch the last answer. */
  const missedNote = ({ answered }) => (answered && answered.missed
    ? [el('p', 'missed', 'Bot chưa nhận câu trả lời lúc ' + when(answered.at) + '. Bấm lại, hoặc trả lời trong Orca.')] : []);

  /** On the card: a single question whole with its buttons; several are answered in the open card. */
  function askNodes(ref, item) {
    const { questions } = item.ask;
    if (questions.length === 1) {
      const line = el('p', 'line');
      showPieces(line, pieces(questions[0].prompt), false);
      return [line, ...missedNote(item), choiceButtons(ref, item)];
    }
    const opener = el('button', 'to-answer', 'Trả lời ' + questions.length + ' câu hỏi');
    opener.type = 'button';
    opener.dataset.press = 'answer';
    opener.setAttribute('aria-haspopup', 'dialog');
    opener.setAttribute('aria-label', opener.textContent + ': ' + item.title);
    return [...twoLines(item), ...missedNote(item), opener];
  }

  function start(act) {
    const key = refKey(act.ref);
    if (saving.has(key)) return;
    saving.set(key, act.key);
    draw();
    queue = queue.then(() => save(act));
  }

  async function save(act) {
    const { ref } = act;
    let failed = null;
    let answer = null;
    try {
      const res = await fetch(act.door, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bot: ref.bot, id: ref.id, ...act.body }),
        cache: 'no-store',
        signal: AbortSignal.timeout(MARK_WAIT_MS),
      });
      if (res.ok) answer = await res.json();
      else failed = res.status === 503 ? 'máy Mac không ghi được vào tệp của bảng' : res.status < 500 ? 'việc này vừa đổi trên bảng' : 'bảng báo lỗi';
    } catch (_) {
      failed = 'mất kết nối với bảng trên máy Mac';
    }
    marks += 1;
    saving.delete(refKey(ref));
    if (answer) {
      snapshot = answer;
      lost = false;
    }
    const last = toast;
    toast = { act, failed };
    clearTimeout(toastTimer);
    if (!failed) toastTimer = setTimeout(endToast, UNDO_MS); // a failure stays until it is closed, or until the card is as it was meant to be
    // The keyboard was on the button of a card that leaves: it goes to 'Hoàn tác', and from there to the next one.
    const from = document.activeElement;
    const place = pressPlace(from);
    const wasOnToast = from === $('toast-button');
    if (press) press.until = performance.now() + QUIET_MS;
    draw();
    if (place !== null && !document.activeElement.matches('.seen, .choice, .send')) {
      toast.place = place;
      $('toast-button').focus({ preventScroll: true });
    } else if (wasOnToast && !failed) {
      toast.place = last.place;
      leaveToast();
    }
    if (failed) poll();
  }

  /** Where the button `node` of a card on top stands: the place of its card in the group, or 'panel' for one that answers in the open card; null when it is no such button. */
  function pressPlace(node) {
    if (node.matches('#detail-answer *')) return 'panel';
    const card = node.matches('.seen, .choice') && node.closest('.owner .card');
    return card ? [...card.parentNode.children].indexOf(card) : null;
  }

  /** From the message to the card it was about when that is back, else to the one that took its place, else to the board. */
  function leaveToast() {
    if ($('board').inert || (open && toast && toast.place === 'panel')) return (document.querySelector('#detail-answer button') || $('detail-close')).focus();
    const cards = toast ? [...document.querySelectorAll(toast.act.group + ' .card')] : [];
    const back = toast && cards.find((node) => node.dataset.bot === toast.act.ref.bot && node.dataset.item === toast.act.ref.id);
    const next = back || cards[Math.min((toast && toast.place) || 0, cards.length - 1)];
    return (next ? next.querySelector('.open') : $('board')).focus({ preventScroll: true });
  }

  function endToast() {
    clearTimeout(toastTimer);
    const focused = document.activeElement === $('toast-button');
    if (focused) leaveToast();
    toast = null;
    syncToast();
  }

  /** Show what the last press led to. A press that failed is forgotten once the card is as it was meant to be. */
  function syncToast() {
    const item = toast && itemOf(toast.act.ref);
    const back = toast && toast.act.back;
    if (toast && toast.failed && item && toast.act.holds(item)) return endToast();
    if (back && !toast.failed && !(item && toast.act.lasts(item))) return endToast(); // taken back on another device, or Orca says something else of the card by now
    const words = !toast ? '' : toast.failed ? 'Chưa lưu được ' + toast.act.unsaid + ': ' + toast.failed + '.' : toast.act.said;
    if ($('toast-text').textContent !== words) $('toast-text').textContent = words; // announced only when it changes
    $('toast').classList.toggle('on', !!toast);
    $('toast').classList.toggle('failed', !!toast && !!toast.failed);
    const button = $('toast-button');
    button.hidden = !toast || (!toast.failed && !back);
    button.textContent = toast && toast.failed ? 'Đóng' : 'Hoàn tác';
    return undefined;
  }

  $('toast-button').addEventListener('click', () => {
    if (!toast) return;
    if (toast.failed) endToast();
    else start(toast.act.back());
  });
  // From the message Tab goes on where the keyboard was.
  $('toast-button').addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.shiftKey || !toast || toast.place === undefined) return;
    event.preventDefault();
    leaveToast();
  });
  // The second half of a double press: the card has gone by then, and what came into its place was not meant.
  document.addEventListener('click', (event) => {
    const twice = press && performance.now() < press.until && (event.detail === 0 || Math.hypot(event.clientX - press.x, event.clientY - press.y) < 24);
    if (twice || (event.detail > 0 && performance.now() < movedUntil && event.target.closest('#detail :is(.choice, .send)'))) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.target.closest('.seen, .unsee, .choice, .send, #toast-button')) press = { x: event.clientX, y: event.clientY, until: 0 };
  }, true);

  // ---- what is inside one item: the card that is open ----

  const DETAIL_WAIT_MS = 12000; // the server gives up on a read of Orca well before this
  const LONG_TEXT = 320;        // a text longer than this, or with more lines than LONG_LINES, is folded
  const LONG_LINES = 6;
  const FIELDS = { title: 'tiêu đề', doneMeans: 'điều kiện xong', description: 'mô tả' };
  const PR_STATES = { open: 'đang mở', merged: 'đã gộp', closed: 'đã đóng', draft: 'bản nháp' };
  const PR_CHECKS = {
    success: 'kiểm tra tự động đạt', failure: 'kiểm tra tự động hỏng', pending: 'đang kiểm tra tự động',
  };
  const PR_REVIEWS = { approved: 'đã được duyệt', changes_requested: 'bị yêu cầu sửa' };
  const READING = 'Đang đọc chi tiết…';
  const ASKED = 'Cần bạn trả lời';
  const TABS = ['runs', 'history', 'tools']; // as they stand in the page; the first only on a card that has runs

  let open = null;     // the card that is open: { bot, id, … } (see showDetail)
  let leaving = false; // 'Đóng' was pressed and the browser has not gone back yet
  const unfolded = new Set(); // long texts opened with 'Xem thêm'
  let parts = {};      // what each part of the detail shows now

  /**
   * `{ bot, id, zone }` out of a history entry of the browser; null when it holds no card. `zone`: which card of the item was pressed.
   * With `named` ('#45') and `title` it is the card that this one names and that is not on the board;
   * with `file` (as `fileOf` gives it) an attached file of the card, read in the panel.
   */
  function refOf(state) {
    const ref = state && state.detail;
    return ref && typeof ref.bot === 'string' && typeof ref.id === 'string'
      ? { bot: ref.bot, id: ref.id, zone: ref.zone, ...(typeof ref.named === 'string' ? { named: ref.named, title: String(ref.title) } : {}),
        ...(ref.file && Number.isInteger(ref.file.nth) ? { file: { name: String(ref.file.name), at: ref.file.at, nth: ref.file.nth, of: ref.file.of } } : {}) } : null;
  }

  /** The card of an item as it is drawn now, or null. Of two the one in `zone`, else one that is in sight. */
  function cardOf(ref) {
    const cards = [...document.querySelectorAll('#board .card')]
      .filter((node) => node.dataset.bot === ref.bot && node.dataset.item === ref.id);
    return cards.find((node) => node.dataset.zone === ref.zone) || cards.find((node) => node.getClientRects().length > 0) || cards[0] || null;
  }

  /** The number on the board that is selected, with its card: { bot, id, zone, text }. null when the selection is anything else. */
  function pickedNumber() {
    const picked = getSelection();
    if (picked.isCollapsed) return null;
    const numbers = [...document.querySelectorAll('#board .num')].filter((node) => picked.containsNode(node, true));
    if (numbers.length !== 1 || picked.toString().trim() !== numbers[0].textContent) return null;
    const card = numbers[0].closest('.card');
    return { bot: card.dataset.bot, id: card.dataset.item, zone: card.dataset.zone, text: numbers[0].textContent };
  }

  function markOpenCard() {
    document.querySelectorAll('#board .card').forEach((node) => {
      const current = !!open && node.dataset.bot === open.bot && node.dataset.item === open.id;
      node.classList.toggle('current', current);
      node.querySelector('.open').setAttribute('aria-expanded', String(current));
    });
  }

  /** '15:21' for a time of today, '25/12 15:21' for another day. */
  function when(ms) {
    const d = new Date(ms);
    const time = two(d.getHours()) + ':' + two(d.getMinutes());
    return d.toDateString() === new Date().toDateString() ? time : two(d.getDate()) + '/' + two(d.getMonth() + 1) + ' ' + time;
  }

  function timeNode(ms) {
    const node = el('time', '', when(ms));
    node.dateTime = new Date(ms).toISOString();
    return node;
  }

  /** How long before `now` something was, in words. */
  function ago(ms, now) {
    const minutes = Math.max(0, Math.round((now - ms) / 60000));
    if (minutes < 1) return 'vừa xong';
    if (minutes < 60) return minutes + ' phút trước';
    const hours = Math.round(minutes / 60);
    return hours < 48 ? hours + ' giờ trước' : Math.round(hours / 24) + ' ngày trước';
  }

  /** The URL of an http or https address, or null. */
  function webUrl(address) {
    let url = null;
    try { url = new URL(address); } catch (_) { /* not an address */ }
    return url && (url.protocol === 'http:' || url.protocol === 'https:') ? url : null;
  }

  /** A link to an http or https address. Anything else stays text. */
  function link(address, text) {
    const url = webUrl(address);
    if (!url) return el('span', '', text);
    const node = el('a', '', text);
    node.href = url.href;
    node.rel = 'noopener noreferrer';
    node.target = '_blank';
    return node;
  }

  // ---- the Markdown in a note, a description or what a worker said ----
  //
  // Three marks inside a line are shown (headings, lists and tables: further
  // down); everything else stays as it is written:
  //
  //   **words**          bold
  //   `words`            code, shown as it is written: no mark is read inside
  //                      it (an address in it is still a link). Three or more
  //                      backticks hold lines of code; the language named
  //                      after them is left out.
  //   [words](address)   a link with its words, for an http or https address.
  //                      When the words name another address than the one the
  //                      link goes to, that address is shown beside them.
  //   [words](item:45)   another card, like '#45'.
  //   #45, M170          another card, by the number the board shows (two digits
  //                      or more: 'Script #2' counts scripts); only when
  //                      the server says that there is such a card, and not
  //                      inside code, a link or a longer word.
  //
  // A mark that is not closed, or was cut by the server's limit, is no mark:
  // it stays as written. So does '[words](…)' to anything else. An http or
  // https address that stands by itself is a link, as before.
  const ADDRESS = 'https?:\\/\\/[^\\s<>"\'`]+';
  const MARKS = new RegExp([
    '(?<fence>`{3,})(?!`)(?<block>[\\s\\S]*?[^`])\\k<fence>(?!`)',
    '(?<tick>`{1,2})(?!`)(?<code>[^`\\n](?:[^\\n]*?[^`\\n])??)\\k<tick>(?!`)',
    '(?<ticks>`+)', // backticks that open nothing: taken whole, so that no shorter run inside them opens code
    '\\[(?<words>[^\\[\\]\\n]+)\\]\\((?<target>[^\\s()]+(?:\\([^\\s()]*\\)[^\\s()]*)*)\\)',
    '\\*\\*(?=[^\\s*])(?<bold>(?:[^\\n`*]|\\*(?!\\*)|`[^`\\n]+`)*?(?:[^\\s`*]|`[^`\\n]+`))\\*\\*(?!\\*)',
    '(?<address>' + ADDRESS + ')',
    '(?<card>(?:#|[\\p{Lu}\\p{Lo}]{1,20}(?:\\d{1,3}-)?)\\d{2,9})',
  ].join('|'), 'gu');
  // What stands right before or after such a name, and makes it something else: a part of a
  // longer word or address, or the number of a pull request ('PR #12'). detail.ts has the same rule.
  const NOT_BEFORE = /[\p{L}\p{N}_/#&.-]$|(?:^|[^\p{L}])(?:PR|MR|pull request|merge request|issue)s?\s?$/iu;
  const NOT_AFTER = /^[\p{L}\p{N}_-]/u;
  // A full stop after an address is not part of it, nor is the mark that closes a worker's words.
  const AFTER_ADDRESS = '.,;:!?)]}”';

  /**
   * An address without such marks at its end. Walked back from the end: a
   * long row of them with one more letter after it is then read once, not
   * once from every mark in it.
   */
  function addressIn(found) {
    let end = found.length;
    while (end > 0 && AFTER_ADDRESS.includes(found[end - 1])) end -= 1;
    return found.slice(0, end);
  }
  // What may name an address inside the words of a link: 'https://…', or a run of the
  // characters of a host name with what follows it; and what such a run must begin with to
  // be one: 'example.org', '10.0.0.7', 'localhost'.
  const NAMED = /https?:\/\/\S+|[\p{L}\p{N}.-]+(?::\d+)?(?:[/?#]\S*)?/giu;
  const HOST = /^(?:(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+|(?:\d{1,3}\.){3}\d{1,3}|localhost)(?=$|[:/?#])/iu;

  /** The words of a link name an address, and it is not the one the link goes to. */
  function namesAnother(words, url) {
    const place = (u) => u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') + u.search + u.hash;
    return (words.match(NAMED) || []).some((found) => {
      const named = addressIn(found).replace(/^[.-]+/, '');
      const web = /^https?:/i.test(named);
      if (!web && !HOST.test(named)) return false; // a word like any other
      const there = webUrl(web ? named : 'https://' + named);
      return !there || place(there) !== place(url);
    });
  }

  /**
   * A text as the pieces to show, in order: [{ text, bold, code, link }].
   * `link` is null, `{ href }`, or `{ card }` with the name of another card
   * ('#45'); one object for all the pieces of one link.
   * `inLink`: the words of a link, where no further link is made.
   */
  function pieces(text, bold, link, inLink) {
    const out = [];
    const put = (shown, code, to) => {
      if (shown) out.push({ text: shown, bold: !!bold, code: !!code, link: to || link || null });
    };
    // An address by itself: a link that shows where it goes.
    const putAddress = (address, code) => {
      const url = addressIn(address);
      put(url, code, !inLink && webUrl(url) && { href: url });
      put(address.slice(url.length), code);
    };
    const putCode = (code) => {
      let at = 0;
      for (const found of code.matchAll(new RegExp(ADDRESS, 'g'))) {
        put(code.slice(at, found.index), true);
        putAddress(found[0], true);
        at = found.index + found[0].length;
      }
      put(code.slice(at), true);
    };
    let from = 0;
    for (const found of text.matchAll(MARKS)) {
      const mark = found.groups;
      put(text.slice(from, found.index));
      from = found.index + found[0].length;
      if (mark.fence) putCode(mark.block.replace(/^[\w+-]*\n/, '').replace(/\n$/, ''));
      else if (mark.tick) putCode(mark.code);
      else if (mark.bold) out.push(...pieces(mark.bold, true, link, inLink));
      else if (mark.words && mark.words.trim() && !inLink) {
        const url = webUrl(mark.target);
        if (url && namesAnother(mark.words, url)) {
          out.push(...pieces(mark.words, bold, null, true));
          put(' (');
          put(mark.target, false, { href: url.href });
          put(')');
        } else if (url) out.push(...pieces(mark.words, bold, { href: url.href }, true));
        else if (/^item:/.test(mark.target)) out.push(...pieces(mark.words, bold, { card: '#' + mark.target.slice(5) }, true));
        else put(found[0]);
      } else if (mark.address) putAddress(mark.address, false);
      else if (mark.card && !inLink && !NOT_BEFORE.test(text.slice(Math.max(0, found.index - 20), found.index)) && !NOT_AFTER.test(text.slice(from, from + 2))) {
        put(mark.card, false, { card: mark.card });
      }
      else put(found[0]);
    }
    put(text.slice(from));
    return out;
  }

  /** Put pieces into `node`. Without `links` a link is its words only. */
  function showPieces(node, list, links) {
    let anchor = null;
    list.forEach((piece, index) => {
      let leaf = document.createTextNode(piece.text);
      [piece.code && 'code', piece.bold && 'strong'].filter(Boolean).forEach((tag) => {
        const around = el(tag);
        around.appendChild(leaf);
        leaf = around;
      });
      const to = links && piece.link;
      const card = to && to.card && cardNamed(to.card);
      if (!to || (to.card && !card)) return node.appendChild(leaf);
      // The pieces of one link stand in one element.
      if (index === 0 || list[index - 1].link !== to) anchor = node.appendChild(card ? cardButton(card) : link(to.href, ''));
      return anchor.appendChild(leaf);
    });
  }

  /** The beginning of some pieces, cut after `room` characters of what is seen: a mark is never cut in two. */
  function startOf(list, room) {
    const start = [];
    list.forEach((piece) => {
      if (room > 0) start.push({ ...piece, text: piece.text.slice(0, room) });
      room -= piece.text.length;
    });
    start.push({ text: '…' });
    return start;
  }
  const seenIn = (list) => list.map((piece) => piece.text).join('');
  /** How much of a text its folded beginning shows. */
  const roomIn = (seen, chars, lines) => seen.split('\n').slice(0, lines).join('\n').slice(0, chars).trimEnd().length;

  /**
   * A text of an item or a log. A long one shows its beginning, with 'Xem
   * thêm' for the rest; `key` remembers that it was opened. What counts as
   * long is what is seen, and the beginning is cut from that.
   */
  function textBlock(text, key, className) {
    const box = el('div', className || 'text');
    const list = richBlocks(text);
    const body = box.appendChild(list ? el('div', 'rich') : el('p', 'body'));
    const whole = list || pieces(text);
    const seen = list ? '' : seenIn(whole);
    const start = list ? startOfBlocks(list)
      : seen.length <= LONG_TEXT && seen.split('\n').length <= LONG_LINES ? null
        : startOf(whole, roomIn(seen, LONG_TEXT, LONG_LINES));
    const fill = (shown, links) => {
      body.replaceChildren(...(list ? blockNodes(shown, links, key) : []));
      if (!list) showPieces(body, shown, links);
    };
    if (!start) {
      fill(whole, true);
      return box;
    }
    const more = el('button', 'fold');
    more.type = 'button';
    more.dataset.focus = 'fold:' + key;
    const sync = () => {
      const all = unfolded.has(key);
      fill(all ? whole : start, all); // an address may be cut here: no links in the folded text
      more.textContent = all ? 'Thu gọn' : 'Xem thêm';
      more.setAttribute('aria-expanded', String(all));
    };
    more.addEventListener('click', () => {
      if (!unfolded.delete(key)) unfolded.add(key);
      sync();
    });
    sync();
    box.appendChild(more);
    return box;
  }

  /** A text that is shown whole, however long it is. */
  function wholeText(text, key, className) {
    const box = el('div', className || 'text');
    const list = richBlocks(text);
    if (list) box.appendChild(el('div', 'rich')).append(...blockNodes(list, true, key));
    else showPieces(box.appendChild(el('p', 'body')), pieces(text), true);
    return box;
  }

  // ---- headings, lists and tables in such a text ----
  //
  // Read line by line. What is none of these is a paragraph, with the line
  // breaks it has. A text without any of them is shown by `pieces` alone, as
  // it is written. All of it is built from elements, with the text as text:
  // HTML in it stays as it is written.

  const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])[ \t]+(\S.*)$/;
  const FENCE = /^ {0,3}(`{3,})[^`]*$/;
  const MAX_DEPTH = 6; // a list deeper than this goes on at this depth
  const MAX_COLUMNS = 50; // what has more is no table to read, and a browser takes seconds to draw it: such a head stays text, and the last cell of such a row holds the rest
  // Code as `pieces` reads it, and a run of backticks that opens none.
  const TICKS = /(`{1,2})(?!`)[^`](?:.*?[^`])??\1(?!`)|`+/y;

  /** The cells of a line of a table: '| a | b |'. A '\|' is no edge, nor is a '|' inside code. */
  function cellsOf(line) {
    const cells = [''];
    const put = (text) => { cells[cells.length - 1] += text; };
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === '\\' && line[i + 1] === '|') { put('|'); i += 1; }
      else if (line[i] === '|') cells.push('');
      else if (line[i] === '`') {
        TICKS.lastIndex = i;
        const [found] = TICKS.exec(line);
        put(found.replace(/\\\|/g, '|'));
        i += found.length - 1;
      } else put(line[i]);
    }
    if (cells.length > 1 && cells[0].trim() === '') cells.shift();
    if (cells.length > 1 && cells[cells.length - 1].trim() === '') cells.pop();
    return cells.map((cell) => cell.trim());
  }
  /** Whether a table begins at this line: its head, and under it a line of dashes with as many cells. */
  function isTable(lines, i) {
    const [head, edge] = [lines[i], lines[i + 1]];
    if (edge === undefined || !head.includes('|') || !edge.includes('|') || !edge.includes('-') || !/^[\s|:-]+$/.test(edge)) return false;
    const marks = cellsOf(edge);
    return marks.length <= MAX_COLUMNS && marks.every((cell) => /^:?-+:?$/.test(cell)) && marks.length === cellsOf(head).length;
  }

  /**
   * Whether a list begins at this line. Right under a line of words that has
   * not come to an end, one mark alone, with nothing that belongs to it, is a
   * dash or a number of that sentence; and no list begins with a year. A line
   * that is bold as a whole is a heading of its kind, and no such sentence.
   */
  function isList(lines, i, under) {
    const item = ITEM.exec(lines[i]);
    if (!item || /^\d{3}/.test(item[2])) return false;
    return under === undefined || /^\s*\*\*(?:(?!\*\*).)+\*\*\s*$/.test(under) || /[.:;!?…][\s"'”’)*_`]*$/.test(under) || /^\s+\S/.test(lines[i + 1] || '') || ITEM.test(lines[i + 1] || '');
  }

  /**
   * The blocks of a text: { kind: 'p' | 'code', text }, { kind: 'h', level, text },
   * { kind: 'list', items: [{ depth, ordered, number, text }] },
   * { kind: 'table', rows, sides }: the head is the first row.
   */
  function blocks(text) {
    const lines = text.split(/\r\n?|\n/);
    const out = [];
    let words = []; // the lines of the paragraph that is being read
    const end = () => {
      if (words.length > 0) out.push({ kind: 'p', text: words.join('\n') });
      words = [];
    };
    let unclosed = Infinity; // so many backticks open code that no line closes: not looked for again
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const [fence, heading] = [FENCE.exec(line), HEADING.exec(line)];
      if (line.trim() === '') {
        end();
        continue;
      }
      if (fence && fence[1].length < unclosed) {
        const closes = (other) => /^ {0,3}`+\s*$/.test(other) && other.trim().length >= fence[1].length;
        let last = i + 1;
        while (last < lines.length && !closes(lines[last])) last += 1;
        if (last < lines.length) {
          end();
          out.push({ kind: 'code', text: lines.slice(i + 1, last).join('\n') });
          i = last;
          continue;
        }
        unclosed = fence[1].length;
      }
      if (heading) {
        end();
        out.push({ kind: 'h', level: heading[1].length, text: heading[2] });
      } else if (isTable(lines, i)) {
        end();
        const rows = [cellsOf(line)];
        const sides = cellsOf(lines[i + 1]).map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : ''));
        for (i += 2; i < lines.length && lines[i].includes('|'); i += 1) {
          const cells = cellsOf(lines[i]);
          rows.push(cells.length <= MAX_COLUMNS ? cells : [...cells.slice(0, MAX_COLUMNS - 1), cells.slice(MAX_COLUMNS - 1).join(' | ')]);
        }
        i -= 1;
        out.push({ kind: 'table', rows, sides });
      } else if (isList(lines, i, words[words.length - 1])) {
        end();
        const items = [];
        const edges = []; // where the marks of the lists that are open stand
        let inside = 0; // where the words of the last item stand
        for (; i < lines.length; i += 1) {
          if (isTable(lines, i)) break;
          const next = ITEM.exec(lines[i]);
          if (next) {
            const at = next[1].replace(/\t/g, '    ').length;
            while (edges.length > 1 && at < edges[edges.length - 1]) edges.pop();
            if (edges.length === 0 || (at > edges[edges.length - 1] + 1 && edges.length < MAX_DEPTH)) edges.push(at);
            inside = next[1].length + next[2].length + 1;
            items.push({ depth: edges.length, ordered: /\d/.test(next[2]), number: parseInt(next[2], 10), text: next[3] });
          } else if (/^\s+\S/.test(lines[i])) items[items.length - 1].text += '\n' + lines[i].slice(Math.min(inside, lines[i].search(/\S/)));
          else if (lines[i].trim() !== '' || !ITEM.test(lines[i + 1] || '')) break; // one empty line between two items is part of the list
        }
        i -= 1;
        out.push({ kind: 'list', items });
      } else words.push(line);
    }
    end();
    return out;
  }

  /** The blocks of a text that has more in it than paragraphs and code, which `pieces` shows by itself; else null. */
  function richBlocks(text) {
    const list = blocks(text);
    return list.some((block) => block.kind !== 'p' && block.kind !== 'code') ? list : null;
  }

  /** The pieces of a block or an item: all of them, or the beginning it was cut to. A block of code has only addresses in it. */
  const piecesOf = (one) => one.start || pieces(one.kind === 'code' ? '```\n' + one.text + '\n```' : one.text);

  /**
   * The beginning of a long text of blocks, or null when it is not long. It
   * ends after a whole block, item or row of a table; of a table the head and
   * one row at least, or nothing. Only words are cut, and only when they are
   * all there is.
   */
  function startOfBlocks(list) {
    let [chars, lines] = [LONG_TEXT, LONG_LINES];
    const take = (seen) => {
      const need = seen.split('\n').length;
      if (seen.length > chars || need > lines) return false;
      chars -= seen.length;
      lines -= need;
      return true;
    };
    const rowText = (cells) => cells.map((cell) => seenIn(pieces(cell))).join(' ');
    const out = [];
    const ends = () => [...out, { kind: 'p', text: '…' }];
    for (const block of list) {
      const first = out.length === 0;
      if (block.kind === 'table') {
        const least = block.rows.slice(0, 2);
        if (!take(least.map(rowText).join('\n'))) {
          if (!first) return ends();
          lines = 0; // too much already
        }
        let count = least.length;
        while (count < block.rows.length && take(rowText(block.rows[count]))) count += 1;
        out.push({ ...block, rows: block.rows.slice(0, count) });
        if (count < block.rows.length) return ends();
      } else if (block.kind === 'list') {
        const count = block.items.findIndex((item) => !take(seenIn(pieces(item.text))));
        if (count === -1) out.push(block);
        else if (count > 0) return [...out, { ...block, items: block.items.slice(0, count) }, { kind: 'p', text: '…' }];
        else if (!first) return ends();
        else return [{ ...block, items: [cutOf(block.items[0])] }];
      } else {
        if (take(seenIn(piecesOf(block)))) out.push(block);
        else if (!first) return ends();
        else return [cutOf(block)];
      }
    }
    return null;
  }
  function cutOf(one) {
    const whole = piecesOf(one);
    return { ...one, start: startOf(whole, roomIn(seenIn(whole), LONG_TEXT, LONG_LINES)) };
  }

  function listNodes(items, links) {
    const top = el('div');
    const open = [{ box: top, list: null }]; // where a list of each depth goes, and the list that stands there
    items.forEach((item) => {
      open.length = Math.min(open.length, item.depth);
      const at = open[open.length - 1];
      const tag = item.ordered ? 'OL' : 'UL';
      if (!at.list || at.list.tagName !== tag) {
        at.list = at.box.appendChild(el(tag));
        at.last = 0;
      }
      const row = at.list.appendChild(el('li'));
      if (item.ordered) {
        // The numbers are those that are written; only a list of nothing but '1.' counts by itself.
        const counts = item.number === 1 && at.last > 0 && at.ones;
        at.ones = item.number === 1 && (at.last === 0 || at.ones);
        at.last = counts ? at.last + 1 : item.number;
        if (!counts) row.value = item.number;
      }
      showPieces(row.appendChild(el('p', 'body')), piecesOf(item), links);
      open.push({ box: row, list: null });
    });
    return [...top.children];
  }

  /** Whether each of these frames scrolls, and whether there is more at its right. All are measured before anything is changed: a text may hold thousands. */
  function syncFrames(frames) {
    const found = frames.map((frame) => [frame, frame.scrollWidth > frame.clientWidth + 1, frame.scrollLeft + frame.clientWidth < frame.scrollWidth - 1]);
    found.forEach(([frame, wide, more]) => {
      frame.previousSibling.hidden = !wide;
      frame.parentNode.classList.toggle('cut-off', wide && more);
      if (wide) frame.tabIndex = 0;
      else frame.removeAttribute('tabindex');
    });
  }
  const frameSizes = new ResizeObserver((entries) => {
    const frames = entries.map((entry) => entry.target);
    frames.filter((frame) => !frame.isConnected).forEach((frame) => frameSizes.unobserve(frame));
    syncFrames(frames.filter((frame) => frame.isConnected));
  });

  /**
   * A table. One that is wider than its place scrolls sideways in a frame of
   * its own: a line above it says so, and the keyboard can go to it. A column
   * gets the room its words need, up to a width at which they can be read.
   * `key`: its name among the tables of the open card.
   */
  function tableNode({ rows, sides }, links, key) {
    const box = el('div', 'table');
    box.appendChild(el('p', 'sub hint', 'Bảng rộng: kéo ngang để xem hết →')).hidden = true;
    const frame = box.appendChild(el('div', 'frame'));
    frame.setAttribute('role', 'group');
    const table = frame.appendChild(el('table'));
    const [head, body] = [table.appendChild(el('thead')), table.appendChild(el('tbody'))];
    const width = rows.reduce((most, cells) => Math.max(most, cells.length), 0);
    const longest = [];
    rows.forEach((cells, index) => {
      const row = (index === 0 ? head : body).appendChild(el('tr'));
      cells.forEach((text, column) => {
        const cell = row.appendChild(el(index === 0 && text ? 'th' : 'td'));
        showPieces(cell, pieces(text), links);
        if (sides[column]) cell.style.textAlign = sides[column];
        if (index === 0 && text) cell.scope = 'col';
        longest[column] = Math.max(longest[column] || 0, cell.textContent.length);
      });
      // A row with too few cells is empty to its end. In one cell: a row may be a thousand short.
      if (cells.length < width) row.appendChild(el('td')).colSpan = width - cells.length;
    });
    // The row that is the longest has a cell in every column.
    const full = [...table.rows].find((row) => row.cells.length === width && rows[row.rowIndex].length === width);
    [...full.cells].forEach((cell, column) => {
      cell.style.minWidth = (longest[column] > 60 ? 24 : Math.min(longest[column] + 1, 16)) + 'ch';
    });
    const name = [...table.rows[0].cells].map((cell) => cell.textContent).filter(Boolean).join(', ');
    frame.setAttribute('aria-label', ('Bảng ' + name).slice(0, 120).trim());
    frame.dataset.focus = 'table:' + key;
    frame.addEventListener('scroll', () => syncFrames([frame]));
    // Not every browser moves it with the arrow keys.
    frame.addEventListener('keydown', (event) => {
      if (event.target !== frame || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      event.preventDefault();
      frame.scrollLeft += event.key === 'ArrowRight' ? 80 : -80;
    });
    frameSizes.observe(frame, { box: 'border-box' }); // also looks at it once it is in the page; its own border is no change of size
    return box;
  }

  /** The blocks of a text as elements. The highest heading in it follows on the title of the card. */
  function blockNodes(list, links, key) {
    const levels = [...new Set(list.filter((block) => block.kind === 'h').map((block) => block.level))].sort();
    return list.flatMap((block, index) => {
      if (block.kind === 'list') return listNodes(block.items, links);
      if (block.kind === 'table') return [tableNode(block, links, key + ':' + index)];
      const node = block.kind === 'h' ? el('h' + Math.min(6, 3 + levels.indexOf(block.level))) : el(block.kind === 'code' ? 'pre' : 'p', 'body');
      showPieces(node, piecesOf(block), links);
      return [node];
    });
  }

  // ---- another card that a text names ----

  /** The card behind '#45' in the texts of the open one, as the server gives it; undefined when there is none. */
  const cardNamed = (name) => open && open.answer && open.answer.detail
    && (open.answer.detail.mentions.find((one) => one.name === name) || (open.file && cardOnBoard(name)));
  /** A card a file names: the server has not read the names in it, so only one that is on the board now. A file is always one of this Mac, as '#45' is. */
  function cardOnBoard(name) {
    for (const bot of snapshot ? snapshot.bots : []) {
      const item = bot.items.find((one) => numberOf(one, bot) === name);
      if (item) return bot.key === open.bot && item.id === open.id ? undefined : { name, title: item.title, card: { bot: bot.key, id: item.id } };
    }
    return undefined;
  }
  /** Those of the named cards that may stand in a text: only then does it have to be drawn again when they change. */
  const namedIn = (detail, text) => detail.mentions.filter((one) => text.includes(one.name.replace('#', '')));

  function cardButton(card) {
    const button = el('span', 'to-card'); // not a <button>: that is a box, which a long name would put on lines of its own
    button.tabIndex = 0;
    button.setAttribute('role', 'button');
    button.title = card.title;
    button.dataset.focus = 'card:' + card.name;
    button.addEventListener('click', () => goTo(card, button));
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      button.click();
    });
    return button;
  }
  /** What leads from here to another card or into a file. */
  const waysOn = () => [...document.querySelectorAll('#detail .to-card, #detail .to-file')];

  /** From the open card to one that it names. The way back leads to the same place in it. */
  function goTo(card, button) {
    goOn(card.card || { bot: open.bot, id: open.id, named: card.name, title: card.title }, button);
  }
  function goOn(ref, button) {
    const at = { tab: open.tab, top: $('detail').scrollTop, unfolded: [...unfolded], button: waysOn().indexOf(button) };
    const back = open.file ? 'tệp' : (open.seen && open.seen.number) || 'việc trước';
    history.replaceState({ ...history.state, at }, '');
    history.pushState({ detail: ref, back }, '');
    showDetail(ref);
  }

  /** A link to an attached file as it is, in a tab of its own. It is asked for by its place in the list: where it is, the server does not say. */
  function fileLink(place, words) {
    const to = el('a', '', words);
    to.href = '/api/file?' + new URLSearchParams({ bot: open.bot, id: open.id, place });
    to.rel = 'noopener noreferrer';
    to.target = '_blank';
    return to;
  }

  /** A sign that is not read out. */
  function unsaid(sign) {
    const node = el('span', '', sign);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  /** A status with its coloured square, as on the cards. */
  function statusWord(kind, words) {
    const node = el('span', 'st');
    node.append(dot(kind), words || LABELS[kind] || (kind === 'canceled' ? 'Đã huỷ' : 'trạng thái khác'));
    return node;
  }

  /** What a worker is doing, in one line. `now` is the clock of the answer it came with. */
  function workerLine(worker, now) {
    if (worker.settledAt !== null) {
      const how = { completed: 'Đã xong', stopped: 'Đã dừng', failed: 'Bị lỗi' }[worker.state] || 'Đã kết thúc';
      return how + ' lúc ' + when(worker.settledAt);
    }
    if (worker.live === false) return 'Không còn chạy';
    if (worker.lastStepAt !== null) return 'Đang chạy, bước gần nhất ' + ago(worker.lastStepAt, now);
    return worker.startedAt !== null ? 'Đang chạy từ ' + when(worker.startedAt) : 'Đang chạy';
  }

  function prLine(pr) {
    const node = el('p');
    const name = 'Pull request' + (pr.number !== null ? ' ' + pr.number : '');
    node.appendChild(pr.url ? link(pr.url, name) : el('span', '', name));
    const facts = [pr.repo, PR_STATES[pr.state], PR_CHECKS[pr.checks], PR_REVIEWS[pr.review]].filter(Boolean);
    if (facts.length > 0) node.appendChild(document.createTextNode(', ' + facts.join(', ')));
    if (pr.title) node.appendChild(el('span', 'sub', pr.title));
    return node;
  }

  /** `here`: what can be answered here (`ask`), or was (`answered`), of the question that is shown; see drawDetail. */
  function questionNodes(question, here) {
    const nodes = [];
    if (question.context) nodes.push(wholeText(question.context, 'question')); // whole: the owner has to read it to answer
    (here.ask || question).questions.forEach((ask, place) => {
      const key = 'ask:' + place;
      nodes.push(wholeText(ask.prompt, key, 'ask'));
      if (here.ask) {
        if (here.ask.questions.length > 1) nodes.push(picks(here.ask, place)); // the choices of a single one are buttons below
        return;
      }
      if (ask.options.length === 0) return;
      const list = el('ul', 'options');
      ask.options.forEach((option, index) => {
        const row = el('li');
        row.appendChild(wholeText(option.label, key + ':' + index, 'name'));
        if (index === ask.recommended) row.appendChild(el('span', 'pick', ' (bot đề xuất)'));
        if (option.detail) row.appendChild(wholeText(option.detail, key + ':' + index + ':detail', 'sub'));
        list.appendChild(row);
      });
      nodes.push(list);
    });
    if (here.ask) nodes.push(...missedNote(here));
    else nodes.push(here.answered ? el('p', 'chosen', answeredWords(here.answered)) : el('p', 'sub', 'Trả lời trong Orca.'));
    return nodes;
  }

  /** The choices of one question of several, of which one is picked. What is picked is sent with 'Gửi'. */
  function picks(ask, place) {
    const { prompt, options, recommended } = ask.questions[place];
    const box = el('div', 'choices');
    box.setAttribute('role', 'radiogroup');
    box.setAttribute('aria-label', plainWords(prompt));
    options.forEach((option, n) => {
      const row = box.appendChild(el('label', 'choice'));
      const input = row.appendChild(el('input'));
      input.type = 'radio';
      input.name = 'pick:' + place;
      input.checked = open.picks[ask.id + ':' + place] === n;
      input.dataset.focus = 'pick:' + place + ':' + n;
      input.addEventListener('change', () => {
        open.picks[ask.id + ':' + place] = n;
        drawDetail();
      });
      row.append(choiceWords(option, n === recommended));
    });
    return box;
  }

  /** What stays in view under the question: its buttons, or 'Gửi' for several questions. */
  function answerNodes(ref, item) {
    const { ask, title } = item;
    if (ask.questions.length === 1) return [choiceButtons(ref, item)];
    const picked = ask.questions.map((_question, place) => open.picks[ask.id + ':' + place]);
    const left = picked.filter((n) => n === undefined).length;
    const busy = saving.has(refKey(ref));
    const send = el('button', 'send', busy ? 'Đang lưu…' : 'Gửi');
    send.type = 'button';
    send.dataset.focus = 'send';
    send.setAttribute('aria-describedby', 'send-note');
    if (busy || left > 0) send.setAttribute('aria-disabled', 'true');
    send.addEventListener('click', () => { if (left === 0) start(answering(ref, title, ask, picked.map((n) => [n]))); });
    const note = el('p', 'sub', left > 0 ? 'Còn ' + left + ' câu chưa chọn.' : 'Đã chọn đủ ' + picked.length + ' câu.');
    note.id = 'send-note';
    return [send, note];
  }

  /**
   * The rows under the title: what 'done' means, the question, the wait, the
   * workers, the links. Each is [label, what it shows, a function that makes
   * its nodes, whether it takes the whole width].
   */
  function factRows(detail, now, waiting, isReport, here) {
    const rows = [];
    const row = (label, data, make, wide) => { if (data && data.length !== 0) rows.push([label, data, make, wide]); };
    // A report is what the card is about: whole, and before everything else.
    // Most reports stand in the description: that of a report is not folded either.
    row('Báo cáo', detail.report, () => [wholeText(detail.report, 'report')], true);
    if (isReport) row('Mô tả', detail.description, () => [wholeText(detail.description, 'description')], true);
    row('Xong khi', detail.doneMeans, () => [textBlock(detail.doneMeans, 'doneMeans')]);
    if (!isReport) row('Mô tả', detail.description, () => [textBlock(detail.description, 'description')]);
    row(ASKED, detail.question && [detail.question, here], () => questionNodes(detail.question, here), true);
    row(waiting, [detail.wait, detail.wakesAt].filter((one) => one !== null), () => {
      const waits = [];
      if (detail.wait) {
        waits.push(textBlock(detail.wait.text, 'wait'));
        if (detail.wait.at !== null) waits.push(el('p', 'sub', 'Đợi từ ' + when(detail.wait.at)));
      }
      if (detail.wakesAt !== null) waits.push(el('p', 'sub', 'Bot tự xem lại lúc ' + when(detail.wakesAt)));
      return waits;
    });
    // The newest worker first; the number says in which order they were started.
    const workers = detail.workers.map((worker, index) => (detail.workers.length > 1 ? 'Worker ' + (index + 1) + ': ' : '') + workerLine(worker, now)).reverse();
    row('Worker', workers, () => workers.map((line) => el('p', '', line)));
    row('Liên kết', [...detail.prs, ...detail.cards, ...detail.urls, ...(detail.runsNeverRead ? [NO_RUNS_YET] : [])], () => [...detail.prs.map(prLine), ...detail.cards.map((name) => {
      const node = el('p');
      const card = cardNamed(name);
      if (card) node.appendChild(cardButton(card)).textContent = name + ' ' + card.title;
      else node.textContent = name;
      return node;
    }), ...detail.urls.map((url) => {
      const node = el('p');
      node.appendChild(link(url, url.replace(/^https?:\/\//, '')));
      return node;
    }), ...(detail.runsNeverRead ? [el('p', 'sub', NO_RUNS_YET)] : [])]);
    row('Tệp đính kèm', detail.files, () => detail.files.map((file, place) => {
      const node = el('p');
      if (file.opens) {
        const to = node.appendChild(fileLink(place, file.name));
        to.dataset.focus = 'file:' + place;
        if (/\.md$/i.test(file.name)) {
          // Read in the panel. With a key held down it is a link like any other: the file as it is.
          to.className = 'to-file';
          to.addEventListener('click', (event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            goOn({ bot: open.bot, id: open.id, file: fileOf(detail.files, place) }, to);
          });
        }
      } else node.append(file.name + ' (mở trong Orca)');
      if (file.at !== null) node.append(', ', timeNode(file.at));
      return node;
    }));
    return rows;
  }

  /** A text without regard to how its lines are broken. */
  const flat = (text) => text.replace(/\s+/g, ' ').trim();

  /** Who did something, as the owner reads it. */
  function whoWord(who) {
    if (who.kind === 'owner') return 'Bạn';
    if (who.kind === 'orca') return 'Orca';
    return who.name || (who.kind === 'bot' ? 'Một bot' : 'Ai đó');
  }

  /** What one entry of the history says: the sentence, and the text that goes with it, but none of the texts `above`, which stand above the history already. */
  function eventRow(event, above) {
    const isAbove = (text) => !!text && above.includes(flat(text));
    const wasAbove = (field) => field.name === 'description' && !!field.to && above.some((whole) => whole.includes(flat(field.to)));
    const row = el('li');
    row.dataset.key = 'event:' + event.key;
    row.appendChild(timeNode(event.at));
    const body = el('div');
    const line = el('p', 'what');
    const who = whoWord(event.who);
    // A pull request and a timer have a name. Workers and other links have none
    // here: each of the two is said once, with how many ('gắn 6 liên kết').
    const linked = [];
    const nameless = (linkOf) => (linkOf.kind === 'pr' || linkOf.kind === 'timer' ? '' : linkOf.kind === 'worker' ? 'worker' : 'liên kết');
    event.links.forEach((linkOf, index) => {
      const what = nameless(linkOf);
      if (linkOf.kind === 'pr') linked.push('gắn pull request' + (linkOf.text ? ' ' + linkOf.text : ''));
      else if (linkOf.kind === 'timer') linked.push('đặt hẹn giờ' + (linkOf.text ? ' “' + linkOf.text + '”' : ''));
      else if (event.links.findIndex((other) => nameless(other) === what) === index) {
        const many = event.links.filter((other) => nameless(other) === what).length;
        linked.push((what === 'worker' ? 'giao cho ' : 'gắn ') + (many > 1 ? many : 'một') + ' ' + what);
      }
    });
    if (event.kind === 'made') {
      line.textContent = who + ' tạo việc' + (linked.length > 0 ? ', ' + linked.join(', ') : '');
    } else if (event.kind === 'status' && event.to) {
      line.appendChild(document.createTextNode(who + (event.from === event.to ? ' vẫn để ' : ' chuyển sang ')));
      line.appendChild(statusWord(event.to));
    } else if (event.kind === 'commented') {
      line.textContent = who + (event.isReport || isAbove(event.text) ? ' gửi báo cáo (nội dung ở trên)' : event.asks ? ' hỏi bạn' : event.answers ? ' trả lời' : ' ghi chú');
    } else if (event.kind === 'linked' && linked.length > 0) {
      line.textContent = who + ' ' + linked.join(', ');
    } else if (event.kind === 'wait_ended' && event.wait) {
      const how = { deadline: 'Hết giờ hẹn', cancelled: 'Huỷ hẹn giờ' }[event.wait.ending] || 'Hẹn giờ kết thúc';
      line.textContent = how + (event.wait.name ? ' “' + event.wait.name + '”' : '');
    } else if (event.kind === 'edited' && event.fields.length > 0) {
      line.textContent = who + ' sửa ' + event.fields.map((field) => (FIELDS[field.name] || 'nội dung') + (wasAbove(field) ? ' (nội dung ở trên)' : '')).join(', ');
    } else {
      line.textContent = who + ' cập nhật việc';
    }
    body.appendChild(line);
    if (event.text && !isAbove(event.text)) body.appendChild(textBlock(event.text, 'event:' + event.key));
    event.fields.forEach((field) => {
      if (field.to && !wasAbove(field)) body.appendChild(textBlock(field.to, 'event:' + event.key + ':' + field.name));
    });
    event.links.forEach((linkOf) => {
      if (linkOf.kind !== 'url' || !linkOf.text) return;
      const address = el('p', 'body');
      address.appendChild(link(linkOf.text, linkOf.text.replace(/^https?:\/\//, '')));
      body.appendChild(address);
    });
    // Pictures are not shown here: only how many there are.
    if (event.images > 0) body.appendChild(el('p', 'sub', 'Kèm ' + event.images + ' ảnh (ở phần Tệp đính kèm)'));
    row.appendChild(body);
    return row;
  }

  function historyNodes(detail, isReport) {
    const nodes = [];
    if (detail.eventsCut) {
      nodes.push(el('p', 'note warn', 'Lịch sử quá dài: các mục mới nhất chưa hiện ở đây. Xem đầy đủ trong Orca.'));
    }
    if (detail.events.length === 0) nodes.push(el('p', 'note', 'Chưa có gì trong lịch sử.'));
    const above = isReport ? [detail.report, detail.description].filter(Boolean).map(flat) : [];
    const list = el('ol', 'log');
    detail.events.forEach((event) => list.appendChild(eventRow(event, above)));
    nodes.push(list);
    return nodes;
  }

  /** One step of a worker: a tool with what it was used for, or what the worker said. */
  function stepRow(step, workerKey) {
    const row = el('li');
    row.dataset.key = 'step:' + workerKey + ':' + step.key;
    row.appendChild(timeNode(step.at));
    if (step.kind === 'say') {
      row.appendChild(textBlock(richBlocks(step.text) ? step.text : '“' + step.text + '”', 'step:' + workerKey + ':' + step.key, 'text say'));
      return row;
    }
    const body = el('div', 'tool');
    body.appendChild(el('code', '', step.tool || 'Công cụ khác'));
    const state = { running: 'đang chạy', failed: 'báo lỗi' }[step.state];
    const words = [step.text, state].filter(Boolean);
    body.appendChild(el('span', '', words.length === 2 ? words[0] + ' (' + words[1] + ')' : words[0] || ''));
    row.appendChild(body);
    return row;
  }

  /** The part of one worker in 'Công cụ': who it is, its steps, and the way to earlier ones. */
  function workerSection(worker, number, many, mine) {
    const box = el('section', 'worker');
    box.dataset.worker = worker.key;
    const got = mine.workers[worker.key];
    const log = got && got.answer;

    const name = worker.agent ? worker.agent.charAt(0).toUpperCase() + worker.agent.slice(1) : 'Worker';
    const head = [(many ? 'Worker ' + number + ': ' : '') + name];
    if (log && log.model) head.push('model ' + log.model);
    if (worker.startedAt !== null) {
      head.push('chạy từ ' + when(worker.startedAt) + (worker.settledAt !== null ? ' đến ' + when(worker.settledAt) : ''));
    }
    box.appendChild(el('h3', 'worker-head', head.join(', ') + '. Bước mới nhất ở trên.'));

    if (!got) {
      box.appendChild(el('p', 'note', 'Đang đọc nhật ký…'));
      return box;
    }
    if (got.missed) box.appendChild(el('p', 'note warn', 'Mất kết nối với bảng: chưa đọc lại được nhật ký này.'));
    if (!log) return box;
    if (log.gone) box.appendChild(el('p', 'note', 'Orca không còn giữ nhật ký của worker này.'));
    if (log.error) {
      const old = log.readAt !== null ? ' Các bước dưới đây đọc lúc ' + clock(log.readAt) + '.' : '';
      box.appendChild(el('p', 'note warn', 'Chưa đọc được nhật ký (' + REASONS[log.error] + ').' + old));
    }
    if (log.steps.length === 0 && !log.gone && !log.error) {
      box.appendChild(el('p', 'note', 'Worker chưa dùng công cụ nào.'));
    }
    const list = el('ol', 'log');
    log.steps.forEach((step) => list.appendChild(stepRow(step, worker.key)));
    box.appendChild(list);

    if (log.more) {
      const more = el('button', 'earlier', 'Xem các bước trước');
      more.type = 'button';
      more.dataset.focus = 'earlier:' + worker.key;
      more.addEventListener('click', () => readWorker(mine, worker.key, true));
      box.appendChild(more);
    } else if (log.omitted) {
      box.appendChild(el('p', 'note', 'Orca chỉ cho đọc những bước gần đây của một worker; các bước trước đó không xem được ở đây.'));
    }
    return box;
  }

  function toolNodes(detail, mine) {
    if (mine.named && detail.workers.length > 0) return [el('p', 'note', 'Nhật ký công cụ chỉ xem được khi việc còn trên bảng.')];
    if (detail.workers.length === 0 && detail.runs) {
      const name = detail.runs.name;
      return [el('p', 'note', 'Việc này không có worker trong Orca. ' + name + ' làm, xem ở phần ' + name + '.')];
    }
    if (detail.workers.length === 0) return [el('p', 'note', 'Bot tự làm việc này, không có nhật ký công cụ.')];
    const many = detail.workers.length > 1;
    return detail.workers.map((worker, index) => workerSection(worker, index + 1, many, mine)).reverse();
  }

  // ---- the runs of a tool on another machine ----
  //
  // The server gives them with the card: the name of the tool, the machine it
  // runs on, when the numbers were read there, and the runs as pieces of work.
  // Every word about the tool comes from that data. Nothing here can be
  // pressed to approve, reject or start anything. A value the server marks as
  // 'unknown' is shown as "không rõ".

  const NOT_KNOWN = 'không rõ';
  const NO_RUNS_YET = 'Chưa đọc được số liệu lượt chạy lần nào: liên kết tới lượt chạy vẫn hiện ở đây.';
  const RUN_STEPS = [
    ['plan', 'Kế hoạch'], ['code', 'Viết code'], ['build', 'Build'], ['test', 'Test'],
    ['judge', 'Chấm'], ['review', 'Soát lỗi'], ['approval', 'Duyệt'], ['merge', 'Gộp'],
  ];
  const RUN_STATES = { queued: 'Xếp hàng', running: 'Đang chạy', waiting: 'Chờ duyệt', done: 'Đã xong', failed: 'Hỏng', cancelled: 'Đã huỷ' };
  const RUN_MERGES = { merged: 'Đã gộp', pending: 'Đã xong, chờ gộp', failed: 'Đã xong, gộp không được' };
  const RUN_REASONS = {
    cancelled: 'bị huỷ', expired: 'hết hạn', coding_failed: 'viết code hỏng', unverified: 'có tiêu chí không kiểm được',
    baseline_moved: 'nhánh gốc đã đổi', merge_conflict: 'xung đột khi gộp', gate_red: 'kiểm tra không đạt', error: 'lỗi',
  };
  const RUN_STOPS = { code: 'viết code hỏng', build: 'build hỏng', test: 'test hỏng' };
  const RUN_NEXTS = { code: 'Tự sửa tiếp', approval: 'Chờ duyệt', end: 'Dừng' };

  /** A number of the server as it is shown; 'unknown' and anything that is no number as "không rõ". */
  const shownNumber = (value) => (typeof value === 'number' ? String(value) : NOT_KNOWN);
  const shownCriteria = (value) => (value && typeof value === 'object' ? value.pass + '/' + value.total : NOT_KNOWN);

  /** What a run is doing now: the words, and which colour goes with them. */
  function runState(run) {
    const done = run.state === 'done';
    const words = done && run.merge !== null
      ? RUN_MERGES[run.merge] || 'Đã xong, gộp: ' + NOT_KNOWN
      : RUN_STATES[run.state] || 'Trạng thái ' + NOT_KNOWN;
    // Why it ended as it did; "cancelled" under a cancelled run says nothing new.
    const why = run.reason === null || (run.reason === 'cancelled' && run.state === 'cancelled')
      ? '' : ' (' + (RUN_REASONS[run.reason] || NOT_KNOWN + ' lý do') + ')';
    const hue = done ? (run.merge === 'failed' ? 'failed' : 'done') : RUN_STATES[run.state] ? run.state : 'queued';
    return { words: words + why, hue };
  }

  /** One entry of a run's log as a sentence; `strong` is the part a person did. */
  function runLogWords(entry) {
    const by = entry.by;
    if (entry.kind === 'started') return { text: 'Bắt đầu' };
    if (entry.kind === 'approved') return { strong: by ? by + ' duyệt' : 'Đã duyệt' };
    if (entry.kind === 'rejected') return { strong: by ? by + ' trả lại' : 'Bị trả lại', text: ' để sửa' };
    if (entry.kind === 'merged') return { text: 'Đã gộp' };
    if (entry.kind === 'merge_failed') return { text: 'Gộp không được' };
    if (entry.kind === 'failed') return { text: 'Hỏng' };
    if (entry.kind === 'cancelled') return { text: 'Đã huỷ' };
    if (entry.kind !== 'round') return { text: 'Mục ' + NOT_KNOWN };
    // A round: what stopped it, how it was judged, what a reviewer raised, and what came next.
    const said = [];
    if (entry.stopped !== null && RUN_STOPS[entry.stopped]) said.push(RUN_STOPS[entry.stopped]);
    if (entry.criteria !== null) said.push('đạt ' + shownCriteria(entry.criteria) + ' tiêu chí');
    // Nothing raised is said in words: '0 điểm' would read like a mark of zero.
    if (entry.findings !== null) said.push(entry.findings === 0 ? 'người soát không nêu gì' : 'người soát nêu ' + shownNumber(entry.findings) + ' điểm');
    if (said.length === 0 && entry.stopped !== null) {
      const step = RUN_STEPS.find(([id]) => id === entry.stopped);
      said.push('dừng ở bước ' + (step ? step[1] : NOT_KNOWN));
    }
    const next = entry.next === null ? '' : '. ' + (RUN_NEXTS[entry.next] || 'Tiếp theo: ' + NOT_KNOWN);
    return { text: 'Vòng ' + shownNumber(entry.round) + (said.length > 0 ? ': ' + said.join(', ') : '') + next };
  }

  function runLogList(entries) {
    const list = el('ol', 'log runlog');
    entries.forEach((entry) => {
      const row = el('li');
      row.appendChild(typeof entry.at === 'number' ? timeNode(entry.at) : el('span', 'sub', NOT_KNOWN));
      const words = runLogWords(entry);
      const line = el('div');
      if (words.strong) line.appendChild(el('b', '', words.strong));
      if (words.text) line.appendChild(document.createTextNode(words.text));
      row.appendChild(line);
      list.appendChild(row);
    });
    return list;
  }

  /** One run: what it is doing, what was asked, its numbers, its steps while it is at work, and its log. */
  function runBlock(run, heading, runs) {
    const box = el('div', 'run');
    box.dataset.key = 'run:' + run.key;
    const head = el('div', 'run-head');
    head.appendChild(el('h3', '', heading));
    const state = runState(run);
    const now = el('span', 'st');
    const dot = el('span', 'dot');
    dot.dataset.run = state.hue;
    now.appendChild(dot);
    now.appendChild(document.createTextNode(state.words));
    head.appendChild(now);
    box.appendChild(head);
    // What was asked, as plain text: no link and no mark is made of it.
    if (run.title) box.appendChild(el('p', 'goal', run.title));

    const nums = el('dl', 'nums');
    const num = (label, value) => {
      const pair = el('div');
      pair.appendChild(el('dt', '', label));
      pair.appendChild(el('dd', '', value));
      nums.appendChild(pair);
    };
    num('vòng', shownNumber(run.round));
    if (run.minutes !== null) num('phút', shownNumber(run.minutes));
    if (run.costUsd !== null) num('USD', typeof run.costUsd === 'number' ? run.costUsd.toFixed(2).replace('.', ',') : NOT_KNOWN);
    if (run.criteria !== null) num('tiêu chí đạt', shownCriteria(run.criteria));
    box.appendChild(nums);

    // The steps, while one of them is at work.
    const at = RUN_STEPS.findIndex(([id]) => id === run.step);
    if ((run.state === 'running' || run.state === 'waiting') && at !== -1) {
      const steps = el('ol', 'steps');
      steps.setAttribute('aria-label', 'Các bước của ' + heading.toLowerCase());
      RUN_STEPS.forEach(([, label], index) => {
        const step = el('li', index < at ? 'done' : index === at ? 'now' : '', label);
        if (index === at) step.setAttribute('aria-current', 'step');
        steps.appendChild(step);
      });
      box.appendChild(steps);
    } else if (run.step !== null && at === -1) {
      box.appendChild(el('p', 'sub', 'Đang ở bước ' + NOT_KNOWN));
    }

    // The log, newest first. The two newest rounds are shown with what came after them; older ones wait behind a button.
    const rounds = run.log.map((entry, index) => (entry.kind === 'round' ? index : -1)).filter((index) => index !== -1);
    const older = rounds.length > 2 ? run.log.slice(rounds[1] + 1) : [];
    if (run.log.length > 0) box.appendChild(runLogList(older.length > 0 ? run.log.slice(0, rounds[1] + 1) : run.log));
    if (older.length > 0) {
      const key = 'rounds:' + run.key;
      const rest = runLogList(older);
      const more = el('button', 'fold');
      more.type = 'button';
      more.dataset.focus = 'fold:' + key;
      const sync = () => {
        const all = unfolded.has(key);
        rest.hidden = !all;
        more.textContent = all ? 'Thu gọn' : 'Xem ' + (rounds.length - 2) + ' vòng trước';
        more.setAttribute('aria-expanded', String(all));
      };
      more.addEventListener('click', () => {
        if (!unfolded.delete(key)) unfolded.add(key);
        sync();
      });
      sync();
      box.appendChild(more);
      box.appendChild(rest);
    }

    if (run.url) {
      // Where the run can be looked at: an address of its own machine, which opens there only.
      const there = el('p', 'sub');
      const to = link(run.url, 'Mở trong ' + runs.name + ' để xem code (chỉ trên ' + runs.where + ')');
      to.dataset.focus = 'run:' + run.key; // the keyboard stays on it when the run is drawn again with new numbers
      there.appendChild(to);
      box.appendChild(there);
    }
    return box;
  }

  /** Whose numbers these are and of when; and when they are not of now, why, and that they are the last ones. */
  function runsNote(runs) {
    const whose = 'số liệu của ' + runs.name + ' trên ' + runs.where;
    const at = 'lúc ' + when(runs.readAt);
    if (runs.old === null) return el('p', 'note', 'Số liệu của ' + runs.name + ' trên ' + runs.where + ', ' + at);
    const why = runs.old === 'stale'
      ? 'Chưa có ' + whose + ' mới hơn'
      : 'Chưa đọc lại được ' + whose + ' (' + ({
        timeout: 'hết thời gian chờ',
        failed: 'không kết nối được',
        'bad-output': 'câu trả lời không đọc được',
        unreachable: runs.name + ' không trả lời',
        refused: runs.name + ' từ chối',
      }[runs.old] || NOT_KNOWN + ' lý do') + ')';
    return el('p', 'note warn', why + '. Số liệu lần cuối, ' + at + '.');
  }

  /** The pieces of work, each with its runs. The line above them (runsNote) is not drawn here. */
  function runsNodes(runs) {
    return runs.jobs.map((job) => {
      const box = el('section', 'job');
      // The newest run of a piece of work first; its runs are numbered from its first.
      job.runs.forEach((run, index) => {
        const lap = job.runs.length > 1 ? ', lượt ' + (job.runs.length - index) : '';
        box.appendChild(runBlock(run, 'Việc ' + job.number + lap, runs));
      });
      return box;
    });
  }

  /** What the detail says about its own data: still reading, not read, old, or gone from the board. */
  function detailProblem(mine) {
    const at = mine.answer && mine.answer.detail && mine.answer.readAt !== null ? clock(mine.answer.readAt) : null;
    const read = at ? ' Dưới đây là dữ liệu đọc lúc ' + at + '.' : '';
    if (mine.gone && mine.named) return 'Việc này không còn đọc được từ đây: việc nhắc tới nó đã đổi hoặc đã rời bảng.' + read;
    if (mine.gone) {
      return 'Việc này không còn trên bảng: đã xong hơn 24 giờ, đã huỷ hoặc đã bị xoá.' + read;
    }
    if (mine.missed) return 'Mất kết nối với bảng trên máy Mac: chưa đọc được chi tiết.' + read + ' Trang tự thử lại.';
    if (!mine.answer) return READING;
    if (mine.answer.error) {
      return 'Chưa đọc được chi tiết từ Orca (' + REASONS[mine.answer.error] + ').' +
        (at ? ' Dưới đây là dữ liệu cũ, đọc lúc ' + at + '.' : '') + ' Trang tự thử lại.';
    }
    return '';
  }

  /** Draw one part of the detail again, only when what it shows has changed. */
  function part(name, data, build) {
    const next = JSON.stringify([new Date().toDateString(), data]); // a time of today is said in another way than one of another day
    if (parts[name] === next) return;
    parts[name] = next;
    build();
  }

  function drawDetail() {
    const box = $('detail');
    if (!open) return;
    const mine = open;
    const found = snapshot && snapshot.bots.find((bot) => bot.key === mine.bot);
    const item = !mine.named && found && found.items.find((entry) => entry.id === mine.id);
    if (item) mine.seen = { item, label: botFaces(snapshot.bots)[found.key].label, number: numberOf(item, found) };
    const old = mine.named && mine.answer && mine.answer.card;
    if (old) mine.seen = { item: { title: old.title, status: old.status, project: null }, label: old.bot || '', number: old.number };
    if (mine.file) return drawFile(mine);
    const detail = mine.answer && mine.answer.detail;
    const runs = detail ? detail.runs : null;
    // A card with runs opens on them. That is chosen once, when the card is first read: after
    // that, and after the reader has picked a tab, the tab stays through every refresh.
    if (detail && !mine.read) {
      mine.read = true;
      if (runs && !mine.picked) mine.tab = 'runs';
    }
    if (!runs && mine.tab === 'runs') mine.tab = 'history';

    // What the reader is looking at stays where it is when rows come in above it, and so does the focus.
    const focused = box.contains(document.activeElement) ? document.activeElement : null;
    const top = box.getBoundingClientRect().top;
    const anchor = box.scrollTop > 0
      ? [...box.querySelectorAll('[data-key]')].find((row) => row.getBoundingClientRect().bottom > top)
      : null;
    const anchorY = anchor && anchor.getBoundingClientRect().top;
    const frames = [...box.querySelectorAll('.frame')].filter((frame) => frame.scrollLeft > 0 || frame === focused).map((frame) => [frame, frame.scrollLeft]);

    part('head', mine.seen, () => {
      const meta = $('detail-meta');
      meta.replaceChildren();
      $('detail-title').textContent = mine.seen ? mine.seen.item.title : mine.title || 'Việc không còn trên bảng';
      if (!mine.seen) return;
      if (mine.seen.number) meta.appendChild(el('span', 'num', mine.seen.number));
      meta.appendChild(statusWord(kindOf(mine.seen.item), mine.named && mine.seen.item.status === 'done' && 'Đã xong'));
      meta.appendChild(el('span', '', withProject(mine.seen.label, mine.seen.item)));
      if (mine.seen.item.seen) meta.appendChild(el('span', '', seenWords(mine.seen.item)));
    });
    drawClose(mine);
    // A report was seen, or not after all.
    const now = item && (item.report || (item.seen && item.seen.undo)) ? item : null;
    part('mark', [now && [now.title, now.report, now.at], item && !!item.seen, saving.has(refKey(mine))], () => {
      const button = now ? [markButton({ bot: mine.bot, id: mine.id }, now.title, now.report, now.report ? 'seen' : 'unsee')] : [];
      button.forEach((node) => { node.dataset.focus = 'mark'; });
      $('detail-mark').replaceChildren(...button);
    });
    const problem = detailProblem(mine);
    if ($('detail-problem').textContent !== problem) $('detail-problem').textContent = problem; // announced only when it changes
    // 'bước gần nhất 2 phút trước' changes with the clock: the rows are drawn again when their words do.
    const waiting = LABELS[mine.seen && mine.seen.item.status === 'waiting' ? kindOf(mine.seen.item) : 'waiting'];
    // Also after the press, and after Orca has closed the card.
    // A card that is only read because another names it is there to be read, like a report.
    const isReport = !!mine.named || (!!mine.seen && (mine.seen.item.report || !!mine.seen.item.seen));
    document.body.classList.toggle('with-reading', isReport || (!!mine.seen && (mine.seen.item.status === 'needs_you' || !!mine.seen.item.answered)));
    // A row that says the same stays the nodes it is: with what is selected in it, and its table where it was scrolled to.
    // The buttons stand beside the very question they answer: the card and the board are read at different times.
    const asked = detail && detail.question && detail.question.id;
    const here = {
      ask: item && item.ask && item.ask.id === asked ? item.ask : null,
      answered: item && item.answered && item.answered.ask === asked ? item.answered : null,
    };
    const rows = detail ? factRows(detail, mine.answer.now, waiting, isReport, here) : [];
    const drawn = rows.map(([label, data, , wide]) => { const says = JSON.stringify(data); return [label, says, wide, namedIn(detail, says)]; });
    part('facts', drawn, () => {
      const before = mine.rows;
      mine.rows = new Map(rows.map(([label, , make, wide], index) => {
        const says = JSON.stringify([new Date().toDateString(), drawn[index]]);
        if (before.has(says)) return [says, before.get(says)];
        const value = el('dd', wide ? 'wide' : '');
        value.append(...make());
        return [says, [el('dt', wide ? 'wide' : '', label), value]];
      }));
      // The buttons come right after the question: what follows it in the list then stands after them.
      const made = [...mine.rows.values()];
      const until = here.ask ? rows.findIndex(([label]) => label === ASKED) + 1 : made.length;
      [['detail-facts', made.slice(0, until)], ['detail-rest', made.slice(until)]].forEach(([id, some]) => {
        const [old, next] = [$(id), some.flat()];
        [...old.children].forEach((node) => { if (!next.includes(node)) node.remove(); });
        next.forEach((node, index) => { if (old.children[index] !== node) old.insertBefore(node, old.children[index] || null); });
      });
      $('detail-rest').hidden = until === made.length;
    });
    part('answer', here.ask && [item.title, here.ask, mine.picks, saving.get(refKey(mine)) || null], () => {
      $('detail-answer').replaceChildren(...(here.ask ? answerNodes({ bot: mine.bot, id: mine.id }, item) : []));
      $('detail-answer').hidden = !here.ask;
    });
    // Not read, and nothing from before: the tabs say so rather than stand empty.
    const nothing = !detail && problem && problem !== READING ? [el('p', 'note', 'Chưa có gì để hiện.')] : [];
    part('history', detail ? [detail.events, detail.eventsCut, namedIn(detail, JSON.stringify(detail.events)), isReport && [detail.report, detail.description]] : nothing.length, () => {
      $('panel-history').replaceChildren(...(detail ? historyNodes(detail, isReport) : nothing));
    });
    // A log that was read again and says the same is not drawn again: only what it shows counts.
    const logs = Object.keys(mine.workers).map((key) => {
      const got = mine.workers[key];
      const log = got.answer;
      return [key, got.missed, log && [log.error, log.error ? log.readAt : 0, log.gone, log.model, log.steps, log.more, log.omitted]];
    });
    const heads = detail && detail.workers.map((worker) => [worker.key, worker.agent, worker.startedAt, worker.settledAt]);
    part('tools', detail ? [heads, logs, runs && runs.name] : nothing.length, () => {
      $('panel-tools').replaceChildren(...(detail ? toolNodes(detail, mine) : nothing.map((node) => node.cloneNode(true))));
    });
    // The line of the numbers holds the time they were read, which is another one every 30 seconds.
    // The runs under it are a part of their own, drawn again only when a word of theirs changes (a
    // run at work does change its minutes and its money): while they stay the nodes they are, a
    // reader keeps what they have selected, and the keyboard its place.
    part('runsNote', runs && [runs.name, runs.where, runs.readAt, runs.old], () => {
      $('runs-note').replaceChildren(...(runs ? [runsNote(runs)] : []));
    });
    part('runs', runs && [runs.name, runs.where, runs.jobs], () => {
      $('runs-jobs').replaceChildren(...(runs ? runsNodes(runs) : []));
    });

    // The tab of the runs is there only for a card that has some, under the name the tool has in its own data.
    $('tab-runs').hidden = !runs;
    $('tab-runs').textContent = runs ? runs.name : '';
    TABS.forEach((name) => {
      $('tab-' + name).setAttribute('aria-selected', String(mine.tab === name));
      $('tab-' + name).tabIndex = mine.tab === name ? 0 : -1;
      $('panel-' + name).hidden = mine.tab !== name;
    });

    if (anchor) {
      const again = [...box.querySelectorAll('[data-key]')].find((row) => row.dataset.key === anchor.dataset.key);
      if (again) box.scrollTop += again.getBoundingClientRect().top - anchorY;
    }
    frames.filter(([frame]) => !frame.isConnected).forEach(([frame, left]) => {
      const again = [...box.querySelectorAll('.frame')].find((node) => node.dataset.focus === frame.dataset.focus);
      if (!again) return;
      again.scrollLeft = left;
      again.tabIndex = 0; // it is looked at whether it still scrolls only after this
    });
    if (focused && !focused.isConnected) {
      const again = [...box.querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === focused.dataset.focus);
      (again || $('detail-close')).focus({ preventScroll: true });
    }
    // Back from a card that this one names: the same place, and the keyboard on what was pressed.
    if (detail) backInPlace(mine);
  }

  function backInPlace(mine) {
    const { at } = mine;
    mine.at = null;
    if (!at) return;
    $('detail').scrollTop = at.top;
    const button = waysOn()[at.button];
    if (button) button.focus({ preventScroll: true });
  }

  function drawClose(mine) {
    part('close', mine.back, () => {
      $('detail-close').replaceChildren(...(mine.back ? [unsaid('‹'), ' Quay lại ' + mine.back] : ['Đóng ', unsaid('✕')]));
    });
  }

  // ---- an attached .md file, read in the panel ----
  //
  // Read through the same door as the file itself, again only when its place in
  // the list of the card has changed (looked at with the board), and drawn by the code
  // that draws the texts of a card. A long one is drawn up to a limit: all of
  // it in one go would stop the page, for seconds on a phone.

  const FILE_CHARS = 100000;
  const FILE_PARTS = 10000; // cells, items, paragraphs

  // The place of a file in the list is not its name: a new comment may move it on,
  // and a card may hold many versions under one name.
  const alike = (files, { name, at }) => files.flatMap((file, place) => (file.name === name && file.at === at ? [place] : []));
  /** Which file stands at this place: its name, its time, and which of those that have both alike. */
  function fileOf(files, place) {
    const { name, at } = files[place];
    const all = alike(files, files[place]);
    return { name, at, nth: all.indexOf(place), of: all.length };
  }
  /** Where that file stands by now; undefined when it is gone or cannot be told from the others. */
  function placeOf(files, file) {
    const all = alike(files, file);
    return all.length === file.of ? all[file.nth] : undefined;
  }

  /** The beginning of a file that is drawn, in whole lines, items and rows; `cut`: whether there is more. */
  function fileBlocks(text) {
    let start = text.slice(0, FILE_CHARS);
    if (start.length < text.length && start.includes('\n')) start = start.slice(0, start.lastIndexOf('\n'));
    let [left, cut] = [FILE_PARTS, start.length < text.length];
    const fits = (parts) => { left -= parts; return left >= 0; };
    const out = [];
    for (const block of blocks(start)) {
      if (!fits(10)) { cut = true; break; }
      if (block.kind === 'table') {
        const count = block.rows.findIndex((cells) => !fits(cells.length));
        out.push(count === -1 ? block : { ...block, rows: block.rows.slice(0, Math.max(1, count)) });
      } else if (block.kind === 'list') {
        const count = block.items.findIndex(() => !fits(5));
        out.push(count === -1 ? block : { ...block, items: block.items.slice(0, Math.max(1, count)) });
      } else out.push(block);
    }
    return { list: out, cut: cut || left < 0 };
  }

  function drawFile(mine) {
    drawClose(mine);
    document.body.classList.add('with-reading');
    part('head', [mine.seen && [mine.seen.number, mine.seen.label]], () => {
      $('detail-title').textContent = mine.file.name;
      $('detail-meta').replaceChildren(...(mine.seen && mine.seen.number ? [el('span', 'num', mine.seen.number)] : []), el('span', '', 'Tệp đính kèm'),
        ...(mine.seen ? [el('span', '', mine.seen.label)] : []), ...(mine.file.at === null ? [] : [timeNode(mine.file.at)]));
    });
    const problem = mine.gone && mine.text !== null ? 'Tệp gốc không còn mở được từ đây. Dưới đây là nội dung đã đọc trước đó.'
      : mine.gone ? 'Không mở được tệp này: tệp không còn ở đó, quá lớn (trên 20 MB), hoặc không được phép mở từ đây. Hãy xem trong Orca.'
      : mine.text !== null ? '' : mine.missed ? 'Chưa đọc được tệp này: mất kết nối với bảng. Đang thử lại.' : 'Đang đọc tệp…';
    if ($('detail-problem').textContent !== problem) $('detail-problem').textContent = problem;
    if (mine.text === null || !snapshot) return; // the board says which cards the file names
    part('file', [mine.file.place, mine.gone], () => {
      // Drawn again, as its place has changed: the reader stays where they are.
      if (!mine.at && $('detail-file').firstChild) mine.at = { top: $('detail').scrollTop, button: waysOn().indexOf(document.activeElement) };
      const whole = () => (mine.gone ? [] : [fileLink(mine.file.place, 'Mở tệp gốc')]);
      const { list, cut } = fileBlocks(mine.text);
      const raw = el('p', 'sub');
      raw.append(...(cut ? ['Tệp dài, ở đây chỉ hiện phần đầu. '] : []), ...whole());
      $('detail-file').replaceChildren(raw);
      const body = $('detail-file').appendChild(el('div', 'rich'));
      body.append(...blockNodes(list, true, 'file'));
      if (list.length === 0) body.appendChild(el('p', 'note', 'Tệp này trống.'));
      if (cut) {
        const rest = $('detail-file').appendChild(el('p', 'sub', '… Phần còn lại chỉ có trong tệp gốc. '));
        rest.append(...whole());
      }
      backInPlace(mine);
    });
  }

  async function readFile(mine) {
    if (mine.reading) return;
    mine.reading = true;
    try {
      const got = await answerOf(fetch('/api/item?' + new URLSearchParams({ bot: mine.bot, id: mine.id }), patiently()));
      if (got && !got.detail) throw new Error('not read yet');
      const place = got ? placeOf(got.detail.files, mine.file) : undefined;
      if (place === undefined || !got.detail.files[place].opens) mine.gone = true;
      else if (place !== mine.file.place) {
        const res = await fetch('/api/file?' + new URLSearchParams({ bot: mine.bot, id: mine.id, place }), patiently());
        if (!res.ok && res.status !== 404) throw new Error('HTTP ' + res.status);
        if (res.ok) [mine.answer, mine.text, mine.file.place] = [got, await res.text(), place];
        else mine.gone = true;
      }
      mine.missed = false;
    } catch (_) {
      mine.missed = true;
    }
    mine.reading = false;
    if (open === mine) drawDetail();
  }

  /** On a phone the detail covers the board: nothing behind it may be reached. */
  function syncCover() {
    const covered = !!open && phone.matches;
    ['.top', '#strip', '#board'].forEach((selector) => { document.querySelector(selector).inert = covered; });
    if (covered) $('detail').setAttribute('aria-modal', 'true');
    else $('detail').removeAttribute('aria-modal');
  }

  /** Ask the board's own server; null when it says the thing is not there (any more). */
  async function answerOf(request) {
    const res = await request;
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  const patiently = () => ({ cache: 'no-store', signal: AbortSignal.timeout(DETAIL_WAIT_MS) });

  /** Read the steps of one worker: down to the last step that is shown, with `more` a page beyond it. */
  async function readWorker(mine, key, more) {
    const before = mine.workers[key];
    const steps = (before && before.answer && before.answer.steps) || [];
    const query = new URLSearchParams({ bot: mine.bot, id: mine.id, worker: key });
    if (steps.length > 0) query.set('last', steps[steps.length - 1].key);
    if (more) query.set('more', '1');
    try {
      const got = await answerOf(fetch('/api/worker?' + query, patiently()));
      // Not a worker of this item any more: it goes with the next read of the item.
      if (got !== null) mine.workers[key] = { answer: got, missed: false };
    } catch (_) {
      mine.workers[key] = { answer: before ? before.answer : null, missed: true };
    }
    if (open === mine) drawDetail();
  }

  /** Read the open card again: the item, and with 'Công cụ' open the steps of its workers. */
  async function readDetail() {
    const mine = open;
    if (!mine || mine.gone || document.hidden) return;
    if (mine.file) return readFile(mine);
    if (mine.reading) {
      mine.again = true; // 'Công cụ' was opened while the item was being read: read once more after it
      return;
    }
    mine.reading = true;
    try {
      const got = await answerOf(fetch('/api/item?' + new URLSearchParams({ bot: mine.bot, id: mine.id, ...(mine.named ? { named: mine.named } : {}) }), patiently()));
      if (got === null) mine.gone = true;
      else mine.answer = got;
      mine.missed = false;
    } catch (_) {
      mine.missed = true;
    }
    if (open === mine) drawDetail();
    const detail = mine.answer && mine.answer.detail;
    if (open === mine && mine.tab === 'tools' && detail && !mine.gone && !mine.named) {
      await Promise.all(detail.workers.map((worker) => readWorker(mine, worker.key, false)));
    }
    mine.reading = false;
    if (mine.again) {
      mine.again = false;
      if (open === mine) readDetail();
    }
  }

  /** `at`: the place it was left at, when the reader comes back to it from a card it names. */
  function showDetail(ref, at) {
    open = {
      bot: ref.bot, id: ref.id, zone: ref.zone, named: ref.named, title: ref.title, file: ref.file, text: null, back: (history.state && history.state.back) || null, at: at || null,
      tab: (at && at.tab) || 'history', answer: null, workers: {}, seen: null,
      gone: false, missed: false, reading: false, again: false, read: false, picked: !!at, rows: new Map(), picks: {},
    };
    movedUntil = 0; // nothing in a card just opened has moved
    unfolded.clear();
    if (at) at.unfolded.forEach((key) => unfolded.add(key));
    parts = {};
    $('detail').hidden = false;
    $('detail').classList.toggle('with-file', !!open.file);
    $('detail-file').replaceChildren();
    $('detail-mark').replaceChildren();
    $('detail-answer').hidden = true;
    $('detail').scrollTop = 0;
    document.body.classList.add('with-detail');
    syncCover();
    markOpenCard();
    drawDetail();
    $('detail-close').focus();
    readDetail();
  }

  function hideDetail() {
    if (!open) return;
    const card = cardOf(open);
    open = null;
    $('detail').hidden = true;
    document.body.classList.remove('with-detail', 'with-reading');
    syncCover();
    markOpenCard();
    // Back to where the reader came from: the card (or the closed row it is in), or the board when the card is gone.
    (card ? reachable(card.querySelector('.open')) : $('board')).focus();
  }

  /** A card was chosen. The browser's Back closes the detail again, whichever card it shows by then. */
  function openCard(ref) {
    if (open && !open.named && !open.file && open.bot === ref.bot && open.id === ref.id) return;
    if (open) history.replaceState({ detail: ref, back: open.back }, '');
    else history.pushState({ detail: ref }, '');
    showDetail(ref);
  }

  function closeDetail() {
    if (!open || leaving) return;
    if (!refOf(history.state)) return hideDetail();
    leaving = true; // going back takes a moment: a second Esc must not go back twice
    history.back();
  }

  /** The reader picks a tab. */
  function setTab(next) {
    if (!open) return;
    open.picked = true;
    if (open.tab === next) return;
    open.tab = next;
    drawDetail();
    if (next === 'tools') readDetail();
  }

  // Back, Forward, or another '#…' put into the address: the browser makes a step for that by
  // itself, the only one without a state. An open card stays open there, as after a click on a tab.
  if (history.state === null) history.replaceState({}, '');
  window.addEventListener('popstate', () => {
    leaving = false;
    if (history.state === null) {
      history.replaceState({}, '');
      if (open) history.pushState({ detail: refOf({ detail: open }), back: open.back }, '');
      return showView(viewOfAddress());
    }
    showView(viewOfAddress());
    const ref = refOf(history.state);
    if (ref) showDetail(ref, history.state.at);
    else hideDetail();
  });
  $('board').addEventListener('click', (event) => {
    const card = event.target.closest('.card');
    // The number stands above the button, to be selected. A press that did select it opens
    // nothing. One that did not opens the card like a press beside it: a screen reader or a
    // voice command that presses the number, and in some browsers a finger's tap.
    const number = event.target.closest('.num');
    const opens = number ? !getSelection().containsNode(number, true) : event.target.closest('.open, .cut, .to-answer');
    if (card && opens) openCard({ bot: card.dataset.bot, id: card.dataset.item, zone: card.dataset.zone });
  });
  $('detail-close').addEventListener('click', closeDetail);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDetail();
  });
  TABS.forEach((name) => {
    const button = $('tab-' + name);
    button.addEventListener('click', () => setTab(name));
    // The tabs are one stop of the Tab key; the arrow keys go from one to the next that is there.
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const there = TABS.filter((tab) => !$('tab-' + tab).hidden);
      const other = there[(there.indexOf(name) + (event.key === 'ArrowRight' ? 1 : there.length - 1)) % there.length];
      setTab(other);
      $('tab-' + other).focus();
    });
  });
  phone.addEventListener('change', syncCover);
  // What the keyboard goes to keeps clear of the buttons that stay in view.
  new ResizeObserver(() => {
    document.body.style.setProperty('--answer', $('detail-answer').offsetHeight + 'px');
  }).observe($('detail-answer'), { box: 'border-box' });
  // On a phone the open card ends where the message begins.
  let strip = 0;
  new ResizeObserver(() => {
    const height = $('toast').offsetHeight;
    document.body.style.setProperty('--toast', height + 'px');
    if (strip > 0 && height === 0 && open && phone.matches) movedUntil = performance.now() + QUIET_MS;
    strip = height;
  }).observe($('toast'), { box: 'border-box' });

  // Ask the server again and again, one request at a time, only while the page is visible.
  let busy = false;
  let timer = null;
  async function poll() {
    if (busy || document.hidden) return;
    busy = true;
    clearTimeout(timer);
    const before = marks;
    try {
      const res = await fetch('/api/board', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const got = await res.json();
      if (marks === before) snapshot = got; // else it may be from before a press that is saved by now
      lost = false;
    } catch (_) {
      lost = true;
    }
    busy = false;
    draw();
    readDetail(); // the card that is open is read again with the board
    timer = setTimeout(poll, PAGE_POLL_MS);
  }
  document.addEventListener('visibilitychange', poll);
  draw();
  poll();
  // A page loaded again with a card open (a phone does that by itself) opens it again.
  if (refOf(history.state)) showDetail(refOf(history.state));
})();
