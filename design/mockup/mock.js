// shared behaviour for the mockups
(function(){
  const saved = localStorage.getItem('novi-mock-theme');
  if (saved) document.documentElement.dataset.theme = saved;
  function paint(){
    const t = document.documentElement.dataset.theme || 'dark';
    document.querySelectorAll('[data-theme-set]').forEach(b=>b.classList.toggle('on', b.dataset.themeSet===t));
  }
  document.addEventListener('click', e=>{
    const b = e.target.closest('[data-theme-set]');
    if (b){
      document.documentElement.dataset.theme = b.dataset.themeSet;
      localStorage.setItem('novi-mock-theme', b.dataset.themeSet);
      paint();
    }
    const o = e.target.closest('.opt');
    if (o && o.parentElement){
      o.parentElement.querySelectorAll('.opt').forEach(x=>x.classList.remove('on'));
      o.classList.add('on');
    }
    const row = e.target.closest('tr[data-href]');
    if (row) location.href = row.dataset.href;
  });
  paint();
})();
