// [TUGAS#11 SELESAI] Dua karakter dalam 1 kanvas + keyframe per karakter + SATU tombol ekspor GLB (model + klip motion).
// Modul lokal offline. Dimuat SETELAH motion-maker.js dan SEBELUM secondary-physics.js.
// Cara kerja (tanpa mengubah isi fungsi terlindung #1-#10):
//  - Ada 1 karakter "hidup" (rig/mdl/JT/H/riwayat/keyframe di variabel global lama) dan 1 karakter "parkir" (disimpan di sini, tetap tampil di kanvas).
//    Ganti karakter = tukar keadaan hidup <-> parkir. Semua fitur lama (Template, Bind, Goyang, Motion, Undo) tetap bekerja pada karakter hidup.
//  - Waktu (slider Motion) dipakai bersama; tiap karakter punya keyframe sendiri. Karakter parkir digerakkan lewat pembungkus tickRig.
//  - Ekspor: exportRigGLB dibungkus dari luar. Tanpa keyframe & 1 karakter -> exportRigGLB asli (tidak berubah). Selain itu -> 1 file GLB
//    berisi semua karakter + klip animasi "Motion" (durasi = keyframe terakhir). Tidak ada tombol ekspor baru: tombol #rig-btn-export yang sama.
(()=>{
if(window.DualChar)return;
if(typeof rig==='undefined'||typeof JT==='undefined'||typeof T==='undefined'||!window.MotionMaker){console.warn('DualChar: script utama / MotionMaker belum dimuat');return}
const MM=window.MotionMaker,M=MM.M,MH=MM.MH,el=id=>document.getElementById(id);
const guard=(label,fn)=>{try{return fn()}catch(e){console.warn('[DualChar] '+label+':',e)}};
const NAMES=['Karakter 1','Karakter 2'],FPS=30,ID4=[0,0,0,1],qa=new T.Quaternion(),qb=new T.Quaternion();
// S.on = mode 2 karakter; S.active = indeks karakter yang hidup (0 = kiri/Karakter 1, 1 = kanan/Karakter 2); S.slots[i] = keadaan parkir (null bila hidup); S.busy>0 = ekspor berjalan
const S={on:false,active:0,slots:[null,null],busy:0};

// ---------- keadaan satu karakter ----------
const snap=()=>({rig,jt:JT.slice(),H,c:ctr.clone(),curName,sel,mode,kids:mdl.children.slice(),keys:M.keys,mhU:MH.u,mhR:MH.r,hs:{edit:HS.edit,pose:HS.pose},hold:null});
function attachSP(){guard('sp-attach',()=>{const HK=window.RS_HOOKS;if(!HK||typeof HK.attach!=='function')return;if(typeof HK.dispose==='function')HK.dispose();
 if(rig)HK.attach(rig.group);else if(mdl.children.length)HK.attach(mdl)})}
// pindahkan karakter hidup ke "parkir" (tetap tampil di kanvas), lalu kosongkan keadaan hidup
function parkLive(){
 guard('stop',()=>{stopShake();stopAnim();MM.mPause();tc.detach()});
 guard('ghost',()=>{if(el('ghost').checked){el('ghost').checked=false;setGhost(false)}});
 guard('heat',()=>setHeat(false));
 guard('sp-dispose',()=>{const HK=window.RS_HOOKS;if(HK&&typeof HK.dispose==='function')HK.dispose()});
 const s=snap();
 s.kids.forEach(k=>mdl.remove(k));
 if(s.rig){s.rig.helper.visible=false;s.rig.group.visible=true}
 else{s.hold=new T.Group();s.hold.name='parkir';s.kids.forEach(k=>s.hold.add(k));sc.add(s.hold)}
 JT.splice(0,JT.length,...mkJT());reindex();
 rig=null;sel=null;
 HS.edit={u:[],r:[],cur:null};HS.pose={u:[],r:[],cur:null};
 M.keys=[];MH.u=[];MH.r=[];
 setMode('edit');rebuildMarkers();resetHist('edit');renderJ();
 MM.renderKeys();MM.updMH();
 return s}
// jadikan keadaan parkir sebagai karakter hidup (keadaan hidup harus sudah kosong)
function putLive(s){
 JT.splice(0,JT.length,...s.jt);reindex();rebuildMarkers();
 H=s.H;ctr.copy(s.c);curName=s.curName;rig=s.rig;sel=s.sel;
 s.kids.forEach(k=>mdl.add(k));if(s.hold){sc.remove(s.hold);s.hold=null}
 HS.edit=s.hs.edit;HS.pose=s.hs.pose;M.keys=s.keys;MH.u=s.mhU;MH.r=s.mhR;
 setMode(s.mode);select(sel);
 MM.renderKeys();MM.updMH();attachSP()}
// buang keadaan parkir sepenuhnya (dispose geometri/material/tekstur/skeleton seperti leaveRig + loadGLB)
function killState(s){if(!s)return;
 guard('kill',()=>{if(s.rig){const r=s.rig;disposeRigExtras(r);sc.remove(r.group,r.helper);r.group.traverse(o=>{if(o.geometry)o.geometry.dispose()});r.helper.geometry.dispose();r.helper.material.dispose()}
  const g=new T.Group();s.kids.forEach(k=>g.add(k));disposeGroupDeep(g);disposeGroup(g);if(s.hold)sc.remove(s.hold)})}

// ---------- operasi karakter ----------
function addSecond(){
 if(S.on)return msg('Mode 2 karakter sudah aktif'),false;
 if(!rig||mode!=='pose')return msg('Pasang skeleton (Bind) Karakter 1 dulu, baru tambah Karakter 2'),false;
 S.slots[0]=parkLive();S.active=1;S.on=true;ui();
 msg('Karakter 2 aktif. Karakter 1 tetap tampil. Import GLB (tab File) → Template → Bind; keyframe tiap karakter terpisah.');return true}
function switchTo(i){
 if(!S.on||i!==0&&i!==1||i===S.active)return;
 const target=S.slots[i];if(!target)return;
 S.busy++;try{const cur=parkLive();S.slots[S.active]=cur;S.slots[i]=null;S.active=i;putLive(target)}finally{S.busy--}
 ui();msg(NAMES[i]+' aktif ('+M.keys.length+' keyframe). Simpan keyframe sebelum ganti karakter.');return true}
function delSecond(){
 if(!S.on)return;
 S.busy++;
 try{
  if(S.active===1){guard('stop',()=>{stopShake();stopAnim();MM.mPause();tc.detach()});
   guard('leave',()=>{if(rig)leaveRig()});disposeGroupDeep(mdl);disposeGroup(mdl);
   const k1=S.slots[0];S.slots[0]=null;S.active=0;S.on=false;putLive(k1)}
  else{killState(S.slots[1]);S.slots[1]=null;S.on=false}
 }finally{S.busy--}
 ui();msg('Karakter 2 dihapus. Kembali ke 1 karakter.');return true}

// ---------- letakkan model baru di samping karakter lain (K1 kiri, K2 kanan) + bingkai kamera ----------
function place(){
 const o=S.slots[1-S.active];if(!o)return;
 const ob=new T.Box3().setFromObject(o.rig?o.rig.group:o.hold),nb=new T.Box3().setFromObject(mdl);if(ob.isEmpty()||nb.isEmpty())return;
 const gap=Math.max(H,o.H)*.12,right=S.active===1;
 const dx=right?ob.max.x+gap-nb.min.x:ob.min.x-gap-nb.max.x,dy=ob.min.y-nb.min.y,dz=(ob.min.z+ob.max.z)/2-(nb.min.z+nb.max.z)/2;
 mdl.children.forEach(m=>{m.geometry.translate(dx,dy,dz)});ctr.x+=dx;ctr.y+=dy;ctr.z+=dz;grid.position.y=ob.min.y;
 const all=ob.clone().union(new T.Box3().setFromObject(mdl)),sz=all.getSize(new T.Vector3()),cc=all.getCenter(new T.Vector3()),Hm=Math.max(H,o.H);
 const half=Math.max(sz.y,sz.x/Math.max(.3,cam.aspect))/2,d=half/Math.tan(cam.fov*Math.PI/360)*1.5+sz.z/2;
 cam.position.copy(cc).add(new T.Vector3(.35,.15,1).normalize().multiplyScalar(d));orbit.target.copy(cc);
 cam.near=Math.max(Hm*.005,1e-4);cam.far=Hm*80;cam.updateProjectionMatrix();
 msg(NAMES[S.active]+' dimuat dan diletakkan di sebelah '+NAMES[1-S.active]+'. Pasang sendi (Template) lalu Bind.')}

// ---------- keyframe karakter parkir ----------
function applyKeysTo(p){const K=p&&p.keys;if(!p||!p.rig||!K||!K.length)return;
 const sv=M.keys;let s;M.keys=K;try{s=MM.segAt(M.t)}finally{M.keys=sv}
 const{a,b,u}=s,r=p.rig.rest[0];
 p.jt.forEach((j,i)=>{const bn=p.rig.bones[i];if(!bn)return;qa.fromArray(a.q[j.k]||ID4);qb.fromArray(b.q[j.k]||ID4);bn.quaternion.copy(qa).slerp(qb,u)});
 const q=a.p.map((v,i)=>(v+(b.p[i]-v)*u)*p.H);p.rig.bones[0].position.set(r.x+q[0],r.y+q[1],r.z+q[2])}
const parked=()=>S.on?S.slots[1-S.active]:null;
const otherHasKeys=()=>{const p=parked();return !!(p&&p.rig&&p.keys.length)};

// ---------- ekspor GLB tunggal ----------
// daftar karakter yang punya rig, urut K1 lalu K2 (karakter hidup memakai variabel global, karakter parkir memakai slotnya)
function chars(){const out=[];
 if(!S.on){if(rig)out.push({idx:0,live:true,rig,jt:JT,keys:M.keys,H,name:curName||NAMES[0]});return out}
 for(let i=0;i<2;i++){const live=i===S.active,s=live?null:S.slots[i];
  if(live&&rig)out.push({idx:i,live:true,rig,jt:JT,keys:M.keys,H,name:NAMES[i]});
  else if(s&&s.rig)out.push({idx:i,live:false,rig:s.rig,jt:s.jt,keys:s.keys,H:s.H,name:NAMES[i]})}
 return out}
// panggang keyframe -> AnimationClip "Motion". Track memakai uuid tulang (nama tulang kedua karakter sama persis: mixamorig...).
// Memakai segAt() asli dengan loop dimatikan (setelah keyframe terakhir pose ditahan), easing mengikuti kotak "Haluskan".
function buildClip(list){
 const wk=list.filter(c=>c.keys.length);if(!wk.length)return null;
 const tEnd=Math.max(1/FPS,...wk.map(c=>c.keys[c.keys.length-1].t)),n=Math.floor(tEnd*FPS+1e-6),times=[];
 for(let i=0;i<=n;i++)times.push(i/FPS);if(times[n]<tEnd-1e-6)times.push(tEnd);
 const tf=new Float32Array(times),tracks=[],lp=el('mLoop'),lw=lp.checked,sk=M.keys;
 lp.checked=false;
 try{for(const c of wk){const nb=c.rig.bones.length,qv=c.rig.bones.map(()=>new Float32Array(times.length*4)),pv=new Float32Array(times.length*3),r=c.rig.rest[0];
   M.keys=c.keys;
   times.forEach((t,f)=>{const{a,b,u}=MM.segAt(t);
    for(let i=0;i<nb;i++){const j=c.jt[i];qa.fromArray(a.q[j.k]||ID4);qb.fromArray(b.q[j.k]||ID4);qa.slerp(qb,u);qa.toArray(qv[i],f*4)}
    for(let k=0;k<3;k++)pv[f*3+k]=[r.x,r.y,r.z][k]+(a.p[k]+(b.p[k]-a.p[k])*u)*c.H});
   for(let i=0;i<nb;i++){let still=i>0;if(still)for(let f=0;f<times.length;f++){const o=f*4;if(Math.abs(qv[i][o])+Math.abs(qv[i][o+1])+Math.abs(qv[i][o+2])>1e-6||Math.abs(qv[i][o+3]-1)>1e-6){still=false;break}}
    if(!still)tracks.push(new T.QuaternionKeyframeTrack(c.rig.bones[i].uuid+'.quaternion',tf,qv[i]))}
   tracks.push(new T.VectorKeyframeTrack(c.rig.bones[0].uuid+'.position',tf,pv))}}
 finally{M.keys=sk;lp.checked=lw}
 return new T.AnimationClip('Motion',-1,tracks)}
async function verifyUnified(buf,list,clip){
 const chk=await verifyGLB(buf),want=list.reduce((a,c)=>a+c.rig.bones.length,0);
 if(chk.bones!==want)throw new Error('jumlah tulang GLB ('+chk.bones+') tidak sama dengan rig ('+want+')');
 if(chk.sm<list.length)throw new Error('mesh berskin kurang dari jumlah karakter');
 const g=await new Promise((res,rej)=>new T.GLTFLoader().parse(buf.slice(0),'',res,rej)),an=g.animations||[];let tr=0;
 if(clip){if(an.length!==1)throw new Error('klip animasi tidak ikut tersimpan di GLB');
  const a=an[0];tr=a.tracks.length;if(tr!==clip.tracks.length)throw new Error('jumlah track animasi berubah ('+tr+' dari '+clip.tracks.length+')');
  if(Math.abs(a.duration-clip.duration)>.02)throw new Error('durasi animasi berubah ('+a.duration.toFixed(2)+' dtk, seharusnya '+clip.duration.toFixed(2)+')');
  a.tracks.forEach(t=>{for(let i=0;i<t.values.length;i++)if(!isFinite(t.values[i]))throw new Error('nilai animasi NaN/Infinity di '+t.name)})}
 else if(an.length)throw new Error('GLB berisi animasi padahal tidak ada keyframe');
 return{bones:chk.bones,sm:chk.sm,tracks:tr,dur:clip?clip.duration:0}}
async function exportUnified(){
 const list=chars();if(!list.length)return msg('Pasang skeleton (Bind) dulu');
 S.busy++;const items=[],liveRig=rig;let buf=null,clip=null,chk=null;
 try{
  guard('pre',()=>{MM.mPause();stopShake();setHeat(false);tc.detach()});msg('Mengekspor…');
  try{
   for(const c of list){const it={c,sv:c.rig.bones.map(b=>({q:b.quaternion.clone(),p:b.position.clone()})),vis:c.rig.group.visible,hv:c.rig.helper.visible,prep:null};items.push(it);
    rig=c.rig;resetPose();rig.group.visible=true;rig.group.updateMatrixWorld(true);
    it.prep=prepareExportMeshes();rig.group.updateMatrixWorld(true);
    it.prep.meshes.forEach(m=>{m.updateMatrixWorld(true);if(m.skeleton)m.skeleton.update()});
    if(it.prep.fixes.length)msg('Ekspor '+c.name+': perbaikan otomatis → '+it.prep.fixes.join(' | '))}
   rig=liveRig;
   clip=buildClip(list);
   const exp=new T.Group();exp.name='Rigger Studio';
   items.forEach(it=>{const g=new T.Group();g.name=list.length>1?NAMES[it.c.idx]:(it.c.name||'Karakter');g.children.push(...it.prep.meshes,it.c.rig.bones[0]);exp.children.push(g)}); // children.push: tulang/mesh asli tidak dipindah induknya
   buf=await new Promise((res,rej)=>{try{new T.GLTFExporter().parse(exp,res,{binary:true,onlyVisible:false,animations:clip?[clip]:[]})}catch(e){rej(e)}})}
  finally{for(const it of items){rig=it.c.rig;it.c.rig.bones.forEach((b,i)=>{b.quaternion.copy(it.sv[i].q);b.position.copy(it.sv[i].p)});it.c.rig.group.visible=it.vis;it.c.rig.helper.visible=it.hv;
    if(it.prep)guard('dispose',()=>it.prep.dispose())}
   rig=liveRig}
  msg('Memeriksa hasil export…');
  try{chk=await verifyUnified(buf,list,clip)}catch(e){return msg('Export dibatalkan, hasil tidak valid: '+(e.message||e))}
  let name=($('#oname').value.trim()||'model-rig.glb').replace(/[\\/:*?"<>|]+/g,'_');if(!/\.glb$/i.test(name))name+='.glb';
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([buf],{type:'model/gltf-binary'}));a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),8000);
  window.__lastGLB=buf;
  msg('Diunduh & terverifikasi: '+name+' ('+(buf.byteLength/1024).toFixed(0)+' KB · '+list.length+' karakter · '+chk.bones+' tulang · '+chk.sm+' mesh berskin'+(clip?' · animasi "Motion" '+chk.dur.toFixed(2)+' dtk, '+chk.tracks+' track':' · tanpa animasi (belum ada keyframe)')+')');
  guard('select',()=>{if(rig&&sel!=null)select(sel)})}
 catch(e){msg('Simpan gagal: '+(e.message||e));console.error(e);guard('select',()=>{if(rig&&sel!=null)select(sel)})}
 finally{S.busy--}}

// ---------- pembungkus (dari luar; fungsi asli tidak diubah) ----------
const wrap=(name,make)=>{const o=window[name];if(typeof o!=='function'||o.__dcWrapped)return null;const w=make(o);w.__dcWrapped=true;window[name]=w;return w};
// 1) loop render: gerakkan karakter parkir sesuai keyframe-nya (sesudah pose karakter hidup, sebelum fisika sekunder)
wrap('tickRig',o=>function(){const r=o.apply(this,arguments);guard('tick',()=>{if(S.on&&!S.busy)applyKeysTo(parked())});return r});
// 2) model baru dimuat pada mode 2 karakter -> letakkan di samping karakter lain
wrap('loadGLB',o=>async function(){const prev=mdl.children.slice(),r=await o.apply(this,arguments);
 guard('place',()=>{if(S.on&&mdl.children.some(c=>prev.indexOf(c)<0))place()});return r});
// 3) Putar tetap berjalan bila hanya karakter lain yang punya keyframe
{const pb=el('mPlay'),po=pb.onclick;
 pb.onclick=function(){if(S.on&&!M.playing&&!M.keys.length&&otherHasKeys()&&MM.mReady()){stopShake();stopAnim();if(M.t>=M.DUR)M.t=0;M.playing=true;tc.detach();MM.mUI();return}
  return typeof po==='function'?po.apply(this,arguments):undefined}}
// 4) SATU tombol ekspor: exportRigGLB (tombol #rig-btn-export) membawa keyframe + semua karakter; kasus lama (1 karakter tanpa keyframe) tetap ke fungsi asli
{const b=el('rig-btn-export'),orig=window.exportRigGLB;
 const w=wrap('exportRigGLB',o=>function(){const list=chars(),single=list.length===1&&list[0].live&&!S.on,anyKeys=list.some(c=>c.keys.length);
  if(single&&!anyKeys||!list.length)return o.apply(this,arguments);
  return exportUnified()});
 if(w&&b&&b.onclick===orig)b.onclick=w}

// ---------- tampilan ----------
const css=document.createElement('style');
css.textContent=`#dcBar{display:flex;gap:4px;align-items:center;flex-wrap:wrap;padding:4px 6px;border:1px solid var(--ln);border-radius:6px;background:#1b2024}
#dcBar[hidden]{display:none}#dcBar b{font:600 10px ui-monospace,Consolas,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--mu);flex:0 0 100%}
#dcBar button{flex:1 1 auto}`;
document.head.append(css);
const bar=document.createElement('div');bar.id='dcBar';bar.hidden=true;
bar.innerHTML='<b>Karakter aktif</b><button type="button" id="dcS1"></button><button type="button" id="dcS2"></button>'
 +'<button type="button" id="dcDel2" class="mi" title="Hapus Karakter 2"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>Hapus K2</button>';
const eb=el('editBox');eb.parentNode.insertBefore(bar,eb);
const mt=document.querySelector('[data-tab="Motion"]');
if(mt){const sec=document.createElement('div');sec.id='dcSec';sec.style.cssText='display:flex;flex-direction:column;gap:6px';
 sec.innerHTML='<h2>Dua karakter</h2><div class="sub" id="dcInfo"></div>'
  +'<button type="button" id="dcAdd" class="mi"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M19 8v6M16 11h6"/></svg>Tambah Karakter 2</button>';
 const sub=mt.querySelector('.sub');(sub&&sub.nextSibling)?mt.insertBefore(sec,sub.nextSibling):mt.appendChild(sec)}
function ui(){
 const lab=i=>{const s=i===S.active?null:S.slots[i],has=s?(s.rig||s.kids.length):(rig||mdl.children.length),keys=s?s.keys:M.keys;return NAMES[i]+(has?' · '+keys.length+' key':' · kosong')};
 bar.hidden=!S.on;
 if(S.on){const b1=el('dcS1'),b2=el('dcS2');b1.textContent=lab(0);b2.textContent=lab(1);b1.classList.toggle('on',S.active===0);b2.classList.toggle('on',S.active===1)}
 const add=el('dcAdd'),info=el('dcInfo');if(add)add.style.display=S.on?'none':'';
 if(info)info.textContent=S.on?'Mode 2 karakter aktif: '+NAMES[S.active]+' sedang diedit. Waktu (slider) dipakai bersama, keyframe terpisah per karakter. Ganti karakter lewat tombol "Karakter aktif" di atas panel. Tombol Simpan .glb (tab Simpan) menyimpan kedua karakter + animasinya.'
  :'Taruh 2 karakter di satu kanvas dan satu timeline. Pasang skeleton Karakter 1 dulu, lalu tambah Karakter 2.'}
el('dcS1').onclick=()=>switchTo(0);el('dcS2').onclick=()=>switchTo(1);el('dcDel2').onclick=delSecond;
if(el('dcAdd'))el('dcAdd').onclick=addSecond;
new MutationObserver(()=>guard('ui',ui)).observe(el('mKeys'),{childList:true});
ui();

window.DualChar={S,addSecond,switchTo,delSecond,applyKeysTo,chars,buildClip,exportUnified,place,ui};
})();
