// Admin/setup header: the site's logo for the current theme family (light or dark), the
// same one the dashboard shows.
(function () {
  var img = document.getElementById('logo-img');
  if (!img) return;
  var light = document.documentElement.classList.contains('theme-light-family');
  img.src = light ? '/branding/logo-light' : '/branding/logo-dark';
})();
