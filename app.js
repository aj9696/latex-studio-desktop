(() => {
  const $ = (s) => document.querySelector(s);
  const all = (s) => [...document.querySelectorAll(s)];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const video = $('#studio');
  const player = $('.player');
  const play = $('#playback');
  const hit = $('.film-hit');
  const timeline = $('#timeline');
  const full = $('#fullscreen');
  const runtime = $('.runtime');

  // Only the desktop recording plays here. All video and image files ship with the page.
  video.controls=false;
  let wantsPlayback = !reduced.matches;
  let visible = true;
  function syncPlayback() {
    if (!wantsPlayback || !visible || document.hidden || $('dialog[open]')) {
      video.pause();
    } else if (video.paused && !video.error) {
      video.play().catch(error => {
        if(error.name !== 'AbortError') {
          wantsPlayback = false;
          updateButton();
        }
      });
    }
  }
  function updateButton() {
    const state = video.paused ? 'Play' : 'Pause';
    for(const btn of [play,hit]) btn.setAttribute('aria-label',state+' recording');
    play.querySelector('use').setAttribute('href',video.paused?'#play':'#pause');
  }
  function togglePlay(){
    wantsPlayback = video.paused;
    syncPlayback();
  }
  function clock(seconds) {
    const n=Math.floor(seconds||0);
    return Math.floor(n/60)+':'+String(n%60).padStart(2,'0'); // taste-skill-ignore: video time in minutes and seconds
  }
  function syncTime(){
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const pos = duration ? video.currentTime / duration : 0;
    timeline.value=Math.round(pos*1000);
    $('.seek').style.setProperty('--progress',pos*100+'%');
    const label=clock(video.currentTime)+' / '+clock(duration);
    if (runtime.textContent!==label) {
      runtime.textContent=label;
      timeline.setAttribute('aria-valuetext',label);
    }
  }
  let movieFrame;
  function updateTime() {
    cancelAnimationFrame(movieFrame);
    syncTime();
    if(!video.paused && !document.hidden && visible) movieFrame=requestAnimationFrame(updateTime);
  }
  timeline.oninput=()=>{
    if (Number.isFinite(video.duration)) {
      video.currentTime=Math.min(video.duration-.05,video.duration*Number(timeline.value)/1000);
      syncTime();
    }
  };
  video.addEventListener('loadedmetadata',syncTime);
  for(const event of ['play','pause','seeked']) video.addEventListener(event,()=>{updateButton();updateTime()});
  play.onclick=hit.onclick=togglePlay;
  $('#watch').onclick=()=>{
    video.currentTime=0;
    visible=wantsPlayback=true;
    syncPlayback();
    const offset = Math.max(8,(window.innerHeight-player.offsetHeight)/2);
    window.scrollTo({top:window.scrollY+player.getBoundingClientRect().top-offset,behavior:reduced.matches?'instant':'smooth'});
    play.focus({preventScroll:true});
  };
  function maximize(value){
    player.classList.toggle('expanded',value);
    full.setAttribute('aria-label',value?'Exit full screen':'View recording in full screen');
    full.querySelector('use').setAttribute('href',value?'#close':'#expand');
  }
  document.addEventListener('fullscreenchange',()=>maximize(Boolean(document.fullscreenElement)));
  full.onclick=async()=>{
    if(document.fullscreenElement){await document.exitFullscreen();return}
    if(player.classList.contains('expanded')){maximize(false);return}
    if(player.requestFullscreen){
      try{await player.requestFullscreen();return}catch{}
    }
    if(video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    else maximize(true);
  };
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !document.fullscreenElement) maximize(false);
  });
  new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting;
    syncPlayback();
  },{threshold:.08}).observe(player);
  document.addEventListener('visibilitychange',syncPlayback);
  reduced.addEventListener('change',()=>{wantsPlayback=!reduced.matches;syncPlayback()});
  syncPlayback();
  updateButton();
  syncTime();

  function openDialog(el) {
    el.showModal();
    el.scrollTop=0;
    syncPlayback();
  }
  for(const dialog of all('dialog')){
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.addEventListener('close',syncPlayback);
    dialog.addEventListener('click',event=>{
      if(event.target!==dialog) return;
      const {left,right,top,bottom}=dialog.getBoundingClientRect();
      if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom) dialog.close();
    });
  }
  // Keep the longer FAQ compact on small screens. Native disclosure still
  // works without scripting and remains under the reader's control.
  if(matchMedia('(max-width:700px)').matches) {
    all('.questions details').slice(1).forEach(item=>item.open=false);
  }
  all('[data-guide]').forEach(button=>button.onclick=()=>openDialog($('#guide')));
  const reader=$('#reader');
  const leaves=all('.leaves img');
  let page=0;
  function turn(n) {
    page=Math.max(0,Math.min(leaves.length-1,n));
    leaves.forEach((img,i)=>img.hidden=i!==page);
    $('#prev').disabled=page===0;
    $('#next').disabled=page===leaves.length-1;
    $('.pager span').textContent=(page+1)+' / '+leaves.length;
  }
  $('.folio').onclick=()=>{turn(0);openDialog(reader)};
  $('#prev').onclick=()=>turn(page-1);
  $('#next').onclick=()=>turn(page+1);
  reader.addEventListener('keydown',event=>{
    if(event.key==='ArrowLeft') turn(page-1);
    if(event.key==='ArrowRight') turn(page+1);
  });
  function onSwipe(element,action,tap) {
    let start;
    element.addEventListener('touchstart',event=>{
      start=event.touches.length===1 ? event.touches[0] : null;
    },{passive:true});
    element.addEventListener('touchcancel',()=>{start=null});
    element.addEventListener('touchend',event=>{
      if(!start) return;
      const touch=event.changedTouches[0];
      const dx=touch.clientX-start.clientX,dy=touch.clientY-start.clientY;
      start=null;
      if(Math.abs(dx)>45 && Math.abs(dx)>Math.abs(dy)*1.5) {
        // Keep a horizontal drag from also opening the screenshot on release.
        if(event.cancelable) event.preventDefault();
        action(dx<0?1:-1);
      } else if(tap && Math.hypot(dx,dy)<8 && event.cancelable) {
        // A native click can be suppressed immediately after a touch swipe.
        event.preventDefault();
        tap();
      }
    },{passive:false});
  }
  onSwipe($('.leaves'),delta=>turn(page+delta));

  // The Windows app and a local test agent, captured before and after Undo.
  const notes=[
    'The request to the test agent covers both pages of the sample.',
    'A local test agent added “DRAFT” behind the equations and figure.',
    'Undo removed the watermark from both pages before saving.'
  ];
  const buttons=all('[data-stage]');
  const crops=all('[data-crop]');
  const scrub=$('#scrub');
  function stage(n) {
    n=Math.max(0,Math.min(n,crops.length-1));
    scrub.value=n;
    scrub.setAttribute('aria-valuetext',buttons[n].textContent.trim());
    $('#stage-legend').textContent=notes[n];
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===n)));
    crops.forEach((shot,i)=>shot.hidden=i!==n);
  }
  buttons.forEach((button,i)=>button.onclick=()=>stage(i));
  scrub.oninput=()=>stage(Number(scrub.value));
  stage(Number(scrub.value));
  const magnify=$('#magnify');
  function showScreenshot() {
    if($('#screenshot').open) return;
    const original=$('.crop:not([hidden]) img');
    const img=magnify.querySelector('img');
    img.src=original.src;
    img.alt=original.alt;
    magnify.classList.remove('full');
    magnify.setAttribute('aria-label','Zoom screenshot');
    openDialog($('#screenshot'));
    $('.pan').scrollTo(0,0);
  }
  $('.detail').onclick=showScreenshot;
  onSwipe($('.detail'),delta=>stage(Number(scrub.value)+delta),showScreenshot);
  magnify.onclick=event=>{
    const rect=magnify.getBoundingClientRect();
    const x=event.detail?(event.clientX-rect.left)/rect.width:.5;
    const y=event.detail?(event.clientY-rect.top)/rect.height:.5;
    const enlarged=magnify.classList.toggle('full');
    magnify.setAttribute('aria-label',enlarged?'Zoom out':'Zoom screenshot');
    const pan=$('.pan');
    pan.scrollTo(enlarged?x*magnify.clientWidth-pan.clientWidth/2:0,enlarged?y*magnify.clientHeight-pan.clientHeight/2:0);
  };
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.isIntersecting) continue;
      const item=entry.target;
      observer.unobserve(item);
      if(reduced.matches) continue;
      item.animate([{transform:'translateY(26px)',opacity:0},{transform:'translateY(0)',opacity:1}],
        {duration:730,delay:Number(item.dataset.delay),easing:'cubic-bezier(.19,.92,.24,1)',fill:'backwards'});
    }
  },{threshold:.08});
  for(const parent of ['.review','footer']){
    all(parent+' :is(h2,p,.stages button,.detail,.footer-links>*,.primary,.signature)').forEach((item,i)=>{
      item.dataset.delay=String((i%5)*65);observer.observe(item);
    });
  }
})();

