/* =====================================================================
   写真だけで測る（傾きセンサー不要）
   ・鉛直（0°の基準）は、写真に写った柱・支柱など「まっすぐ立っている線」から自動で求める
   ・射場の縁・安土の縁は、タップした所のまっすぐな縁に自動で吸い付く
   ・3次元のベクトル計算：
       線の「見える面」の法線 n と鉛直 g から、水平な線の向き d = n × g
       2本の向きの角度 φ = atan2((d1×d2)·g, d1·d2)
       的の位置は、写った大きさから距離 r を出し、P = r・(視線の向き)
   ===================================================================== */
const PH={img:null,W:0,H:0,f:0,fSrc:'',ex:{},lens:'',sm:null,sw:0,sh:0,sc:1,verts:[],g:null,gSd:null,lines:{s:null,a:[]},matos:[],mode:'',step:'',photo2:null};
let phView={s:1};

/* ---------- 写真の読み込みと Exif（焦点距離） ---------- */
function phExif(buf){
  const out={};
  try{
    const v=new DataView(buf);if(v.getUint16(0)!==0xFFD8)return out;
    let o=2;
    while(o<v.byteLength-10){
      const m=v.getUint16(o);if((m&0xFF00)!==0xFF00)break;const len=v.getUint16(o+2);
      if(m===0xFFE1&&v.getUint32(o+4)===0x45786966){
        const t=o+10,le=v.getUint16(t)===0x4949;const u16=p=>v.getUint16(p,le),u32=p=>v.getUint32(p,le);
        const str=(p,n)=>{let s='';for(let i=0;i<n;i++){const c=v.getUint8(p+i);if(!c)break;s+=String.fromCharCode(c);}return s.trim();};
        const rd=(ifd,cb)=>{const n=u16(ifd);for(let i=0;i<n;i++){const e=ifd+2+i*12;cb(u16(e),u16(e+2),u32(e+4),e+8);}};
        let ep=0;
        rd(t+u32(t+4),(tag,type,cnt,vp)=>{if(tag===0x8769)ep=u32(vp);if(tag===0x010F||tag===0x0110){const p=cnt>4?t+u32(vp):vp;out[tag===0x010F?'make':'model']=str(p,cnt);}});
        if(ep)rd(t+ep,(tag,type,cnt,vp)=>{if(tag===0xA405)out.f35=u16(vp);if(tag===0x920A){const p=t+u32(vp);const d=u32(p+4);if(d)out.fmm=u32(p)/d;}});
        break;
      }
      o+=2+len;
    }
  }catch(e){}
  return out;
}
function phLensKey(ex){return ((ex.make||'')+' '+(ex.model||'')+' '+(ex.fmm?ex.fmm.toFixed(2):'')).trim()||'default';}
async function phLoad(file){
  const buf=await file.arrayBuffer();const ex=phExif(buf);
  const url=URL.createObjectURL(file);
  const img=await new Promise((res,rej)=>{const im=new Image();im.onload=()=>res(im);im.onerror=rej;im.src=url;});
  const L0=Math.max(img.naturalWidth,img.naturalHeight),s=Math.min(1,4000/L0);
  const cv=document.createElement('canvas');cv.width=Math.round(img.naturalWidth*s);cv.height=Math.round(img.naturalHeight*s);
  cv.getContext('2d',{willReadFrequently:true}).drawImage(img,0,0,cv.width,cv.height);URL.revokeObjectURL(url);
  const W=cv.width,H=cv.height,L=Math.max(W,H);
  const sc=Math.min(1,1600/L),sw=Math.round(W*sc),sh=Math.round(H*sc);
  const c2=document.createElement('canvas');c2.width=sw;c2.height=sh;const x2=c2.getContext('2d');x2.drawImage(cv,0,0,sw,sh);
  const d=x2.getImageData(0,0,sw,sh).data;const sm=new Float32Array(sw*sh);
  for(let i=0,j=0;i<sm.length;i++,j+=4)sm[i]=0.299*d[j]+0.587*d[j+1]+0.114*d[j+2];
  const lens=phLensKey(ex);
  let f,fSrc;const cal=LS.get('cal_'+lens,null);
  if(cal){f=cal*L;fSrc='cal';}else if(ex.f35){f=ex.f35/43.267*1.25*L;fSrc='exif';}else{f=25/43.267*1.25*L;fSrc='guess';}
  return {cv,W,H,L,ex,lens,f,fSrc,sm,sw,sh,sc};
}
function phPatch(P,x0,y0,w,h){
  x0=Math.max(0,Math.floor(x0));y0=Math.max(0,Math.floor(y0));w=Math.max(2,Math.min(P.W-x0,Math.ceil(w)));h=Math.max(2,Math.min(P.H-y0,Math.ceil(h)));
  const d=P.cv.getContext('2d',{willReadFrequently:true}).getImageData(x0,y0,w,h).data;const g=new Float32Array(w*h);
  for(let i=0,j=0;i<g.length;i++,j+=4)g[i]=0.299*d[j]+0.587*d[j+1]+0.114*d[j+2];
  return {x0,y0,w,h,g,at(x,y){x-=x0;y-=y0;if(x<0||y<0||x>w-1.001||y>h-1.001)return NaN;const ix=x|0,iy=y|0,fx=x-ix,fy=y-iy,p=iy*w+ix;return g[p]*(1-fx)*(1-fy)+g[p+1]*fx*(1-fy)+g[p+w]*(1-fx)*fy+g[p+w+1]*fx*fy;}};
}

