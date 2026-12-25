/**
 * api.js — Live data wiring for design-system/ UI.
 *
 * Replaces mock data with fetch calls to /api/* endpoints.
 * Reads /api/stream (Server-Sent Events) for real-time updates, using fetch
 * so the bearer token travels in the Authorization header.
 * Token is stored in localStorage (set via S5 sign-in screen).
 */
(function () {
  'use strict';

  // --- Token management (S5 sign-in gate) ---
  function getToken() {
    return localStorage.getItem('kanban_token') || '';
  }
  window.__kanban_setToken = function (token) {
    localStorage.setItem('kanban_token', token);
  };
  window.__kanban_clearToken = function () {
    localStorage.removeItem('kanban_token');
  };

  function authHeaders() {
    const token = getToken();
    if (!token) return {};
    return { 'Authorization': 'Bearer ' + token };
  }

  // --- Fetch helpers ---
  async function apiFetch(path, opts) {
    const token = getToken();
    if (!token) {
      // Redirect to sign-in if no token
      if (location.pathname.indexOf('signin.html') === -1) {
        location.href = 'signin.html';
      }
      return null;
    }
    try {
      const res = await fetch('/api' + path, Object.assign({
        headers: authHeaders(),
      }, opts || {}));
      if (res.status === 401) {
        window.__kanban_clearToken();
        location.href = 'signin.html';
        return null;
      }
      return res;
    } catch (err) {
      console.error('[api] fetch error', path, err);
      return null;
    }
  }

  // Per-pageload cache of the projects promise so every consumer (rail
  // switcher, board, dropdowns, redirects) shares ONE GET /api/projects.
  var projectsPromise = null;

  // --- Public API ---
  window.__kanban_api = {
    listProjects: function () {
      if (!projectsPromise) {
        projectsPromise = apiFetch('/projects')
          .then(function (r) { return r ? r.json() : null; })
          .then(function (res) {
            if (!res) projectsPromise = null; // don't cache failures/auth redirects
            return res;
          }, function (err) {
            projectsPromise = null;
            throw err;
          });
      }
      return projectsPromise;
    },

    createProject: function (payload) {
      return apiFetch('/projects', {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      }).then(function (r) {
        projectsPromise = null; // project list changed — drop the cache
        return r ? r.json() : null;
      });
    },

    listTasks: function (project, state) {
      var qs = '?project=' + encodeURIComponent(project);
      if (state) qs += '&state=' + encodeURIComponent(state);
      return apiFetch('/tasks' + qs).then(function (r) { return r ? r.json() : null; });
    },

    getTask: function (project, key) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + qs).then(function (r) { return r ? r.json() : null; });
    },

    getEvidence: function (project, key) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/evidence/' + encodeURIComponent(key) + qs).then(function (r) { return r ? r.json() : null; });
    },

    listTokens: function () {
      return apiFetch('/tokens').then(function (r) { return r ? r.json() : null; });
    },

    mintToken: function (opts) {
      opts = opts || {};
      return apiFetch('/tokens', {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          role: opts.role || '',
          label: opts.label || '',
          project: opts.project || null,
        }),
      }).then(function (r) { return r ? r.json() : null; });
    },

    // DELETE /api/tokens/:id — resolves {status, body} so callers can surface
    // 409s ("already revoked" / "last active human token") visibly.
    revokeToken: function (id) {
      return apiFetch('/tokens/' + encodeURIComponent(id), {
        method: 'DELETE',
      }).then(function (r) {
        if (!r) return null;
        return r.json().then(
          function (body) { return { status: r.status, body: body }; },
          function () { return { status: r.status, body: null }; }
        );
      });
    },

    approveTask: function (project, key, note) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + '/approve' + qs, {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ note: note || '' }),
      }).then(function (r) { return r ? r.json() : null; });
    },

    // POST /api/tasks/:key/reject — human review-stage reject. A note is
    // mandatory server-side (400 if missing); the server records it as a
    // comment and moves the task to JUDGE_REJECTED.
    rejectTask: function (project, key, note) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + '/reject' + qs, {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ note: note || '' }),
      }).then(function (r) { return r ? r.json() : null; });
    },

    resetTask: function (project, key) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + '/reset' + qs, {
        method: 'POST',
        headers: authHeaders(),
      }).then(function (r) { return r ? r.json() : null; });
    },

    removeTask: function (project, key) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + '/remove' + qs, {
        method: 'POST',
        headers: authHeaders(),
      }).then(function (r) { return r ? r.json() : null; });
    },

    // POST /api/tasks/:key/shares (TASK-076) — activate a read-only share
    // link. ttl is 300|900|3600|86400 or null (forever). Resolves
    // {status, body} so the dialog can surface a failed activation.
    createShare: function (project, key, token, ttl) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + '/shares' + qs, {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ token: token, ttl: ttl }),
      }).then(function (r) {
        if (!r) return null;
        return r.json().then(
          function (b) { return { status: r.status, body: b }; },
          function () { return { status: r.status, body: null }; }
        );
      });
    },

    createTask: function (payload) {
      return apiFetch('/tasks', {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      }).then(function (r) { return r ? r.json() : null; });
    },

    updateTask: function (project, key, patch) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + qs, {
        method: 'PATCH',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(patch),
      }).then(function (r) { return r ? r.json() : null; });
    },

    // POST /api/tasks/:key/comments — add a review comment. Resolves
    // {status, body} so the composer can surface a failed POST (e.g. 403)
    // inline rather than silently swallowing it.
    addComment: function (project, key, body) {
      var qs = '?project=' + encodeURIComponent(project);
      return apiFetch('/tasks/' + encodeURIComponent(key) + '/comments' + qs, {
        method: 'POST',
        headers: Object.assign(authHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ body_md: body || '' }),
      }).then(function (r) {
        if (!r) return null;
        return r.json().then(
          function (b) { return { status: r.status, body: b }; },
          function () { return { status: r.status, body: null }; }
        );
      });
    },
  };

  // --- SSE connection ---
  // /api/stream requires the bearer token. EventSource cannot send request
  // headers, and putting the long-lived token in the URL would leak it into
  // server logs, browser history and Referer headers — so the stream is read
  // with fetch() and the SSE framing is parsed here. The returned object
  // mirrors the part of EventSource the pages rely on: readyState
  // (0 connecting, 1 open, 2 closed) and close().
  function connectSSE() {
    if (typeof fetch === 'undefined' || typeof TextDecoder === 'undefined') return;
    var stream = { readyState: 0, close: close };
    var controller = null;
    var retryMs = 3000; // reconnect delay; the server may override it with a "retry:" field
    var connectedBefore = false;

    function setHeartbeat(opacity) {
      var dot = document.querySelector('.heartbeat');
      if (dot) dot.style.opacity = opacity;
    }

    function close() {
      stream.readyState = 2;
      if (controller) controller.abort();
    }

    // One SSE event block ("event:", "data:", "retry:" lines; ":" = comment).
    function handleBlock(block) {
      var name = 'message';
      var data = [];
      block.split('\n').forEach(function (line) {
        if (line.indexOf('event:') === 0) name = line.slice(6).trim();
        else if (line.indexOf('data:') === 0) data.push(line.slice(5).replace(/^ /, ''));
        else if (line.indexOf('retry:') === 0) {
          var ms = parseInt(line.slice(6), 10);
          if (ms >= 0) retryMs = ms;
        }
      });
      if (name === 'connected') {
        setHeartbeat('1');
        // Events sent while the stream was down are not replayed. After a
        // reconnect, tell the pages to reload what they show.
        if (connectedBefore) window.dispatchEvent(new CustomEvent('kanban:reconnected'));
        connectedBefore = true;
        return;
      }
      // Re-dispatch each task event as a 'kanban:<name>' CustomEvent so UI
      // components can react with soft-refetch + toast (no full page reload).
      if (!data.length || ['created', 'transition', 'removed'].indexOf(name) === -1) return;
      try {
        var detail = JSON.parse(data.join('\n'));
        console.log('[sse] ' + name, detail);
        window.dispatchEvent(new CustomEvent('kanban:' + name, { detail: detail }));
      } catch (e) {
        console.error('[sse] parse error', e);
      }
    }

    function open() {
      if (stream.readyState === 2 || !getToken()) return;
      controller = typeof AbortController === 'undefined' ? null : new AbortController();
      fetch('/api/stream', { headers: authHeaders(), signal: controller ? controller.signal : undefined })
        .then(function (res) {
          if (res.status >= 400 && res.status < 500) {
            // Not retryable. 401 = token missing/revoked: the next API call
            // clears the token and redirects to sign-in (see apiFetch).
            stream.readyState = 2;
            setHeartbeat('0.4');
            return;
          }
          if (!res.ok || !res.body) throw new Error('stream HTTP ' + res.status);
          stream.readyState = 1;
          var reader = res.body.getReader();
          var decoder = new TextDecoder();
          var buf = '';
          function pump() {
            return reader.read().then(function (chunk) {
              if (chunk.done) throw new Error('stream ended');
              buf += decoder.decode(chunk.value, { stream: true });
              var end;
              while ((end = buf.indexOf('\n\n')) !== -1) {
                handleBlock(buf.slice(0, end));
                buf = buf.slice(end + 2);
              }
              return pump();
            });
          }
          return pump();
        })
        .catch(function () {
          if (stream.readyState === 2) return; // closed on purpose
          // Dropped or unreachable: dim the indicator and reconnect.
          stream.readyState = 0;
          setHeartbeat('0.4');
          setTimeout(open, retryMs);
        });
    }

    open();
    window.__kanban_sse = stream;
  }

  // Auto-connect SSE if we have a token
  if (getToken()) {
    connectSSE();
  } else {
    // Listen for token being set (e.g. after sign-in)
    var origSet = window.__kanban_setToken;
    window.__kanban_setToken = function (token) {
      origSet(token);
      if (token && !window.__kanban_sse) connectSSE();
    };
  }
})();
