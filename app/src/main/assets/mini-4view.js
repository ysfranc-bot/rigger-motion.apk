// [TUGAS#7 SELESAI] 4 layar mini ortografis (FRONT|SIDE|TOP|BACK): otomatis tampil saat titik rig digeser, atau tetap tampil lewat tombol Pin 4-View (#bPin4). Hanya membungkus rd.render dari luar; tidak mengubah fungsi terlindung #1-#6.
// Auto 4-Angle Mini Viewport untuk RIGGER Studio. Dimuat SETELAH char-xform.js.
// 4 layar mini ortografis (FRONT|SIDE|TOP|BACK) berjajar di BAGIAN ATAS kanvas saat titik rig digeser
// (TransformControls 'dragging-changed'), atau terus tampil bila "Pin 4-View" (⊞ di rail) aktif.
(()=>{
const view=$('#view'),pinB=$('#bPin4');if(!view||!pinB)return;
const css=document.createElement('style');
css.textContent=`#m4{position:absolute;z-index:4;display:none;pointer-events:none}#m4.on{display:block}
#m4 .mb{position:absolute;box-sizing:border-box;border:1px solid rgba(255,180,84,.6);background:rgba(10,12,14,.16);border-radius:3px;overflow:hidden}
#m4 .mb i{position:absolute;left:3px;top:2px;font:700 9px/1 ui-monospace,Consolas,monospace;letter-spacing:.08em;color:var(--ac);text-shadow:0 0 3px #000,0 0 3px #000;font-style:normal}
#m4 .mb:before,#m4 .mb:after{content:"";position:absolute;background:rgba(255,180,84,.55)}
#m4 .mb:before{left:50%;top:calc(50% - 5px);width:1px;height:10px}#m4 .mb:after{top:50%;left:calc(50% - 5px);height:1px;width:10px}`;
css.textContent+=`
#m4 .mz{position:absolute;left:50%;transform:translateX(-50%);display:none;white-space:nowrap;align-items:center;gap:4px;padding:2px 4px;background:rgba(15,18,20,.82);border:1px solid var(--ln);border-radius:6px;pointer-events:auto;max-width:calc(100% - 8px)}
#m4.pin .mz{display:flex}#m4 .mz button{min-height:22px;min-width:24px;padding:0 6px;font-size:13px;line-height:1}
#m4 .mz input[type=range]{width:min(150px,32vw);height:20px}#m4 .mz span{font:11px ui-monospace,Consolas,monospace;color:var(--ac);min-width:38px;text-align:center}`;
document.head.append(css);
const VIEWS=[['FRONT',[0,0,1],[0,1,0]],['SIDE',[1,0,0],[0,1,0]],['TOP',[0,1,0],[0,0,-1]],['BACK',[0,0,-1],[0,1,0]]];
const box=document.createElement('div');box.id='m4';view.append(box);
const frames=VIEWS.map(([n])=>{const d=document.createElement('div');d.className='mb';d.innerHTML='<i>'+n+'</i>';box.append(d);return d});
const cams=VIEWS.map(([,dir,up])=>{const c=new T.OrthographicCamera(-1,1,1,-1,.01,100);c.up.set(...up);c.userData.dir=new T.Vector3(...dir);return c});
const mz=document.createElement('div');mz.className='mz';mz.title='Zoom 4 layar mini (juga: scroll mouse di atas kotak)';
mz.innerHTML='<button type="button" data-z="out" title="Zoom out">−</button><input type="range" min="-2" max="3" step=".05" value="0"><button type="button" data-z="in" title="Zoom in">＋</button><span>×1.0</span><button type="button" data-z="reset" title="Kembali ke ×1">1×</button>';
box.append(mz);
const zR=mz.querySelector('input'),zT=mz.querySelector('span');
let zoom=1,geo=null;
const setZoom=z=>{zoom=Math.min(Math.max(z,.25),8);zR.value=Math.log2(zoom);zT.textContent='×'+zoom.toFixed(zoom<10?1:0)};
zR.oninput=()=>setZoom(Math.pow(2,+zR.value));
function holdZ(b,f){let t=0,iv=0;const stop=()=>{clearTimeout(t);clearInterval(iv)};
 b.addEventListener('pointerdown',e=>{if(e.button>0)return;e.preventDefault();stop();setZoom(zoom*f);t=setTimeout(()=>{iv=setInterval(()=>setZoom(zoom*f),80)},350);try{b.setPointerCapture(e.pointerId)}catch(_){}});
 ['pointerup','pointercancel','lostpointercapture'].forEach(n=>b.addEventListener(n,stop))}
holdZ(mz.querySelector('[data-z=in]'),1.12);holdZ(mz.querySelector('[data-z=out]'),1/1.12);
mz.querySelector('[data-z=reset]').onclick=()=>setZoom(1);
// scroll mouse di atas salah satu kotak mini = zoom (tidak memutar kamera utama)
cv.addEventListener('wheel',e=>{if(!shown||!geo)return;const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;
 if(y<geo.off||y>geo.off+geo.bh)return;const i=Math.floor((x-geo.gap/2)/(geo.bw+geo.gap));if(i<0||i>3)return;
 e.preventDefault();e.stopImmediatePropagation();setZoom(zoom*(e.deltaY<0?1.15:1/1.15))},{capture:true,passive:false});
let drag=false,pin=false,shown=false,lay='';
tc.addEventListener('dragging-changed',e=>{drag=!!e.value});
pinB.onclick=()=>{pin=!pin;pinB.classList.toggle('on',pin);box.classList.toggle('pin',pin);lay='';msg(pin?'Pin 4-View aktif: 4 layar mini tetap tampil. Zoom: tombol −/＋, slider, atau scroll mouse di atas kotak.':'Pin 4-View mati: layar mini hanya muncul saat menggeser titik.')};
// titik yang sedang digeser / dipilih (koordinat dunia)
const tgt=new T.Vector3();
function target(){
 if(tc.object)return tc.object.getWorldPosition(tgt);
 if(mode==='pose'&&rig&&sel!=null&&rig.bones[sel])return tgt.setFromMatrixPosition(rig.bones[sel].matrixWorld);
 if(mode==='edit'&&sel!=null&&JT[sel]&&JT[sel].p)return tgt.copy(JT[sel].p);
 return tgt.copy(ctr)}
// batas bawah bar tombol atas (dc-bar / dv-bar) agar strip tidak menimpanya
function topOff(r){let b=0;for(const id of['dc-bar','dv-bar']){const e=document.getElementById(id);if(!e||!e.offsetParent)continue;
 const q=e.getBoundingClientRect();if(q.height)b=Math.max(b,q.bottom-r.top)}return Math.ceil(b)+4}
const _r=rd.render.bind(rd),v4=new T.Vector4(),s4=new T.Vector4(),sz=new T.Vector2();
function setShown(v){if(v!==shown){shown=v;box.classList.toggle('on',v)}}
rd.render=function(s,c){_r(s,c);
 if(c!==cam||!(drag||pin))return setShown(false);
 const r=cv.getBoundingClientRect(),W=r.width,Hc=r.height;if(W<120||Hc<120)return setShown(false);
 const gap=4,bw=(W-5*gap)/4,bh=Math.min(bw,Math.max(64,Hc*.24)),off=topOff(r);
 // overlay HTML mengikuti kanvas utama
 const vr=view.getBoundingClientRect(),L=[r.left-vr.left,r.top-vr.top,W,bw,bh,off,pin?1:0].map(v=>Math.round(v*10)/10).join(',');
 if(L!==lay){lay=L;Object.assign(box.style,{left:(r.left-vr.left)+'px',top:(r.top-vr.top)+'px',width:W+'px',height:bh+off+(pin?30:0)+'px'});mz.style.top=(off+bh+4)+'px';
  frames.forEach((f,i)=>Object.assign(f.style,{left:gap+i*(bw+gap)+'px',top:off+'px',width:bw+'px',height:bh+'px'}))}
 geo={gap,bw,bh,off};setShown(true);
 // kamera ortografis: fokus ke titik rig (lookAt), X-Ray agar tulang di dalam tubuh tetap terlihat
 const P=target(),h0=(rig&&mode==='pose'?H*rig.group.scale.x:H)||1,hh=h0*.3/zoom,D=h0*3;
 cams.forEach(k=>{k.left=-hh*bw/bh;k.right=hh*bw/bh;k.top=hh;k.bottom=-hh;k.near=.01;k.far=D+h0*4;
  k.position.copy(P).addScaledVector(k.userData.dir,D);k.lookAt(P);k.updateProjectionMatrix();k.updateMatrixWorld(true)});
 if(rig&&rig.helper){rig.helper.material.depthTest=false;rig.helper.material.transparent=true}
 markers.forEach(m=>{m.material.depthTest=false});
 rd.getViewport(v4);rd.getScissor(s4);const st=rd.getScissorTest(),gz=tc.visible;tc.visible=false;
 rd.setScissorTest(true);
 try{cams.forEach((k,i)=>{const x=gap+i*(bw+gap),y=Hc-off-bh; // Y WebGL dari BAWAH: y = tinggiKanvas - offsetAtas - tinggiKotak
  rd.setViewport(x,y,bw,bh);rd.setScissor(x,y,bw,bh);_r(s,k)})}
 finally{tc.visible=gz;rd.setScissorTest(false);rd.getSize(sz);rd.setViewport(0,0,sz.x,sz.y);rd.setScissor(0,0,sz.x,sz.y)}};
})();