/* ---------- 直線：当てはめ（傾き・切片のばらつきも） ---------- */
// 横寄りの線は y = k x + b、縦寄りの線は x = k y + b として当てはめ、最後は a x + b y + c = 0（中心からの座標）に直す
function phFitLine(pts,vertical){
  let use=pts,fit=null;
  for(let it=0;it<6;it++){
    const n=use.length;let sx=0,sy=0;use.forEach(p=>{const X=vertical?p[1]:p[0],Y=vertical?p[0]:p[1];sx+=X;sy+=Y;});const mx=sx/n,my=sy/n;
    let sxx=0,sxy=0;use.forEach(p=>{const X=vertical?p[1]:p[0],Y=vertical?p[0]:p[1];sxx+=(X-mx)**2;sxy+=(X-mx)*(Y-my);});
    const k=sxy/sxx,b=my-k*mx;const res=use.map(p=>{const X=vertical?p[1]:p[0],Y=vertical?p[0]:p[1];return Y-(k*X+b);});
    const sd=Math.sqrt(res.reduce((s,v)=>s+v*v,0)/Math.max(1,n-2))||1e-6;
    fit={k,b,mx,my,sd,n,sk:sd/Math.sqrt(sxx),sm:sd/Math.sqrt(n),vertical,x0:Infinity,x1:-Infinity};
    const keep=use.filter((p,i)=>Math.abs(res[i])<2.5*sd+0.1);if(keep.length===use.length||keep.length<12)break;use=keep;
  }
  use.forEach(p=>{const X=vertical?p[1]:p[0];fit.x0=Math.min(fit.x0,X);fit.x1=Math.max(fit.x1,X);});
  fit.pts=use.length;return fit;
}
function phHomog(L,k,m){ // k,m を差し替えて、a u + b v + c = 0
  k=k==null?L.k:k;const b=m==null?L.b:(m-k*L.mx);
  return L.vertical?[1,-k,-b]:[-k,1,-b];
}
/* ---------- タップした所のまっすぐな縁に吸い付く ---------- */
function phSnap(P,x,y,wantVertical){
  const R=Math.round(P.L*0.05);const Q=phPatch(P,x-R,y-R,2*R,2*R);const w=Q.w,h=Q.h,G=Q.g;
  const pts=[];
  for(let yy=1;yy<h-1;yy++)for(let xx=1;xx<w-1;xx++){const p=yy*w+xx;
    const gy=(G[p+w-1]+2*G[p+w]+G[p+w+1])-(G[p-w-1]+2*G[p-w]+G[p-w+1]),gx=(G[p-w+1]+2*G[p+1]+G[p+w+1])-(G[p-w-1]+2*G[p-1]+G[p+w-1]);
    const along=wantVertical?gx:gy,across=wantVertical?gy:gx;
    if(Math.abs(along)<60||Math.abs(along)<1.3*Math.abs(across))continue;pts.push(xx+Q.x0,yy+Q.y0,along);}
  if(pts.length<30)return null;
  // 投票：タップ地点を通る近くの、まっすぐな線
  const NA=141,amax=35*Math.PI/180;const acc=new Map();let best=null,bv=0;
  for(let i=0;i<pts.length;i+=3){const X=wantVertical?pts[i+1]-y:pts[i]-x,Y=wantVertical?pts[i]-x:pts[i+1]-y,gv=pts[i+2];
    for(let t=0;t<NA;t++){const a=-amax+2*amax*t/(NA-1);const r=Math.round(Y-Math.tan(a)*X);if(Math.abs(r)>R*0.5)continue;
      const key=(t*4096+r+2048)*2+(gv>0?1:0);const nv=(acc.get(key)||0)+Math.abs(gv)/(1+Math.abs(r)/(R*0.15));acc.set(key,nv);if(nv>bv){bv=nv;best=key;}}}
  if(best==null)return null;
  const pol=best%2,tb=(best-pol)/2,t=Math.floor(tb/4096),r=tb-t*4096-2048;const k=Math.tan(-amax+2*amax*t/(NA-1));
  return phTrack(P,x,y,k,r,pol?1:-1,wantVertical);
}
// 線に沿って両方向へたどり、縁の位置を小数点以下まで拾う
function phTrack(P,x,y,k,r,sgn,vert){
  const pos=s=>vert?[x+(k*s+r),y+s]:[x+s,y+(k*s+r)]; // s：線に沿った長さ
  const pts=[];const step=Math.max(2,P.L/800),band=4;
  for(const dir of [1,-1]){let miss=0;
    for(let s=(dir>0?0:-step);Math.abs(s)<P.L;s+=dir*step){
      const [cx,cy]=pos(s);if(cx<4||cy<4||cx>P.W-5||cy>P.H-5)break;
      const Q=phPatch(P,cx-band-3,cy-band-3,2*band+7,2*band+7);
      const prof=[];for(let d=-band;d<=band;d+=0.25){const qx=vert?cx+d:cx,qy=vert?cy:cy+d;
        let sum=0,nn=0;for(const e of [-1,0,1]){const v=vert?Q.at(qx,qy+e):Q.at(qx+e,qy);if(!isNaN(v)){sum+=v;nn++;}}prof.push(nn?sum/nn:NaN);}
      if(prof.some(isNaN)){miss++;if(miss>6)break;continue;}
      let bi=-1,bv=0;for(let i=2;i<prof.length-2;i++){const dd=sgn*((prof[i+2]+prof[i+1])-(prof[i-1]+prof[i-2]));if(dd>bv){bv=dd;bi=i;}}
      if(bi<3||bi>prof.length-4||bv<14){miss++;if(miss>6)break;continue;}
      miss=0;
      const gg=i=>sgn*((prof[i+2]+prof[i+1])-(prof[i-1]+prof[i-2]));const dm=gg(bi-1),d0=gg(bi),dp=gg(bi+1),den=dm-2*d0+dp,off=den?0.5*(dm-dp)/den:0;
      const dd=-band+(bi+Math.max(-1,Math.min(1,off)))*0.25;
      pts.push(vert?[cx+dd-P.W/2,cy-P.H/2]:[cx-P.W/2,cy+dd-P.H/2]);
    }}
  if(pts.length<20)return null;
  const fit=phFitLine(pts,vert);
  if(fit.sd>1.5||fit.x1-fit.x0<P.L*0.04)return null;
  return fit;
}
/* ---------- 鉛直（0°の基準）を、写真の縦の線から自動で求める ---------- */
function phFindVerticals(P){
  const {sm,sw,sh,sc}=P;const pts=[];
  for(let y=1;y<sh-1;y++)for(let x=1;x<sw-1;x++){const p=y*sw+x;
    const gx=(sm[p-sw+1]+2*sm[p+1]+sm[p+sw+1])-(sm[p-sw-1]+2*sm[p-1]+sm[p+sw-1]),gy=(sm[p+sw-1]+2*sm[p+sw]+sm[p+sw+1])-(sm[p-sw-1]+2*sm[p-sw]+sm[p-sw+1]);
    if(Math.abs(gx)<80||Math.abs(gx)<2.5*Math.abs(gy))continue;pts.push(x,y,gx);}
  const NA=81,amax=20*Math.PI/180;const acc=new Map();
  for(let i=0;i<pts.length;i+=3){const x=pts[i],y=pts[i+1],g=pts[i+2];
    for(let t=0;t<NA;t++){const a=-amax+2*amax*t/(NA-1);const r=Math.round(x-sw/2-Math.tan(a)*(y-sh/2));const key=(t*8192+r+4096)*2+(g>0?1:0);acc.set(key,(acc.get(key)||0)+Math.abs(g));}}
  const peaks=[...acc.entries()].sort((a,b)=>b[1]-a[1]);const chosen=[];
  for(const [key] of peaks){if(chosen.length>=14)break;const pol=key%2,tb=(key-pol)/2,t=Math.floor(tb/8192),r=tb-t*8192-4096;
    if(chosen.some(c=>Math.abs(c.r-r)<=4))continue;chosen.push({t,r,pol,k:Math.tan(-amax+2*amax*t/(NA-1))});}
  const lines=[];
  for(const c of chosen){
    // その線を支える点のまん中あたりから、元の写真でたどる
    const sup=[];for(let i=0;i<pts.length;i+=3){const x=pts[i],y=pts[i+1];if((pts[i+2]>0)!==(c.pol===1))continue;if(Math.abs(x-sw/2-(c.r+c.k*(y-sh/2)))<=1.5)sup.push(y);}
    if(sup.length<sh*0.05)continue;sup.sort((a,b)=>a-b);const ym=sup[sup.length>>1];
    const xm=sw/2+c.r+c.k*(ym-sh/2);
    const L=phTrack(P,xm/sc,ym/sc,c.k,0,c.pol?1:-1,true);
    if(L&&L.x1-L.x0>P.H*0.08)lines.push(L);
  }
  return lines;
}
function phVP(lines){ // 線の集まる点（同次座標）＝ 最小固有値の固有ベクトル
  const M=[[0,0,0],[0,0,0],[0,0,0]];
  lines.forEach(L=>{const h=phHomog(L);const n=Math.hypot(h[0],h[1]);const l=[h[0]/n,h[1]/n,h[2]/n];const w=1/Math.max(1e-6,(L.sk*Math.max(100,(L.x1-L.x0)/2))**2+L.sm**2+0.05);
    for(let i=0;i<3;i++)for(let j=0;j<3;j++)M[i][j]+=w*l[i]*l[j];});
  let x=[0.1,1,0.001];
  for(let it=0;it<80;it++){const s=solve(M.map(r=>r.slice()).map((r,i)=>{r[i]+=1e-9;return r;}),x);if(!s)break;const n=Math.hypot(...s);x=s.map(t=>t/n);}
  return x;
}
function phGravity(lines,f){ // 縦の線が集まる点 → カメラから見た鉛直（下向き）
  if(lines.length<2)return null;
  let use=lines;
  for(let it=0;it<4&&use.length>2;it++){
    const v=phVP(use);const g=nrm([v[0],v[1],v[2]*f]);
    // それぞれの線が、この鉛直とどれだけ合わないか（角度）
    const errs=use.map(L=>{const h=phHomog(L);const n=nrm([h[0],h[1],h[2]/f]);return Math.abs(Math.asin(Math.max(-1,Math.min(1,dot(n,g)))))*R2D;});
    const worst=errs.indexOf(Math.max(...errs));if(errs[worst]<0.4)break;use=use.filter((_,i)=>i!==worst);
  }
  const v=phVP(use);let g=nrm([v[0],v[1],v[2]*f]);if(g[1]<0)g=g.map(t=>-t);
  return {g,used:use};
}
// 水平な線の、水平面での向き（カメラの右向きをそろえる）
function phDir(L,g,f,dk,dm){const h=phHomog(L,dk==null?null:L.k+dk,dm==null?null:L.my+dm);const n=nrm([h[0],h[1],h[2]/f]);let d=nrm(cross(n,g));if(d[0]<0)d=d.map(t=>-t);return d;}
function phAngle(d1,d2,g){let a=Math.atan2(dot(cross(d1,d2),g),dot(d1,d2))*R2D;if(a>90)a-=180;if(a<-90)a+=180;return a;}

