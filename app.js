(()=>{
'use strict';
const $=id=>document.getElementById(id),C=Chess,K='chess.v1';
const TIERS=['Beginner','Novice','Intermediate','Advanced','Expert'],tier=l=>TIERS[(l-1)>>2];
const VAL={P:1,N:3,B:3,R:5,Q:9,K:0},NAME={w:'White',b:'Black'};
const board=$('board'),pcs=$('pc'),hlL=$('hl'),lmL=$('lm'),coL=$('co'),st=$('st'),mvL=$('mv'),su=$('su'),sf=$('sf'),
  pr=$('pr'),go=$('go'),ub=$('ub'),rb=$('rb'),bk=$('bk'),fw=$('fw');
let G,S=null,F=false,els=Array(64).fill(null),sel=-1,tg={},D=null,W=null,B=null,qid=0,over=null,res='',pend=null,
  msg='',cfg,rc=0,rt,fail=0,vw=-1,V=null; // vw: ply being reviewed (-1 = live position); V: game replayed to that ply

/* ---------- storage ---------- */
const ld=()=>{try{return JSON.parse(localStorage.getItem(K))||{}}catch(e){return{}}};
const sv=()=>{try{localStorage.setItem(K,JSON.stringify({s:cfg,g:S&&{f:G.startFen,m:G.history().map(r=>r.uci),o:+F,mo:S.mode,sd:S.side,lv:S.level,af:+S.af,rs:res}}))}catch(e){}};

/* ---------- board drawing ---------- */
const xy=s=>F?[7-(s&7),7-(s>>3)]:[s&7,s>>3];
const place=(e,s)=>{const[c,r]=xy(s);e.style.transform=`translate(${c*100}%,${r*100}%)`};
const cell=(k,s)=>{const[c,r]=xy(s);return`<i class="${k}" style="--x:${c};--y:${r}"></i>`};
const svg=p=>`<svg viewBox="0 0 45 45"><use href="#${p}"/></svg>`;
function mk(p){const d=document.createElement('div');d.className='p';d.innerHTML=svg(p);d.pc=p;return d}
function put(p,s,k){const e=mk(p);if(k)e.className+=' '+k;els[s]=e;pcs.appendChild(e);place(e,s)}
function gone(e){e.classList.add('x');setTimeout(()=>e.remove(),260)}
function sync(){const g=V||G;for(let s=0;s<64;s++){const p=g.pieceAt(s);let e=els[s];if(e&&e.pc!==p){e.remove();els[s]=e=null}if(p&&!e)put(p,s);else if(e)place(e,s)}}
function mv(r,u){ // animate rec r (u: reversed, for undo); caller must sync() afterwards
  const a=u?r.to:r.from,b=u?r.from:r.to,e=els[a];
  if(!u&&r.captured){const x=els[r.capSq];if(x){els[r.capSq]=null;gone(x)}}
  if(e){els[a]=null;if(els[b])gone(els[b]);els[b]=e;e.classList.add('up');setTimeout(()=>e.classList.remove('up'),300);place(e,b);
    if(r.promo){e.pc=u?r.piece:r.piece[0]+r.promo.toUpperCase();e.firstChild.firstChild.setAttribute('href','#'+e.pc)}}
  if(r.castle){const k=r.castle=='K',r1=r.to+(k?1:-2),r2=r.to+(k?-1:1),f=u?r2:r1,t=u?r1:r2,x=els[f];if(x){els[f]=null;els[t]=x;place(x,t)}}
  if(u&&r.captured)put(r.captured,r.capSq,'n');
}
function dco(){let h='';for(let i=0;i<8;i++)h+=`<b class="f ${i%2?'z':'a'}" style="--x:${i};--y:7">${'abcdefgh'[F?7-i:i]}</b><b class="${i%2?'a':'z'}" style="--x:0;--y:${i}">${F?i+1:8-i}</b>`;coL.innerHTML=h}
function dhl(){let h='';if(sel>=0){h=cell('s',sel);const ep=G.pieceAt(sel)[1]=='P';for(const t in tg)h+=cell(G.pieceAt(+t)||(ep&&(t&7)!=(sel&7))?'c':'m',+t)}hlL.innerHTML=h}
function dlm(){const g=V||G,H=g.history(),r=H[H.length-1];lmL.innerHTML=(r?cell('l',r.from)+cell('l',r.to):'')+(g.inCheck()?cell('k',g.kingSquare(g.turn)):'')}
function flip(v){F=v===undefined?!F:v;
  board.classList.add('nt');els.forEach((e,s)=>e&&place(e,s)); // 'nt' = no transition: pieces jump to their new squares
  dco();dhl();dlm();info();sv();void board.offsetWidth;board.classList.remove('nt')}

/* ---------- info panel ---------- */
const canUndo=()=>S&&(S.mode=='two'?G.history().length>0:G.history().some(r=>r.piece[0]==S.side));
const fin=()=>{let r=G.status();if(!r.over&&res)r={over:1,result:res=='w'?'0-1':'1-0',reason:'resignation'};return r.over?r:null};
function title(){const w=over.result;if(w=='1/2-1/2')return'Draw';const c=w=='1-0'?'w':'b';return S.mode=='bot'?(c==S.side?'You win!':'You lose'):NAME[c]+' wins'}
function why(){const r=over.reason;return r=='resignation'?NAME[res]+' resigned':{checkmate:'Checkmate',stalemate:'Stalemate',insufficient:'Insufficient material',fiftymove:'Fifty-move rule',repetition:'Threefold repetition'}[r]}
function strip(e,c){
  const g=V||G,cap=[],m={w:0,b:0};
  for(const r of g.history())if(r.captured&&r.piece[0]==c)cap.push(r.captured);
  for(let s=0;s<64;s++){const p=g.pieceAt(s);if(p)m[p[0]]+=VAL[p[1]]}
  cap.sort((a,b)=>VAL[b[1]]-VAL[a[1]]);
  const d=m[c]-m[c=='w'?'b':'w'],bot=S&&S.mode=='bot',nm=!S?NAME[c]:bot?(c==S.side?'You ('+NAME[c]+')':'Computer · Lv '+S.level):NAME[c];
  e.className='pl'+(S&&!over&&vw<0&&G.turn==c?' on':'')+(B&&G.turn==c?' th':'');
  e.innerHTML=`<span class="nm">${nm}</span><span class="cp">${cap.map(svg).join('')}</span>${d>0?'<b>+'+d+'</b>':''}`;
}
function info(){
  strip($('pt'),F?'w':'b');strip($('pb'),F?'b':'w');
  const H=G.history(),cu=vw<0?H.length:vw;let h;
  if(vw>=0)h=(vw?'Viewing <b>'+(vw+1>>1)+(vw&1?'. ':'... ')+H[vw-1].san+'</b>':'Start position')+' <button id="gl">Live</button>';
  else if(!S)h='Start a new game';
  else if(over)h=title()+' — '+why();
  else if(msg)h=msg+(S.mode=='bot'&&G.turn!=S.side&&!B?' <button id="rt">Retry</button>':'');
  else if(B)h='Computer is thinking<span class="dt">...</span>';
  else h=(S.mode=='bot'?'Your move':NAME[G.turn]+' to move')+(G.inCheck()?' — check!':'');
  st.innerHTML=h;
  let m='';
  H.forEach((r,i)=>{if(!(i&1))m+=`<b>${(i>>1)+1}.</b>`;m+=`<i data-p="${i+1}"${i+1==cu?' class="cu"':''}>${r.san}</i>`});
  mvL.innerHTML=m;
  if(vw<0)mvL.scrollLeft=mvL.scrollTop=1e5;
  else{const a=mvL.querySelector('.cu');if(a){const x=a.getBoundingClientRect(),y=mvL.getBoundingClientRect();if(x.top<y.top)mvL.scrollTop+=x.top-y.top-4;else if(x.bottom>y.bottom)mvL.scrollTop+=x.bottom-y.bottom+4}else mvL.scrollTop=0}
  bk.disabled=!cu;fw.disabled=vw<0;
  ub.disabled=!canUndo();
  rb.disabled=!S;rb.className=rc?'ar':'';rb.textContent=over?'Rematch':rc?(S.mode=='bot'?'Confirm?':NAME[G.turn]+' resigns?'):'Resign';
}
function showOver(){if(!over)return;go.querySelector('h2').textContent=title();go.querySelector('p').textContent=why();go.hidden=false;$('rm').focus()}

/* ---------- game control ---------- */
function start(o){
  cancel();G=new C.Game();S=o;res='';over=null;msg='';rc=0;F=o.mode=='bot'&&o.side=='b';sel=-1;tg={};D=null;pend=null;vw=-1;V=null;
  go.hidden=pr.hidden=su.hidden=true;pcs.textContent='';els.fill(null);
  sync();dco();dhl();dlm();info();sv();bot();
}
function after(){
  sel=-1;tg={};msg='';rc=0;clearTimeout(rt);over=fin();
  dhl();dlm();info();sv();
  if(over)setTimeout(showOver,700);
  else if(S.mode=='two'&&S.af)setTimeout(()=>over||flip(G.turn=='b'),380);
  else bot();
}
function play(m){const r=G.play(m);mv(r);sync();after()}
function tryMove(a,b){
  const m=G.findMove(a,b);if(!m)return 0;
  if(C.movePromo(m)){pend={a,b};pr.firstChild.innerHTML=['q','r','b','n'].map(p=>`<button data-p="${p}" aria-label="${p}">${svg(G.turn+p.toUpperCase())}</button>`).join('');pr.hidden=false;return 0}
  play(m);return 1;
}
function select(s){sel=s;tg={};if(s>=0)for(const m of G.legalMovesFrom(s))tg[C.moveTo(m)]=1;dhl()}
const can=()=>S&&vw<0&&!over&&!B&&!pend&&(S.mode=='two'||G.turn==S.side);
// ---- review: step through earlier positions (read-only; the live game keeps going underneath) ----
function unview(){if(vw<0)return;vw=-1;V=null;pcs.textContent='';els.fill(null);sync()} // back to live, no animation
function view(k){
  if(D)return;
  const H=G.history(),n=H.length,cur=vw<0?n:vw;
  k=Math.max(0,Math.min(n,k));if(k==cur)return;
  go.hidden=true;if(pend){pr.hidden=true;pend=null}
  sel=-1;tg={};
  if(k==n){vw=-1;V=null}else{vw=k;V=new C.Game(G.startFen);for(let i=0;i<k;i++)V.playUci(H[i].uci)}
  if(Math.abs(k-cur)==1)mv(H[Math.max(k,cur)-1],k<cur); // glide one ply, exactly like a move / undo
  sync();dhl();dlm();info();
}
const step=d=>view((vw<0?G.history().length:vw)+d);
function undo(){
  if(!canUndo())return;
  unview();cancel();let r;const u=[];
  do{r=G.undo();if(r)u.push(r)}while(S.mode=='bot'&&r&&G.turn!=S.side&&G.history().length);
  u.forEach(r=>mv(r,1));sync();
  res='';over=null;go.hidden=pr.hidden=true;pend=null;select(-1);msg='';rc=0;dlm();info();sv();
  if(S.mode=='two'&&S.af)flip(G.turn=='b');else bot();
}
const rematch=()=>start(S.mode=='bot'?{...S,side:S.side=='w'?'b':'w'}:S);
function resign(){
  if(!S)return;
  if(!rc){rc=1;info();rt=setTimeout(()=>{rc=0;info()},3000);return}
  clearTimeout(rt);cancel();res=S.mode=='bot'?S.side:G.turn;after();
}

/* ---------- computer ---------- */
function cancel(){B=null;if(W){W.terminate();W=null}}
function botFail(m){cancel();msg=m||'Computer unavailable.';info()}
function worker(){
  if(!W)try{W=new Worker('ai.js');W.onmessage=onBot;W.onerror=e=>{e.preventDefault&&e.preventDefault();botFail('Computer failed to load.')}}catch(e){botFail('Computer unavailable here.');return}
  return W;
}
function bot(){
  if(!S||over||S.mode!='bot'||G.turn==S.side||B||msg)return;
  const b=B={id:++qid,t:Date.now(),d:300+Math.random()*200};
  const w=worker();if(!w)return;
  b.to=setTimeout(()=>B===b&&botFail('Computer took too long.'),20000);
  w.postMessage({id:b.id,startFen:G.startFen,moves:G.history().map(r=>r.uci),level:S.level});
  info();
}
function onBot(e){
  const d=e.data,b=B;if(!b||!d||d.id!==b.id)return;
  clearTimeout(b.to);
  setTimeout(()=>{
    if(B!==b)return;B=null;
    let r=null;try{r=d.move&&G.playUci(d.move)}catch(x){}
    if(!r){const l=G.legalMoves();if(!l.length)return info();r=G.play(l[l.length*Math.random()|0])}
    if(vw<0){mv(r);sync()} // while reviewing an earlier position the board stays put; the move list still grows
    after();
  },Math.max(0,b.d-(Date.now()-b.t)));
}

/* ---------- pointer input ---------- */
const sqAt=(e,r)=>{let c=Math.min(7,Math.max(0,(e.clientX-r.left)/r.width*8|0)),n=Math.min(7,Math.max(0,(e.clientY-r.top)/r.height*8|0));
  if(F){c=7-c;n=7-n}return n*8+c};
board.addEventListener('pointerdown',e=>{
  if(e.button>0||D||!can())return;
  const r=board.getBoundingClientRect(),s=sqAt(e,r),p=G.pieceAt(s);
  if(sel>=0&&tg[s]){tryMove(sel,s);return}
  if(p&&p[0]==G.turn){
    const was=sel==s;select(s);
    D={s,e:els[s],x:e.clientX,y:e.clientY,r,was,m:0};
    try{board.setPointerCapture(e.pointerId)}catch(x){}
  }else select(-1);
});
board.addEventListener('pointermove',e=>{
  if(!D)return;
  if(!D.m){if(Math.hypot(e.clientX-D.x,e.clientY-D.y)<6)return;D.m=1;D.e.classList.add('d')}
  const z=D.r.width/8;
  D.e.style.transform=`translate(${e.clientX-D.r.left-z/2}px,${e.clientY-D.r.top-z/2}px)`;
});
function endDrag(e,ok){
  if(!D)return;const d=D;D=null;d.e.classList.remove('d');
  let moved=0;
  if(d.m&&ok){const s=sqAt(e,d.r);if(s!=d.s&&tg[s])moved=tryMove(d.s,s)}
  else if(!d.m&&ok&&d.was)select(-1);
  if(!moved)place(d.e,d.s);
}
board.addEventListener('pointerup',e=>endDrag(e,1));
board.addEventListener('pointercancel',e=>endDrag(e,0));
board.addEventListener('lostpointercapture',()=>endDrag(0,0));
board.addEventListener('contextmenu',e=>e.preventDefault());

/* ---------- UI wiring ---------- */
// pointerdown (not click): a touch tap that opened the picker is followed by a synthetic click on the new overlay
const pick=e=>{const b=e.target.closest('button'),p=pend;pr.hidden=true;pend=null;if(b&&p)play(G.findMove(p.a,p.b,b.dataset.p))};
pr.addEventListener('pointerdown',pick);
pr.addEventListener('click',e=>{if(!e.detail&&pend)pick(e)});
go.addEventListener('click',e=>{if(e.target==go||e.target.className=='x')go.hidden=true});
$('rm').onclick=rematch;
$('ng').onclick=()=>{go.hidden=true;openSetup()};
$('nb').onclick=openSetup;
$('fb').onclick=()=>flip();
ub.onclick=undo;
rb.onclick=()=>over?rematch():resign();
st.addEventListener('click',e=>{if(e.target.id=='rt'){msg='';bot();info()}else if(e.target.id=='gl')view(1e9)});
mvL.addEventListener('click',e=>{const t=e.target.closest('i[data-p]');if(t)view(+t.dataset.p)});
bk.onclick=()=>step(-1);fw.onclick=()=>step(1);
function lvl(){const l=$('lr').value;$('lv').textContent=l;$('lt').textContent=tier(l)}
function openSetup(){
  const f=sf.elements;f.m.value=cfg.mode;f.c.value=cfg.col;$('lr').value=cfg.lv;$('af').checked=!!cfg.af;
  sf.dataset.m=cfg.mode;lvl();$('sc').hidden=!S;su.hidden=false;f.m.forEach(i=>i.checked&&i.focus());
}
sf.addEventListener('input',e=>{if(e.target.name=='m')sf.dataset.m=e.target.value;lvl()});
sf.addEventListener('submit',e=>{
  e.preventDefault();const f=sf.elements;
  cfg={mode:f.m.value,col:f.c.value,lv:+$('lr').value,af:+$('af').checked};
  start({mode:cfg.mode,side:cfg.col=='r'?'wb'[Math.random()*2|0]:cfg.col,level:cfg.lv,af:cfg.af&&cfg.mode=='two'});
});
$('sc').onclick=()=>su.hidden=true;
addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.key=='Escape'){if(!pr.hidden){pr.hidden=true;pend=null}else if(!su.hidden&&S)su.hidden=true;else go.hidden=true}
  else if((e.key=='f'||e.key=='F')&&su.hidden)flip();
  else if((e.key=='ArrowLeft'||e.key=='ArrowRight')&&su.hidden&&pr.hidden&&!/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)){e.preventDefault();step(e.key=='ArrowLeft'?-1:1)}
});

/* ---------- boot ---------- */
(()=>{
  const d=ld();cfg=Object.assign({mode:'bot',col:'w',lv:6,af:0},d.s);
  G=new C.Game();
  try{
    const g=d.g;
    if(g){
      const x=new C.Game(g.f);for(const u of g.m)if(!x.playUci(u))throw 0;
      if(g.mo!='bot'&&g.mo!='two')throw 0;
      G=x;S={mode:g.mo,side:g.sd=='b'?'b':'w',level:Math.min(20,Math.max(1,g.lv|0||6)),af:!!g.af};F=!!g.o;res=g.rs=='w'||g.rs=='b'?g.rs:'';
    }
  }catch(e){G=new C.Game();S=null;F=false}
  sync();dco();dlm();over=S&&fin();info();
  if(!S)openSetup();else if(over)showOver();else bot();
})();

if('serviceWorker'in navigator)addEventListener('load',()=>(window.requestIdleCallback||setTimeout)(()=>navigator.serviceWorker.register('sw.js').catch(()=>{})));
})();
