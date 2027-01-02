(function(){
var KEY="era-theme",order=["light","dark","system"],labels={light:"Light",dark:"Dark",system:"Auto"};
var icons={
light:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
dark:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
system:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/></svg>'
};
var btn=document.getElementById("themeToggle"),root=document.documentElement,mq=window.matchMedia?matchMedia("(prefers-color-scheme: dark)"):null;
function get(){try{return localStorage.getItem(KEY)}catch(e){return null}}
function set(v){try{localStorage.setItem(KEY,v)}catch(e){}}
function state(){var t=get();return t==="light"||t==="dark"?t:"system"}
function meta(){var m=document.querySelector('meta[name="theme-color"]');if(!m)return;var dark=root.getAttribute("data-theme")==="dark"||(root.getAttribute("data-theme")!=="light"&&mq&&mq.matches);m.content=dark?"#14120f":"#fbfaf7"}
function render(){var s=state();if(s==="system")root.removeAttribute("data-theme");else root.setAttribute("data-theme",s);btn.innerHTML=icons[s]+'<span class="theme-text">'+labels[s]+"</span>";btn.setAttribute("aria-label","Theme: "+labels[s]+". Activate to change.");btn.title="Theme: "+labels[s];meta()}
btn.addEventListener("click",function(){var s=state();set(order[(order.indexOf(s)+1)%order.length]);render()});
if(mq){var f=function(){if(state()==="system")meta()};if(mq.addEventListener)mq.addEventListener("change",f);else if(mq.addListener)mq.addListener(f)}
render();
})();