/* ---------- 的（星的）：探す・輪郭を測る ---------- */
function phFindMato(P){
  const {sm,sw,sh,sc}=P;const out=[];
  for(const T of [235,210,185,160,135,110,90,70,55]){
    const lab=new Int32Array(sw*sh);let nl=0;
    for(let i=0;i<sw*sh;i++){if(sm[i]<T||lab[i])continue;nl++;const st=[i];lab[i]=nl;let n=0,x0=1e9,x1=-1,y0=1e9,y1=-1;
      while(st.length){const p=st.pop();n++;const x=p%sw,y=(p/sw)|0;if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;if(n>sw*sh*0.02)break;
        for(const q of [p-1,p+1,p-sw,p+sw]){if(q<0||q>=sw*sh||Math.abs((q%sw)-x)>1)continue;if(!lab[q]&&sm[q]>=T){lab[q]=nl;st.push(q);}}}
      const w=x1-x0+1,h=y1-y0+1;if(w<5||w>sw/6||h<4)continue;const ar=w/h;if(ar<0.75||ar>1.6)continue;const fill=n/(w*h);if(fill<0.4||fill>0.95)continue;
      const R=w/2,cx=(x0+x1)/2,cy=(y0+y1)/2,ry=h/w;const val=(xx,yy)=>{xx=Math.round(xx);yy=Math.round(yy);return (xx>=0&&yy>=0&&xx<sw&&yy<sh)?sm[yy*sw+xx]:NaN;};
      let ok=0,rs=0,nA=0;for(let a=0;a<32;a++){const t=a*Math.PI/16,ca=Math.cos(t),sa=Math.sin(t);const ri=val(cx+ca*R*0.7,cy+sa*R*0.7*ry),ro=Math.min(val(cx+ca*R*1.4,cy+sa*R*1.4*ry),val(cx+ca*R*1.7,cy+sa*R*1.7*ry));
        if(isNaN(ri)||isNaN(ro)){nA=0;break;}nA++;rs+=ri;if(ri-ro>35)ok++;}
      if(!nA||ok/nA<0.85)continue;const ringM=rs/nA;const cen=val(cx,cy);if(ringM-cen<30)continue;
      if(out.some(o=>Math.hypot(o.cx-cx,o.cy-cy)<R))continue;out.push({cx:cx/sc,cy:cy/sc,R:R/sc,score:(ringM-cen)*(ok/nA)*Math.min(1,w/8)});}
  }
  out.sort((a,b)=>b.score-a.score);return out.slice(0,6);
}
function phRefineMato(P,cx,cy,R0){
  let R=R0,fit=null;
  for(let it=0;it<2;it++){
    const Q=phPatch(P,cx-R*1.8,cy-R*1.8,R*3.6,R*3.6);const pts=[];
    for(let a=0;a<144;a++){const t=a*2*Math.PI/144,ca=Math.cos(t),sa=Math.sin(t);const r0=R*0.6,r1=R*1.5,st=0.25;const pr=[];
      for(let r=r0;r<=r1;r+=st)pr.push(Q.at(cx+ca*r,cy+sa*r));if(pr.some(isNaN))continue;
      const s=pr.map((v,i)=>(pr[Math.max(0,i-2)]+pr[Math.max(0,i-1)]+v+pr[Math.min(pr.length-1,i+1)]+pr[Math.min(pr.length-1,i+2)])/5);
      let bi=-1,bv=0;for(let i=2;i<s.length-2;i++){const d=s[i+1]-s[i-1];if(d<bv){bv=d;bi=i;}}if(bi<0||-bv<6)continue;
      const dm=s[bi]-s[bi-2],d0=s[bi+1]-s[bi-1],dp=s[bi+2]-s[bi],den=dm-2*d0+dp,off=den?0.5*(dm-dp)/den:0;const r=r0+(bi+Math.max(-1,Math.min(1,off)))*st;pts.push([ca*r,sa*r]);}
    if(pts.length<30)return null;
    let use=pts;
    for(let k=0;k<4;k++){fit=ellipseFit(use);if(!fit)return null;const res=use.map(p=>Math.sqrt((p[0]-fit.cx)**2/fit.a**2+(p[1]-fit.cy)**2/fit.b**2)-1);
      const s=Math.sqrt(res.reduce((t,v)=>t+v*v,0)/res.length)||1e-6;const keep=use.filter((p,i)=>Math.abs(res[i])<2.5*s+0.004);fit.sr=s;fit.n=keep.length;if(keep.length===use.length||keep.length<30)break;use=keep;}
    cx+=fit.cx;cy+=fit.cy;R=fit.a;
  }
  if(fit.b/fit.a<0.6||fit.b/fit.a>1.25)return null;
  return {cx,cy,a:fit.a,b:fit.b,sa:Math.max(0.03,fit.sr*fit.a*Math.sqrt(2/fit.n))};
}
function phAutoMato(P){for(const c of phFindMato(P)){const m=phRefineMato(P,c.cx,c.cy,c.R);if(m)return m;}return null;}
function phMatoPos(P,m){ // 的の中心の3次元の位置（カメラから見て、m）
  const u=m.cx-P.W/2,v=m.cy-P.H/2,ray=Math.hypot(u,v,P.f)/P.f;const r=P.f*matoD/(2*m.a)*ray;const dir=nrm([u,v,P.f]);
  return {P:dir.map(t=>t*r),r};
}

