(function () {
  'use strict';
  var slug = location.pathname.replace('/', '') || 'terms';
  var TITLES = { terms: 'Terms of Service', privacy: 'Privacy Policy', refund: 'Refund Policy', faq: 'FAQ' };
  MK.init('none', { title: TITLES[slug] || 'Page' }).then(function () {
    var root = MK.$('pageRoot'); if (!root) return;
    MK.get('/api/pages/' + slug).then(function (d) {
      MK.clear(root);
      root.appendChild(MK.h('h1', { text: d.title || TITLES[slug] || 'Page' }));
      if (d.body) String(d.body).split(/\n{2,}/).forEach(function (para) { root.appendChild(MK.h('p', { class: 'muted', text: para })); });
      else root.appendChild(MK.h('p', { class: 'muted', text: 'This page has not been filled in by the store owner yet.' }));
      root.appendChild(MK.h('a', { class: 'btn sm', href: '/', text: 'Back to the store' }));
    }).catch(function () { MK.clear(root).appendChild(MK.h('p', { class: 'muted', text: 'Could not load this page.' })); });
  });
})();
