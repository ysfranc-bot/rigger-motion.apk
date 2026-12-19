// [TUGAS#10 SELESAI] Mesin motion 1 karakter (keyframe) untuk RIGGER Studio. Modul lokal offline.
// Diport dari motion-maker.js (bagian "motion"); bagian warna latar & koreksi titik sendi tidak ikut.
// Dimuat SETELAH script utama dan SEBELUM secondary-physics.js, supaya fisika sekunder
// memperbarui rambut/jubah sesudah pose keyframe diterapkan pada frame yang sama.
// Tidak mengubah fungsi terlindung: semua sambungan berupa pembungkus window.<fungsi> (dijaga try...catch).
// Satu-satunya UI = tab "Motion" di panel ALAT (tanpa Timeline multi-track).
(()=>{
if(window.MotionMaker)return;
if(typeof rig==='undefined'||typeof JT==='undefined'||typeof T==='undefined'){console.warn('MotionMaker: script utama belum dimuat');return}
const MAX_DUR=60,MAX_KEYS=240;
const M={DUR:MAX_DUR,VIEW:MAX_DUR,keys:[],t:0,playing:false},MH={u:[],r:[]},ID4=[0,0,0,1];
const mA=new T.Quaternion(),mB=new T.Quaternion(),r6=v=>Math.round(v*1e6)/1e6,f2=v=>v.toFixed(2);
const ICO_PLAY='<svg viewBox="0 0 24 24" aria-hidden="true"><path class="f" d="M7 4l13 8-13 8z"/></svg>',
 ICO_PAUSE='<svg viewBox="0 0 24 24" aria-hidden="true"><path class="f" d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
const el=id=>document.getElementById(id);
const guard=(label,fn)=>{try{return fn()}catch(e){console.warn('[MotionMaker] '+label+':',e)}};
const mLoop=()=>el('mLoop').checked;

// ---------- undo / redo keyframe (terpisah dari undo pose/sendi) ----------
function updMH(){el('mUndo').disabled=!MH.u.length;el('mRedo').disabled=!MH.r.length}
function mPush(){MH.u.push(JSON.stringify(M.keys));if(MH.u.length>100)MH.u.shift();MH.r.length=0;updMH()}
function mDo(from,to){if(!from.length)return;mPause();to.push(JSON.stringify(M.keys));M.keys=JSON.parse(from.pop());updMH();renderKeys();mApply()}
el('mUndo').onclick=()=>mDo(MH.u,MH.r);
el('mRedo').onclick=()=>mDo(MH.r,MH.u);
const mReady=()=>(rig&&mode==='pose')||(msg('Pasang skeleton (Bind) dulu'),false);

// ---------- keyframe ----------
// pose disimpan per nama sendi, jadi tetap terpakai setelah koreksi titik + Bind ulang
function capture(t){const q={},r=rig.rest[0],p=rig.bones[0].position;
 JT.forEach((j,i)=>q[j.k]=rig.bones[i].quaternion.toArray().map(r6));
 return{t:r6(t),p:[(p.x-r.x)/H,(p.y-r.y)/H,(p.z-r.z)/H].map(r6),q}}
function putKey(k){const i=M.keys.findIndex(x=>Math.abs(x.t-k.t)<.05);
 if(i<0){if(M.keys.length>=MAX_KEYS){msg('Batas '+MAX_KEYS+' keyframe tercapai. Hapus sebagian dulu.');return false}M.keys.push(k)}else M.keys[i]=k;
 M.keys.sort((a,b)=>a.t-b.t);return true}
function segAt(t){const K=M.keys;let i=-1;while(i+1<K.length&&K[i+1].t<=t+1e-6)i++;
 let a=K[i],b=K[i+1],ta=a&&a.t,tb=b&&b.t;
 if(!a||!b){if(mLoop()&&K.length>1){a=K[K.length-1];b=K[0];ta=a.t-(i<0?M.DUR:0);tb=b.t+(i<0?0:M.DUR)}else{a=b=a||b;ta=tb=0}}
 let u=tb>ta?Math.max(0,Math.min(1,(t-ta)/(tb-ta))):0;if(el('mEase').checked)u=u*u*(3-2*u);return{a,b,u}}
function mApply(){if(!rig||!M.keys.length)return;const{a,b,u}=segAt(M.t),r=rig.rest[0];
 JT.forEach((j,i)=>{if(!rig.bones[i])return;mA.fromArray(a.q[j.k]||ID4);mB.fromArray(b.q[j.k]||ID4);rig.bones[i].quaternion.copy(mA).slerp(mB,u)});
 const p=a.p.map((v,i)=>(v+(b.p[i]-v)*u)*H);rig.bones[0].position.set(r.x+p[0],r.y+p[1],r.z+p[2]);syncSliders()}

// ---------- tampilan ----------
// [Waktu presisi] kolom angka: #mTnum = waktu sekarang (detik, 0..60), #mVnum = panjang slider (rentang tampilan 0.5..60 detik).
// Memperkecil rentang membuat slider lebih halus untuk detik-detik awal; batas keyframe tetap 60 detik (M.DUR).
function mUI(){const tm=el('mTime'),ti=el('mTnum'),vi=el('mVnum');tm.max=M.VIEW;tm.value=M.t;
 if(document.activeElement!==ti)ti.value=f2(M.t);if(document.activeElement!==vi)vi.value=f2(M.VIEW);
 const pb=el('mPlay');pb.innerHTML=(M.playing?ICO_PAUSE:ICO_PLAY)+(M.playing?'Jeda':'Putar');
 el('mKeys').querySelectorAll('button').forEach(b=>b.classList.toggle('on',Math.abs(+b.dataset.t-M.t)<.05))}
function renderKeys(){const box=el('mKeys');box.innerHTML='';
 M.keys.forEach(k=>{const b=document.createElement('button');b.dataset.t=k.t;b.textContent=f2(k.t)+'s';b.onclick=()=>mSeek(k.t);box.appendChild(b)});
 if(!M.keys.length)box.textContent='Belum ada keyframe.';mUI()}

// ---------- pemutar ----------
function mPause(){if(!M.playing)return;M.playing=false;mUI();if(rig&&mode==='pose')select(sel)}
function mSeek(t){if(!mReady())return;stopShake();stopAnim();mPause();M.t=Math.max(0,Math.min(M.DUR,+t||0));
 if(M.t>M.VIEW)M.VIEW=Math.min(M.DUR,Math.ceil(M.t));mApply();mUI()}
function mStep(dt){if(!M.playing||!rig)return;M.t+=dt*(+el('mSpd').value||1);
 if(M.t>=M.DUR){if(mLoop())M.t%=M.DUR;else{M.t=M.DUR;mApply();mPause();return}}mApply();mUI()}
el('mTime').oninput=e=>mSeek(+e.target.value);
// kolom angka waktu: ketik detik lalu Enter/pindah fokus (panah ↑↓ juga bisa); nilai di luar 0..60 dipaksa masuk batas
el('mTnum').oninput=e=>{const v=e.target.value;if(v===''||!isFinite(+v))return;mSeek(+v)};
el('mTnum').onchange=e=>{const v=+e.target.value;mSeek(isFinite(v)?v:M.t);e.target.value=f2(M.t)};
el('mTnum').onkeydown=e=>{if(e.key==='Enter')e.target.blur()};
// kolom angka rentang: hanya diterapkan saat Enter/pindah fokus (supaya ketikan setengah jadi tidak memotong waktu)
el('mVnum').onchange=e=>{const v=+e.target.value;M.VIEW=Math.max(.5,Math.min(M.DUR,isFinite(v)&&e.target.value!==''?v:M.VIEW));
 if(M.t>M.VIEW){if(rig&&mode==='pose')mSeek(M.VIEW);else{M.t=M.VIEW}}e.target.value=f2(M.VIEW);mUI()};
el('mVnum').onkeydown=e=>{if(e.key==='Enter')e.target.blur()};
el('mPlay').onclick=()=>{if(!mReady())return;if(M.playing)return mPause();if(!M.keys.length)return msg('Buat minimal 1 keyframe dulu');
 stopShake();stopAnim();if(M.t>=M.DUR)M.t=0;M.playing=true;tc.detach();mUI()};
el('mStop').onclick=()=>mSeek(0);
el('mLoop').onchange=el('mEase').onchange=()=>guard('mApply',mApply);
el('mSet').onclick=()=>{if(!mReady())return;
 if(SH.on)return msg('Hentikan tes goyang dulu sebelum menyimpan keyframe');
 mPause();mPush();if(putKey(capture(M.t))){renderKeys();msg('Keyframe disimpan di '+f2(M.t)+' s ('+M.keys.length+' keyframe)')}else{MH.u.pop();updMH()}};
el('mDel').onclick=()=>{const i=M.keys.findIndex(k=>Math.abs(k.t-M.t)<.05);if(i<0)return msg('Tidak ada keyframe di waktu ini');
 mPause();mPush();M.keys.splice(i,1);renderKeys();mApply()};
el('mClear').onclick=()=>{if(!M.keys.length)return;mPause();mPush();M.keys=[];renderKeys();msg('Semua keyframe dihapus (bisa di-Undo)')};

// ---------- isi otomatis keyframe (Tahap 3): sample(t) mengatur pose rig pada waktu t, lalu pose direkam ----------
// Interval dari #mStepSel. Pose awal dipulihkan oleh pemanggil; riwayat undo dicatat sekali sebelum keyframe diganti.
function fill(sample){const step=Math.max(.05,+el('mStepSel').value||1),out=[];
 for(let i=0;i*step<M.DUR-1e-6;i++){if(out.length>=MAX_KEYS)break;sample(i*step);out.push(capture(i*step))}
 mPush();M.keys=out;M.t=0;renderKeys();return out.length}
// "Ambil dari tes goyang": pakai startShake/shakeStep/SH yang sudah ada, sampling deterministik (SH.t diatur langsung)
el('mFromShake').onclick=()=>{if(!mReady())return;mPause();stopShake();stopAnim();
 let n=0;try{startShake();if(!SH.on)return msg('Tes goyang tidak bisa dimulai');n=fill(t=>{SH.t=t;shakeStep(0)})}
 catch(e){console.warn('[MotionMaker] ambil dari tes goyang:',e);msg('Gagal mengambil keyframe dari tes goyang: '+(e.message||e));return}
 finally{stopShake()}
 mApply();msg(n+' keyframe diambil dari tes goyang (interval '+el('mStepSel').value+' dtk). Bisa di-Undo.')};

// ---------- sambungan ke fitur lama (dibungkus dari luar, tidak diganti) ----------
// function deklarasi di script utama = properti window yang bisa ditimpa; stopAnim memakai hook `let` kecil di index.html.
const wrap=(name,make)=>{const o=window[name];if(typeof o!=='function'||o.__mmWrapped)return;const w=make(o);w.__mmWrapped=true;window[name]=w};
wrap('select',o=>function(){const r=o.apply(this,arguments);guard('select',()=>{if(M.playing)tc.detach()});return r});
wrap('startShake',o=>function(){guard('pause',mPause);return o.apply(this,arguments)});
wrap('leaveRig',o=>function(){guard('leaveRig',()=>{M.playing=false;mUI()});return o.apply(this,arguments)});
wrap('tickRig',o=>function(dt){const r=o.apply(this,arguments);guard('mStep',()=>mStep(dt));return r});
try{const sa=stopAnim;if(typeof sa==='function'&&!sa.__mmWrapped){const w=function(){guard('stopAnim',()=>{M.playing=false;mUI()});return sa.apply(this,arguments)};w.__mmWrapped=true;stopAnim=w}}
catch(e){console.warn('[MotionMaker] stopAnim tidak bisa dibungkus:',e)}

renderKeys();updMH();
window.MotionMaker={M,MH,MAX_DUR,MAX_KEYS,capture,putKey,segAt,mApply,mUI,renderKeys,mSeek,mStep,mPause,mPush,updMH,mReady,fill};
})();