/* ---------- 画面 ---------- */
function phShow(){show('photo');}
function phPick(cb){
  const inp=document.createElement('input');inp.type='file';inp.accept='image/*';inp.setAttribute('capture','environment');
  inp.onchange=async()=>{const f=inp.files&&inp.files[0];if(!f)return;$('phMsg').innerHTML='写真を読み込んでいます…';
    try{const P=await phLoad(f);await new Promise(r=>setTimeout(r,30));cb(P);}catch(e){alert('写真を読み込めませんでした');}};
  inp.click();
}
function phPickLib(cb){const inp=document.createElement('input');inp.type='file';inp.accept='image/*';
  inp.onchange=async()=>{const f=inp.files&&inp.files[0];if(!f)return;$('phMsg').innerHTML='写真を読み込んでいます…';try{cb(await phLoad(f));}catch(e){alert('写真を読み込めませんでした');}};inp.click();}
const PH_STEPS={
  one:{title:'写真1枚で曲がりを見る',first:'射場に立って、<b>射場の縁（矢道側）と安土が両方写る</b>ように、横向きで1枚撮ってください。<b>柱やフェンスの支柱など、まっすぐ立っている物</b>が写っていると、それを0°の基準にします。'},
  two:{title:'同じ的を左右に置いて2枚撮る',first:'スマホを<b>三脚で射場に固定</b>し、射場の縁と安土が写るようにします。<b>的を安土の左の端</b>に置いて1枚目を撮ってください（2枚目まで、スマホは動かさないでください）。'},
  dist:{title:'写真で的までの距離',first:'的を大きく写すほど正確です（ズームしても大丈夫）。<b>星的</b>を撮ってください。'}
};
function phStart(mode){
  PH.mode=mode;PH.step='photo';PH.lines={s:null,a:[]};PH.matos=[];PH.photo2=null;PH.img=null;
  show('photo');$('phTitle').textContent=PH_STEPS[mode].title;$('phRes').innerHTML='';
  $('phMsg').innerHTML=PH_STEPS[mode].first;
  $('phBtns').innerHTML=`<button class="btn" style="flex:1" onclick="phPick(phGot)">撮る</button><button class="btn2" style="flex:1" onclick="phPickLib(phGot)">写真を選ぶ</button>`;
  $('phCv').hidden=true;
}
function phGot(P){
  Object.assign(PH,{img:P});const A=PH.img;
  $('phCv').hidden=false;
  if(PH.mode==='dist'){PH.matos=[phAutoMato(A)].filter(Boolean);PH.step='mato';phRender();phCompute();return;}
  if(PH.mode==='two'&&PH.step==='photo2'){ // 2枚目：右の端の的
    PH.photo2=A;PH.img=PH.first;
    const m=phAutoMato(A);PH.matos[1]=m||null;
    // 2枚の間にスマホが動いていないか：射場の縁を、同じ所でもう一度探して比べる
    if(PH.lines.s&&PH.lines.sTap){const L2=phSnap(A,PH.lines.sTap[0],PH.lines.sTap[1],false);
      PH.moved=L2?Math.abs(L2.b-PH.lines.s.b)+Math.abs(L2.k-PH.lines.s.k)*A.W/2:null;}
    PH.step='done2';phRender();phCompute();return;
  }
  // 鉛直を自動で
  $('phMsg').innerHTML='まっすぐ立っている線を探しています…';
  setTimeout(()=>{
    try{PH.verts=phFindVerticals(A);const gr=phGravity(PH.verts,A.f);PH.g=gr&&gr.g;PH.vUsed=gr?gr.used:[];}catch(e){PH.verts=[];PH.g=null;PH.vUsed=[];}
    if(PH.mode==='two'){PH.first=A;const m=phAutoMato(A);PH.matos=[m||null];}
    PH.step='s';phRender();
  },30);
}
function phRender(){
  const A=PH.img;if(!A)return;
  const c=$('phCv');const cw=Math.min(document.querySelector('#photo .wrap').clientWidth,900);const s=cw/A.W;phView.s=s;
  const dpr=devicePixelRatio||1;c.width=Math.round(cw*dpr);c.height=Math.round(A.H*s*dpr);c.style.width=cw+'px';c.style.height=Math.round(A.H*s)+'px';
  const g=c.getContext('2d');g.setTransform(dpr*s,0,0,dpr*s,0,0);g.drawImage(A.cv,0,0);
  const line=(L,col,wd)=>{if(!L)return;g.strokeStyle=col;g.lineWidth=wd/s;g.beginPath();
    const P=t=>L.vertical?[L.k*t+L.b+A.W/2,t+A.H/2]:[t+A.W/2,L.k*t+L.b+A.H/2];const ext=(L.x1-L.x0)*0.1;g.moveTo(...P(L.x0-ext));g.lineTo(...P(L.x1+ext));g.stroke();};
  (PH.verts||[]).forEach(L=>line(L,(PH.vUsed||[]).includes(L)?'rgba(34,197,94,.9)':'rgba(200,200,200,.6)',2));
  line(PH.lines.s,'#2563eb',4);PH.lines.a.forEach(L=>line(L,'#eab308',4));
  PH.matos.forEach(m=>{if(!m)return;g.strokeStyle='#06b6d4';g.lineWidth=3/s;g.beginPath();g.ellipse(m.cx,m.cy,m.a,m.b,0,0,7);g.stroke();});
  const n=(PH.vUsed||[]).length;
  const vMsg=PH.g?`<span style="color:#15803d">✓ 0°の基準（縦の線 ${n}本）</span>`:'<span style="color:#b45309">まっすぐ立っている線が見つかりません。下の「縦の線をタップ」で、柱などを2本以上タップしてください</span>';
  const msgs={
    s:`${vMsg}<br><b>射場の縁</b>（矢道側のまっすぐな縁）をタップしてください。青い線が付きます。`,
    a:`${vMsg}<br><b>安土の横の縁</b>（屋根の前の縁・安土の下の縁など）をタップしてください（1〜3本、多いほど正確）。黄色い線が付きます。`,
    mato1:`${vMsg}<br>1枚目の<b>的</b>${PH.matos[0]?'を見つけました（水色の円）。違う時は、的をタップ':'が見つかりません。的の真ん中をタップ'}してください。`,
    v:'柱など、<b>まっすぐ立っている物</b>を2本以上タップしてください。',
    mato:PH.matos[0]?'的を見つけました（水色の円）。違う時は、的の真ん中をタップしてください。':'的が見つかりません。的の真ん中をタップしてください。',
    done2:PH.matos[1]?'2枚目の的も見つけました。':'2枚目の的が見つかりません。'
  };
  $('phMsg').innerHTML=msgs[PH.step]||'';
  const btn=[];
  if(PH.step==='s')btn.push(`<button class="btn2" style="flex:1" onclick="PH.step='v';phRender()">縦の線をタップ</button>`);
  if(PH.step==='a')btn.push(`<button class="btn" style="flex:1" onclick="phCompute()" ${PH.lines.a.length?'':'disabled'}>計算する</button>`);
  if(PH.step==='mato1')btn.push(`<button class="btn" style="flex:1" onclick="phNext2()" ${PH.matos[0]?'':'disabled'}>次へ（2枚目）</button>`);
  if(PH.step==='v')btn.push(`<button class="btn" style="flex:1" onclick="PH.step='s';phRender()">決定</button>`);
  btn.push(`<button class="btn2" onclick="phStart(PH.mode)">やり直す</button>`);
  $('phBtns').innerHTML=btn.join('');
  c.onclick=e=>{const r=c.getBoundingClientRect();const x=(e.clientX-r.left)/r.width*A.W,y=(e.clientY-r.top)/r.height*A.H;phTap(x,y);};
}
function phTap(x,y){
  const A=PH.img;
  if(PH.step==='v'){const L=phSnap(A,x,y,true);if(!L){toastPh('そこにまっすぐな縦の線が見つかりません');return;}
    PH.verts.push(L);const gr=phGravity(PH.verts,A.f);PH.g=gr&&gr.g;PH.vUsed=gr?gr.used:[];phRender();return;}
  if(PH.step==='s'){const L=phSnap(A,x,y,false);if(!L){toastPh('そこにまっすぐな縁が見つかりません。縁の上をタップしてください');return;}
    PH.lines.s=L;PH.lines.sTap=[x,y];PH.step=PH.mode==='two'?'mato1':'a';phRender();return;}
  if(PH.step==='a'){const L=phSnap(A,x,y,false);if(!L){toastPh('そこにまっすぐな縁が見つかりません');return;}
    PH.lines.a.push(L);if(PH.lines.a.length>3)PH.lines.a.shift();phRender();return;}
  if(PH.step==='mato1'||PH.step==='mato'||PH.step==='done2'){
    const est=(PH.matos[0]&&PH.matos[0].a)||A.L/80;let m=null;
    const target=PH.step==='done2'?PH.photo2:A;
    for(const R of [est,est*0.6,est*1.6,est*2.5]){m=phRefineMato(target,x,y,R);if(m&&Math.hypot(m.cx-x,m.cy-y)<m.a*1.2)break;m=null;}
    if(!m){toastPh('そこに的が見つかりませんでした');return;}
    if(PH.step==='done2')PH.matos[1]=m;else PH.matos[0]=m;phRender();if(PH.step!=='mato1')phCompute();return;}
}
function phNext2(){PH.step='photo2';
  $('phMsg').innerHTML='スマホは動かさずに、<b>同じ的を安土の右の端</b>に置き直して、2枚目を撮ってください。';
  $('phBtns').innerHTML='<button class="btn" style="flex:1" onclick="phPick(phGot)">2枚目を撮る</button><button class="btn2" style="flex:1" onclick="phPickLib(phGot)">写真を選ぶ</button>';}
