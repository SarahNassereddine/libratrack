// Client-side interactivity: mobile menu, dismissible messages, confirmations,
// auto-submitting selects, generated cover colours and form validation.
(function () {
  document.getElementById('year').textContent = new Date().getFullYear();

  var toggle = document.getElementById('menuToggle');
  if (toggle) toggle.addEventListener('click', function () { document.querySelector('.topbar').classList.toggle('open'); });

  document.querySelectorAll('.flash-close').forEach(function (b) {
    b.addEventListener('click', function () { b.parentElement.remove(); });
  });

  // Ask before destructive actions
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!window.confirm(f.dataset.confirm)) e.preventDefault(); });
  });

  // Select boxes that apply immediately (category filter, role change)
  document.querySelectorAll('select[data-autosubmit]').forEach(function (s) {
    s.addEventListener('change', function () { s.form.submit(); });
  });

  // Deterministic colour per book title for the generated covers
  var palette = ['#1f5f8b', '#8b4a1f', '#2f7d4f', '#6a3d8b', '#b3412e', '#1f7a7a', '#7a6a1f', '#3d4f8b'];
  document.querySelectorAll('.cover[data-title]').forEach(function (c) {
    var h = 0; var t = c.dataset.title;
    for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
    c.style.background = palette[h % palette.length];
  });

  // Validation before submit, with messages next to the fields
  document.querySelectorAll('form[data-validate]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      var ok = true;
      form.querySelectorAll('.field-error').forEach(function (n) { n.remove(); });
      form.querySelectorAll('input, textarea').forEach(function (inp) {
        inp.classList.remove('invalid');
        var msg = '';
        if (!inp.checkValidity()) msg = inp.validationMessage;
        if (inp.dataset.match) {
          var other = document.getElementById(inp.dataset.match);
          if (other && other.value !== inp.value) msg = 'Passwords do not match';
        }
        if (msg) {
          ok = false;
          inp.classList.add('invalid');
          var span = document.createElement('span');
          span.className = 'field-error'; span.textContent = msg;
          inp.insertAdjacentElement('afterend', span);
        }
      });
      if (!ok) e.preventDefault();
    });
  });
})();
