(function () {
  'use strict';
  var h = MK.h;
  MK.get('/api/session').then(function (s) { MK.csrf = s.csrf; return MK.get('/api/setup/status'); }).then(function (st) {
    if (st.configured) { location.href = '/'; return; }
    var pu = MK.$('publicUrl'); if (pu) pu.value = location.origin;
    var cur = MK.$('cur'); if (cur) cur.value = 'BDT';
  }).catch(function () { var pu = MK.$('publicUrl'); if (pu) pu.value = location.origin; });
  MK.renderFooter();
  MK.$('setupForm').addEventListener('submit', function (e) {
    e.preventDefault(); var b = MK.$('setupBtn'); b.disabled = true; MK.clear(MK.$('setupMsg'));
    MK.post('/api/setup/standalone', {
      storeName: MK.$('storeName').value.trim(),
      email: MK.$('email').value.trim(),
      publicUrl: MK.$('publicUrl').value.trim(),
      currency: (MK.$('cur') || {}).value || 'BDT',
      password: MK.$('pw').value,
      passwordConfirm: MK.$('pw2').value
    }).then(function (r) {
      MK.$('setupMsg').appendChild(h('div', { class: 'alert good', text: 'Store created! Admin account: ' + r.adminEmail + '. Redirecting to Admin…' }));
      setTimeout(function () { location.href = '/admin'; }, 1200);
    }).catch(function (x) { b.disabled = false; MK.$('setupMsg').appendChild(h('div', { class: 'alert bad', text: x.message })); });
  });
})();