function toastPh(t){$('phMsg').innerHTML='<span style="color:#b45309">'+t+'</span>';}

/* ---------- 計算（ベクトル）と、ばらつきの見積もり ---------- */
function gaussR(){let u=0;while(!u)u=Math.random();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*Math.random());}
function phCompute(){
  const A=PH.img;const fRel=A.fSrc==='cal'?0.005:A.fSrc==='exif'?0.03:0.1;
  const fTxt=A.fSrc==='cal'?'この端末に合わせ済み':A.fSrc==='exif'?`写真の情報から（${A.ex.f35}mm相当）`:'目安（写真にカメラの情報がありません）';
  let html='';
  if(PH.mode==='dist'){
    const m=PH.matos[0];if(!m){$('phRes').innerHTML='';return;}
    const r=phMatoPos(A,m).r;const err=Math.hypot(r*fRel,r*m.sa/m.a,r*0.15/m.a);
    PH.lastDist=r;
    html=`<div class="card"><div class="sub">スマホから的まで（直線）</div><div class="num">${r.toFixed(2)}<span style="font-size:22px">m</span><span class="pm">±${err.toFixed(2)}m</span></div>
      <div class="sub" style="margin-top:4px">カメラ：${fTxt}　的の幅 ${(m.a*2).toFixed(1)}px</div></div>
      <div class="card"><div style="font-size:13px;font-weight:700;margin-bottom:4px">この端末に合わせる（一度だけ）</div><div class="sub">巻き尺などで距離が分かっている場所から撮った時に、その距離を入れると、次からもっと正確になります。</div>
      <div style="display:flex;gap:6px;align-items:center;margin-top:8px"><input id="phCal" type="number" inputmode="decimal" step="0.01" placeholder="本当の距離"> m <button class="btn2" onclick="phCalibrate()">合わせる</button></div></div>`;
    $('phRes').innerHTML=html;return;
  }
  if(!PH.g){$('phRes').innerHTML='<div class="card" style="color:#b45309">0°の基準（まっすぐ立っている線）がありません。「縦の線をタップ」から、柱などを2本以上タップしてください。</div>';return;}
  if(!PH.lines.s){$('phRes').innerHTML='';return;}
  const g0=PH.g;
  // 揺らして計算し直す（線の読み取りのばらつき・鉛直のばらつき・焦点距離のずれ）
  const runMC=(fn)=>{const vals=[];for(let t=0;t<200;t++){
      const f=A.f*(1+gaussR()*fRel);
      const vs=PH.vUsed.map(L=>{const k=L.k+gaussR()*L.sk;return {...L,k,b:(L.my+gaussR()*Math.max(L.sm,0.05))-k*L.mx};});
      const gr=vs.length>=2?phGravity(vs,f):null;const g=gr?gr.g:g0;
      vals.push(fn(f,g));}
    const mu=vals.reduce((a,b)=>a+b,0)/vals.length;return Math.sqrt(vals.reduce((a,b)=>a+(b-mu)**2,0)/vals.length);};
  const jit=L=>({dk:gaussR()*Math.max(L.sk,1e-5),dm:gaussR()*Math.max(L.sm,0.05)});
  if(PH.mode==='one'){
    const ds=phDir(PH.lines.s,g0,A.f);
    const phis=PH.lines.a.map(L=>phAngle(ds,phDir(L,g0,A.f),g0));
    const phi=phis.reduce((a,b)=>a+b,0)/phis.length;
    const sd=runMC((f,g)=>{const j=jit(PH.lines.s);const d1=phDir(PH.lines.s,g,f,j.dk,j.dm);
      const p=PH.lines.a.map(L=>{const jj=jit(L);return phAngle(d1,phDir(L,g,f,jj.dk,jj.dm),g);});return p.reduce((a,b)=>a+b,0)/p.length;});
    const spread=phis.length>1?Math.max(...phis)-Math.min(...phis):0;
    const err=Math.sqrt(sd*sd+(spread/2)**2+0.3**2); // 縁そのものの曲がり（目安0.3°）も足す
    html=bendResultHtml(phi,err,`安土の線 ${phis.length}本（${phis.map(p=>p.toFixed(1)+'°').join('・')}）　0°の基準：縦の線 ${PH.vUsed.length}本　カメラ：${fTxt}`);
  }else if(PH.mode==='two'){
    const mL=PH.matos[0],mR=PH.matos[1],B=PH.photo2;if(!mL||!mR||!B){$('phRes').innerHTML='';return;}
    const calc=(f,g,jL,jR,jS)=>{
      const Af={...A,f},Bf={...B,f};
      const pL=phMatoPos(Af,{...mL,a:mL.a+(jL||0)}).P,pR=phMatoPos(Bf,{...mR,a:mR.a+(jR||0)}).P;
      const ds=phDir(PH.lines.s,g,f,jS&&jS.dk,jS&&jS.dm);
      let m=nrm(cross(g,ds));if(m[2]<0)m=m.map(t=>-t); // 射場の線に垂直で、安土の方を向いた水平の向き
      const sL=dot(pL,m),sR=dot(pR,m),w=Math.abs(dot(vsub(pR,pL),ds));
      return {dS:sR-sL,w,phi:Math.atan2(-(sR-sL),w)*R2D,sL,sR};}; // 右が奥（sR が大きい）→ 右側が奥 ＝ φ は負
    const r0=calc(A.f,g0);
    const sdPhi=runMC((f,g)=>calc(f,g,gaussR()*mL.sa,gaussR()*mR.sa,jit(PH.lines.s)).phi);
    const sdDs=runMC((f,g)=>calc(f,g,gaussR()*mL.sa,gaussR()*mR.sa,jit(PH.lines.s)).dS);
    const moved=PH.moved!=null&&PH.moved>3;
    html=bendResultHtml(r0.phi,Math.sqrt(sdPhi*sdPhi+0.1**2),
      `射場からの距離：左の的 ${r0.sL.toFixed(2)}m ／ 右の的 ${r0.sR.toFixed(2)}m（差 ${(r0.dS*100).toFixed(1)}cm ±${(sdDs*100).toFixed(1)}cm）<br>左右の的の間 ${r0.w.toFixed(2)}m　カメラ：${fTxt}`,
      moved?'<div style="color:#b45309;font-size:12.5px;margin-top:6px">1枚目と2枚目で、スマホが少し動いたかもしれません。三脚で固定して撮り直すと正確になります。</div>':'');
  }
  $('phRes').innerHTML=html;
}
const vsub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
function bendResultHtml(phi,err,detail,extra){
  const near=Math.abs(phi)<err?'ほぼまっすぐです（誤差の範囲内）':(phi>0?'安土の<b>右側が手前</b>（射場寄り）、左側が奥に曲がっています':'安土の<b>左側が手前</b>（射場寄り）、右側が奥に曲がっています');
  const Wd=LS.get('width',6);const cm=Wd*100*Math.tan(Math.abs(phi)*Math.PI/180);
  LS.set('lastBend',{type:'bend',phi,err,t:Date.now()});
  return `<div class="card"><div class="sub">射場に対する安土の向き</div><div class="num">${Math.abs(phi).toFixed(1)}°<span class="pm">±${err.toFixed(1)}°</span></div>
    <div style="font-size:14px;margin-top:6px;line-height:1.6">${near}</div>${extra||''}</div>
    <div class="card"><div class="sub">安土の幅が ${Wd} m なら、左右で約 <b style="font-size:18px;color:#1a2744">${cm.toFixed(0)} cm</b> の差</div></div>
    <div class="card sub">${detail}</div>`;
}
function phCalibrate(){
  const real=parseFloat(($('phCal')||{}).value);if(!(real>0.3)||!PH.lastDist){toastPh('本当の距離を入れてください');return;}
  const A=PH.img;const fNew=A.f*real/PH.lastDist;LS.set('cal_'+A.lens,fNew/A.L);A.f=fNew;A.fSrc='cal';phCompute();toastPh('この端末に合わせました');
}
// テスト用
window.__ph={PH,phLoad,phSnap,phFindVerticals,phGravity,phDir,phAngle,phAutoMato,phMatoPos,phCompute,phGot,phStart,phTap};
