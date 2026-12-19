// [TUGAS#8 SELESAI] Pan 2 jari — geser layar dengan 2 jari (layar sentuh) atau 2 jari di trackpad. Mandiri & fail-safe.
// - Layar sentuh: titik tengah 2 jari digeser -> kamera DAN target orbit bergeser bersamaan sepanjang sumbu kanan/atas kamera
//   (px -> ruang 3D lewat jarak kamera ke target x fov), sudut pandang stabil. Cubit (zona-mati 22 px) = zoom. 1 jari = putar (OrbitControls).
// - Trackpad: gulir 2 jari (wheel dengan deltaX / delta kecil) = pan; cubit trackpad (ctrl+wheel) & roda mouse tetap zoom bawaan.
// - Ketukan 2 jari tidak boleh menaruh/memilih sendi (penjaga jari -> pd.ax, seperti aplikasi referensi dual-view.js).
// - 2 jari di atas gizmo: seretan gizmo jari pertama dibatalkan (pose dikembalikan) lalu pan jalan; jari ke-2 tidak diteruskan ke gizmo.
// - Layar sempit (<=900px): panel Berkas ditutup saat start (tombol kecil di rail) dan panel "Fisika Sekunder" tidak dibuka otomatis (jadi tombol kecil) agar kanvas tidak tertutup & jari
//   bisa menyentuh kanvas. Diterapkan dengan membungkus window.RS_HOOKS.attach dari luar (blok [TUGAS#6] tidak diubah).
(()=>{try{
const warn=(l,e)=>console.warn('[pan2jari] '+l+':',e);
// ---- deteksi otomatis kanvas / kamera / kontrol orbit (nama variabel dibaca lazy dan dijaga typeof) ----
const getCtl=()=>{try{if(typeof orbit!=='undefined'&&orbit&&orbit.target)return orbit}catch(e){}try{if(typeof controls!=='undefined'&&controls&&controls.target)return controls}catch(e){}return null};
const getCam=()=>{try{if(typeof cam!=='undefined'&&cam)return cam}catch(e){}try{if(typeof camera!=='undefined'&&camera)return camera}catch(e){}const c=getCtl();return c&&c.object||null};
const getEl=()=>{try{if(typeof rd!=='undefined'&&rd&&rd.domElement)return rd.domElement}catch(e){}try{if(typeof renderer!=='undefined'&&renderer&&renderer.domElement)return renderer.domElement}catch(e){}try{if(typeof cv!=='undefined'&&cv)return cv}catch(e){}return document.querySelector('#cv')||document.querySelector('canvas')};
const el=getEl();if(!el)return;
const ctl0=getCtl();
if(ctl0){ctl0.enablePan=true;ctl0.screenSpacePanning=true;if(ctl0.touches)ctl0.touches.TWO=-1} // jalur 2 jari bawaan dimatikan: dikerjakan modul ini (1 jari = putar tetap)
el.style.touchAction='none';
const GAIN=1.15,ZOOM_DEAD=22,Z_MIN=.05,Z_MAX=40;
const R=new THREE.Vector3(),U=new THREE.Vector3();
// pergeseran layar (px) -> geser kamera + target bersamaan. dx,dy = arah gerak "konten" (searah jari)
function pan(dx,dy){const cam=getCam(),ctl=getCtl();if(!cam||!ctl||!ctl.target)return false;
 const h=el.clientHeight||1;let wpp;
 if(cam.isPerspectiveCamera)wpp=2*cam.position.distanceTo(ctl.target)*Math.tan(cam.fov*Math.PI/360)/h;
 else if(cam.isOrthographicCamera)wpp=(cam.top-cam.bottom)/(cam.zoom||1)/h;else return false;
 wpp*=GAIN;if(!Number.isFinite(wpp)||wpp<=0)return false;
 R.set(1,0,0).applyQuaternion(cam.quaternion);U.set(0,1,0).applyQuaternion(cam.quaternion);
 const ox=-dx*wpp,oy=dy*wpp;
 cam.position.addScaledVector(R,ox).addScaledVector(U,oy);ctl.target.addScaledVector(R,ox).addScaledVector(U,oy);return true}
function zoomBy(k){const cam=getCam(),ctl=getCtl();if(!cam||!ctl||!cam.isPerspectiveCamera||!(k>0))return;
 const d=cam.position.distanceTo(ctl.target),hs=(typeof H==='number'&&H>0)?H:1,n=Math.min(Math.max(d*k,hs*Z_MIN),hs*Z_MAX);
 if(d>1e-9&&Number.isFinite(n))cam.position.sub(ctl.target).multiplyScalar(n/d).add(ctl.target)}
// ---- sentuhan 2 jari (fase capture, passive:false) ----
const OPT={capture:true,passive:false};let g=null;
const mid=e=>{const a=e.touches[0],b=e.touches[1];return{x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)}};
const free=()=>{const c=getCtl();return !(c&&c.enabled===false)}; // gizmo sedang diseret -> jangan pan
el.addEventListener('touchstart',e=>{try{
 if(e.touches.length===2&&free()){const m=mid(e);g={x:m.x,y:m.y,d:m.d,d0:m.d,zoom:false};e.preventDefault()}else g=null}catch(x){g=null;warn('touchstart',x)}},OPT);
el.addEventListener('touchmove',e=>{try{
 if(e.touches.length!==2){g=null;return} // jumlah jari berubah -> reset titik tengah (tanpa sentakan)
 if(!g)return;e.preventDefault();
 const m=mid(e);pan(m.x-g.x,m.y-g.y);g.x=m.x;g.y=m.y;
 if(!g.zoom&&Math.abs(m.d-g.d0)>ZOOM_DEAD){g.zoom=true;g.d=m.d}
 if(g.zoom&&g.d>1&&m.d>1)zoomBy(g.d/m.d);
 g.d=m.d}catch(x){g=null;warn('touchmove',x)}},OPT);
const end=e=>{if(e.touches.length!==2)g=null};
el.addEventListener('touchend',end,OPT);el.addEventListener('touchcancel',end,OPT);
// ---- penjaga jari: 2 jari tidak menaruh / memilih sendi (handler ketuk di index.html memakai pd.ax) ----
const fingers=new Set();
el.addEventListener('pointerdown',e=>{try{fingers.add(e.pointerId);if(fingers.size>1&&typeof pd!=='undefined'&&pd)pd.ax=true}catch(x){warn('pointerdown',x)}},false);
['pointerup','pointercancel'].forEach(n=>addEventListener(n,e=>setTimeout(()=>fingers.delete(e.pointerId),0),true));
// ---- [perbaikan] 2 jari di atas gizmo: jari pertama yang mendarat di gizmo sudah memulai seretan (memutar sendi) dan memblokir pan
// (orbit.enabled=false). Begitu jari ke-2 menyentuh, seretan gizmo dibatalkan (pose dikembalikan, riwayat undo tidak tercemar), lalu pan jalan.
// Jari ke-2 juga tidak diteruskan ke gizmo / handler ketuk lama (mencegah gizmo mulai di jari ke-2). Hanya untuk sentuhan (pointerType 'touch').
const tf=new Set();let pre=null;
function abortGizmo(){try{if(typeof tc==='undefined'||!tc||!tc.dragging)return;
 if(pre&&typeof snapOf==='function'&&typeof applySnap==='function'&&typeof mode!=='undefined'&&pre.m===mode&&snapOf(mode)!==pre.s)applySnap(pre.s);
 tc.pointerUp({button:0})}catch(x){warn('abortGizmo',x)}}
el.addEventListener('pointerdown',e=>{try{
 if(e.pointerType!=='touch')return;tf.add(e.pointerId);
 if(tf.size===1){pre=(typeof snapOf==='function'&&typeof mode!=='undefined')?{m:mode,s:snapOf(mode)}:null;return}
 abortGizmo();if(typeof pd!=='undefined'&&pd)pd.ax=true;e.stopImmediatePropagation()}catch(x){warn('pointerdown2',x)}},OPT);
['pointerup','pointercancel'].forEach(n=>addEventListener(n,e=>{tf.delete(e.pointerId);if(!tf.size)pre=null},true));
// ---- trackpad: gulir 2 jari = pan. ctrl+wheel (cubit trackpad) dan roda mouse (delta besar, bilangan bulat) tetap zoom bawaan ----
let padUntil=0;
el.addEventListener('wheel',e=>{try{
 if(e.ctrlKey||e.deltaMode!==0||!free())return;
 const now=performance.now(),pad=e.deltaX!==0||!Number.isInteger(e.deltaY)||Math.abs(e.deltaY)<50||now<padUntil;if(!pad)return; // gulir cepat trackpad (delta besar) yang menyambung gerakan pan tetap pan
 if(pan(-e.deltaX,-e.deltaY)){padUntil=now+150;e.preventDefault();e.stopImmediatePropagation()}}catch(x){warn('wheel',x)}},OPT);
// ---- layar sempit: panel Fisika Sekunder jangan menutupi kanvas ----
const compact=matchMedia('(max-width:900px),(max-height:500px)');
const hideSP=()=>{try{if(compact.matches&&window.SecondaryPhysics&&SecondaryPhysics.hideUI)SecondaryPhysics.hideUI()}catch(x){warn('hideUI',x)}};
const HK=window.RS_HOOKS;
if(HK&&typeof HK.attach==='function'&&!HK.attach.__pan){const o=HK.attach;const w=function(){const r=o.apply(this,arguments);hideSP();return r};w.__pan=true;HK.attach=w}
hideSP();
// layar sempit: panel pop-up yang terbuka otomatis saat start (panel Berkas #side) ditutup -> tombol kecil di rail, kanvas bebas untuk jari (CLAUDE.md)
try{if(compact.matches)document.querySelectorAll('.win.open').forEach(w=>{const b=document.querySelector('.rb[data-win="'+w.id+'"]');if(b)b.click()})}catch(x){warn('tutupPanel',x)}
}catch(e){console.warn('[pan2jari] tidak aktif:',e)}})();
