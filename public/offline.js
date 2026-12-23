// Draws the copy saved by src/components/OfflineSupport.tsx. textContent only:
// class and task names are never treated as HTML.
(function () {
  var content = document.getElementById('content');
  document.getElementById('retry').addEventListener('click', function () { location.reload(); });

  function add(parent, tag, text, className) {
    var el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    parent.appendChild(el);
    return el;
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function clock(time) {
    var parts = time.split(':');
    var hour = Number(parts[0]);
    return ((hour + 11) % 12 + 1) + ':' + parts[1] + (hour < 12 ? ' AM' : ' PM');
  }

  var snapshot = null;
  try { snapshot = JSON.parse(localStorage.getItem('canopy-offline')); } catch { /* none saved */ }
  if (!snapshot) {
    add(content, 'p', 'There is no saved schedule on this device yet. Open Canopy while online first.');
    return;
  }

  var now = new Date();
  var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  document.getElementById('saved').textContent = 'Showing the copy saved ' + new Date(snapshot.savedAt).toLocaleString() + '.';

  add(content, 'h2', 'Today · ' + now.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }));
  var day = snapshot.days[today];
  if (!day) {
    add(content, 'p', 'The saved schedule does not reach today.', 'muted');
  } else {
    if (day.label) add(content, 'p', day.label);
    if (!day.classes.length) add(content, 'p', 'No classes.', 'muted');
    var classes = add(content, 'ul');
    day.classes.forEach(function (c) {
      var li = add(classes, 'li');
      li.style.borderLeftColor = c.color;
      add(li, 'div', c.name);
      add(li, 'div', clock(c.start) + ' – ' + clock(c.end) + (c.room ? ' · Rm ' + c.room : ''), 'muted');
    });
  }

  add(content, 'h2', 'To do');
  if (!snapshot.items.length) add(content, 'p', 'Nothing left to do.', 'muted');
  var items = add(content, 'ul');
  snapshot.items.forEach(function (item) {
    var li = add(items, 'li');
    add(li, 'div', item.title);
    var due = !item.due ? 'No due date' : item.due === today ? 'Due today' : (item.due < today ? 'Overdue · ' : 'Due ') + item.due;
    add(li, 'div', item.className ? due + ' · ' + item.className : due, 'muted');
  });
})();
