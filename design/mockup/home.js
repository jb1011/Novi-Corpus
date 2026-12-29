(function(){
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bar = document.getElementById('topbar');
  onScroll(); window.addEventListener('scroll', onScroll, {passive:true});
  function onScroll(){ bar.classList.toggle('scrolled', window.scrollY > 8); }

  // mega menu
  const btn = document.getElementById('prodBtn');
  const mega = document.getElementById('mega');
  if (btn && mega){
    let hideTimer;
    const open = ()=>{ clearTimeout(hideTimer); mega.classList.add('open'); btn.setAttribute('aria-expanded','true'); };
    const close = (d)=>{ hideTimer = setTimeout(()=>{ mega.classList.remove('open'); btn.setAttribute('aria-expanded','false'); }, d||0); };
    btn.addEventListener('click', e=>{ e.preventDefault(); mega.classList.contains('open') ? close(0) : open(); });
    mega.addEventListener('mouseenter', open);
    mega.addEventListener('mouseleave', ()=>close(160));
    document.addEventListener('keydown', e=>{ if(e.key==='Escape') close(0); });
    document.addEventListener('click', e=>{ if (!mega.contains(e.target) && !btn.contains(e.target)) close(0); });
    window.addEventListener('scroll', ()=>{ if(window.scrollY>60) close(0); }, {passive:true});
  }

  // reveal on scroll
  const io = new IntersectionObserver((entries)=>{
    entries.forEach(en=>{ if(en.isIntersecting){ en.target.classList.add('in'); io.unobserve(en.target); } });
  }, {rootMargin:'0px 0px -8% 0px', threshold:.12});
  if (new URLSearchParams(location.search).has('static')){
    document.querySelectorAll('.reveal').forEach(el=>el.classList.add('in'));
  } else {
    document.querySelectorAll('.reveal').forEach(el=>io.observe(el));
  }

  // how-it-works rail fills as it enters
  const rail = document.getElementById('rail');
  if (rail){
    const rio = new IntersectionObserver((es)=>{
      es.forEach(en=>{
        if (en.isIntersecting){
          rail.style.setProperty('--p','100%');
          rail.querySelectorAll('.st').forEach((s,i)=>setTimeout(()=>s.classList.add('on'), 220*i));
          rio.disconnect();
        }
      });
    }, {threshold:.35});
    rio.observe(rail);
  }

  // tabbed explainer
  const tabs=[...document.querySelectorAll('.tab')];
  function showTab(id){
    tabs.forEach(t=>{
      const on=t.dataset.tab===id;
      t.classList.toggle('on',on);
      t.setAttribute('aria-selected',on?'true':'false');
    });
    document.querySelectorAll('.tpanel').forEach(p=>{
      const on=p.id==='t-'+id;
      p.classList.remove('on'); p.hidden=!on;
      if(on){ void p.offsetWidth; p.classList.add('on'); }
    });
  }
  tabs.forEach(t=>{
    t.addEventListener('click',()=>showTab(t.dataset.tab));
    t.addEventListener('keydown',e=>{
      if(e.key!=='ArrowRight' && e.key!=='ArrowLeft') return;
      e.preventDefault();
      const i=tabs.indexOf(t), n=tabs[(i+(e.key==='ArrowRight'?1:tabs.length-1))%tabs.length];
      n.focus(); showTab(n.dataset.tab);
    });
  });

  // receipts scene: draw, then stamp
  const scene = document.getElementById('scene');
  if (scene){
    const sio = new IntersectionObserver((es)=>{
      es.forEach(en=>{ if(en.isIntersecting){ scene.classList.add('in'); sio.disconnect(); } });
    }, {threshold:.35});
    sio.observe(scene);
  }

  // attestation rows
  document.querySelectorAll('.attest').forEach(el=>{
    const aio = new IntersectionObserver((es)=>{
      es.forEach(en=>{ if(en.isIntersecting){ el.classList.add('lit'); aio.disconnect(); } });
    }, {threshold:.4});
    aio.observe(el);
  });

  // the five-step chain fills as it arrives
  const chain = document.getElementById('chain');
  if (chain){
    const cio = new IntersectionObserver((es)=>{
      es.forEach(en=>{
        if (en.isIntersecting){
          const fill=document.getElementById('chainfill');
          if (fill){ fill.style.width='100%'; fill.style.height='100%'; }
          chain.querySelectorAll('.ch').forEach((c,i)=>setTimeout(()=>c.classList.add('on'), 260*i));
          cio.disconnect();
        }
      });
    }, {threshold:.25});
    cio.observe(chain);
  }

  // payment line
  const pay = document.getElementById('paybar'), end = document.getElementById('payend');
  if (pay){
    const pio = new IntersectionObserver((es)=>{
      es.forEach(en=>{
        if (en.isIntersecting){
          setTimeout(()=>{ pay.style.width='100%'; if(end) end.style.background='var(--mint)'; }, 260);
          pio.disconnect();
        }
      });
    }, {threshold:.5});
    pio.observe(pay);
  }

  // gentle parallax on the product stage
  if (!reduce){
    const stage = document.querySelector('.stage .frame');
    if (stage){
      let rx=0, ry=0;
      window.addEventListener('mousemove', e=>{
        const cx = (e.clientX / window.innerWidth - .5);
        const cy = (e.clientY / window.innerHeight - .5);
        rx = cx * 6; ry = cy * 4;
        stage.style.transform = `perspective(1200px) rotateY(${rx}deg) rotateX(${-ry}deg)`;
      }, {passive:true});
      stage.style.transition = 'transform .3s ease-out';
    }
  }
})();
